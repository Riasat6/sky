export interface DeviceKeyBundle {
  ecdhPrivateJwk: JsonWebKey;
  ecdhPublicJwk: JsonWebKey;
  ecdsaPrivateJwk: JsonWebKey;
  ecdsaPublicJwk: JsonWebKey;
}

export interface EncryptedPayload {
  ciphertextB64: string;
  ivB64: string;
}

export interface EncryptedMediaResult {
  encrypted: Uint8Array;
  rawKeyB64: string;
  ivB64: string;
  sha256B64: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function b64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function sha256B64(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return bytesToB64(new Uint8Array(digest));
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function generateDeviceKeys(): Promise<DeviceKeyBundle> {
  const [ecdh, ecdsa] = await Promise.all([
    crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']),
  ]);
  const [ecdhPrivateJwk, ecdhPublicJwk, ecdsaPrivateJwk, ecdsaPublicJwk] = await Promise.all([
    crypto.subtle.exportKey('jwk', ecdh.privateKey),
    crypto.subtle.exportKey('jwk', ecdh.publicKey),
    crypto.subtle.exportKey('jwk', ecdsa.privateKey),
    crypto.subtle.exportKey('jwk', ecdsa.publicKey),
  ]);
  return { ecdhPrivateJwk, ecdhPublicJwk, ecdsaPrivateJwk, ecdsaPublicJwk };
}

export async function signAuthPayload(ecdsaPrivateJwk: JsonWebKey, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'jwk',
    ecdsaPrivateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    textEncoder.encode(payload)
  );
  return bytesToB64(new Uint8Array(sig));
}

export async function derivePairKey(
  myEcdhPrivateJwk: JsonWebKey,
  peerEcdhPublicJwk: JsonWebKey
): Promise<CryptoKey> {
  const [priv, pub] = await Promise.all([
    crypto.subtle.importKey(
      'jwk',
      myEcdhPrivateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    ),
    crypto.subtle.importKey(
      'jwk',
      peerEcdhPublicJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    ),
  ]);
  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: textEncoder.encode('sky-e2ee-v1'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBytes(key: CryptoKey, plain: Uint8Array): Promise<EncryptedPayload> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    toArrayBuffer(plain)
  );
  return {
    ciphertextB64: bytesToB64(new Uint8Array(ct)),
    ivB64: bytesToB64(iv),
  };
}

export async function decryptBytes(
  key: CryptoKey,
  ciphertextB64: string,
  ivB64: string
): Promise<Uint8Array> {
  const iv = b64ToBytes(ivB64);
  const ct = b64ToBytes(ciphertextB64);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ct)
  );
  return new Uint8Array(plain);
}

export async function encryptJson<T>(key: CryptoKey, data: T): Promise<EncryptedPayload> {
  return encryptBytes(key, textEncoder.encode(JSON.stringify(data)));
}

export async function decryptJson<T>(
  key: CryptoKey,
  ciphertextB64: string,
  ivB64: string
): Promise<T> {
  const bytes = await decryptBytes(key, ciphertextB64, ivB64);
  return JSON.parse(textDecoder.decode(bytes)) as T;
}

export async function encryptMediaBytes(bytes: Uint8Array): Promise<EncryptedMediaResult> {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, toArrayBuffer(bytes))
  );
  const hash = await sha256B64(ct);
  return {
    encrypted: ct,
    rawKeyB64: bytesToB64(rawKey),
    ivB64: bytesToB64(iv),
    sha256B64: hash,
  };
}

export async function decryptMediaBytes(
  encrypted: Uint8Array,
  rawKeyB64: string,
  ivB64: string,
  expectedSha256B64: string
): Promise<Uint8Array> {
  const actualHash = await sha256B64(encrypted);
  if (actualHash !== expectedSha256B64) {
    throw new Error('Media integrity check failed');
  }
  const rawKey = b64ToBytes(rawKeyB64);
  const iv = b64ToBytes(ivB64);
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(rawKey),
    'AES-GCM',
    false,
    ['decrypt']
  );
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(encrypted)
  );
  return new Uint8Array(plain);
}

export async function deriveKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations = 150_000,
  extractable = false
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt']
  );
}

function canonicalKeyStr(jwk: JsonWebKey): string {
  return `${jwk.crv ?? ''}:${jwk.x ?? ''}:${jwk.y ?? ''}`;
}

export async function computeSafetyNumber(
  pubKeysA: JsonWebKey[],
  pubKeysB: JsonWebKey[]
): Promise<string> {
  const norm = (keys: JsonWebKey[]) =>
    keys
      .map(canonicalKeyStr)
      .sort()
      .join('|');
  const sides = [norm(pubKeysA), norm(pubKeysB)].sort().join('||');
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', textEncoder.encode(`sky-safety:${sides}`))
  );
  const digits: string[] = [];
  for (let i = 0; i < 12; i += 4) {
    const num =
      (((digest[i] << 24) | (digest[i + 1] << 16) | (digest[i + 2] << 8) | digest[i + 3]) >>>
        0) %
      10000;
    digits.push(String(num).padStart(4, '0'));
  }
  return digits.join(' ');
}
