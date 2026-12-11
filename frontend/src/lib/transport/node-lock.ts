/**
 * One libp2p node per browser profile.
 *
 * The peerId comes from a per-profile seed (device-key.ts), so two tabs of
 * the same profile are two nodes with one peerId. The relay and every peer
 * keep one stream per peerId, so the two starve each other of pongs and
 * reconnect every ~125 s, taking every voice and file link down with them
 * (the 2026-09-04 and 2026-09-06 diag packs). The Web Locks API is scoped
 * to origin + profile, exactly the scope of the seed, so one named lock is
 * the seat: the holder runs the node, every other tab waits and is told so.
 *
 * A tab that closes or crashes releases on its own and the next in line
 * comes up without anyone doing anything. A waiting tab can also ask for
 * the seat ("Use here"): the holder tears its node down and releases. If
 * the holder cannot answer (frozen by the browser) the waiter takes the
 * seat outright after a grace period; the holder's request promise then
 * rejects, which is how it learns it lost the seat.
 *
 * Best effort, like the DM queue lock: a browser without the Lock Manager
 * behaves exactly as before.
 */

const LOCK_NAME = "awful:node";
const CHANNEL_NAME = "awful:node";
/** How long a takeover waits for the holder to step down before stealing. */
const STEAL_AFTER_MS = 5_000;

export interface NodeLockEvents {
  /** true while another tab has the seat and this one is queued for it. */
  onWaiting: (waiting: boolean) => void;
  /**
   * This tab must give the seat up: tear the node down. Called when a
   * waiter asked for it, or when one stole it. The lock is released once
   * the returned promise settles.
   */
  onRelease: () => void | Promise<void>;
}

let held = false;
let acquiring: Promise<boolean> | null = null;
let resolveAcquired: ((got: boolean) => void) | null = null;
/** Resolves the lock callback's promise, which is what releases the lock. */
let releaseHold: (() => void) | null = null;
/**
 * Which grant the seat is held under, 0 for none. A request that learns it
 * was stolen from tears down only when its own grant is still the live one:
 * a grant this tab has since replaced or released has nothing left to lose.
 */
let holdId = 0;
let holdSeq = 0;
/**
 * Bumped by every acquire and every release. A request answered after a
 * release belongs to a wait this tab gave up, and must not take the seat.
 */
let attempt = 0;
/** Aborts our queued request, for when a steal or a release made it redundant. */
let queuedAbort: AbortController | null = null;
/** The pending takeover, at most one: two would steal from each other. */
let stealTimer: ReturnType<typeof setTimeout> | null = null;
let channel: BroadcastChannel | null = null;
let events: NodeLockEvents | null = null;

function supported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.locks;
}

function isAbort(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === "AbortError";
}

function cancelSteal(): void {
  if (stealTimer !== null) clearTimeout(stealTimer);
  stealTimer = null;
}

function settleAcquired(got: boolean): void {
  acquiring = null;
  resolveAcquired?.(got);
  resolveAcquired = null;
}

/** The lock callback: hold the seat until releaseNodeLock(). */
function grant(): Promise<void> {
  held = true;
  holdId = ++holdSeq;
  // The seat is ours: a takeover still pending would steal it from whoever
  // we later hand it to.
  cancelSteal();
  settleAcquired(true);
  events?.onWaiting(false);
  return new Promise<void>((r) => {
    releaseHold = r;
  });
}

/** The seat was stolen from the grant `id`: tear down, if that is still ours. */
function lost(id: number): void {
  if (!id || id !== holdId) return;
  holdId = 0;
  releaseHold = null;
  // Already stepping down for a waiter that asked: that teardown is the one.
  if (!held) return;
  held = false;
  void events?.onRelease();
}

/** Whether this tab currently holds the seat. */
export function holdsNodeLock(): boolean {
  return held;
}

/**
 * Wait for the seat. Resolves true once this tab holds it - immediately when
 * it is free, and after the holder is gone when it is not - and false when
 * releaseNodeLock() gave the wait up first. Safe to call again: a holder
 * resolves at once, a waiter joins its own wait.
 */
