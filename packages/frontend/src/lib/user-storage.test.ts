import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  USER_SCOPED_KEYS,
  activeStorageUserId,
  clearSensitiveUserState,
  getUserItem,
  purgeLegacySharedState,
  resetActiveStorageUser,
  setActiveStorageUser,
  setUserItem,
  userScopedKey,
  userScopedStorage,
} from './user-storage';

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('user-storage namespace', () => {
  it('writes under the active user namespace and never the shared key', () => {
    const storage = fakeStorage();
    setActiveStorageUser(7);
    try {
      setUserItem('trindade.salida.outbox.v1', '{"movementId":1}', storage);
      assert.equal(storage.map.get('trindade.salida.outbox.v1'), undefined);
      assert.equal(
        storage.map.get(userScopedKey('trindade.salida.outbox.v1', 7)),
        '{"movementId":1}',
      );
      assert.equal(getUserItem('trindade.salida.outbox.v1', storage), '{"movementId":1}');
    } finally {
      resetActiveStorageUser();
    }
  });

  it('another user inherits nothing and cannot see the first user state', () => {
    const storage = fakeStorage();
    setActiveStorageUser(7);
    setUserItem('trindade.salida.whatsapp-phone.v1', '119999', storage);
    setActiveStorageUser(8);
    try {
      assert.equal(getUserItem('trindade.salida.whatsapp-phone.v1', storage), null);
      setUserItem('trindade.salida.whatsapp-phone.v1', '118888', storage);
      setActiveStorageUser(7);
      assert.equal(getUserItem('trindade.salida.whatsapp-phone.v1', storage), '119999');
    } finally {
      resetActiveStorageUser();
    }
  });

  it('without an active user reads null and drops writes', () => {
    const storage = fakeStorage();
    setActiveStorageUser(null);
    try {
      setUserItem('trindade.aero.queue.v1', 'x', storage);
      assert.equal(storage.map.size, 0);
      assert.equal(getUserItem('trindade.aero.queue.v1', storage), null);
      assert.equal(userScopedStorage(storage)?.getItem('trindade.aero.queue.v1'), null);
    } finally {
      resetActiveStorageUser();
    }
  });

  it('resolves the owner from the auth_user pointer on a fresh page (bridge return)', () => {
    const storage = fakeStorage({
      auth_user: JSON.stringify({ id: 42, username: 'ana', role: 'Trabalhador' }),
    });
    resetActiveStorageUser();
    assert.equal(activeStorageUserId(storage), 42);
    assert.equal(activeStorageUserId(fakeStorage({ auth_user: '{"id":"42"}' })), null);
    assert.equal(activeStorageUserId(fakeStorage()), null);
  });

  it('purges legacy shared keys instead of migrating them to whoever signs in', () => {
    const initial: Record<string, string> = { i18nextLng: 'es' };
    for (const key of USER_SCOPED_KEYS) initial[key] = 'legacy';
    const storage = fakeStorage(initial);
    purgeLegacySharedState(storage);
    for (const key of USER_SCOPED_KEYS) assert.equal(storage.map.has(key), false, key);
    assert.equal(storage.map.get('i18nextLng'), 'es');
  });

  it('logout clears sensitive state but keeps owed ERP work under its owner namespace', () => {
    const storage = fakeStorage();
    setActiveStorageUser(7);
    try {
      for (const key of USER_SCOPED_KEYS) setUserItem(key, 'v', storage);
      clearSensitiveUserState(7, storage);
      const kept = [...storage.map.keys()].sort();
      assert.deepEqual(kept, [
        userScopedKey('trindade.aero.pending-attempt.v1', 7),
        userScopedKey('trindade.aero.queue.v1', 7),
        userScopedKey('trindade.aero.saida-pending-attempt.v1', 7),
        userScopedKey('trindade.salida.outbox.v1', 7),
      ]);
      // And the next account still sees none of it.
      setActiveStorageUser(8);
      assert.equal(getUserItem('trindade.salida.outbox.v1', storage), null);
    } finally {
      resetActiveStorageUser();
    }
  });
});
