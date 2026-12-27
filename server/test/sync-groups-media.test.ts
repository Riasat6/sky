import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto, { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { LIMITS } from '../../shared/types.js';
import { createSkyServer, type SkyServerHandle } from '../src/app.js';
import { loadConfig } from '../src/config.js';

interface TestDevice {
  userId: string;
  deviceId: string;
  ecdhPubJwk: JsonWebKey;
  ecdsaPubJwk: JsonWebKey;
  ecdsaPriv: webcrypto.CryptoKey;
}

async function generateKeys() {
  const ecdh = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ecdsa = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    ecdhPubJwk: (await webcrypto.subtle.exportKey('jwk', ecdh.publicKey)) as JsonWebKey,
    ecdsaPubJwk: (await webcrypto.subtle.exportKey('jwk', ecdsa.publicKey)) as JsonWebKey,
    ecdsaPriv: ecdsa.privateKey,
  };
}

async function signStr(priv: webcrypto.CryptoKey, text: string): Promise<string> {
  const buf = await webcrypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    priv,
    new TextEncoder().encode(text)
  );
  return Buffer.from(buf).toString('base64');
}

async function signedFetch(
  baseUrl: string,
  dev: TestDevice,
  method: string,
  pathname: string,
  body?: Buffer | string,
  extraHeaders: Record<string, string> = {}
) {
  const ts = Date.now();
  const raw = body ? (typeof body === 'string' ? Buffer.from(body) : body) : Buffer.alloc(0);
  const bodyHash = raw.length > 0 ? crypto.createHash('sha256').update(raw).digest('hex') : '';
  const sig = await signStr(dev.ecdsaPriv, `${method}:${pathname}:${ts}:${bodyHash}`);
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      'x-sky-device': dev.deviceId,
      'x-sky-ts': String(ts),
      'x-sky-sig': sig,
      ...extraHeaders,
    },
    body: method === 'GET' || method === 'DELETE' ? undefined : raw,
  });
}

async function registerTestUser(baseUrl: string, name: string, accessCode = 'secret-pass'): Promise<TestDevice> {
  const keys = await generateKeys();
  const res = await fetch(`${baseUrl}/api/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      accessCode,
      displayName: name,
      device: { label: `${name}-1`, ecdhPubJwk: keys.ecdhPubJwk, ecdsaPubJwk: keys.ecdsaPubJwk },
    }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as { userId: string; deviceId: string };
  return { ...keys, userId: data.userId, deviceId: data.deviceId };
}

async function linkSecondDevice(baseUrl: string, dev1: TestDevice, label: string): Promise<TestDevice> {
  const tokRes = await signedFetch(baseUrl, dev1, 'POST', '/api/devices/pair-token');
  const { token } = (await tokRes.json()) as { token: string };
  const keys = await generateKeys();
  const res = await fetch(`${baseUrl}/api/devices/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token,
      device: { label, ecdhPubJwk: keys.ecdhPubJwk, ecdsaPubJwk: keys.ecdsaPubJwk },
    }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as { userId: string; deviceId: string };
  return { ...keys, userId: data.userId, deviceId: data.deviceId };
}

async function connectWs(wsUrl: string, dev: TestDevice) {
  const ws = new WebSocket(wsUrl);
  const msgs: unknown[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.on('open', async () => {
      const ts = Date.now();
      const sig = await signStr(dev.ecdsaPriv, `ws-auth:${dev.deviceId}:${ts}`);
      ws.send(JSON.stringify({ type: 'auth', deviceId: dev.deviceId, ts, sig }));
    });
    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString());
      if (parsed.type === 'auth_ok') resolve();
      else if (parsed.type === 'auth_error') reject(new Error(parsed.message));
      else msgs.push(parsed);
    });
    ws.on('error', reject);
  });
  return { ws, msgs };
}

