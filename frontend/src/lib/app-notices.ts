/**
 * The rules behind AppNotices' toasts, outside the component so they can be
 * tested: which ones go away on their own, the pausable timer that takes
 * them away, and how often the storage warning is raised.
 */

/** A non-error toast with nothing to act on goes after this long on screen. */
export const AUTO_DISMISS_MS = 8_000;

/**
 * Warnings that must not disappear on their own.
 *
 * `app-warning` carries no severity field, so this matches on the message.
 * The distinction is real, though: a warning about stored data is a thing
 * the user has to go and DO something about, and one that fades while their
 * phone is in a pocket has told nobody anything. The transient ones - a
 * screen share whose audio dropped and came back - are about a state that is
 * already visible elsewhere and are gone by the time anyone would act on
 * them, so they time out.
 *
 * When app-warning grows a severity, delete this and read that instead.
 */
const STICKY = [
  /storage is not protected/i,
  /damaged \d+ stored records/i,
  /backup file received/i,
  /clock|automatic date and time/i,
];

export function isStickyMessage(message: string): boolean {
  return STICKY.some((re) => re.test(message));
}

/**
 * Whether a toast times itself out. Errors stay (the error slot's own
 * timeout retires those, see AppNotices), and so does anything the user has
 * to act on; only the passing, informational ones go.
 */
export function autoDismisses(notice: {
  tone: "warning" | "error";
  sticky: boolean;
}): boolean {
  return notice.tone !== "error" && !notice.sticky;
}

/**
 * A one-shot timer that stops while anything holds it: the pointer over the
 * toast, focus inside it, the page in the background. Nobody loses a toast
 * they are reading, or one that ran out in a pocket.
 */
export class PausableTimer {
  #remaining: number;
  #startedAt = 0;
  #handle: ReturnType<typeof setTimeout> | null = null;
  #holds = new Set<string>();
  #done = false;
  readonly #onFire: () => void;

  constructor(ms: number, onFire: () => void) {
    this.#remaining = ms;
    this.#onFire = onFire;
    this.#run();
  }

  /** Stop the clock for `reason`; it runs again once every reason is gone. */
  hold(reason: string): void {
    if (this.#done) return;
    this.#holds.add(reason);
    if (!this.#handle) return;
    clearTimeout(this.#handle);
    this.#handle = null;
    this.#remaining = Math.max(0, this.#remaining - (Date.now() - this.#startedAt));
  }

  release(reason: string): void {
    if (this.#done || !this.#holds.delete(reason)) return;
    if (this.#holds.size === 0) this.#run();
  }

  cancel(): void {
    this.#done = true;
    if (this.#handle) clearTimeout(this.#handle);
    this.#handle = null;
  }

  #run(): void {
    if (this.#done || this.#holds.size > 0 || this.#handle) return;
    this.#startedAt = Date.now();
    this.#handle = setTimeout(() => {
      this.#done = true;
      this.#handle = null;
      this.#onFire();
    }, this.#remaining);
  }
}

/**
 * The warning raised when the browser will not promise to keep this
 * origin's data. Exported so the raiser and the toast agree on the text.
 */
export const STORAGE_WARNING =
  "Storage is not protected - the browser may clear this app's data (identity included) when space runs low. See Settings > Data.";

export function isStorageWarning(message: string): boolean {
  return /storage is not protected/i.test(message);
}

const STORAGE_WARNING_CLOSED_KEY = "awful:storage-warning-closed:v1";

/**
 * After the user closes the storage warning it is not raised again on this
 * device for a week. Raised at every unlock it was a toast on every fresh
 * session, which teaches people to close it unread; weekly it stays a
 * reminder. Settings > Data shows the state, and the fix, all the time.
 */
export const STORAGE_WARNING_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

type KeyValue = Pick<Storage, "getItem" | "setItem">;

function localStore(): KeyValue | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Whether to raise the storage warning now. */
export function storageWarningDue(
  now = Date.now(),
  store: KeyValue | null = localStore()
): boolean {
  try {
    const closedAt = Number(store?.getItem(STORAGE_WARNING_CLOSED_KEY));
    // No record, or a broken one, or a clock set back past it: raise it.
    if (!Number.isFinite(closedAt) || closedAt <= 0 || closedAt > now) return true;
    return now - closedAt >= STORAGE_WARNING_QUIET_MS;
  } catch {
    return true;
  }
}

/** The user closed it: remember that, so the next sessions stay quiet. */
export function rememberStorageWarningClosed(
  now = Date.now(),
  store: KeyValue | null = localStore()
): void {
  try {
    store?.setItem(STORAGE_WARNING_CLOSED_KEY, String(now));
  } catch {
    // Storage full or blocked: it is raised again next time, which is safe.
  }
}
