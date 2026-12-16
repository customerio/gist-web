import { log } from './log';

const maxExpiryDays = 365;
const isPersistingSessionLocalStoreName = 'gist.web.isPersistingSession';

interface StoredItem {
  value: unknown;
  expiry: Date | string;
}

export function shouldPersistSession(persisted: boolean | string): void {
  sessionStorage.setItem(isPersistingSessionLocalStoreName, String(persisted));
}

export function setKeyToLocalStore(key: string, value: unknown, ttl: Date | null = null): void {
  let expiryDate = ttl;
  if (!expiryDate) {
    expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + maxExpiryDays);
  }
  const item: StoredItem = {
    value,
    expiry: expiryDate,
  };
  getStorage().setItem(key, JSON.stringify(item));
}

export function getKeyFromLocalStore(key: string): unknown | null {
  return checkKeyForExpiry(key);
}

// Gives a stored key a new expiry and keeps its value, and returns whether it
// was there. A key that has expired, or was never stored, stays absent.
export function extendKeyExpiryInLocalStore(key: string, ttl: Date): boolean {
  const value = getKeyFromLocalStore(key);
  if (value === null) return false;
  setKeyToLocalStore(key, value, ttl);
  return true;
}

export function clearKeyFromLocalStore(key: string): void {
  getStorage().removeItem(key);
}

export function clearExpiredFromLocalStore(): void {
  const storage = getStorage();
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key?.startsWith('gist.')) {
      checkKeyForExpiry(key);
    }
  }
}

export function clearSessionPersistenceFlag(): void {
  try {
    sessionStorage.removeItem(isPersistingSessionLocalStoreName);
  } catch {
    /* ignore */
  }
}

export function isSessionBeingPersisted(): boolean {
  const currentValue = sessionStorage.getItem(isPersistingSessionLocalStoreName);
  if (currentValue === null) {
    sessionStorage.setItem(isPersistingSessionLocalStoreName, 'true');
    return true;
  }
  return currentValue === 'true';
}

function getStorage(): Storage {
  return isSessionBeingPersisted() ? localStorage : sessionStorage;
}

function checkKeyForExpiry(key: string | null): unknown | null {
  if (!key) return null;

  try {
    const itemStr = getStorage().getItem(key);
    if (!itemStr) return null;

    const item = JSON.parse(itemStr) as StoredItem;
    if (!item.expiry) return item.value;

    if (key.startsWith('gist.')) {
      const now = new Date();
      const expiryTime = new Date(item.expiry);

      const isBroadcastOrUserKey =
        (key.startsWith('gist.web.message.broadcasts') &&
          !key.endsWith('shouldShow') &&
          !key.endsWith('numberOfTimesShown')) ||
        (key.startsWith('gist.web.message.user') &&
          !key.endsWith('seen') &&
          !key.endsWith('state') &&
          !key.endsWith('snoozed'));
      const sixtyMinutesFromNow = new Date(now.getTime() + 61 * 60 * 1000);
      if (isBroadcastOrUserKey && expiryTime.getTime() > sixtyMinutesFromNow.getTime()) {
        clearKeyFromLocalStore(key);
        return null;
      }

      if (now.getTime() > expiryTime.getTime()) {
        clearKeyFromLocalStore(key);
        return null;
      }
    }

    return item.value;
  } catch (e) {
    log(`Error checking key ${key} for expiry: ${e}`);
  }

  return null;
}
