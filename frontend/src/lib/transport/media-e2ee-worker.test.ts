import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaKind } from "./media-e2ee-types";
import {
  FAILING_AFTER_DROPS,
  MediaE2eeWorkerCore,
  SCREEN_AUDIO_PREFIX,
  type EncodedFrame,
  type MainToWorker,
  type MediaCryptoDeps,
  type WorkerToMain,
} from "./media-e2ee-worker-core";

// The tests below inject a stand-in for media-crypto, so they do not depend
// on the real module's state; one test at the end runs the real one.
vi.mock("../room-security/media-crypto", () => ({}));

/**
 * A stand-in for media-crypto with the contract's shape: a "key" is its
 * first byte, a sealed frame is [header][body ^ key][key][counter 4][magic],
 * and an opener refuses a counter it has seen.
 */
const MAGIC = [0xfa, 0x6b, 0x65, 0x79];
const TRAILER = 1 + 4 + MAGIC.length;
let sealLimit = Infinity;
let opens = 0;

type FakeKey = { k: number };

const fake: MediaCryptoDeps = {
  importMediaKey: async (raw) => {
    const k = raw[0];
    raw.fill(0);
    return { k } as unknown as CryptoKey;
  },
  clearHeaderLength: (kind, type) => (kind === "screen-audio" ? 1 : type === "key" ? 10 : 3),
  hasMediaMagic: (f) => f.length >= MAGIC.length && MAGIC.every((b, i) => f[f.length - MAGIC.length + i] === b),
  FrameSealer: class {
    counter = 0;
    constructor(private readonly key: CryptoKey) {}
    get exhausted() {
      return this.counter >= sealLimit;
    }
    async seal(frame: Uint8Array, clear: number) {
      const k = (this.key as unknown as FakeKey).k;
      const c = Math.min(clear, frame.length);
      const out = new Uint8Array(frame.length + TRAILER);
      for (let i = 0; i < frame.length; i++) out[i] = i < c ? frame[i] : frame[i] ^ k;
      out[frame.length] = k;
      new DataView(out.buffer).setUint32(frame.length + 1, this.counter++);
      out.set(MAGIC, frame.length + 5);
      return out;
    }
  },
  FrameOpener: class {
    private readonly seen = new Set<number>();
    constructor(private readonly key: CryptoKey, private readonly floor = 0) {}
    async open(frame: Uint8Array, clear: number) {
      opens++;
      const n = frame.length - TRAILER;
      if (n < 0 || !fake.hasMediaMagic(frame)) return null;
      const k = (this.key as unknown as FakeKey).k;
      if (frame[n] !== k) return null;
      const counter = new DataView(frame.buffer, frame.byteOffset).getUint32(n + 1);
      if (this.seen.has(counter) || counter < this.floor) return null;
      this.seen.add(counter);
      const c = Math.min(clear, n);
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i++) out[i] = i < c ? frame[i] : frame[i] ^ k;
      return out;
    }
  },
};

afterEach(() => {
  sealLimit = Infinity;
  opens = 0;
  vi.unstubAllGlobals();
});

const EPOCH_1 = "AAAAAAAAAAAAAAAAAAAAAA";
const EPOCH_2 = "BBBBBBBBBBBBBBBBBBBBBA";

function frame(bytes: number[], type?: string): EncodedFrame {
  return { data: Uint8Array.from(bytes).buffer, type };
}

function sink() {
  const out: EncodedFrame[] = [];
  return { out, controller: { enqueue: (f: EncodedFrame) => out.push(f) } };
}

type KeyMessage = Extract<MainToWorker, { id: number }> extends infer M
  ? M extends { id: number } ? Omit<M, "id"> : never
  : never;

function setup(deps: MediaCryptoDeps = fake) {
  const posted: WorkerToMain[] = [];
  const waiters = new Map<number, (m: WorkerToMain) => void>();
  const core = new MediaE2eeWorkerCore((m) => {
    posted.push(m);
    if (m.op === "ack") waiters.get(m.id)?.(m);
  }, deps);
  let nextId = 1;
  /** Sends a key message and resolves with its ack. */
  const send = (message: KeyMessage) => {
    const id = nextId++;
    const ack = new Promise<WorkerToMain>((resolve) => waiters.set(id, resolve));
    core.handleMessage({ ...message, id } as MainToWorker);
    return ack;
  };
  const sendKey = (kind: MediaKind, byte: number | null) =>
    send({ op: "send-key", kind, raw: byte === null ? null : new Uint8Array(32).fill(byte) });
  const receiveKey = (peerId: string, kind: MediaKind, epoch: string, byte: number | null, floor = 0) =>
    send({ op: "receive-key", peerId, kind, epoch, floor, raw: byte === null ? null : new Uint8Array(32).fill(byte) });
  const states = () => posted.filter((m) => m.op === "receive-state");
  return { core, posted, send, sendKey, receiveKey, states };
}

