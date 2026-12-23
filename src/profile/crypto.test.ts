import { describe, expect, it } from 'vitest';
import { decryptJson, deriveKey, encryptJson, fromBase64, randomBytes, toBase64 } from './crypto';

describe('crypto', () => {
  it('base64 roundtrips large buffers', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
  });

  it('encrypts and decrypts JSON', async () => {
    const salt = randomBytes(16);
    const key = await deriveKey('correct horse', salt);
    const value = { name: 'Ada', list: [1, 2, 3] };
    const payload = await encryptJson(key, value);
    expect(payload.data).not.toContain('Ada');
    const again = await deriveKey('correct horse', salt);
    expect(await decryptJson(again, payload)).toEqual(value);
  });

  it('uses a fresh IV per encryption', async () => {
    const key = await deriveKey('pw1234', randomBytes(16));
    const [a, b] = await Promise.all([encryptJson(key, 1), encryptJson(key, 1)]);
    expect(a.iv).not.toBe(b.iv);
  });

  it('rejects a wrong passphrase', async () => {
    const salt = randomBytes(16);
    const payload = await encryptJson(await deriveKey('right one', salt), { a: 1 });
    await expect(decryptJson(await deriveKey('wrong one', salt), payload)).rejects.toThrow(
      'Wrong passphrase',
    );
  });
});
