import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ServerConfig {
  port: number;
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  clientDistDir: string;
  vapidSubject: string;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  trustProxy: boolean;
  accessCodeSalt: Buffer;
  accessCodeHash: Buffer;
}

function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function loadEnvFile(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  return parseDotEnv(fs.readFileSync(envPath, 'utf8'));
}

export function hashAccessCode(code: string, salt: Buffer): Buffer {
  return crypto.scryptSync(code, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function loadConfig(env?: NodeJS.ProcessEnv): ServerConfig {
  const cwd = process.cwd();
  const rootEnv = env ? {} : loadEnvFile(path.resolve(cwd, '.env'));
  const parentEnv = env ? {} : loadEnvFile(path.resolve(cwd, '..', '.env'));
  const merged = env ?? { ...parentEnv, ...rootEnv, ...process.env };

  const accessCode = (merged.ACCESS_CODE ?? '').trim();
  if (!accessCode) {
    throw new Error('ACCESS_CODE environment variable is required to start Sky server');
  }

  const port = Number.parseInt(merged.PORT ?? '3000', 10);
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${merged.PORT}`);
  }

  const dataDir = path.resolve(merged.DATA_DIR ?? './data');
  const mediaDir = path.join(dataDir, 'media');
  const dbPath = path.join(dataDir, 'sky.sqlite');

  const candidateDists = [
    path.resolve(cwd, 'client/dist'),
    path.resolve(cwd, '../client/dist'),
    path.resolve(cwd, '../../client/dist'),
  ];
  const clientDistDir =
    candidateDists.find((d) => fs.existsSync(path.join(d, 'index.html'))) ??
    candidateDists[0];

  const accessCodeSalt = crypto.randomBytes(16);
  const accessCodeHash = hashAccessCode(accessCode, accessCodeSalt);

  return {
    port,
    dataDir,
    dbPath,
    mediaDir,
    clientDistDir,
    vapidSubject: merged.VAPID_SUBJECT ?? 'mailto:admin@example.com',
    vapidPublicKey: merged.VAPID_PUBLIC_KEY?.trim() || null,
    vapidPrivateKey: merged.VAPID_PRIVATE_KEY?.trim() || null,
    trustProxy: merged.TRUST_PROXY === '1' || merged.TRUST_PROXY === 'true',
    accessCodeSalt,
    accessCodeHash,
  };
}

export function verifyAccessCode(config: ServerConfig, candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256) {
    return false;
  }
  const derived = hashAccessCode(candidate.trim(), config.accessCodeSalt);
  if (derived.length !== config.accessCodeHash.length) return false;
  return crypto.timingSafeEqual(derived, config.accessCodeHash);
}