async function seal(core: MediaE2eeWorkerCore, kind: MediaKind, f: EncodedFrame) {
  const { out, controller } = sink();
  await core.senderTransform(kind).transform(f, controller);
  return out[0] ?? null;
}

async function open(
  core: MediaE2eeWorkerCore, peerId: string, kind: MediaKind, f: EncodedFrame,
) {
  const { out, controller } = sink();
  await core.receiverTransform(peerId, kind).transform(f, controller);
  return out[0] ?? null;
}

const copy = (f: EncodedFrame): EncodedFrame => ({ data: f.data.slice(0), type: f.type });
const bytes = (f: EncodedFrame | null) => (f ? Array.from(new Uint8Array(f.data)) : null);

describe("media worker: sending", () => {
  it("seals with the send key, leaving the clear header readable", async () => {
    const { core, sendKey } = setup();
    expect(await sendKey("camera", 7)).toEqual({ op: "ack", id: 1 });
    const plain = Array.from({ length: 20 }, (_, i) => i + 1);

    const key = await seal(core, "camera", frame(plain, "key"));
    expect(bytes(key)!.slice(0, 10)).toEqual(plain.slice(0, 10));
    expect(bytes(key)!.slice(10, 20)).toEqual(plain.slice(10).map((b) => b ^ 7));
    expect(fake.hasMediaMagic(new Uint8Array(key!.data))).toBe(true);

    const delta = await seal(core, "camera", frame(plain, "delta"));
    expect(bytes(delta)!.slice(0, 3)).toEqual(plain.slice(0, 3));
    expect(bytes(delta)![3]).toBe(plain[3] ^ 7);

  });

  it("seals screen-share audio whole, behind a prefix Opus decoders reject", async () => {
    const { core, sendKey } = setup();
    await sendKey("screen-audio", 9);
    const plain = [0x78, 1, 2, 3, 4, 5];
    const audio = bytes(await seal(core, "screen-audio", frame(plain)))!;
    expect(audio.slice(0, 2)).toEqual([0xfb, 0x00]);
    expect(SCREEN_AUDIO_PREFIX).toEqual([0xfb, 0x00]);
    // Code 3 in the TOC's two low bits, then a frame count byte with M = 0.
    expect(audio[0] & 0b11).toBe(3);
    expect(audio[1] & 0b0011_1111).toBe(0);
    // No clear header: the real TOC byte is sealed too.
    expect(audio.slice(2, 2 + plain.length)).toEqual(plain.map((b) => b ^ 9));
    expect(audio.length).toBe(2 + plain.length + TRAILER);
  });

  it("drops every frame while there is no send key, and after it is removed", async () => {
    const { core, sendKey } = setup();
    expect(await seal(core, "camera", frame([1, 2, 3, 4], "key"))).toBeNull();
    await sendKey("camera", 7);
    expect(await seal(core, "camera", frame([1, 2, 3, 4], "key"))).not.toBeNull();
    await sendKey("camera", null);
    expect(await seal(core, "camera", frame([1, 2, 3, 4], "key"))).toBeNull();
    // Another kind's key does not seal this kind.
    await sendKey("screen", 7);
    expect(await seal(core, "camera", frame([1, 2, 3, 4], "key"))).toBeNull();
  });

  it("drops frames once the sealer is exhausted, and says so once per key", async () => {
    const { core, sendKey, posted } = setup();
    sealLimit = 2;
    await sendKey("camera", 7);
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).not.toBeNull();
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).not.toBeNull();
    expect(posted.filter((m) => m.op === "send-exhausted")).toEqual([]);
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
    expect(posted.filter((m) => m.op === "send-exhausted")).toEqual([{ op: "send-exhausted", kind: "camera" }]);
    // A new key is a new sealer, which would be told about again.
    sealLimit = 0;
    await sendKey("camera", 8);
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
    expect(posted.filter((m) => m.op === "send-exhausted")).toHaveLength(2);
  });

  it("drops a frame the sealer throws on instead of writing it", async () => {
    const throwing: MediaCryptoDeps = {
      ...fake,
      FrameSealer: class {
        readonly exhausted = false;
        readonly counter = 0;
        constructor(_key: CryptoKey) {}
        async seal(): Promise<Uint8Array> {
          throw new Error("no");
        }
      },
    };
    const { core, sendKey } = setup(throwing);
    await sendKey("camera", 7);
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
  });

  it("shares one sealer between transforms of a kind, so counters never repeat", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 7);
    await receiveKey("me", "camera", EPOCH_1, 7);
    const a = await seal(core, "camera", frame([1, 2, 3, 4]));
    const { out, controller } = sink();
    await core.senderTransform("camera").transform(frame([1, 2, 3, 4]), controller);
    expect(await open(core, "me", "camera", a!)).not.toBeNull();
    expect(await open(core, "me", "camera", out[0])).not.toBeNull();
  });

  it("zero-fills the key bytes it was posted", async () => {
    const { send } = setup();
    const raw = new Uint8Array(32).fill(7);
    await send({ op: "send-key", kind: "camera", raw });
    expect(raw.every((b) => b === 0)).toBe(true);
  });
});

