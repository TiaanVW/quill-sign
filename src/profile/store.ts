import type { Profile } from '../types';
import {
  decryptJson,
  deriveKey,
  encryptJson,
  fromBase64,
  randomBytes,
  toBase64,
  type EncryptedPayload,
} from './crypto';

export const MIN_PASSPHRASE = 6;

export interface ProfileSummary {
  id: string;
  name: string;
}

export interface Session {
  readonly profile: Profile;
  save(next: Profile): Promise<void>;
  lock(): void;
}

/** What IndexedDB holds. Only `id` and `name` are plaintext; the Profile is in `data`. */
interface StoredProfile extends ProfileSummary, EncryptedPayload {
  salt: string;
}

/** Backup file = the stored record plus a marker so random JSON is rejected clearly. */
const BACKUP_FORMAT = 'quill-profile-backup/1';

let dbPromise: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('quill', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('profiles', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

/** Runs one request in its own transaction; resolves once the transaction has committed. */
async function run<T>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const tx = (await openDb()).transaction('profiles', mode);
  const req = op(tx.objectStore('profiles'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
  });
}

async function seal(profile: Profile, key: CryptoKey, salt: string): Promise<StoredProfile> {
  return { id: profile.id, name: profile.name, salt, ...(await encryptJson(key, profile)) };
}

function openSession(profile: Profile, key: CryptoKey, salt: string): Session {
  let current = profile;
  let liveKey: CryptoKey | null = key;
  return {
    get profile() {
      return current;
    },
    async save(next) {
      if (!liveKey) throw new Error('Profile is locked');
      const record = await seal(next, liveKey, salt);
      await run('readwrite', (s) => s.put(record));
      current = next;
    },
    lock() {
      liveKey = null;
    },
  };
}

export async function listProfiles(): Promise<ProfileSummary[]> {
  const all = await run('readonly', (s) => s.getAll() as IDBRequest<StoredProfile[]>);
  return all.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function createProfile(name: string, passphrase: string): Promise<Session> {
  if (!name.trim()) throw new Error('Enter a name');
  if (passphrase.length < MIN_PASSPHRASE) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters`);
  }
  const profile: Profile = {
    id: crypto.randomUUID(),
    name: name.trim(),
    values: {},
    signatures: [],
    customPresets: [],
    dateFormat: 'YYYY-MM-DD',
  };
  const salt = randomBytes(16);
  const session = openSession(profile, await deriveKey(passphrase, salt), toBase64(salt));
  await session.save(profile);
  return session;
}

/** Decrypts a stored record (or backup) and opens a session. Throws Error('Wrong passphrase'). */
async function unlockRecord(record: StoredProfile, passphrase: string): Promise<Session> {
  const key = await deriveKey(passphrase, fromBase64(record.salt));
  const profile = await decryptJson<Profile>(key, record);
  return openSession(profile, key, record.salt);
}

export async function unlockProfile(id: string, passphrase: string): Promise<Session> {
  const record = await run('readonly', (s) => s.get(id) as IDBRequest<StoredProfile | undefined>);
  if (!record) throw new Error('Profile not found');
  return unlockRecord(record, passphrase);
}

export async function deleteProfile(id: string): Promise<void> {
  await run('readwrite', (s) => s.delete(id));
}

/** The latest saved record, still encrypted with the profile's passphrase. */
export async function exportBackup(session: Session): Promise<Blob> {
  const id = session.profile.id;
  const record = await run('readonly', (s) => s.get(id) as IDBRequest<StoredProfile | undefined>);
  if (!record) throw new Error('Save the profile before exporting');
  return new Blob([JSON.stringify({ format: BACKUP_FORMAT, ...record })], {
    type: 'application/json',
  });
}

/** Restores a backup (replacing a profile with the same id) and unlocks it. */
export async function importBackup(file: File, passphrase: string): Promise<Session> {
  let backup: Partial<StoredProfile> & { format?: string };
  try {
    backup = JSON.parse(await file.text());
  } catch {
    backup = {};
  }
  const { format, id, name, salt, iv, data } = backup;
  if (format !== BACKUP_FORMAT || !id || !name || !salt || !iv || !data) {
    throw new Error('This is not a quill-sign profile backup');
  }
  const record: StoredProfile = { id, name, salt, iv, data };
  const session = await unlockRecord(record, passphrase);
  await run('readwrite', (s) => s.put(record));
  return session;
}