export function acquireNodeLock(ev: NodeLockEvents): Promise<boolean> {
  events = ev;
  if (held) return Promise.resolve(true);
  if (acquiring) return acquiring;
  if (!supported()) {
    held = true;
    return Promise.resolve(true);
  }
  listen();

  const mine = ++attempt;
  acquiring = new Promise<boolean>((resolve) => {
    resolveAcquired = resolve;
  });
  let queued = false;
  let granted = 0;
  const take = (): Promise<void> | undefined => {
    // Answered after this wait was given up: hand the seat straight on.
    if (mine !== attempt) return undefined;
    const holding = grant();
    granted = holdId;
    return holding;
  };
  navigator.locks
    .request(LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (lock) return take();
      if (mine !== attempt) return undefined;
      // Someone else has it. Say so, then wait our turn behind them.
      queued = true;
      ev.onWaiting(true);
      return undefined;
    })
    .then(() => {
      if (!queued || mine !== attempt) return;
      queued = false;
      queuedAbort = new AbortController();
      return navigator.locks.request(
        LOCK_NAME,
        { signal: queuedAbort.signal },
        () => take()
      );
    })
    .catch((err: unknown) => {
      if (isAbort(err)) {
        // Stolen from under us: the seat is already gone, tear down. Never
        // granted means it was our own queued request, dropped after a steal
        // got us the seat or a release gave the wait up.
        lost(granted);
        return;
      }
      if (mine !== attempt) return;
      // Lock Manager refused (opaque origin, storage blocked): behave as if
      // there were none, which is what every tab did before.
      held = true;
      settleAcquired(true);
      ev.onWaiting(false);
    });
  return acquiring;
}

/**
 * Give the seat up, or the wait for it: a tab that was queued leaves the
 * queue, its pending takeover is called off, and its acquireNodeLock()
 * resolves false. Otherwise the seat would still arrive later, in a tab
 * that no longer wants it.
 */
export function releaseNodeLock(): void {
  attempt++;
  cancelSteal();
  queuedAbort?.abort();
  queuedAbort = null;
  held = false;
  holdId = 0;
  releaseHold?.();
  releaseHold = null;
  if (acquiring) {
    settleAcquired(false);
    events?.onWaiting(false);
  }
}

/**
 * Ask for the seat from a waiting tab. The holder steps down through
 * onRelease and the Lock Manager hands the seat to the next waiter.
 */
export function claimNodeLock(): void {
  if (held || !acquiring || !supported()) return;
  channel?.postMessage({ type: "release" });
  // One takeover at a time: a second one would steal the seat from the
  // first, in this same tab.
  if (stealTimer !== null) return;
  const mine = attempt;
  // A frozen holder never reads the channel. Its lock is real, though, so
  // after a grace period take it by force; the holder's own request rejects
  // with AbortError, and it tears down when it thaws.
  stealTimer = setTimeout(() => {
    stealTimer = null;
    if (held || mine !== attempt) return;
    let granted = 0;
    void navigator.locks
      .request(LOCK_NAME, { steal: true }, (lock) => {
        if (!lock || held || mine !== attempt) return undefined;
        // The request we queued is behind this one now and would hand the
        // seat straight back to us on the next release. Drop it.
        queuedAbort?.abort();
        queuedAbort = null;
        const holding = grant();
        granted = holdId;
        return holding;
      })
      .catch((err: unknown) => {
        if (isAbort(err)) lost(granted);
      });
  }, STEAL_AFTER_MS);
}

// ponytail: FIFO hands the seat to the oldest waiter, not necessarily the
// tab that clicked; with two waiters the click may light up the other one.
function listen(): void {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = (e: MessageEvent) => {
    if (e.data?.type !== "release" || !held || !events) return;
    // Not held from this instant: a connect() the teardown kicks off queues
    // behind the asker instead of short-circuiting on `held`.
    held = false;
    // This grant's release, and no later one's: the teardown may run long
    // enough for the seat to have come back under a new grant.
    const id = holdId;
    void Promise.resolve(events.onRelease()).finally(() => {
      if (id !== holdId) return;
      holdId = 0;
      releaseHold?.();
      releaseHold = null;
    });
  };
}

/** Test hook: forget every module-level piece of state. */
export function _resetNodeLockForTests(): void {
  releaseNodeLock();
  events = null;
  channel?.close();
  channel = null;
}
