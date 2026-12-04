/**
 * The logic of the media encryption worker (docs/design/video-e2ee.md), kept
 * apart from the worker's global scope so it can be tested without a Worker
 * or WebRTC. media-e2ee-worker.ts wires it to `self`; media-e2ee.ts is the
 * main-thread side that sends it keys and transforms.
 *
 * Worker-safe: nothing here may reach the DOM, Svelte or app state.
 */
import * as mediaCrypto from "../room-security/media-crypto";
import type { MediaKind } from "./media-e2ee-types";

/**
 * Consecutive frames of one peer and kind that may be dropped before the
 * tile is told decryption is failing. A count, not a timer: about a second
 * of video, and a frame rate that drops shows it later rather than wrongly.
 */
export const FAILING_AFTER_DROPS = 30;

/**
 * Two bytes put in front of every sealed screen-share audio frame, so that a
 * client older than this feature, which hands the frame straight to its Opus
 * decoder, gets a packet the decoder must reject and conceals silence. With
 * a real Opus TOC byte left in clear, it decoded the ciphertext as
 * near full-scale noise.
 *
 * 0xFB is a TOC byte (RFC 6716 section 3.1: config 31, mono) whose frame
 * count code c, its two low bits, is 3. A code 3 TOC is followed by the
 * frame count byte, whose low six bits are M; 0x00 is M = 0 with no VBR and
 * no padding. Section 3.2.5 says "M MUST NOT be zero", restated as [R5]
 * ("Code 3 packets contain at least one frame"), and section 3.4 says a
 * receiver "MUST NOT process packets that violate any of the rules above as
 * normal Opus packets".
 *
 * These bytes are not authenticated and need not be: the receiver strips
 * any two bytes there, so changing them changes nothing.
 */
export const SCREEN_AUDIO_PREFIX: readonly number[] = [0xfb, 0x00];

/** What a transform is for; the `options` of an RTCRtpScriptTransform. */
export type MediaTransformOptions =
  | { role: "sender"; kind: MediaKind }
  | { role: "receiver"; kind: MediaKind; peerId: string };

export type MainToWorker =
  | { op: "send-key"; id: number; kind: MediaKind; raw: Uint8Array | null }
  | {
      op: "receive-key";
      id: number;
      peerId: string;
      kind: MediaKind;
      epoch: string;
      raw: Uint8Array | null;
      /** Lowest counter the opener accepts; used only for a new opener. */
      floor: number;
    }
  | { op: "reset"; id: number }
  | { op: "send-counters"; id: number }
  | {
      op: "attach";
      options: MediaTransformOptions;
      readable: ReadableStream<EncodedFrame>;
      writable: WritableStream<EncodedFrame>;
    };

export type WorkerToMain =
  | { op: "ready" }
  | { op: "ack"; id: number; error?: string; counters?: SendCounters }
  | { op: "receive-state"; peerId: string; kind: MediaKind; failing: boolean }
  /** The send key of `kind` has used up its counter; frames are dropped. */
  | { op: "send-exhausted"; kind: MediaKind };

/** The next counter of each live sealer, by kind. */
export type SendCounters = Partial<Record<MediaKind, number>>;

/** The part of RTCEncodedVideoFrame / RTCEncodedAudioFrame used here. Audio
 * frames have no `type`. */
export interface EncodedFrame {
  data: ArrayBuffer;
  type?: string;
}

export interface FrameController {
  enqueue(frame: EncodedFrame): void;
}

/** The media-crypto functions the worker uses; injectable for tests. */
export interface MediaCryptoDeps {
  importMediaKey(raw: Uint8Array): Promise<CryptoKey>;
  clearHeaderLength(kind: MediaKind, frameType: string | undefined): number;
  hasMediaMagic(frame: Uint8Array): boolean;
  FrameSealer: new (key: CryptoKey) => {
    readonly exhausted: boolean;
    /** The next counter it will use. */
    readonly counter: number;
    seal(frame: Uint8Array, clear: number): Promise<Uint8Array>;
  };
  /** `floor`: counters below it are refused. */
  FrameOpener: new (key: CryptoKey, floor?: number) => {
    open(frame: Uint8Array, clear: number): Promise<Uint8Array | null>;
  };
}

type Sealer = InstanceType<MediaCryptoDeps["FrameSealer"]>;
type Opener = InstanceType<MediaCryptoDeps["FrameOpener"]>;

interface ReceiveEntry {
  epoch: string;
  /** SHA-256 of the key bytes, to tell the same key set again (keep the
   * replay state) from a different key under the same epoch. */
  fingerprint: string;
  opener: Opener;
}