describe("media worker: receiving", () => {
  it("opens what the sender sealed, for each kind", async () => {
    const { core, sendKey, receiveKey } = setup();
    const plain = Array.from({ length: 16 }, (_, i) => 100 + i);
    for (const [kind, type] of [["camera", "key"], ["camera", "delta"], ["screen", "key"], ["screen-audio", undefined]] as const) {
      await sendKey(kind, 5);
      // Each pass a new key, as a new epoch would bring.
      await receiveKey(`alice-${kind}-${type}`, kind, EPOCH_1, 5);
      const sealed = await seal(core, kind, frame(plain, type));
      const opened = await open(core, `alice-${kind}-${type}`, kind, sealed!);
      expect(bytes(opened)).toEqual(plain);
      expect(opened!.type).toBe(type);
    }
  });

  it("drops a sealed frame when there is no key", async () => {
    const { core, sendKey } = setup();
    await sendKey("camera", 5);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
  });

  it("drops a sealed frame that does not open", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 6);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
    // Keys are per peer and kind: the right key under another peer or kind
    // does not open it.
    await receiveKey("bob", "camera", EPOCH_1, 5);
    await receiveKey("alice", "screen", EPOCH_1, 5);
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
  });

  it("drops a frame without the magic, with a key or without, for every kind", async () => {
    const { core, receiveKey, states } = setup();
    for (const kind of ["camera", "screen", "screen-audio"] as const) {
      expect(await open(core, "alice", kind, frame([9, 8, 7, 6, 5], "key"))).toBeNull();
      await receiveKey("alice", kind, EPOCH_1, 5);
      expect(await open(core, "alice", kind, frame([9, 8, 7, 6, 5], "key"))).toBeNull();
      expect(await open(core, "alice", kind, frame([0x78, 1, 2]))).toBeNull();
      expect(await open(core, "alice", kind, frame([]))).toBeNull();
    }
    // Each counts toward failing.
    for (let i = 0; i < FAILING_AFTER_DROPS - 4; i++) await open(core, "alice", "camera", frame([1, 2, 3]));
    expect(states()).toEqual([{ op: "receive-state", peerId: "alice", kind: "camera", failing: true }]);
  });

  it("refuses a replayed frame", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    expect(await open(core, "alice", "camera", copy(sealed!))).not.toBeNull();
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
  });

  it("keeps replay state across a second receive transform for the same peer and kind", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    const first = core.receiverTransform("alice", "camera");
    const a = sink();
    await first.transform(copy(sealed!), a.controller);
    expect(a.out).toHaveLength(1);
    // The SFU closes the consumer and the client consumes again.
    const second = core.receiverTransform("alice", "camera");
    const b = sink();
    await second.transform(copy(sealed!), b.controller);
    expect(b.out).toHaveLength(0);
  });

  it("keeps replay state when the same epoch and key are set again", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    expect(await open(core, "alice", "camera", copy(sealed!))).not.toBeNull();
    expect(await receiveKey("alice", "camera", EPOCH_1, 5)).not.toHaveProperty("error");
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
  });

  it("refuses an epoch that was replaced or removed, until reset", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const old = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));

    await receiveKey("alice", "camera", EPOCH_2, 6);
    expect(await receiveKey("alice", "camera", EPOCH_1, 5)).toMatchObject({ op: "ack", error: "Media epoch retired" });
    // The refused key did not replace the current one either.
    expect(await open(core, "alice", "camera", copy(old!))).toBeNull();

    await receiveKey("alice", "camera", EPOCH_2, null);
    expect(await receiveKey("alice", "camera", EPOCH_2, 6)).toMatchObject({ error: "Media epoch retired" });

    // Retirement is per peer and kind.
    expect(await receiveKey("bob", "camera", EPOCH_1, 5)).not.toHaveProperty("error");
    expect(await receiveKey("alice", "screen", EPOCH_1, 5)).not.toHaveProperty("error");
  });

  it("refuses a key replaced under the same epoch from coming back", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    expect(await open(core, "alice", "camera", copy(sealed!))).not.toBeNull();
    // A different key under the same epoch (another voice channel).
    expect(await receiveKey("alice", "camera", EPOCH_1, 6)).not.toHaveProperty("error");
    // Back to the first key would mean a fresh window for its frames.
    expect(await receiveKey("alice", "camera", EPOCH_1, 5)).toMatchObject({ error: "Media key retired" });
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
  });

  it("reports failing after a run of dropped frames, and recovery after one success", async () => {
    const { core, sendKey, receiveKey, states } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const garbage = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    new Uint8Array(garbage!.data)[garbage!.data.byteLength - TRAILER] = 99; // wrong key byte

    for (let i = 0; i < FAILING_AFTER_DROPS - 1; i++) await open(core, "alice", "camera", copy(garbage!));
    expect(states()).toEqual([]);
    await open(core, "alice", "camera", copy(garbage!));
    expect(states()).toEqual([{ op: "receive-state", peerId: "alice", kind: "camera", failing: true }]);
    // Further drops do not repeat it.
    for (let i = 0; i < FAILING_AFTER_DROPS; i++) await open(core, "alice", "camera", copy(garbage!));
    expect(states()).toHaveLength(1);

    const good = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    expect(await open(core, "alice", "camera", good!)).not.toBeNull();
    expect(states()).toEqual([
      { op: "receive-state", peerId: "alice", kind: "camera", failing: true },
      { op: "receive-state", peerId: "alice", kind: "camera", failing: false },
    ]);
  });

  it("counts drops per peer and kind, and one success clears the count", async () => {
    const { core, sendKey, receiveKey, states } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const plain = () => frame([1, 2, 3, 4, 5]);
    for (let i = 0; i < FAILING_AFTER_DROPS - 1; i++) await open(core, "alice", "camera", plain());
    await open(core, "bob", "camera", plain());
    await open(core, "alice", "screen", plain());
    expect(states()).toEqual([]);
    const good = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    await open(core, "alice", "camera", good!);
    for (let i = 0; i < FAILING_AFTER_DROPS - 1; i++) await open(core, "alice", "camera", plain());
    expect(states()).toEqual([]);
    // The count spans transforms of the same peer and kind.
    await open(core, "alice", "camera", plain());
    expect(states()).toHaveLength(1);
  });

  it("does not try to open a frame without the magic", async () => {
    const { core, receiveKey } = setup();
    await receiveKey("alice", "camera", EPOCH_1, 5);
    await open(core, "alice", "camera", frame([1, 2, 3, 4, 5]));
    expect(opens).toBe(0);
  });
});

