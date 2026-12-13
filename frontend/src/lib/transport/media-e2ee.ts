/**
 * Main-thread side of end-to-end encrypted SFU media
 * (docs/design/video-e2ee.md): picks the browser's encoded-transform API,
 * owns the one worker that seals and opens frames, hands it keys, and
 * attaches senders and receivers to it.
 *
 * Two API shapes sit behind one adapter: the standard RTCRtpScriptTransform,
 * whose frames reach the worker as an `rtctransform` event, and Chrome's
 * older createEncodedStreams, whose streams are posted to the worker.
 */
import type { MediaE2eeApi, MediaKind } from "./media-e2ee-types";
import type {
  EncodedFrame,
  MainToWorker,
  MediaTransformOptions,
  SendCounters,
  WorkerToMain,
} from "./media-e2ee-worker-core";

interface EncodedStreams {
  readable: ReadableStream<EncodedFrame>;
  writable: WritableStream<EncodedFrame>;
}

/** Chrome's older API, which lib.dom does not describe. */
interface WithEncodedStreams {
  createEncodedStreams(): EncodedStreams;
}

/** Which encoded-transform API this browser has; the standard one wins when
 * both exist. */
export function mediaE2eeApi(): MediaE2eeApi | null {
  const g = globalThis as {
    RTCRtpScriptTransform?: unknown;
    RTCRtpSender?: { prototype: object };
    RTCRtpReceiver?: { prototype: object };
  };
  if (typeof g.RTCRtpScriptTransform === "function") return "script-transform";
  const sender = g.RTCRtpSender?.prototype as Partial<WithEncodedStreams> | undefined;
  const receiver = g.RTCRtpReceiver?.prototype as Partial<WithEncodedStreams> | undefined;
  if (typeof sender?.createEncodedStreams === "function" &&
      typeof receiver?.createEncodedStreams === "function") {
    return "encoded-streams";
  }
  return null;
}

export interface MediaE2eeEvents {
  onWorkerLost(): void;
  onReceiveState(peerId: string, kind: MediaKind, failing: boolean): void;
}

type Ack = Extract<WorkerToMain, { op: "ack" }>;

interface Pending {
  resolve(ack: Ack): void;
  reject(err: Error): void;
}

function streamKey(peerId: string, kind: MediaKind): string {
  return JSON.stringify([peerId, kind]);
}

export class MediaE2ee {
  readonly api: MediaE2eeApi | null = mediaE2eeApi();
  private worker: Worker | null = null;
  /** Whether the current worker has posted "ready": its script loaded and
   * runs. */
  private workerReady = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /**
   * Whether onWorkerLost may fire. Cleared when it fires and set again only
   * once a worker has proved it runs (its "ready"), so a worker that can
   * never load reports once instead of in a loop with whoever republishes
   * on the event.
   */
  private reportLoss = true;
  private disposed = false;
  /**
   * The current epoch and the retired ones per (peerId, kind), mirrored
   * from the worker's rule. The worker's memory dies with it; this copy
   * keeps a retired epoch refused across a worker rebuild.
   */
  private readonly receiveEpochs = new Map<string, { current: string | null; retired: Set<string> }>();
  /** Kinds whose send key the CURRENT worker has acknowledged. A sender is
   * attached only to a worker that can seal for it. */
  private readonly sendKeysHeld = new Set<MediaKind>();
  /** The latest setSendKey per kind; an acknowledgement counts only if no
   * later change or reset overtook it. */
  private readonly sendKeyCalls = new Map<MediaKind, object>();
  /**
   * A worker died, or could not be built, without ever posting "ready": it
   * cannot run here. Receive keys, which the session sets again on every
   * roster sync, then stop bringing up another that dies the same way.
   * Cleared by reset() and by any worker that does post "ready".
   */
  private workerUnusable = false;

  constructor(private readonly events: MediaE2eeEvents) {}

  transportSettings(): Partial<RTCConfiguration> {
    // Chrome holds frames for the transform only when the transport was
    // created this way, so the first frame cannot slip out in plain.
    if (this.api === "encoded-streams") {
      return { encodedInsertableStreams: true } as Partial<RTCConfiguration>;
    }
    return {};
  }