interface Health {
  drops: number;
  failing: boolean;
}

function streamKey(peerId: string, kind: MediaKind): string {
  return JSON.stringify([peerId, kind]);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength &&
      bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.slice().buffer as ArrayBuffer;
}

async function fingerprintOf(raw: Uint8Array): Promise<string> {
  const copy = new Uint8Array(raw);
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  } finally {
    copy.fill(0);
  }
}

export class MediaE2eeWorkerCore {
  /** One sealer per send key: every transform of the kind, every simulcast
   * layer and a republish's overlap included, draws from its one counter. */
  private readonly sealers = new Map<MediaKind, Sealer>();
  /** The current epoch and opener per (peerId, kind). Kept for the whole
   * call, across transforms, so the SFU cannot reset the replay window by
   * closing and re-announcing a producer. */
  private readonly receivers = new Map<string, ReceiveEntry>();
  /** Epochs replaced or removed per (peerId, kind), and keys replaced under
   * a still-current epoch ("epoch:fingerprint"). Never accepted again until
   * reset(): a fresh opener for them would accept recorded frames. */
  private readonly retired = new Map<string, Set<string>>();
  private readonly health = new Map<string, Health>();
  private readonly exhaustedReported = new WeakSet<Sealer>();
  /** Key changes and resets run one at a time and in order: imports are
   * async, and a reset must not be overtaken by a key set before it. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly post: (message: WorkerToMain) => void,
    private readonly crypto: MediaCryptoDeps = mediaCrypto,
  ) {}

  handleMessage(message: MainToWorker): void {
    if (message.op === "attach") {
      this.attach(message.options, message.readable, message.writable);
      return;
    }
    this.queue = this.queue.then(async () => {
      try {
        if (message.op === "send-counters") {
          this.post({ op: "ack", id: message.id, counters: this.sendCounters() });
          return;
        }
        if (message.op === "send-key") await this.setSendKey(message.kind, message.raw);
        else if (message.op === "receive-key") {
          await this.setReceiveKey(message.peerId, message.kind, message.epoch, message.raw, message.floor);
        } else this.reset();
        this.post({ op: "ack", id: message.id });
      } catch (err) {
        this.post({ op: "ack", id: message.id, error: err instanceof Error ? err.message : String(err) });
      } finally {
        if ("raw" in message && message.raw) message.raw.fill(0);
      }
    });
  }

  /** Pipes one sender's or receiver's frames through the transform. The
   * pipe ends when the browser closes the streams (the track or transceiver
   * stopped); that is not an error. */
  attach(
    options: MediaTransformOptions,
    readable: ReadableStream<EncodedFrame>,
    writable: WritableStream<EncodedFrame>,
  ): Promise<void> {
    const transform = options.role === "sender"
      ? this.senderTransform(options.kind)
      : this.receiverTransform(options.peerId, options.kind);
    return readable
      .pipeThrough(new TransformStream<EncodedFrame, EncodedFrame>(transform))
      .pipeTo(writable)
      .catch(() => {});
  }

  senderTransform(kind: MediaKind): Transformer<EncodedFrame, EncodedFrame> & {
    transform(frame: EncodedFrame, controller: FrameController): Promise<void>;
  } {
    return {
      transform: async (frame, controller) => {
        // Fail closed: with no key, or one whose counter is spent, the frame
        // is dropped. Plaintext is never written in its place.
        const sealer = this.sealers.get(kind);
        if (!sealer) return;
        if (sealer.exhausted) {
          this.reportExhausted(kind, sealer);
          return;
        }
        let sealed: Uint8Array;
        try {
          sealed = await sealer.seal(new Uint8Array(frame.data), this.clearLength(kind, frame));
        } catch {
          if (sealer.exhausted) this.reportExhausted(kind, sealer);
          return;
        }
        if (kind === "screen-audio") {
          const prefixed = new Uint8Array(SCREEN_AUDIO_PREFIX.length + sealed.length);
          prefixed.set(SCREEN_AUDIO_PREFIX, 0);
          prefixed.set(sealed, SCREEN_AUDIO_PREFIX.length);
          sealed = prefixed;
        }
        frame.data = toArrayBuffer(sealed);
        controller.enqueue(frame);
      },
    };
  }