describe("media worker: screen-share audio", () => {
  it("opens a prefixed frame whatever the prefix bytes, and drops plain Opus", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("screen-audio", 9);
    await receiveKey("alice", "screen-audio", EPOCH_1, 9);
    const plain = [0x78, 1, 2, 3, 4, 5];
    const sealed = await seal(core, "screen-audio", frame(plain));
    const tampered = copy(sealed!);
    new Uint8Array(tampered.data).set([0x12, 0x34], 0);
    expect(bytes(await open(core, "alice", "screen-audio", tampered))).toEqual(plain);

    const another = await seal(core, "screen-audio", frame(plain));
    expect(bytes(await open(core, "alice", "screen-audio", another!))).toEqual(plain);

    // A plain Opus frame, as a client that does not encrypt would send.
    expect(await open(core, "alice", "screen-audio", frame([0x78, 9, 9, 9]))).toBeNull();
  });
});

describe("media worker: counters", () => {
  it("gives a new opener the floor, refusing earlier counters", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    const early = await seal(core, "camera", frame([1, 2, 3, 4, 5]));
    const late = await seal(core, "camera", frame([1, 2, 3, 4, 6]));
    await receiveKey("alice", "camera", EPOCH_1, 5, 1);
    expect(await open(core, "alice", "camera", early!)).toBeNull();
    expect(await open(core, "alice", "camera", late!)).not.toBeNull();
  });

  it("keeps an existing opener for the same epoch and key, ignoring a new floor", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5, 0);
    const first = await seal(core, "camera", frame([1, 2, 3, 4, 5]));
    const second = await seal(core, "camera", frame([1, 2, 3, 4, 6]));
    expect(await open(core, "alice", "camera", copy(first!))).not.toBeNull();
    expect(await receiveKey("alice", "camera", EPOCH_1, 5, 100)).not.toHaveProperty("error");
    // The kept window still refuses the replay and accepts the unseen frame.
    expect(await open(core, "alice", "camera", copy(first!))).toBeNull();
    expect(await open(core, "alice", "camera", second!)).not.toBeNull();
  });

  it("refuses an invalid floor", async () => {
    const { receiveKey } = setup();
    expect(await receiveKey("alice", "camera", EPOCH_1, 5, -1)).toMatchObject({ error: "Invalid counter floor" });
    expect(await receiveKey("alice", "camera", EPOCH_1, 5, 1.5)).toMatchObject({ error: "Invalid counter floor" });
  });

  it("tells the next counter of each live sealer", async () => {
    const { core, sendKey, send } = setup();
    expect(await send({ op: "send-counters" })).toEqual({ op: "ack", id: 1, counters: {} });
    await sendKey("camera", 5);
    await sendKey("screen", 6);
    await seal(core, "camera", frame([1, 2, 3, 4]));
    await seal(core, "camera", frame([1, 2, 3, 4]));
    await seal(core, "screen", frame([1, 2, 3, 4]));
    expect(await send({ op: "send-counters" })).toMatchObject({ counters: { camera: 2, screen: 1 } });
    await sendKey("screen", null);
    expect(await send({ op: "send-counters" })).toMatchObject({ counters: { camera: 2 } });
  });
});

