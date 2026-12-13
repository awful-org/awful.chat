// Dependency-free so storage can subscribe while identity.ts is initializing.
const observers = new Set<() => void>();
const sessionObservers = new Set<() => void>();

/** Also fires when an unlock replaces a live session without an intervening lock. */
export function onSessionEnd(observer: () => void): () => void {
  sessionObservers.add(observer);
  return () => { sessionObservers.delete(observer); };
}

export function notifySessionEnd(): void {
  for (const observer of [...sessionObservers]) {
    try { observer(); } catch { /* Revoke other owners independently. */ }
  }
}

export function onIdentityLock(observer: () => void): () => void {
  observers.add(observer);
  return () => { observers.delete(observer); };
}

export function notifyIdentityLock(): void {
  notifySessionEnd();
  for (const observer of [...observers]) {
    try { observer(); } catch { /* Other owners must still revoke their keys. */ }
  }
}
