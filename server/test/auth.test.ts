import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, verifyAccessCode } from '../src/config.js';
import { openDatabase, type SkyDb } from '../src/db.js';
import { createRateLimiter } from '../src/rateLimit.js';
import {
  registerUser,
  createPairingToken,
  redeemPairingToken,
  revokeDevice,
  authenticateSignature,
  listUserDevices,
} from '../src/auth.js';

async function makeDeviceKeys() {
  const ecdh = await webcrypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const ecdsa = await webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  return {
    ecdhPubJwk: (await webcrypto.subtle.exportKey('jwk', ecdh.publicKey)) as JsonWebKey,
    ecdsaPubJwk: (await webcrypto.subtle.exportKey('jwk', ecdsa.publicKey)) as JsonWebKey,
    ecdsaPriv: ecdsa.privateKey,
  };
}

async function sign(priv: webcrypto.CryptoKey, text: string): Promise<string> {
  const buf = await webcrypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    priv,
    new TextEncoder().encode(text)
  );
  return Buffer.from(buf).toString('base64');
}

describe('server config & rate limiter', () => {
  it('verifies_constant_time_access_code_and_rejects_wrong_code', () => {
    const cfg = loadConfig({ ACCESS_CODE: 'test-secret-99', DATA_DIR: os.tmpdir(), PORT: '3000' });
    expect(verifyAccessCode(cfg, 'test-secret-99')).toBe(true);
    expect(verifyAccessCode(cfg, 'test-secret-98')).toBe(false);
    expect(verifyAccessCode(cfg, '')).toBe(false);
  });

  it('rejects_missing_or_wrong_access_code_and_rate_limits_6th_attempt', () => {
    const limiter = createRateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000 });
    const ip = '10.0.0.1';
    for (let i = 0; i < 5; i++) {
      expect(limiter.check(ip).allowed).toBe(true);
      limiter.recordFailure(ip);
    }
    const sixth = limiter.check(ip);
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterSec).toBeGreaterThan(0);

    // Other IP still allowed
    expect(limiter.check('10.0.0.2').allowed).toBe(true);

    // Reset restores access
    limiter.reset(ip);
    expect(limiter.check(ip).allowed).toBe(true);
  });
});

describe('db & device lifecycle', () => {
  let tmpDir: string;
  let db: SkyDb;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-auth-'));
    db = openDatabase(path.join(tmpDir, 'sky.sqlite'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('registers_user_and_links_second_device_via_pairing_token', async () => {
    const k1 = await makeDeviceKeys();
    const reg = registerUser(db, 'Alice', {
      label: 'Android',
      ecdhPubJwk: k1.ecdhPubJwk,
      ecdsaPubJwk: k1.ecdsaPubJwk,
    });
    expect(reg.userId).toBeTruthy();
    expect(reg.deviceId).toBeTruthy();

    const pair = createPairingToken(db, reg.userId);
    const k2 = await makeDeviceKeys();
    const linked = redeemPairingToken(db, pair.token, {
      label: 'Windows PC',
      ecdhPubJwk: k2.ecdhPubJwk,
      ecdsaPubJwk: k2.ecdsaPubJwk,
    });
    expect(linked.userId).toBe(reg.userId);
    expect(linked.deviceId).not.toBe(reg.deviceId);
    expect(listUserDevices(db, reg.userId)).toHaveLength(2);

    // Single-use token cannot be reused
    expect(() =>
      redeemPairingToken(db, pair.token, {
        label: 'Extra',
        ecdhPubJwk: k2.ecdhPubJwk,
        ecdsaPubJwk: k2.ecdsaPubJwk,
      })
    ).toThrow();
  });

  it('revoked_device_fails_authentication_and_purges_queue', async () => {
    const k1 = await makeDeviceKeys();
    const reg = registerUser(db, 'Alice', {
      label: 'Phone',
      ecdhPubJwk: k1.ecdhPubJwk,
      ecdsaPubJwk: k1.ecdsaPubJwk,
    });
    const pair = createPairingToken(db, reg.userId);
    const k2 = await makeDeviceKeys();
    const dev2 = redeemPairingToken(db, pair.token, {
      label: 'PC',
      ecdhPubJwk: k2.ecdhPubJwk,
      ecdsaPubJwk: k2.ecdsaPubJwk,
    });

    db.raw
      .prepare(
        `INSERT INTO envelopes (id, conversation_id, sender_user_id, sender_device_id, recipient_device_id, kind, ciphertext_b64, iv_b64, created_at)
         VALUES ('env1', 'c1', ?, ?, ?, 'chat', 'AA==', 'BB==', ?)`
      )
      .run(reg.userId, reg.deviceId, dev2.deviceId, Date.now());

    const ts = Date.now();
    const payload = `GET:/api/me:${ts}:`;
    const sigOk = await sign(k2.ecdsaPriv, payload);
    expect(await authenticateSignature(db, dev2.deviceId, ts, sigOk, payload)).toEqual({
      ok: true,
      userId: reg.userId,
      deviceId: dev2.deviceId,
    });

    revokeDevice(db, reg.userId, dev2.deviceId);
    expect(await authenticateSignature(db, dev2.deviceId, ts, sigOk, payload)).toEqual({
      ok: false,
      reason: 'revoked',
    });

    const row = db.raw
      .prepare('SELECT COUNT(*) AS cnt FROM envelopes WHERE recipient_device_id = ?')
      .get(dev2.deviceId) as { cnt: number };
    expect(row.cnt).toBe(0);
  });

  it('rejects_replayed_expired_timestamp_signature', async () => {
    const k1 = await makeDeviceKeys();
    const reg = registerUser(db, 'Alice', {
      label: 'Phone',
      ecdhPubJwk: k1.ecdhPubJwk,
      ecdsaPubJwk: k1.ecdsaPubJwk,
    });
    const oldTs = Date.now() - 180_000;
    const payload = `GET:/api/me:${oldTs}:`;
    const sig = await sign(k1.ecdsaPriv, payload);
    const res = await authenticateSignature(db, reg.deviceId, oldTs, sig, payload);
    expect(res.ok).toBe(false);
  });
});
