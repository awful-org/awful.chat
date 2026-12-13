import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaKind } from "./media-e2ee-types";
import type { MainToWorker, WorkerToMain } from "./media-e2ee-worker-core";
import { MediaE2ee, mediaE2eeApi } from "./media-e2ee";

class FakeWorker {
  static instances: FakeWorker[] = [];
  static failConstruction = false;
  posted: { message: MainToWorker; transfer: unknown[] }[] = [];
  terminated = false;
  onmessage: ((event: { data: WorkerToMain }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor(readonly url: URL, readonly options: WorkerOptions) {
    if (FakeWorker.failConstruction) throw new Error("blocked");
    FakeWorker.instances.push(this);
  }
  postMessage(message: MainToWorker, transfer: unknown[] = []) {
    this.posted.push({ message, transfer });
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: WorkerToMain) {
    this.onmessage?.({ data });
  }
  last() {
    return this.posted[this.posted.length - 1];
  }
  ackLast(error?: string) {
    const { message } = this.last();
    this.reply({ op: "ack", id: (message as { id: number }).id, ...(error ? { error } : {}) });
  }
}

class FakeScriptTransform {
  constructor(readonly worker: unknown, readonly options: unknown) {}
}

function encodedStreamsApi() {
  const create = vi.fn();
  vi.stubGlobal("RTCRtpSender", { prototype: { createEncodedStreams: create } });
  vi.stubGlobal("RTCRtpReceiver", { prototype: { createEncodedStreams: create } });
}

function events() {
  return { onWorkerLost: vi.fn(), onReceiveState: vi.fn() };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  FakeWorker.instances = [];
  FakeWorker.failConstruction = false;
  vi.stubGlobal("Worker", FakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mediaE2eeApi", () => {
  it("is null with neither API", () => {
    expect(mediaE2eeApi()).toBeNull();
    vi.stubGlobal("RTCRtpSender", { prototype: {} });
    vi.stubGlobal("RTCRtpReceiver", { prototype: {} });
    expect(mediaE2eeApi()).toBeNull();
  });

  it("finds each API, and prefers the standard one", () => {
    encodedStreamsApi();
    expect(mediaE2eeApi()).toBe("encoded-streams");
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    expect(mediaE2eeApi()).toBe("script-transform");
  });
});

describe("MediaE2ee", () => {
  it("asks for insertable streams only on the older API", () => {
    expect(new MediaE2ee(events()).transportSettings()).toEqual({});
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    expect(new MediaE2ee(events()).transportSettings()).toEqual({});
    vi.unstubAllGlobals();
    vi.stubGlobal("Worker", FakeWorker);
    encodedStreamsApi();
    const e2ee = new MediaE2ee(events());
    expect(e2ee.api).toBe("encoded-streams");
    expect(e2ee.transportSettings()).toEqual({ encodedInsertableStreams: true });
  });

  it("creates the worker on first use, once", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    expect(FakeWorker.instances).toHaveLength(0);
    const a = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
    const worker = FakeWorker.instances[0];
    expect(worker.options).toEqual({ type: "module" });
    expect(worker.url.pathname).toMatch(/media-e2ee-worker\.ts$/);
    worker.ackLast();
    await a;
    const b = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(2));
    worker.ackLast();
    await b;
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it("resolves setSendKey only once the worker acknowledges, and zero-fills the caller's bytes", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    const raw = new Uint8Array(32).fill(9);
    let done = false;
    const set = e2ee.setSendKey("screen", raw).then(() => (done = true));
    expect(raw.every((b) => b === 0)).toBe(true);
    const worker = FakeWorker.instances[0];
    const { message, transfer } = worker.last();
    expect(message).toMatchObject({ op: "send-key", kind: "screen" });
    const posted = (message as { raw: Uint8Array }).raw;
    // The worker gets its own copy, transferred, not the zeroed array.
    expect(Array.from(posted)).toEqual(new Array(32).fill(9));
    expect(transfer).toEqual([posted.buffer]);
    await flush();
    expect(done).toBe(false);
    worker.ackLast();
    await set;
    expect(done).toBe(true);
  });

  it("rejects a key the worker refused", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    const set = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
    FakeWorker.instances[0].ackLast("Media key retired");
    await expect(set).rejects.toThrow("Media key retired");
  });

  it("removing a key with no worker needs no worker", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    await e2ee.setSendKey("camera", null);
    await e2ee.setReceiveKey("p", "camera", "E1", null);
    expect(FakeWorker.instances).toHaveLength(0);
  });

