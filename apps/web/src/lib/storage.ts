import { openDB, type DBSchema } from 'idb';
import type { DeskStorage, StoredSession } from '@turnwise/core';
import type { DeskIdentity } from './api.ts';

interface Schema extends DBSchema {
  sessions: { key: string; value: StoredSession };
  identity: { key: 'desk'; value: DeskIdentity };
}

const database = openDB<Schema>('turnwise', 1, {
  upgrade(db) {
    db.createObjectStore('sessions');
    db.createObjectStore('identity');
  },
});
const channel = new BroadcastChannel('turnwise-desk');

export class IndexedDbStorage implements DeskStorage {
  async update(session: string, change: (stored: StoredSession) => StoredSession): Promise<StoredSession> {
    // Read, change and write in one transaction. Another tab has to wait for it to finish.
    const tx = (await database).transaction('sessions', 'readwrite');
    const before = (await tx.store.get(session)) ?? { events: [], pending: [], cursor: 0 };
    const after = change(before);
    if (after !== before) await tx.store.put(after, session);
    await tx.done;
    if (after !== before) channel.postMessage(session);
    return after;
  }

  async sessionsWithPending(): Promise<string[]> {
    const db = await database;
    const result: string[] = [];
    for (const key of await db.getAllKeys('sessions')) if ((await db.get('sessions', key))!.pending.length > 0) result.push(key);
    return result;
  }
}

export function onOtherTabChange(listener: () => void): () => void {
  channel.addEventListener('message', listener);
  return () => channel.removeEventListener('message', listener);
}

export const loadIdentity = async (): Promise<DeskIdentity | undefined> => (await database).get('identity', 'desk');
export const saveIdentity = async (identity: DeskIdentity): Promise<void> => {
  await (await database).put('identity', identity, 'desk');
  // Asks the browser not to clear the queue when the phone runs low on space.
  void navigator.storage?.persist?.();
};
export const forgetDesk = async (): Promise<void> => {
  const db = await database;
  await Promise.all([db.clear('identity'), db.clear('sessions')]);
};