describe("media worker: reset and ordering", () => {
  it("reset wipes keys, openers, sealers and retired epochs", async () => {
    const { core, sendKey, receiveKey, send } = setup();
    await sendKey("camera", 5);
    await receiveKey("alice", "camera", EPOCH_1, 5);
    const sealed = await seal(core, "camera", frame([1, 2, 3, 4, 5, 6]));
    await receiveKey("alice", "camera", EPOCH_2, 5);

    await send({ op: "reset" });
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();

    // The retired epoch is accepted again, with a fresh replay window.
    expect(await receiveKey("alice", "camera", EPOCH_1, 5)).not.toHaveProperty("error");
    expect(await open(core, "alice", "camera", copy(sealed!))).not.toBeNull();
  });

  it("applies key changes and resets in the order they were posted", async () => {
    const { core, sendKey, send } = setup();
    const set = sendKey("camera", 5);
    const reset = send({ op: "reset" });
    await Promise.all([set, reset]);
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
  });

  it("acknowledges a failed import with its error, and holds no key after it", async () => {
    const failing: MediaCryptoDeps = {
      ...fake,
      importMediaKey: async (raw) => {
        raw.fill(0);
        throw new Error("Invalid media key");
      },
    };
    const { core, send } = setup(failing);
    const raw = new Uint8Array(32).fill(5);
    expect(await send({ op: "send-key", kind: "camera", raw })).toEqual({ op: "ack", id: 1, error: "Invalid media key" });
    expect(raw.every((b) => b === 0)).toBe(true);
    expect(await seal(core, "camera", frame([1, 2, 3, 4]))).toBeNull();
  });
});