describe('relay sync, invites, groups, media', () => {
  let tmpDir: string;
  let handle: SkyServerHandle;
  let baseUrl: string;
  let wsUrl: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-sync-'));
    const cfg = loadConfig({ ACCESS_CODE: 'secret-pass', DATA_DIR: tmpDir, PORT: '0' });
    handle = createSkyServer(cfg);
    const port = await handle.listen(0);
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterEach(async () => {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('invite_single_use_and_accept_decline_and_block', async () => {
    const alice = await registerTestUser(baseUrl, 'Alice');
    const bob = await registerTestUser(baseUrl, 'Bob');
    const charlie = await registerTestUser(baseUrl, 'Charlie');

    const invRes = await signedFetch(baseUrl, alice, 'POST', '/api/invites');
    const { code } = (await invRes.json()) as { code: string };

    const red1 = await signedFetch(baseUrl, bob, 'POST', '/api/invites/redeem', JSON.stringify({ code }));
    expect(red1.status).toBe(201);
    const { requestId } = (await red1.json()) as { requestId: string };

    // Second redeem fails
    const red2 = await signedFetch(baseUrl, charlie, 'POST', '/api/invites/redeem', JSON.stringify({ code }));
    expect(red2.status).toBe(400);

    // Pending contact cannot send envelope yet
    const convId = `dm:${[alice.userId, bob.userId].sort().join(':')}`;
    const bobWs = await connectWs(wsUrl, bob);
    try {
      bobWs.ws.send(
        JSON.stringify({
          type: 'send',
          clientMsgId: 'c1',
          envelopes: [
            { conversationId: convId, recipientDeviceId: alice.deviceId, kind: 'chat', ciphertextB64: 'QQ==', ivB64: 'BB==' },
          ],
        })
      );
      await new Promise((r) => setTimeout(r, 80));
      const sent1 = bobWs.msgs.find((m) => (m as { clientMsgId?: string }).clientMsgId === 'c1') as { rejectedDeviceIds: string[] };
      expect(sent1.rejectedDeviceIds).toEqual([alice.deviceId]);

      // Accept request
      const acc = await signedFetch(
        baseUrl,
        alice,
        'POST',
        `/api/requests/${requestId}/respond`,
        JSON.stringify({ accept: true })
      );
      expect(acc.status).toBe(200);

      // Block stops further sending
      const blk = await signedFetch(baseUrl, alice, 'POST', `/api/blocks/${bob.userId}`);
      expect(blk.status).toBe(200);
      bobWs.ws.send(
        JSON.stringify({
          type: 'send',
          clientMsgId: 'c2',
          envelopes: [
            { conversationId: convId, recipientDeviceId: alice.deviceId, kind: 'chat', ciphertextB64: 'QQ==', ivB64: 'BB==' },
          ],
        })
      );
      await new Promise((r) => setTimeout(r, 80));
      const sent2 = bobWs.msgs.find((m) => (m as { clientMsgId?: string }).clientMsgId === 'c2') as { rejectedDeviceIds: string[] };
      expect(sent2.rejectedDeviceIds).toEqual([alice.deviceId]);
    } finally {
      bobWs.ws.close();
    }
  });

  it('multi_device_envelope_and_media_refcount', async () => {
    const a1 = await registerTestUser(baseUrl, 'Alice');
    const a2 = await linkSecondDevice(baseUrl, a1, 'Alice PC');
    const b1 = await registerTestUser(baseUrl, 'Bob');
    const b2 = await linkSecondDevice(baseUrl, b1, 'Bob PC');

    // Connect Alice <-> Bob
    const inv = await (await signedFetch(baseUrl, a1, 'POST', '/api/invites')).json() as { code: string };
    const req = await (await signedFetch(baseUrl, b1, 'POST', '/api/invites/redeem', JSON.stringify({ code: inv.code }))).json() as { requestId: string };
    await signedFetch(baseUrl, a1, 'POST', `/api/requests/${req.requestId}/respond`, JSON.stringify({ accept: true }));

    const convId = `dm:${[a1.userId, b1.userId].sort().join(':')}`;
    const blobBytes = Buffer.from('encrypted-image-bytes');
    const up = await signedFetch(baseUrl, a1, 'POST', '/api/media', blobBytes, {
      'content-type': 'application/octet-stream',
      'x-sky-conversation': convId,
      'x-sky-recipients': JSON.stringify([b1.deviceId, b2.deviceId, a2.deviceId]),
    });
    expect(up.status).toBe(201);
    const { mediaId } = (await up.json()) as { mediaId: string };

    // B1 fetches and acks media while B2 & A2 are offline
    expect((await signedFetch(baseUrl, b1, 'GET', `/api/media/${mediaId}`)).status).toBe(200);
    expect((await signedFetch(baseUrl, b1, 'DELETE', `/api/media/${mediaId}/ack`)).status).toBe(200);

    // B2 and A2 must still be able to download
    const b2Get = await signedFetch(baseUrl, b2, 'GET', `/api/media/${mediaId}`);
    expect(b2Get.status).toBe(200);
    expect(Buffer.from(await b2Get.arrayBuffer()).equals(blobBytes)).toBe(true);
    await signedFetch(baseUrl, b2, 'DELETE', `/api/media/${mediaId}/ack`);

    const a2Get = await signedFetch(baseUrl, a2, 'GET', `/api/media/${mediaId}`);
    expect(a2Get.status).toBe(200);
    await signedFetch(baseUrl, a2, 'DELETE', `/api/media/${mediaId}/ack`);

    // Blob file must now be deleted from disk
    const mediaPath = path.join(tmpDir, 'media', `${mediaId}.bin`);
    expect(fs.existsSync(mediaPath)).toBe(false);

    // Send envelopes to B1 (online), B2 (offline), A2 (offline)
    const a1Ws = await connectWs(wsUrl, a1);
    a1Ws.ws.send(
      JSON.stringify({
        type: 'send',
        clientMsgId: 'm1',
        envelopes: [
          { id: 'env-b1-1', conversationId: convId, recipientDeviceId: b1.deviceId, kind: 'chat', ciphertextB64: 'MQ==', ivB64: 'SQ==' },
          { id: 'env-b2-1', conversationId: convId, recipientDeviceId: b2.deviceId, kind: 'chat', ciphertextB64: 'Mg==', ivB64: 'SQ==' },
          { id: 'env-a2-1', conversationId: convId, recipientDeviceId: a2.deviceId, kind: 'chat', ciphertextB64: 'Mw==', ivB64: 'SQ==' },
        ],
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    // B1 connects, acks its copy; B2 and A2 still get theirs later
    const b1Ws = await connectWs(wsUrl, b1);
    await new Promise((r) => setTimeout(r, 50));
    expect(b1Ws.msgs.some((m) => (m as { envelope?: { id: string } }).envelope?.id === 'env-b1-1')).toBe(true);
    b1Ws.ws.send(JSON.stringify({ type: 'ack', envelopeId: 'env-b1-1' }));

    const b2Ws = await connectWs(wsUrl, b2);
    const a2Ws = await connectWs(wsUrl, a2);
    await new Promise((r) => setTimeout(r, 50));
    expect(b2Ws.msgs.some((m) => (m as { envelope?: { id: string } }).envelope?.id === 'env-b2-1')).toBe(true);
    expect(a2Ws.msgs.some((m) => (m as { envelope?: { id: string } }).envelope?.id === 'env-a2-1')).toBe(true);

    a1Ws.ws.close();
    b1Ws.ws.close();
    b2Ws.ws.close();
    a2Ws.ws.close();
  });

  it('rejects_oversized_media_over_5mb', async () => {
    const a = await registerTestUser(baseUrl, 'Alice');
    const huge = Buffer.alloc(LIMITS.MAX_MEDIA_BYTES + 1, 1);
    const res = await signedFetch(baseUrl, a, 'POST', '/api/media', huge, {
      'content-type': 'application/octet-stream',
      'x-sky-conversation': `dm:${a.userId}`,
      'x-sky-recipients': JSON.stringify([a.deviceId]),
    });
    expect(res.status).toBe(413);
  });

  it('group_removal_excludes_removed_member_and_new_member_gets_no_history', async () => {
    const alice = await registerTestUser(baseUrl, 'Alice');
    const bob = await registerTestUser(baseUrl, 'Bob');
    const carol = await registerTestUser(baseUrl, 'Carol');
    const dave = await registerTestUser(baseUrl, 'Dave');

    const gRes = await signedFetch(
      baseUrl,
      alice,
      'POST',
      '/api/groups',
      JSON.stringify({ name: 'Friends', memberIds: [bob.userId, carol.userId] })
    );
    expect(gRes.status).toBe(201);
    const group = (await gRes.json()) as { groupId: string };

    // Remove Carol
    const rem = await signedFetch(
      baseUrl,
      alice,
      'DELETE',
      `/api/groups/${group.groupId}/members/${carol.userId}`
    );
    expect(rem.status).toBe(200);

    // Send message to Bob + Carol (Carol must be rejected)
    const aWs = await connectWs(wsUrl, alice);
    aWs.ws.send(
      JSON.stringify({
        type: 'send',
        clientMsgId: 'g1',
        envelopes: [
          { id: 'genv-bob', conversationId: group.groupId, recipientDeviceId: bob.deviceId, kind: 'chat', ciphertextB64: 'QQ==', ivB64: 'SQ==' },
          { id: 'genv-carol', conversationId: group.groupId, recipientDeviceId: carol.deviceId, kind: 'chat', ciphertextB64: 'QQ==', ivB64: 'SQ==' },
        ],
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    const sent = aWs.msgs[0] as { deliveredIds: string[]; rejectedDeviceIds: string[] };
    expect(sent.deliveredIds).toEqual(['genv-bob']);
    expect(sent.rejectedDeviceIds).toEqual([carol.deviceId]);

    // Add Dave: Dave receives no prior messages
    const add = await signedFetch(
      baseUrl,
      alice,
      'POST',
      `/api/groups/${group.groupId}/members`,
      JSON.stringify({ userId: dave.userId })
    );
    expect(add.status).toBe(200);
    const dWs = await connectWs(wsUrl, dave);
    await new Promise((r) => setTimeout(r, 60));
    expect(dWs.msgs).toHaveLength(0);

    aWs.ws.close();
    dWs.ws.close();
  });

  it('group_rejects_11th_member', async () => {
    const alice = await registerTestUser(baseUrl, 'Alice');
    const others: string[] = [];
    for (let i = 0; i < 10; i++) {
      const u = await registerTestUser(baseUrl, `U${i}`);
      others.push(u.userId);
    }
    const res = await signedFetch(
      baseUrl,
      alice,
      'POST',
      '/api/groups',
      JSON.stringify({ name: 'TooBig', memberIds: others })
    );
    expect(res.status).toBe(400);
  });
});
