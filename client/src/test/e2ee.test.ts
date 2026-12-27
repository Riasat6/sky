import { describe, it, expect } from 'vitest';
import {
  computeSafetyNumber,
  decryptJson,
  decryptMediaBytes,
  derivePairKey,
  encryptJson,
  encryptMediaBytes,
  generateDeviceKeys,
} from '../crypto/e2ee';
import { exportEncryptedBackup, importEncryptedBackup } from '../crypto/backup';

describe('Web Crypto E2EE & Backup', () => {
  it('round_trip_pairwise_encryption_and_fresh_iv', async () => {
    const alice = await generateDeviceKeys();
    const bob = await generateDeviceKeys();
    const keyAB = await derivePairKey(alice.ecdhPrivateJwk, bob.ecdhPublicJwk);
    const keyBA = await derivePairKey(bob.ecdhPrivateJwk, alice.ecdhPublicJwk);

    const enc1 = await encryptJson(keyAB, { text: 'hello sky' });
    const enc2 = await encryptJson(keyAB, { text: 'hello sky' });
    expect(enc1.ivB64).not.toBe(enc2.ivB64);
    expect(enc1.ciphertextB64).not.toBe(enc2.ciphertextB64);

    expect(await decryptJson(keyBA, enc1.ciphertextB64, enc1.ivB64)).toEqual({
      text: 'hello sky',
    });
    expect(await decryptJson(keyBA, enc2.ciphertextB64, enc2.ivB64)).toEqual({
      text: 'hello sky',
    });
  });

  it('media_encrypt_decrypt_rejects_tampered_ciphertext', async () => {
    const raw = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const enc = await encryptMediaBytes(raw);
    const dec = await decryptMediaBytes(enc.encrypted, enc.rawKeyB64, enc.ivB64, enc.sha256B64);
    expect(Array.from(dec)).toEqual(Array.from(raw));

    const tampered = enc.encrypted.slice();
    tampered[0] ^= 0xff;
    await expect(
      decryptMediaBytes(tampered, enc.rawKeyB64, enc.ivB64, enc.sha256B64)
    ).rejects.toThrow();
  });

  it('safety_number_is_symmetric_and_changes_on_key_swap', async () => {
    const a = await generateDeviceKeys();
    const b = await generateDeviceKeys();
    const c = await generateDeviceKeys();

    const s1 = await computeSafetyNumber([a.ecdhPublicJwk], [b.ecdhPublicJwk]);
    const s2 = await computeSafetyNumber([b.ecdhPublicJwk], [a.ecdhPublicJwk]);
    const s3 = await computeSafetyNumber([a.ecdhPublicJwk], [c.ecdhPublicJwk]);

    expect(s1).toMatch(/^\d{4} \d{4} \d{4}$/);
    expect(s1).toBe(s2);
    expect(s1).not.toBe(s3);
  });

  it('backup_export_import_round_trip_and_wrong_passphrase_fails', async () => {
    const keys = await generateDeviceKeys();
    const payload = {
      v: 1 as const,
      userId: 'u_alice',
      deviceId: 'd_1',
      displayName: 'Alice',
      keys,
      pinnedIds: ['dm:u_alice:u_bob'],
      exportedAt: Date.now(),
      messages: [{ id: 'm1', text: 'hi' }],
    };
    const encoded = await exportEncryptedBackup(payload, 'my-safe-pass');
    expect(encoded.startsWith('SKYBK1:')).toBe(true);
    expect(encoded).not.toContain('u_alice');

    const restored = await importEncryptedBackup(encoded, 'my-safe-pass');
    expect(restored.userId).toBe('u_alice');
    expect(restored.messages).toEqual([{ id: 'm1', text: 'hi' }]);

    await expect(importEncryptedBackup(encoded, 'wrong-pass')).rejects.toThrow();
  });
});