  it("refuses a retired epoch itself, without asking the worker, until reset", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    const first = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
    const worker = FakeWorker.instances[0];
    worker.ackLast();
    await first;
    const second = e2ee.setReceiveKey("p", "camera", "E2", new Uint8Array(32).fill(2));
    worker.ackLast();
    await second;
    const count = worker.posted.length;
    const raw = new Uint8Array(32).fill(1);
    await expect(e2ee.setReceiveKey("p", "camera", "E1", raw)).rejects.toThrow("retired");
    expect(raw.every((b) => b === 0)).toBe(true);
    expect(worker.posted).toHaveLength(count);
    // Another peer or kind is its own stream.
    const other = e2ee.setReceiveKey("q", "camera", "E1", new Uint8Array(32).fill(1));
    worker.ackLast();
    await other;

    e2ee.reset();
    expect(worker.terminated).toBe(true);
    const again = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
    FakeWorker.instances[1].ackLast();
    await again;
  });

  it("settles pending work on reset and ignores late messages from the old call", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const callbacks = events();
    const e2ee = new MediaE2ee(callbacks);
    const setting = e2ee.setSendKey("screen", new Uint8Array(32).fill(1));
    const old = FakeWorker.instances[0];
    e2ee.reset();
    await expect(setting).rejects.toThrow("reset");
    expect(old.terminated).toBe(true);
    expect(FakeWorker.instances).toHaveLength(1);
    old.ackLast();
    old.onerror!();
    await Promise.resolve();
    expect(callbacks.onWorkerLost).not.toHaveBeenCalled();
    expect(() => e2ee.attachSender({} as RTCRtpSender, "screen")).toThrow();
  });

  it("removing a receive key retires its epoch", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    const set = e2ee.setReceiveKey("p", "screen", "E1", new Uint8Array(32).fill(1));
    const worker = FakeWorker.instances[0];
    worker.ackLast();
    await set;
    const removal = e2ee.setReceiveKey("p", "screen", "E1", null);
    expect(worker.last().message).toMatchObject({ op: "receive-key", raw: null, epoch: "E1" });
    worker.ackLast();
    await removal;
    await expect(e2ee.setReceiveKey("p", "screen", "E1", new Uint8Array(32))).rejects.toThrow("retired");
  });

  it("attaches a sender with RTCRtpScriptTransform", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    const sender = {} as RTCRtpSender;
    expect(() => e2ee.attachSender(sender, "camera")).toThrow("unavailable");
    const set = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
    FakeWorker.instances[0].ackLast();
    await set;
    e2ee.attachSender(sender, "camera");
    const transform = sender.transform as unknown as FakeScriptTransform;
    expect(transform).toBeInstanceOf(FakeScriptTransform);
    expect(transform.worker).toBe(FakeWorker.instances[0]);
    expect(transform.options).toEqual({ role: "sender", kind: "camera" });

    const receiver = {} as RTCRtpReceiver;
    e2ee.attachReceiver(receiver, "p", "screen-audio");
    expect((receiver.transform as unknown as FakeScriptTransform).options).toEqual({
      role: "receiver", kind: "screen-audio", peerId: "p",
    });
  });

  it("attaches through createEncodedStreams, transferring the streams to the worker", async () => {
    encodedStreamsApi();
    const e2ee = new MediaE2ee(events());
    const streams = () => ({ readable: new ReadableStream(), writable: new WritableStream() });
    const receiverStreams = streams();
    const receiver = { createEncodedStreams: vi.fn(() => receiverStreams) } as unknown as RTCRtpReceiver;
    // A receiver creates the worker itself.
    e2ee.attachReceiver(receiver, "p", "camera");
    const worker = FakeWorker.instances[0];
    expect(worker.last().message).toEqual({
      op: "attach",
      options: { role: "receiver", kind: "camera", peerId: "p" },
      ...receiverStreams,
    });
    expect(worker.last().transfer).toEqual([receiverStreams.readable, receiverStreams.writable]);

    const set = e2ee.setSendKey("screen", new Uint8Array(32).fill(1));
    worker.ackLast();
    await set;
    const senderStreams = streams();
    const sender = { createEncodedStreams: vi.fn(() => senderStreams) } as unknown as RTCRtpSender;
    e2ee.attachSender(sender, "screen");
    expect(worker.last().message).toMatchObject({ op: "attach", options: { role: "sender", kind: "screen" } });
    expect(worker.last().transfer).toEqual([senderStreams.readable, senderStreams.writable]);
  });

  it("throws on attach with no API, and builds no worker", () => {
    const e2ee = new MediaE2ee(events());
    expect(e2ee.api).toBeNull();
    expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("No encoded-transform API");
    const receiver = {} as RTCRtpReceiver;
    expect(() => e2ee.attachReceiver(receiver, "p", "camera")).toThrow("No encoded-transform API");
    expect(receiver.transform).toBeUndefined();
    expect(FakeWorker.instances).toHaveLength(0);
  });

  it("passes receive-state reports on", () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const ev = events();
    const e2ee = new MediaE2ee(ev);
    e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
    FakeWorker.instances[0].reply({ op: "receive-state", peerId: "p", kind: "camera", failing: true });
    FakeWorker.instances[0].reply({ op: "receive-state", peerId: "p", kind: "camera", failing: false });
    expect(ev.onReceiveState.mock.calls).toEqual([["p", "camera", true], ["p", "camera", false]]);
  });

  it("reports an exhausted send key as a lost worker", () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const ev = events();
    const e2ee = new MediaE2ee(ev);
    e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
    FakeWorker.instances[0].reply({ op: "send-exhausted", kind: "camera" });
    expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);
    expect(FakeWorker.instances[0].terminated).toBe(false);
  });

  describe("send keys and attachSender", () => {
    async function ready() {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const ev = events();
      const e2ee = new MediaE2ee(ev);
      const set = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
      const worker = FakeWorker.instances[0];
      worker.reply({ op: "ready" });
      worker.ackLast();
      await set;
      return { e2ee, worker, ev };
    }

    it("throws until the current worker has acknowledged a key for the kind", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const e2ee = new MediaE2ee(events());
      const set = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("no send key");
      FakeWorker.instances[0].ackLast();
      await set;
      e2ee.attachSender({} as RTCRtpSender, "camera");
      expect(() => e2ee.attachSender({} as RTCRtpSender, "screen")).toThrow("no send key");
    });

    it("throws after the key is removed, replaced but not yet acknowledged, or reset", async () => {
      const { e2ee, worker } = await ready();
      const replace = e2ee.setSendKey("camera", new Uint8Array(32).fill(2));
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("no send key");
      worker.ackLast();
      await replace;
      e2ee.attachSender({} as RTCRtpSender, "camera");

      e2ee.reset();
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("worker unavailable");

      const again = e2ee.setSendKey("camera", new Uint8Array(32).fill(3));
      const next = FakeWorker.instances[1];
      next.ackLast();
      await again;
      const removal = e2ee.setSendKey("camera", null);
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("no send key");
      next.ackLast();
      await removal;
    });

    it("does not count an acknowledgement overtaken by a later removal", async () => {
      const { e2ee, worker } = await ready();
      const set = e2ee.setSendKey("screen", new Uint8Array(32).fill(1));
      const setId = (worker.last().message as { id: number }).id;
      const removal = e2ee.setSendKey("screen", null);
      worker.reply({ op: "ack", id: setId });
      await set;
      worker.ackLast();
      await removal;
      expect(() => e2ee.attachSender({} as RTCRtpSender, "screen")).toThrow("no send key");
    });

    it("throws when the worker was replaced after the acknowledgement", async () => {
      const { e2ee, worker } = await ready();
      worker.onerror!();
      // Something else brings up a new worker before the sender attaches.
      e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
      expect(FakeWorker.instances).toHaveLength(2);
      FakeWorker.instances[1].reply({ op: "ready" });
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("no send key");
    });

    it("forgets a key the worker reports exhausted", async () => {
      const { e2ee, worker } = await ready();
      worker.reply({ op: "send-exhausted", kind: "camera" });
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("no send key");
    });

    it("sendCounters asks the worker, and is {} with no worker or a lost one", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const fresh = new MediaE2ee(events());
      expect(await fresh.sendCounters()).toEqual({});
      expect(FakeWorker.instances).toHaveLength(0);

      const { e2ee, worker } = await ready();
      const asked = e2ee.sendCounters();
      expect(worker.last().message).toMatchObject({ op: "send-counters" });
      worker.reply({ op: "ack", id: (worker.last().message as { id: number }).id, counters: { camera: 12 } });
      expect(await asked).toEqual({ camera: 12 });

      const lost = e2ee.sendCounters();
      worker.onerror!();
      expect(await lost).toEqual({});
    });
  });

  it("passes a receive key's floor to the worker, and refuses an invalid one", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const e2ee = new MediaE2ee(events());
    const set = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1), 500);
    const worker = FakeWorker.instances[0];
    expect(worker.last().message).toMatchObject({ op: "receive-key", epoch: "E1", floor: 500 });
    worker.ackLast();
    await set;
    const plain = e2ee.setReceiveKey("p", "screen", "E1", new Uint8Array(32).fill(1));
    expect(worker.last().message).toMatchObject({ op: "receive-key", kind: "screen", floor: 0 });
    worker.ackLast();
    await plain;

    const count = worker.posted.length;
    const raw = new Uint8Array(32).fill(1);
    await expect(e2ee.setReceiveKey("p", "camera", "E2", raw, -1)).rejects.toThrow("floor");
    expect(raw.every((b) => b === 0)).toBe(true);
    expect(worker.posted).toHaveLength(count);
    // The refusal did not retire the current epoch.
    const same = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
    worker.ackLast();
    await same;
  });

  describe("receivers and a worker that fails to load", () => {
    it("standard API: attaches to a worker still loading at once, not at ready", () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const e2ee = new MediaE2ee(events());
      // The first epoch brings the worker up, and the consume follows
      // before it has run.
      void e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1)).catch(() => {});
      const worker = FakeWorker.instances[0];
      const receiver = {} as RTCRtpReceiver;
      e2ee.attachReceiver(receiver, "p", "camera");
      const transform = receiver.transform as unknown as FakeScriptTransform;
      expect(transform).toBeInstanceOf(FakeScriptTransform);
      expect(transform.worker).toBe(worker);
      expect(transform.options).toEqual({ role: "receiver", kind: "camera", peerId: "p" });
      // "ready" assigns nothing new.
      worker.reply({ op: "ready" });
      expect(receiver.transform).toBe(transform);
    });

    it("older API: hands the streams to a worker still loading at once", () => {
      encodedStreamsApi();
      const e2ee = new MediaE2ee(events());
      const streams = { readable: new ReadableStream(), writable: new WritableStream() };
      const receiver = { createEncodedStreams: vi.fn(() => streams) } as unknown as RTCRtpReceiver;
      e2ee.attachReceiver(receiver, "p", "camera");
      const worker = FakeWorker.instances[0];
      expect(worker.last().message).toMatchObject({ op: "attach", options: { role: "receiver", peerId: "p" } });
      expect(worker.last().transfer).toEqual([streams.readable, streams.writable]);
    });

    it("a worker that ran and died is replaced for the new receivers", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const ev = events();
      const e2ee = new MediaE2ee(ev);
      e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
      const first = FakeWorker.instances[0];
      first.reply({ op: "ready" });
      first.onerror!();
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);

      const again = {} as RTCRtpReceiver;
      e2ee.attachReceiver(again, "p", "camera");
      expect(FakeWorker.instances).toHaveLength(2);
      expect((again.transform as unknown as FakeScriptTransform).worker).toBe(FakeWorker.instances[1]);
    });

    it("after a worker that never ran, attachReceiver may still try one, attached at once", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const ev = events();
      const e2ee = new MediaE2ee(ev);
      e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
      FakeWorker.instances[0].onerror!();
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);
      const again = {} as RTCRtpReceiver;
      e2ee.attachReceiver(again, "p", "camera");
      expect(FakeWorker.instances).toHaveLength(2);
      expect((again.transform as unknown as FakeScriptTransform).worker).toBe(FakeWorker.instances[1]);
      // That one never runs either: not reported again.
      FakeWorker.instances[1].onerror!();
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);
    });

    it("repeated receive keys after a worker that never ran build no more workers", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const e2ee = new MediaE2ee(events());
      const first = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
      FakeWorker.instances[0].onerror!();
      await expect(first).rejects.toThrow("lost");

      for (let i = 0; i < 5; i++) {
        const raw = new Uint8Array(32).fill(1);
        await expect(e2ee.setReceiveKey("p", "camera", "E1", raw)).rejects.toThrow("unavailable");
        expect(raw.every((b) => b === 0)).toBe(true);
      }
      // Removing a key needs no worker either.
      await e2ee.setReceiveKey("q", "camera", "E9", null);
      expect(FakeWorker.instances).toHaveLength(1);

      // An enforce-mode send key may still try a worker; once it runs,
      // receive keys work again, and the epoch was not retired meanwhile.
      const send = e2ee.setSendKey("camera", new Uint8Array(32).fill(2));
      const second = FakeWorker.instances[1];
      second.reply({ op: "ready" });
      second.ackLast();
      await send;
      const again = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
      expect(second.last().message).toMatchObject({ op: "receive-key", epoch: "E1" });
      second.ackLast();
      await again;
      expect(FakeWorker.instances).toHaveLength(2);
    });

    it("reset lets a receive key try a worker again", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const e2ee = new MediaE2ee(events());
      void e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1)).catch(() => {});
      FakeWorker.instances[0].onerror!();
      await expect(e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32))).rejects.toThrow("unavailable");
      e2ee.reset();
      void e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1)).catch(() => {});
      expect(FakeWorker.instances).toHaveLength(2);
    });

    it("a worker that runs clears the memory of one that did not", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const e2ee = new MediaE2ee(events());
      e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
      FakeWorker.instances[0].onerror!();
      await expect(e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32))).rejects.toThrow("unavailable");
      // A receiver brings up another worker, and this one runs.
      e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera");
      FakeWorker.instances[1].reply({ op: "ready" });
      const set = e2ee.setReceiveKey("p", "camera", "E1", new Uint8Array(32).fill(1));
      FakeWorker.instances[1].ackLast();
      await set;
      expect(FakeWorker.instances).toHaveLength(2);
    });
  });

  describe("worker loss", () => {
    async function withWorker(ev = events()) {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const e2ee = new MediaE2ee(ev);
      const set = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
      const worker = FakeWorker.instances[FakeWorker.instances.length - 1];
      worker.reply({ op: "ready" });
      worker.ackLast();
      await set;
      return { e2ee, worker, ev };
    }

    for (const kind of ["onerror", "onmessageerror"] as const) {
      it(`${kind}: reports once, fails pending keys, and attachSender throws until the next key`, async () => {
        const { e2ee, worker, ev } = await withWorker();
        const pending = e2ee.setSendKey("screen", new Uint8Array(32).fill(2));
        worker[kind]!();
        await expect(pending).rejects.toThrow("lost");
        expect(worker.terminated).toBe(true);
        await flush();
        expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);
        expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("unavailable");
        // A late message from the dead worker is ignored.
        worker.reply({ op: "receive-state", peerId: "p", kind: "camera", failing: true });
        expect(ev.onReceiveState).not.toHaveBeenCalled();

        const next = e2ee.setSendKey("camera", new Uint8Array(32).fill(3));
        expect(FakeWorker.instances).toHaveLength(2);
        FakeWorker.instances[1].ackLast();
        await next;
        e2ee.attachSender({} as RTCRtpSender, "camera");
      });
    }

    it("reports a worker that never ran only once, and a running one again", async () => {
      const { e2ee, worker, ev } = await withWorker();
      worker.onerror!();
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);

      // A replacement that fails to load before saying ready is not reported
      // again, so a republish on the event cannot loop.
      const a = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
      FakeWorker.instances[1].onerror!();
      await expect(a).rejects.toThrow("lost");
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);

      const b = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
      const third = FakeWorker.instances[2];
      third.reply({ op: "ready" });
      third.ackLast();
      await b;
      third.onerror!();
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(2);
    });

    it("reports a failed construction and rejects the key, without calling back synchronously", async () => {
      vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
      const ev = events();
      const e2ee = new MediaE2ee(ev);
      FakeWorker.failConstruction = true;
      const raw = new Uint8Array(32).fill(1);
      const set = e2ee.setSendKey("camera", raw);
      expect(ev.onWorkerLost).not.toHaveBeenCalled();
      await expect(set).rejects.toThrow("unavailable");
      expect(raw.every((b) => b === 0)).toBe(true);
      await flush();
      expect(ev.onWorkerLost).toHaveBeenCalledTimes(1);
      expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow();
      expect(() => e2ee.attachReceiver({} as RTCRtpReceiver, "p", "camera")).toThrow("unavailable");

      // A later construction that works is used.
      FakeWorker.failConstruction = false;
      const next = e2ee.setSendKey("camera", new Uint8Array(32).fill(1));
      FakeWorker.instances[0].ackLast();
      await next;
    });
  });

  it("dispose terminates the worker and fails what is pending", async () => {
    vi.stubGlobal("RTCRtpScriptTransform", FakeScriptTransform);
    const ev = events();
    const e2ee = new MediaE2ee(ev);
    const set = e2ee.setSendKey("camera" as MediaKind, new Uint8Array(32).fill(1));
    e2ee.dispose();
    await expect(set).rejects.toThrow("disposed");
    expect(FakeWorker.instances[0].terminated).toBe(true);
    expect(() => e2ee.attachSender({} as RTCRtpSender, "camera")).toThrow("disposed");
    await expect(e2ee.setSendKey("camera", new Uint8Array(32))).rejects.toThrow("disposed");
    await flush();
    expect(ev.onWorkerLost).not.toHaveBeenCalled();
  });
});