  /** Writes a frame only when it opened. Anything else, a frame without
   * the magic included, is dropped and counts toward `failing`. */
  receiverTransform(peerId: string, kind: MediaKind):
    Transformer<EncodedFrame, EncodedFrame> & {
      transform(frame: EncodedFrame, controller: FrameController): Promise<void>;
    } {
    const id = streamKey(peerId, kind);
    return {
      transform: async (frame, controller) => {
        const bytes = new Uint8Array(frame.data);
        const entry = this.receivers.get(id);
        let plain: Uint8Array | null = null;
        // Screen audio has the prefix in front of the sealed frame; whatever
        // stands there is dropped unread.
        const sealed = kind === "screen-audio" ? bytes.subarray(SCREEN_AUDIO_PREFIX.length) : bytes;
        if (entry && this.crypto.hasMediaMagic(bytes)) {
          try {
            plain = await entry.opener.open(sealed, this.clearLength(kind, frame));
          } catch {
            plain = null;
          }
        }
        if (!plain) {
          this.noteFrame(peerId, kind, false);
          return;
        }
        frame.data = toArrayBuffer(plain);
        controller.enqueue(frame);
        this.noteFrame(peerId, kind, true);
      },
    };
  }

  /** Screen-share audio is sealed whole: its clear TOC byte is what made old
   * clients play noise, and the prefix stands in front of it instead. */
  private clearLength(kind: MediaKind, frame: EncodedFrame): number {
    return kind === "screen-audio" ? 0 : this.crypto.clearHeaderLength(kind, frame.type);
  }

  private sendCounters(): SendCounters {
    const counters: SendCounters = {};
    for (const [kind, sealer] of this.sealers) counters[kind] = sealer.counter;
    return counters;
  }

  private async setSendKey(kind: MediaKind, raw: Uint8Array | null): Promise<void> {
    if (!raw) {
      this.sealers.delete(kind);
      return;
    }
    // The old sealer goes first: if the import fails, frames are dropped
    // rather than sealed under a key the caller meant to replace.
    this.sealers.delete(kind);
    const key = await this.crypto.importMediaKey(raw);
    this.sealers.set(kind, new this.crypto.FrameSealer(key));
  }

  private async setReceiveKey(
    peerId: string,
    kind: MediaKind,
    epoch: string,
    raw: Uint8Array | null,
    floor: number,
  ): Promise<void> {
    const id = streamKey(peerId, kind);
    const current = this.receivers.get(id);
    let retired = this.retired.get(id);
    if (!retired) {
      retired = new Set();
      this.retired.set(id, retired);
    }
    if (!raw) {
      if (current) retired.add(current.epoch);
      retired.add(epoch);
      this.receivers.delete(id);
      return;
    }
    if (!Number.isSafeInteger(floor) || floor < 0) throw new Error("Invalid counter floor");
    if (retired.has(epoch)) throw new Error("Media epoch retired");
    const fingerprint = await fingerprintOf(raw);
    if (retired.has(`${epoch}:${fingerprint}`)) throw new Error("Media key retired");
    if (current?.epoch === epoch && current.fingerprint === fingerprint) {
      // Announced again: keep the opener, and with it the replay window. A
      // floor sent now is ignored; the window already knows better.
      return;
    }
    if (current) {
      if (current.epoch === epoch) retired.add(`${epoch}:${current.fingerprint}`);
      else retired.add(current.epoch);
    }
    this.receivers.delete(id);
    const key = await this.crypto.importMediaKey(raw);
    this.receivers.set(id, { epoch, fingerprint, opener: new this.crypto.FrameOpener(key, floor) });
  }

  /** A spent counter is a lost key: the stream needs a new epoch, which only
   * the main thread can start. Told once per sealer. */
  private reportExhausted(kind: MediaKind, sealer: Sealer): void {
    if (this.exhaustedReported.has(sealer)) return;
    this.exhaustedReported.add(sealer);
    this.post({ op: "send-exhausted", kind });
  }

  private reset(): void {
    this.sealers.clear();
    this.receivers.clear();
    this.retired.clear();
    this.health.clear();
  }

  private noteFrame(peerId: string, kind: MediaKind, ok: boolean): void {
    const id = streamKey(peerId, kind);
    let health = this.health.get(id);
    if (ok) {
      if (!health) return;
      health.drops = 0;
      if (health.failing) {
        health.failing = false;
        this.post({ op: "receive-state", peerId, kind, failing: false });
      }
      return;
    }
    if (!health) {
      health = { drops: 0, failing: false };
      this.health.set(id, health);
    }
    health.drops++;
    if (!health.failing && health.drops >= FAILING_AFTER_DROPS) {
      health.failing = true;
      this.post({ op: "receive-state", peerId, kind, failing: true });
    }
  }
}
