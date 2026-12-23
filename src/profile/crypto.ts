/** Passphrase-based encryption: PBKDF2-SHA256 -> AES-GCM-256. The GCM auth tag detects a wrong passphrase. */

const ITERATIONS = 310_000;

/** Base64 strings so payloads are plain JSON (IndexedDB records and backup files alike). */
export interface EncryptedPayload {
  iv: string;
  data: string;
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  // Chunked: spreading a large array into fromCharCode overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** Derives a non-extractable AES-GCM key. Use a fresh 16-byte `randomBytes(16)` salt per profile. */
export async function deriveKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptJson(key: CryptoKey, value: unknown): Promise<EncryptedPayload> {
  const iv = randomBytes(12);
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

/** Throws Error('Wrong passphrase') when the key does not match (or the data was tampered with). */
export async function decryptJson<T>(key: CryptoKey, payload: EncryptedPayload): Promise<T> {
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(payload.iv) },
      key,
      fromBase64(payload.data),
    );
  } catch {
    throw new Error('Wrong passphrase');
  }
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}