  async setSendKey(kind: MediaKind, raw: Uint8Array | null): Promise<void> {
    const call = {};
    this.sendKeyCalls.set(kind, call);
    this.sendKeysHeld.delete(kind);
    if (!raw) {
      // No worker holds no key: there is nothing to remove.
      if (!this.worker) return;
      await this.request({ op: "send-key", id: 0, kind, raw: null });
      return;
    }
    const acked = this.sendKeyBytes(raw, (copy) => ({ op: "send-key", id: 0, kind, raw: copy }));
    const worker = this.worker;
    await acked;
    if (worker && worker === this.worker && this.sendKeyCalls.get(kind) === call) {
      this.sendKeysHeld.add(kind);
    }
  }

  /** The next counter of each send key the worker holds, for receivers'
   * floors; {} when there is no worker. */
  async sendCounters(): Promise<SendCounters> {
    if (!this.worker || this.disposed) return {};
    try {
      return (await this.request({ op: "send-counters", id: 0 })).counters ?? {};
    } catch {
      // The worker died with its sealers: there is no counter to tell.
      return {};
    }
  }

  /** `floor`: the lowest counter accepted, for an opener created by this
   * call. An opener kept for the same epoch and key keeps its window. */
  async setReceiveKey(
    peerId: string,
    kind: MediaKind,
    epoch: string,
    raw: Uint8Array | null,
    floor = 0,
  ): Promise<void> {
    if (raw && (!Number.isSafeInteger(floor) || floor < 0)) {
      raw.fill(0);
      throw new Error("Invalid counter floor");
    }
    if (raw && this.workerUnusable && !this.worker) {
      // The session sets receive keys again on every roster sync; building
      // a worker for each would retry one that cannot run here for the
      // whole call. The rejection reads as "not ready", and it tries again
      // later. setSendKey and attachReceiver may still bring up a worker;
      // once one posts "ready", this clears.
      raw.fill(0);
      throw new Error("Media worker unavailable");
    }
    const id = streamKey(peerId, kind);
    let epochs = this.receiveEpochs.get(id);
    if (!epochs) {
      epochs = { current: null, retired: new Set() };
      this.receiveEpochs.set(id, epochs);
    }
    if (!raw) {
      if (epochs.current) epochs.retired.add(epochs.current);
      epochs.retired.add(epoch);
      epochs.current = null;
      if (!this.worker) return;
      await this.request({ op: "receive-key", id: 0, peerId, kind, epoch, raw: null, floor: 0 });
      return;
    }
    if (epochs.retired.has(epoch)) {
      raw.fill(0);
      throw new Error("Media epoch retired");
    }
    if (epochs.current && epochs.current !== epoch) epochs.retired.add(epochs.current);
    epochs.current = epoch;
    await this.sendKeyBytes(raw, (copy) => ({ op: "receive-key", id: 0, peerId, kind, epoch, raw: copy, floor }));
  }

  /** Throws unless the current worker has acknowledged a send key for
   * `kind`: a sender on a worker without its sealer would look live and
   * send nothing, with nothing to recover it. */
  attachSender(sender: RTCRtpSender, kind: MediaKind): void {
    if (this.disposed) throw new Error("Media encryption disposed");
    if (!this.api) throw new Error("No encoded-transform API");
    if (!this.worker) throw new Error("Media worker unavailable");
    if (!this.sendKeysHeld.has(kind)) throw new Error("Media worker holds no send key for " + kind);
    this.attach(sender, this.worker, { role: "sender", kind });
  }

  /**
   * Attaches the decrypting transform at once, to a worker that may still
   * be loading: Chromium never applies a transform assigned after frames
   * have started to flow. Throws when there is no API or no worker: fail
   * closed, since without a transform plain frames would reach the decoder.
   * The worker writes a frame only when it opened.
   */
  attachReceiver(receiver: RTCRtpReceiver, peerId: string, kind: MediaKind): void {
    if (this.disposed) throw new Error("Media encryption disposed");
    if (!this.api) throw new Error("No encoded-transform API");
    const worker = this.ensureWorker();
    if (!worker) throw new Error("Media worker unavailable");
    this.attach(receiver, worker, { role: "receiver", kind, peerId });
  }

  reset(): void {
    this.workerUnusable = false;
    // The SFU transports are already closed. Release the transforms and
    // their heap with the keys; a new call creates a worker on first use.
    this.stopWorker("Media encryption reset");
  }

