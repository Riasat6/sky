import crypto, { webcrypto } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DevicePublicInfo, UserPublicInfo } from '../../shared/types.js';
import { LIMITS } from '../../shared/types.js';
import type { SkyDb } from './db.js';

export interface DeviceKeyInput {
  label: string;
  ecdhPubJwk: JsonWebKey;
  ecdsaPubJwk: JsonWebKey;
}

export function randomId(prefix: string, bytes = 12): string {
  return `${prefix}_${crypto.randomBytes(bytes).toString('base64url')}`;
}

export function validateP256Jwk(jwk: unknown): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== 'object') return false;
  const o = jwk as Record<string, unknown>;
  return (
    o.kty === 'EC' &&
    o.crv === 'P-256' &&
    typeof o.x === 'string' &&
    typeof o.y === 'string' &&
    o.d === undefined
  );
}

export function sanitizeName(name: string, maxLen = 40): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  return clean.slice(0, maxLen);
}

export function registerUser(
  db: SkyDb,
  displayName: string,
  device: DeviceKeyInput
): { userId: string; deviceId: string; displayName: string; devices: DevicePublicInfo[] } {
  const name = sanitizeName(displayName);
  if (!name) throw new Error('Display name is required');
  if (!validateP256Jwk(device.ecdhPubJwk) || !validateP256Jwk(device.ecdsaPubJwk)) {
    throw new Error('Invalid device public keys');
  }

  const now = Date.now();
  const userId = randomId('u');
  const deviceId = randomId('d');
  const label = sanitizeName(device.label || 'Device', 32) || 'Device';

  db.raw
    .prepare('INSERT INTO users (user_id, display_name, created_at) VALUES (?, ?, ?)')
    .run(userId, name, now);
  db.raw
    .prepare(
      `INSERT INTO devices (device_id, user_id, label, ecdh_pub_jwk, ecdsa_pub_jwk, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      deviceId,
      userId,
      label,
      JSON.stringify(device.ecdhPubJwk),
      JSON.stringify(device.ecdsaPubJwk),
      now,
      now
    );

  return {
    userId,
    deviceId,
    displayName: name,
    devices: listUserDevices(db, userId),
  };
}

export function listUserDevices(db: SkyDb, userId: string): DevicePublicInfo[] {
  const rows = db.raw
    .prepare(
      `SELECT device_id, label, ecdh_pub_jwk, ecdsa_pub_jwk, created_at, last_seen_at
       FROM devices
       WHERE user_id = ? AND revoked_at IS NULL
       ORDER BY created_at ASC`
    )
    .all(userId) as Array<{
    device_id: string;
    label: string;
    ecdh_pub_jwk: string;
    ecdsa_pub_jwk: string;
    created_at: number;
    last_seen_at: number;
  }>;
  return rows.map((r) => ({
    deviceId: r.device_id,
    label: r.label,
    ecdhPubJwk: JSON.parse(r.ecdh_pub_jwk) as JsonWebKey,
    ecdsaPubJwk: JSON.parse(r.ecdsa_pub_jwk) as JsonWebKey,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
  }));
}

export function getUserPublicInfo(db: SkyDb, userId: string): UserPublicInfo | null {
  const row = db.raw
    .prepare('SELECT user_id, display_name FROM users WHERE user_id = ?')
    .get(userId) as { user_id: string; display_name: string } | undefined;
  if (!row) return null;
  return {
    userId: row.user_id,
    displayName: row.display_name,
    devices: listUserDevices(db, row.user_id),
  };
}

export function createPairingToken(
  db: SkyDb,
  userId: string
): { token: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + LIMITS.PAIR_TOKEN_TTL_MS;
  const token = crypto.randomBytes(6).toString('base64url').toUpperCase();
  db.raw
    .prepare(
      `INSERT INTO device_pairing_tokens (token, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(token, userId, now, expiresAt);
  return { token, expiresAt };
}

export function redeemPairingToken(
  db: SkyDb,
  rawToken: string,
  device: DeviceKeyInput
): { userId: string; deviceId: string; displayName: string; devices: DevicePublicInfo[] } {
  const token = rawToken.trim().toUpperCase();
  if (!validateP256Jwk(device.ecdhPubJwk) || !validateP256Jwk(device.ecdsaPubJwk)) {
    throw new Error('Invalid device public keys');
  }
  const now = Date.now();
  const row = db.raw
    .prepare(
      `SELECT token, user_id, expires_at, used_at FROM device_pairing_tokens WHERE token = ?`
    )
    .get(token) as
    | { token: string; user_id: string; expires_at: number; used_at: number | null }
    | undefined;
  if (!row || row.used_at !== null || row.expires_at < now) {
    throw new Error('Invalid or expired pairing code');
  }

  const user = db.raw
    .prepare('SELECT user_id, display_name FROM users WHERE user_id = ?')
    .get(row.user_id) as { user_id: string; display_name: string } | undefined;
  if (!user) throw new Error('Account not found');

  const deviceId = randomId('d');
  const label = sanitizeName(device.label || 'Linked Device', 32) || 'Linked Device';

  const mark = db.raw
    .prepare(
      `UPDATE device_pairing_tokens SET used_at = ? WHERE token = ? AND used_at IS NULL AND expires_at >= ?`
    )
    .run(now, token, now);
  if (mark.changes !== 1) throw new Error('Pairing code already used');

  db.raw
    .prepare(
      `INSERT INTO devices (device_id, user_id, label, ecdh_pub_jwk, ecdsa_pub_jwk, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      deviceId,
      row.user_id,
      label,
      JSON.stringify(device.ecdhPubJwk),
      JSON.stringify(device.ecdsaPubJwk),
      now,
      now
    );

  return {
    userId: user.user_id,
    deviceId,
    displayName: user.display_name,
    devices: listUserDevices(db, user.user_id),
  };
}

export function revokeDevice(db: SkyDb, userId: string, deviceId: string): boolean {
  const now = Date.now();
  const res = db.raw
    .prepare(
      `UPDATE devices SET revoked_at = ? WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL`
    )
    .run(now, deviceId, userId);
  if (res.changes === 0) return false;
  db.raw.prepare('DELETE FROM envelopes WHERE recipient_device_id = ?').run(deviceId);
  db.raw.prepare('DELETE FROM media_refs WHERE recipient_device_id = ?').run(deviceId);
  db.raw.prepare('DELETE FROM push_subscriptions WHERE device_id = ?').run(deviceId);
  return true;
}

export function touchDevice(db: SkyDb, deviceId: string): void {
  db.raw.prepare('UPDATE devices SET last_seen_at = ? WHERE device_id = ?').run(Date.now(), deviceId);
}

export type AuthResult =
  | { ok: true; userId: string; deviceId: string }
  | { ok: false; reason: 'missing' | 'unknown' | 'revoked' | 'expired_ts' | 'bad_sig' };

export function sha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export async function verifyDeviceSignature(
  ecdsaPubJwk: JsonWebKey,
  payload: string,
  signatureB64: string
): Promise<boolean> {
  try {
    const key = await webcrypto.subtle.importKey(
      'jwk',
      ecdsaPubJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const sigBytes = Buffer.from(signatureB64, 'base64');
    return await webcrypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      sigBytes,
      new TextEncoder().encode(payload)
    );
  } catch {
    return false;
  }
}

export async function authenticateSignature(
  db: SkyDb,
  deviceId: string,
  ts: number,
  sigB64: string,
  payload: string
): Promise<AuthResult> {
  if (!deviceId || !sigB64 || !Number.isFinite(ts)) {
    return { ok: false, reason: 'missing' };
  }
  const now = Date.now();
  if (Math.abs(now - ts) > LIMITS.AUTH_MAX_SKEW_MS) {
    return { ok: false, reason: 'expired_ts' };
  }
  const row = db.raw
    .prepare(
      'SELECT device_id, user_id, ecdsa_pub_jwk, revoked_at FROM devices WHERE device_id = ?'
    )
    .get(deviceId) as
    | { device_id: string; user_id: string; ecdsa_pub_jwk: string; revoked_at: number | null }
    | undefined;
  if (!row) return { ok: false, reason: 'unknown' };
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' };

  const pub = JSON.parse(row.ecdsa_pub_jwk) as JsonWebKey;
  const valid = await verifyDeviceSignature(pub, payload, sigB64);
  if (!valid) return { ok: false, reason: 'bad_sig' };
  touchDevice(db, row.device_id);
  return { ok: true, userId: row.user_id, deviceId: row.device_id };
}

export async function authenticateRequest(
  db: SkyDb,
  req: IncomingMessage,
  pathnameWithQuery: string,
  rawBody: Buffer
): Promise<AuthResult> {
  const deviceId = String(req.headers['x-sky-device'] ?? '');
  const tsRaw = String(req.headers['x-sky-ts'] ?? '');
  const sig = String(req.headers['x-sky-sig'] ?? '');
  if (!deviceId || !tsRaw || !sig) {
    return { ok: false, reason: 'missing' };
  }
  const ts = Number.parseInt(tsRaw, 10);
  const bodyHash = rawBody.length > 0 ? sha256Hex(rawBody) : '';
  const payload = `${req.method ?? 'GET'}:${pathnameWithQuery}:${ts}:${bodyHash}`;
  return authenticateSignature(db, deviceId, ts, sig, payload);
}
