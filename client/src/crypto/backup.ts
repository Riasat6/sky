import {
  b64ToBytes,
  bytesToB64,
  decryptJson,
  deriveKeyFromPassphrase,
  encryptJson,
  type DeviceKeyBundle,
} from './e2ee';

export interface BackupPayload {
  v: 1;
  userId: string;
  deviceId: string;
  displayName: string;
  keys: DeviceKeyBundle;
  pinnedIds: string[];
  exportedAt: number;
  messages?: unknown[];
}

interface BackupEnvelope {
  v: 1;
  saltB64: string;
  iter: number;
  ivB64: string;
  ctB64: string;
}

const BACKUP_ITERATIONS = 150_000;

export async function exportEncryptedBackup(
  payload: BackupPayload,
  passphrase: string
): Promise<string> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error('Backup passphrase must be at least 4 characters');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKeyFromPassphrase(passphrase, salt, BACKUP_ITERATIONS);
  const { ciphertextB64, ivB64 } = await encryptJson(key, payload);
  const env: BackupEnvelope = {
    v: 1,
    saltB64: bytesToB64(salt),
    iter: BACKUP_ITERATIONS,
    ivB64,
    ctB64: ciphertextB64,
  };
  return `SKYBK1:${bytesToB64(new TextEncoder().encode(JSON.stringify(env)))}`;
}

export async function importEncryptedBackup(
  encoded: string,
  passphrase: string
): Promise<BackupPayload> {
  const trimmed = encoded.trim();
  if (!trimmed.startsWith('SKYBK1:')) {
    throw new Error('Invalid backup code format');
  }
  let env: BackupEnvelope;
  try {
    const json = new TextDecoder().decode(b64ToBytes(trimmed.slice(7)));
    env = JSON.parse(json) as BackupEnvelope;
  } catch {
    throw new Error('Corrupted backup code');
  }
  if (env.v !== 1 || !env.saltB64 || !env.ivB64 || !env.ctB64) {
    throw new Error('Unsupported backup format');
  }
  const salt = b64ToBytes(env.saltB64);
  const key = await deriveKeyFromPassphrase(passphrase, salt, env.iter || BACKUP_ITERATIONS);
  try {
    return await decryptJson<BackupPayload>(key, env.ctB64, env.ivB64);
  } catch {
    throw new Error('Wrong passphrase or corrupted backup');
  }
}