  dispose(): void {
    this.disposed = true;
    this.stopWorker("Media encryption disposed");
  }

  private stopWorker(reason: string): void {
    this.receiveEpochs.clear();
    this.sendKeyCalls.clear();
    this.sendKeysHeld.clear();
    const worker = this.worker;
    this.worker = null;
    this.workerReady = false;
    worker?.terminate();
    this.failPending(new Error(reason));
  }

  private attach(
    target: RTCRtpSender | RTCRtpReceiver,
    worker: Worker,
    options: MediaTransformOptions,
  ): void {
    if (this.api === "script-transform") {
      target.transform = new RTCRtpScriptTransform(worker, options);
      return;
    }
    const { readable, writable } = (target as unknown as WithEncodedStreams).createEncodedStreams();
    worker.postMessage(
      { op: "attach", options, readable, writable } satisfies MainToWorker,
      [readable as unknown as Transferable, writable as unknown as Transferable],
    );
  }

  /**
   * Posts a key to the worker and waits for it to hold it. The bytes travel
   * in a transferred copy, so the main thread keeps none: the caller's array
   * is zero-filled here whatever happens.
   */
  private sendKeyBytes(raw: Uint8Array, message: (copy: Uint8Array) => MainToWorker): Promise<Ack> {
    try {
      const worker = this.disposed ? null : this.ensureWorker();
      if (!worker) {
        return Promise.reject(new Error(this.disposed
          ? "Media encryption disposed"
          : "Media worker unavailable"));
      }
      const copy = new Uint8Array(raw);
      return this.request(message(copy), [copy.buffer]);
    } finally {
      raw.fill(0);
    }
  }

  private request(message: MainToWorker, transfer: Transferable[] = []): Promise<Ack> {
    const worker = this.worker;
    if (!worker || this.disposed) return Promise.reject(new Error("Media worker unavailable"));
    const id = this.nextId++;
    return new Promise<Ack>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...message, id }, transfer);
    });
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.disposed || !this.api) return null;
    let worker: Worker;
    try {
      worker = new Worker(new URL("./media-e2ee-worker.ts", import.meta.url), { type: "module" });
    } catch {
      this.workerUnusable = true;
      this.lose(null);
      return null;
    }
    worker.onmessage = ({ data }: MessageEvent<WorkerToMain>) => this.onMessage(worker, data);
    // Any error counts as death, even one a worker could run on after: the
    // worker is ended here so the state stays simple. Its transforms then
    // carry nothing, which is the fail-closed outcome the design wants. A
    // module that fails to load lands here too, never having posted "ready".
    worker.onerror = () => this.lose(worker);
    worker.onmessageerror = () => this.lose(worker);
    this.worker = worker;
    this.workerReady = false;
    return worker;
  }

  private onMessage(worker: Worker, data: WorkerToMain): void {
    if (worker !== this.worker) return;
    if (data.op === "ready") {
      this.workerReady = true;
      this.workerUnusable = false;
      this.reportLoss = true;
    } else if (data.op === "ack") {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      if (data.error) pending.reject(new Error(data.error));
      else pending.resolve(data);
    } else if (data.op === "receive-state") {
      this.events.onReceiveState(data.peerId, data.kind, data.failing);
    } else if (data.op === "send-exhausted") {
      // The worker lives on, but the stream has lost its key just as if it
      // had died: the session's answer, a republish under a new epoch, is
      // the same. The worker tells this once per key, so no loop forms.
      this.sendKeysHeld.delete(data.kind);
      this.events.onWorkerLost();
    }
  }

  /** `worker` null: construction failed. */
  private lose(worker: Worker | null): void {
    if (worker) {
      if (worker !== this.worker) return;
      if (!this.workerReady) this.workerUnusable = true;
      this.worker = null;
      this.workerReady = false;
      worker.terminate();
    }
    this.sendKeysHeld.clear();
    this.failPending(new Error("Media worker lost"));
    if (this.disposed || !this.reportLoss) return;
    this.reportLoss = false;
    // Not from inside a caller's setSendKey: whoever handles the loss may
    // call back into this class.
    queueMicrotask(() => this.events.onWorkerLost());
  }

  private failPending(err: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(err);
  }
}