describe("media worker: streams", () => {
  async function run(core: MediaE2eeWorkerCore, message: Extract<MainToWorker, { op: "attach" }>["options"], frames: EncodedFrame[]) {
    const out: EncodedFrame[] = [];
    const readable = new ReadableStream<EncodedFrame>({
      start(controller) {
        for (const f of frames) controller.enqueue(f);
        controller.close();
      },
    });
    const writable = new WritableStream<EncodedFrame>({ write: (f) => void out.push(f) });
    await core.attach(message, readable, writable);
    return out;
  }

  it("pipes a sender's and a receiver's frames, in order", async () => {
    const { core, sendKey, receiveKey } = setup();
    await sendKey("screen", 3);
    await receiveKey("carol", "screen", EPOCH_1, 3);
    const plain = [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12, 13, 14, 15]];
    const sealed = await run(core, { role: "sender", kind: "screen" }, plain.map((p) => frame(p, "delta")));
    expect(sealed).toHaveLength(3);
    const opened = await run(core, { role: "receiver", kind: "screen", peerId: "carol" }, sealed);
    expect(opened.map(bytes)).toEqual(plain);
  });

  it("takes attach messages posted by the main thread", async () => {
    const { core, sendKey } = setup();
    await sendKey("camera", 3);
    const out: EncodedFrame[] = [];
    let done!: () => void;
    const closed = new Promise<void>((resolve) => (done = resolve));
    core.handleMessage({
      op: "attach",
      options: { role: "sender", kind: "camera" },
      readable: new ReadableStream({
        start(c) {
          c.enqueue(frame([1, 2, 3, 4], "key"));
          c.close();
        },
      }),
      writable: new WritableStream({ write: (f) => void out.push(f), close: () => done() }),
    });
    await closed;
    expect(out).toHaveLength(1);
    expect(fake.hasMediaMagic(new Uint8Array(out[0].data))).toBe(true);
  });
});

describe("media worker entry", () => {
  it("announces itself, takes messages and rtctransform events", async () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const posted: WorkerToMain[] = [];
    vi.stubGlobal("postMessage", (m: WorkerToMain) => posted.push(m));
    vi.stubGlobal("addEventListener", (type: string, fn: (event: unknown) => void) => listeners.set(type, fn));
    vi.resetModules();
    await import("./media-e2ee-worker");
    expect(posted).toEqual([{ op: "ready" }]);

    // The real media-crypto is mocked empty here, so only a message whose
    // handling needs no crypto: a reset.
    listeners.get("message")!({ data: { op: "reset", id: 4 } });
    await vi.waitFor(() => expect(posted).toContainEqual({ op: "ack", id: 4 }));

    let closed = false;
    listeners.get("rtctransform")!({
      transformer: {
        options: { role: "receiver", kind: "camera", peerId: "a" },
        readable: new ReadableStream({ start: (c) => c.close() }),
        writable: new WritableStream({ close: () => void (closed = true) }),
      },
    });
    await vi.waitFor(() => expect(closed).toBe(true));
  });
});

describe("media worker with the real media-crypto", () => {
  it("round-trips a frame and refuses its replay", async () => {
    const real = await vi.importActual<MediaCryptoDeps>("../room-security/media-crypto");
    const { core, sendKey, receiveKey } = setup(real);
    await sendKey("camera", 0x42);
    await receiveKey("alice", "camera", EPOCH_1, 0x42);
    const plain = Array.from({ length: 64 }, (_, i) => i);
    const sealed = await seal(core, "camera", frame(plain, "key"));
    expect(sealed!.data.byteLength).toBe(64 + 33);
    expect(bytes(sealed)!.slice(0, 10)).toEqual(plain.slice(0, 10));
    expect(bytes(await open(core, "alice", "camera", copy(sealed!)))).toEqual(plain);
    expect(await open(core, "alice", "camera", copy(sealed!))).toBeNull();
  });

  it("round-trips screen-share audio behind the prefix, and refuses it without", async () => {
    const real = await vi.importActual<MediaCryptoDeps>("../room-security/media-crypto");
    const { core, sendKey, receiveKey } = setup(real);
    await sendKey("screen-audio", 0x42);
    await receiveKey("alice", "screen-audio", EPOCH_1, 0x42);
    const plain = [0x78, ...Array.from({ length: 40 }, (_, i) => i)];
    const sealed = await seal(core, "screen-audio", frame(plain));
    expect(bytes(sealed)!.slice(0, 2)).toEqual([0xfb, 0x00]);
    expect(sealed!.data.byteLength).toBe(2 + plain.length + 33);
    expect(bytes(await open(core, "alice", "screen-audio", copy(sealed!)))).toEqual(plain);

    // The same sealed frame without its prefix loses two sealed bytes to
    // the strip and fails the tag.
    const bare = await seal(core, "screen-audio", frame(plain));
    expect(await open(core, "alice", "screen-audio", { data: bare!.data.slice(2) })).toBeNull();
  });
});
