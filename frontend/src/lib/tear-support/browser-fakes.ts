/**
 * Stand-ins for the browser pieces several pages of one profile share, for
 * the tear models (*.tear.ts): the Lock Manager and BroadcastChannel. One
 * FakeBrowser is one profile; each page gets its own facade over it, so a
 * model can run several "tabs" of the real code in one process.
 *
 * The Lock Manager follows the Web Locks spec where the app leans on it:
 * FIFO queue per name, ifAvailable, steal (the holder's request rejects with
 * AbortError, the queue stays), signal (a queued request can be aborted),
 * and a page that closes drops everything it held or queued.
 */

export interface FakeLock {
  name: string;
  mode: "exclusive";
}

interface LockOptions {
  ifAvailable?: boolean;
  steal?: boolean;
  signal?: AbortSignal;
}

type LockCallback = (lock: FakeLock | null) => unknown;

interface Request {
  client: string;
  name: string;
  cb: LockCallback;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface Held {
  client: string;
  reject: (error: unknown) => void;
  released: boolean;
}

function abortError(): DOMException {
  return new DOMException("The lock request was aborted", "AbortError");
}

export class FakeBrowser {
  #held = new Map<string, Held>();
  #queues = new Map<string, Request[]>();
  #closed = new Set<string>();
  #channels: { client: string; name: string; channel: FakeChannel }[] = [];

  /** Which page holds `name`, or null. */
  holder(name: string): string | null {
    return this.#held.get(name)?.client ?? null;
  }

  /** The pages queued for `name`, first in line first. */
  queued(name: string): string[] {
    return (this.#queues.get(name) ?? []).map((r) => r.client);
  }

  /** Every lock name held right now. */
  heldNames(): string[] {
    return [...this.#held.keys()];
  }

  /** The `navigator.locks` of one page. */
  locks(client: string) {
    return {
      request: (name: string, a: LockOptions | LockCallback, b?: LockCallback) => {
        const options = typeof a === "function" ? {} : a;
        const cb = (typeof a === "function" ? a : b) as LockCallback;
        return this.#request(client, name, options, cb);
      },
      query: async () => ({
        held: [...this.#held].map(([name, h]) => ({
          name,
          mode: "exclusive",
          clientId: h.client,
        })),
        pending: [...this.#queues].flatMap(([name, q]) =>
          q.map((r) => ({ name, mode: "exclusive", clientId: r.client }))
        ),
      }),
    };
  }

  /** The `BroadcastChannel` constructor of one page. */
  channelClass(client: string): new (name: string) => FakeChannel {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const browser = this;
    return class extends FakeChannel {
      constructor(name: string) {
        super((data) => browser.#broadcast(client, name, data));
        browser.#channels.push({ client, name, channel: this });
      }
    };
  }

  /** The page closed or crashed: its locks go, its queued requests too. */
  close(client: string): void {
    this.#closed.add(client);
    this.#channels = this.#channels.filter((c) => c.client !== client);
    // In place: a queued request's abort handler holds on to its queue.
    for (const queue of this.#queues.values()) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].client === client) queue.splice(i, 1);
      }
    }
    for (const [name, held] of [...this.#held]) {
      if (held.client !== client) continue;
      held.released = true;
      this.#held.delete(name);
      this.#pump(name);
    }
  }

  #broadcast(from: string, name: string, data: unknown): void {
    queueMicrotask(() => {
      for (const c of [...this.#channels]) {
        if (c.client === from || c.name !== name || c.channel.closed) continue;
        c.channel.onmessage?.({ data } as MessageEvent);
      }
    });
  }

  #request(
    client: string,
    name: string,
    options: LockOptions,
    cb: LockCallback
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) return reject(abortError());
      const request: Request = { client, name, cb, resolve, reject, signal: options.signal };
      // The request reaches the Lock Manager asynchronously, in the order
      // the pages made them.
      queueMicrotask(() => {
        if (this.#closed.has(client)) return;
        if (options.signal?.aborted) return reject(abortError());
        if (options.steal) {
          const current = this.#held.get(name);
          if (current) {
            current.released = true;
            this.#held.delete(name);
            current.reject(abortError());
          }
          this.#grant(request);
          return;
        }
        const queue = this.#queues.get(name) ?? [];
        this.#queues.set(name, queue);
        if (options.ifAvailable) {
          if (this.#held.has(name) || queue.length > 0) {
            try {
              Promise.resolve(cb(null)).then(resolve, reject);
            } catch (error) {
              reject(error);
            }
          } else {
            this.#grant(request);
          }
          return;
        }
        if (request.signal) {
          request.onAbort = () => {
            const at = queue.indexOf(request);
            if (at === -1) return;
            queue.splice(at, 1);
            reject(abortError());
          };
          request.signal.addEventListener("abort", request.onAbort);
        }
        queue.push(request);
        this.#pump(name);
      });
    });
  }

  #grant(request: Request): void {
    const { name } = request;
    const held: Held = { client: request.client, reject: request.reject, released: false };
    this.#held.set(name, held);
    const done = (settle: () => void) => {
      if (held.released) return;
      held.released = true;
      if (this.#held.get(name) === held) this.#held.delete(name);
      settle();
      this.#pump(name);
    };
    let result: unknown;
    try {
      result = request.cb({ name, mode: "exclusive" });
    } catch (error) {
      done(() => request.reject(error));
      return;
    }
    Promise.resolve(result).then(
      (value) => done(() => request.resolve(value)),
      (error) => done(() => request.reject(error))
    );
  }

  #pump(name: string): void {
    if (this.#held.has(name)) return;
    const next = this.#queues.get(name)?.shift();
    if (!next) return;
    if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
    this.#grant(next);
  }
}

export class FakeChannel {
  onmessage: ((e: MessageEvent) => void) | null = null;
  closed = false;
  #post: (data: unknown) => void;

  constructor(post: (data: unknown) => void) {
    this.#post = post;
  }

  postMessage(data: unknown): void {
    if (!this.closed) this.#post(data);
  }

  close(): void {
    this.closed = true;
  }
}

/** Timers a page set, fired by the model instead of the wall clock. */
export class FakeTimers {
  #pending: { id: number; cb: () => void; ms: number }[] = [];

  #ids = 0;

  setTimeout = (cb: () => void, ms = 0): number => {
    const id = ++this.#ids;
    this.#pending.push({ id, cb, ms });
    return id;
  };

  clearTimeout = (id: number | null | undefined): void => {
    this.#pending = this.#pending.filter((t) => t.id !== id);
  };

  get size(): number {
    return this.#pending.length;
  }

  /** Fire every timer set so far, oldest first. */
  fireAll(): void {
    const due = this.#pending;
    this.#pending = [];
    for (const t of due) t.cb();
  }
}

/** Let every promise chain started so far run to where it waits. */
export async function drain(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
}
