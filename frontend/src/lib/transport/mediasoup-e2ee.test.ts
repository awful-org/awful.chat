import { describe, expect, it, vi } from "vitest";
import {
  MEDIA_E2EE_NO_VP8,
  MEDIA_E2EE_SEND_REFUSED,
  MediaE2eeRefusedError,
  MediasoupVideo,
} from "./mediasoup";
import type { MediaE2eeHooks, MediaE2eeMode, MediaKind } from "./media-e2ee-types";

// White-box, as mediasoup.test.ts: the private paths are driven directly,
// with mediasoup-client and the SFU socket faked to the few members read.
type Internals = Record<string, unknown>;
function internalsOf(video: MediasoupVideo): Internals {
  return video as never as Internals;
}

const VP8 = { kind: "video", mimeType: "video/VP8", clockRate: 90000, preferredPayloadType: 101 };
const H264 = { kind: "video", mimeType: "video/H264", clockRate: 90000, preferredPayloadType: 102 };
const OPUS = { kind: "audio", mimeType: "audio/opus", clockRate: 48000, channels: 2, preferredPayloadType: 100 };

type Fn = ReturnType<typeof vi.fn>;

interface FakeHooks extends MediaE2eeHooks {
  /** "peer/kind" pairs receiveReady says yes to. */
  ready: Set<string>;
  prepareSend: Fn & MediaE2eeHooks["prepareSend"];
  endSend: Fn & MediaE2eeHooks["endSend"];
  attachSender: Fn & MediaE2eeHooks["attachSender"];
  attachReceiver: Fn & MediaE2eeHooks["attachReceiver"];
  transportSettings: Fn & MediaE2eeHooks["transportSettings"];
  receiveReadyCalls: Fn;
}

function fakeHooks(mode: MediaE2eeMode, opts: { allReady?: boolean } = {}): FakeHooks {
  const ready = new Set<string>();
  const receiveReadyCalls = vi.fn();
  return {
    ready,
    receiveReadyCalls,
    mode: () => mode,
    transportSettings: vi.fn(() => ({ encodedInsertableStreams: true }) as Partial<RTCConfiguration>),
    prepareSend: vi.fn(async () => true),
    endSend: vi.fn(),
    attachSender: vi.fn(),
    attachReceiver: vi.fn(),
    receiveReady: (peerId: string, kind: MediaKind) => {
      receiveReadyCalls(peerId, kind);
      return opts.allReady === true || ready.has(`${peerId}/${kind}`);
    },
  } as FakeHooks;
}

function fakeTrack(kind: "audio" | "video") {
  return {
    kind,
    readyState: "live",
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720 }),
  };
}

function fakeStream(...tracks: ReturnType<typeof fakeTrack>[]) {
  return {
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getTracks: () => tracks,
  } as unknown as MediaStream & { getTracks(): ReturnType<typeof fakeTrack>[] };
}

interface ProduceOptions {
  track: { kind: string };
  appData: Record<string, unknown>;
  onRtpSender?: (sender: RTCRtpSender) => void;
  codec?: unknown;
  encodings?: unknown;
}

interface FakeProducer {
  id: string;
  kind: string;
  on: Fn;
  close: Fn;
}

/**
 * A joined session whose send transport's produce() calls onRtpSender the
 * way mediasoup-client's handlers do. The hooks are set first, before the
 * session exists, as the app sets them.
 */
function sendSession(
  hooks: MediaE2eeHooks | null,
  opts: { codecs?: unknown[]; handlerName?: string; callsOnRtpSender?: boolean } = {}
) {
  const video = new MediasoupVideo();
  const internals = internalsOf(video);
  video.setMediaE2ee(hooks);
  const senders: Array<{ replaceTrack: Fn }> = [];
  const producers: FakeProducer[] = [];
  let n = 0;
  const produce = vi.fn(async (o: ProduceOptions) => {
    const sender = { replaceTrack: vi.fn(async () => {}) };
    senders.push(sender);
    if (opts.callsOnRtpSender !== false) o.onRtpSender?.(sender as unknown as RTCRtpSender);
    const p: FakeProducer = { id: `p${++n}`, kind: o.track.kind, on: vi.fn(), close: vi.fn() };
    producers.push(p);
    return p;
  });
  const transport = { close: vi.fn(), connectionState: "connected", produce };
  internals.device = {
    rtpCapabilities: { codecs: opts.codecs ?? [OPUS, H264, VP8] },
    ...(opts.handlerName ? { handlerName: opts.handlerName } : {}),
  };
  internals.ensureSendTransport = async () => {};
  internals.sendTransport = transport;
  const signals: Array<{ type: string; producerId?: string }> = [];
  internals.signal = (m: { type: string }) => signals.push(m);
  const options = (i: number) => (produce.mock.calls[i] as unknown[])[0] as ProduceOptions;
  return { video, internals, produce, transport, options, producers, senders, signals };
}

const ended = (hooks: FakeHooks) => hooks.endSend.mock.calls.map((c) => c[0]).sort();

/** Fakes for createSendTransport / createRecvTransport, answered at once. */
function transportFactory(sfuOptions: Record<string, unknown> = { id: "t" }) {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const made = {
    on: (e: string, fn: (...args: unknown[]) => unknown) => listeners.set(e, fn),
    close: vi.fn(),
    connectionState: "new",
  };
  const device = { createSendTransport: vi.fn(() => made), createRecvTransport: vi.fn(() => made) };
  const asked: string[] = [];
  const request = async (msg: { type: string }) => {
    asked.push(msg.type);
    return msg.type === "ms:create-transport" ? { options: sfuOptions } : { producerId: "srv-1" };
  };
  return { device, listeners, asked, request };
}

async function createTransports(video: MediasoupVideo, f: ReturnType<typeof transportFactory>) {
  const internals = internalsOf(video);
  internals.device = f.device;
  internals.sfuWs = { readyState: WebSocket.OPEN, send: () => {} };
  internals.request = f.request;
  await (internals.createSendTransport as () => Promise<void>).call(video);
  await (internals.createRecvTransport as () => Promise<void>).call(video);
  const first = (fn: Fn) => (fn.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
  return { send: first(f.device.createSendTransport), recv: first(f.device.createRecvTransport) };
}

// ── Receiving fakes ──────────────────────────────────────────────────────────

interface FakeConsumer {
  id: string;
  producerId: string;
  kind: string;
  track: { id: string };
  closed: boolean;
  close: Fn;
  on: Fn;
}

/** A joined session whose SFU reports each producer's kind as `kinds` says (video by default). */
function recvSession(hooks: MediaE2eeHooks | null, kinds: Record<string, "audio" | "video"> = {}) {
  const video = new MediasoupVideo();
  const internals = internalsOf(video);
  video.setMediaE2ee(hooks);
  const signals: Array<{ type: string; producerId?: string }> = [];
  internals.device = { recvRtpCapabilities: {} };
  internals.ensureRecvTransport = async () => {};
  internals.signal = (m: { type: string }) => signals.push(m);
  internals.sfuWs = { readyState: WebSocket.OPEN };
  const asked: string[] = [];
  internals.request = async (msg: { producerId: string }) => {
    asked.push(msg.producerId);
    return {
      type: "ms:consumer-options",
      options: { producerId: msg.producerId, kind: kinds[msg.producerId] ?? "video" },
    };
  };
  const receivers: unknown[] = [];
  const consumers: FakeConsumer[] = [];
  const recvTransport = {
    close: vi.fn(),
    connectionState: "connected",
    callsOnRtpReceiver: true,
    consume: vi.fn(
      async (options: { producerId: string; kind: string; onRtpReceiver?: (r: RTCRtpReceiver) => void }) => {
        const receiver = { id: `r-${options.producerId}` };
        receivers.push(receiver);
        if (recvTransport.callsOnRtpReceiver) options.onRtpReceiver?.(receiver as unknown as RTCRtpReceiver);
        const c: FakeConsumer = {
          id: `c-${options.producerId}`,
          producerId: options.producerId,
          kind: options.kind,
          track: { id: `t-${options.producerId}` },
          closed: false,
          close: vi.fn(() => {
            c.closed = true;
          }),
          on: vi.fn(),
        };
        consumers.push(c);
        return c;
      }
    ),
  };
  internals.recvTransport = recvTransport;
  return { video, internals, signals, asked, receivers, consumers, recvTransport };
}

function consume(video: MediasoupVideo, peerId: string, producerId: string, source: "camera" | "screen") {
  return (internalsOf(video).consumeProducer as (p: string, id: string, s: string) => Promise<void>).call(
    video,
    peerId,
    producerId,
    source
  );
}

function announce(video: MediasoupVideo, msg: Record<string, unknown>) {
  (internalsOf(video).handleSignal as (m: unknown) => void).call(video, { type: "ms:new-producer", ...msg });
}

const queuedIds = (internals: Internals) =>
  (internals.queuedProducers as Array<{ producerId: string }>).map((q) => q.producerId);

// ── Tests ────────────────────────────────────────────────────────────────────

describe("no hooks, or mode off: exactly as before", () => {
  it.each([null, "off"] as const)("publishes without a hook, a codec or a check (%s)", async (mode) => {
    const hooks = mode ? fakeHooks(mode) : null;
    const { video, produce, options } = sendSession(hooks);
    await video.startScreenShare(fakeStream(fakeTrack("video"), fakeTrack("audio")));
    expect(produce).toHaveBeenCalledTimes(2);
    for (const i of [0, 1]) {
      expect(options(i)).not.toHaveProperty("onRtpSender");
      expect(options(i)).not.toHaveProperty("codec");
      expect(options(i).appData).toEqual({ source: "screen" });
    }
    video.stopScreenShare();
    if (hooks) {
      expect(hooks.prepareSend).not.toHaveBeenCalled();
      expect(hooks.attachSender).not.toHaveBeenCalled();
      expect(hooks.endSend).not.toHaveBeenCalled();
    }
  });

  it.each([null, "off"] as const)("creates transports without additionalSettings (%s)", async (mode) => {
    const video = new MediasoupVideo();
    video.setMediaE2ee(mode ? fakeHooks(mode) : null);
    const { send, recv } = await createTransports(video, transportFactory());
    expect(send).not.toHaveProperty("additionalSettings");
    expect(recv).not.toHaveProperty("additionalSettings");
  });

  it.each([null, "off"] as const)("consumes with the SFU's options as they are, unchecked (%s)", async (mode) => {
    const hooks = mode ? fakeHooks(mode) : null;
    const { video, recvTransport } = recvSession(hooks);
    const added = vi.fn();
    video.on("trackAdded", added);
    announce(video, { peerId: "bob", producerId: "share", source: "screen" });
    expect(video.getPendingTransmissions().get("bob")).toBe("share");
    await consume(video, "bob", "cam-bob", "camera");
    expect((recvTransport.consume.mock.calls[0] as unknown[])[0]).toEqual({ producerId: "cam-bob", kind: "video" });
    expect(added).toHaveBeenCalledTimes(1);
    if (hooks) {
      expect(hooks.receiveReadyCalls).not.toHaveBeenCalled();
      expect(hooks.attachReceiver).not.toHaveBeenCalled();
    }
  });
});

describe("transport settings", () => {
  it("each transport asks for its own direction's, and gets exactly that", async () => {
    const video = new MediasoupVideo();
    const hooks = fakeHooks("enforce");
    // Told apart, so each answer can be seen landing on its own transport.
    hooks.transportSettings.mockImplementation(
      (direction: "send" | "recv") =>
        ({ encodedInsertableStreams: true, ...(direction === "send" ? { sendSide: true } : { recvSide: true }) }) as
          unknown as Partial<RTCConfiguration>
    );
    video.setMediaE2ee(hooks);
    const { send, recv } = await createTransports(video, transportFactory());
    expect(hooks.transportSettings.mock.calls).toEqual([["send"], ["recv"]]);
    expect(send.additionalSettings).toEqual({ encodedInsertableStreams: true, sendSide: true });
    expect(recv.additionalSettings).toEqual({ encodedInsertableStreams: true, recvSide: true });
  });

  it("enforce's settings reach both, in place of whatever the SFU put in its options", async () => {
    const video = new MediasoupVideo();
    video.setMediaE2ee(fakeHooks("enforce"));
    const f = transportFactory({ id: "t", additionalSettings: { encodedInsertableStreams: false } });
    const { send, recv } = await createTransports(video, f);
    for (const opts of [send, recv]) {
      expect(opts.additionalSettings).toEqual({ encodedInsertableStreams: true });
      // The relay servers the app sets are still there beside them.
      expect(opts).toHaveProperty("iceServers");
      expect(opts.id).toBe("t");
    }
  });

  it.each(["enforce", "unsupported"] as const)(
    "a handler that never offers the sender or receiver gets none, in either direction (%s)",
    async (mode) => {
      const video = new MediasoupVideo();
      const hooks = fakeHooks(mode);
      video.setMediaE2ee(hooks);
      // Not even what the SFU sends: no frame may be held for a transform that never comes.
      const f = transportFactory({ id: "t", additionalSettings: { encodedInsertableStreams: true } });
      Object.assign(f.device, { handlerName: "Chrome74" });
      const { send, recv } = await createTransports(video, f);
      expect(send.additionalSettings).toEqual({});
      expect(recv.additionalSettings).toEqual({});
      expect(hooks.transportSettings).not.toHaveBeenCalled();
    }
  );
});

describe("producing", () => {
  it("prepareSend false: nothing is produced, and the user is told why", async () => {
    const hooks = fakeHooks("enforce");
    hooks.prepareSend.mockResolvedValue(false);
    const { video, internals, produce } = sendSession(hooks);
    const publishing = video.startCamera(fakeStream(fakeTrack("video")));
    await expect(publishing).rejects.toBeInstanceOf(MediaE2eeRefusedError);
    await expect(publishing).rejects.toThrow(MEDIA_E2EE_SEND_REFUSED);
    expect(produce).not.toHaveBeenCalled();
    expect(hooks.endSend).not.toHaveBeenCalled();
    expect((internals.producers as Map<string, unknown>).size).toBe(0);
  });

  it("a refused screen-share sound fails the whole share and ends the video's stream", async () => {
    const hooks = fakeHooks("enforce");
    hooks.prepareSend.mockImplementation(async (kind: MediaKind) => kind !== "screen-audio");
    const { video, internals, produce, signals } = sendSession(hooks);
    await expect(
      video.startScreenShare(fakeStream(fakeTrack("video"), fakeTrack("audio")))
    ).rejects.toBeInstanceOf(MediaE2eeRefusedError);
    expect(produce).toHaveBeenCalledTimes(1);
    expect(signals).toContainEqual({ type: "ms:close-producer", producerId: "p1" });
    expect(ended(hooks)).toEqual(["screen"]);
    expect((internals.producers as Map<string, unknown>).size).toBe(0);
  });

  it("attaches each sender with its kind: camera, screen, screen-audio", async () => {
    const hooks = fakeHooks("enforce");
    const { video, senders } = sendSession(hooks);
    await video.startCamera(fakeStream(fakeTrack("video")));
    await video.startScreenShare(fakeStream(fakeTrack("video"), fakeTrack("audio")));
    expect(hooks.prepareSend.mock.calls).toEqual([["camera"], ["screen"], ["screen-audio"]]);
    expect(hooks.attachSender.mock.calls).toEqual([
      [senders[0], "camera"],
      [senders[1], "screen"],
      [senders[2], "screen-audio"],
    ]);
  });

  it("produces only once prepareSend has resolved", async () => {
    const hooks = fakeHooks("enforce");
    let release!: (ok: boolean) => void;
    hooks.prepareSend.mockReturnValue(new Promise<boolean>((r) => (release = r)));
    const { video, produce } = sendSession(hooks);
    const publishing = video.startCamera(fakeStream(fakeTrack("video")));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(produce).not.toHaveBeenCalled();
    release(true);
    await publishing;
    expect(produce).toHaveBeenCalledTimes(1);
  });

  it("a session left while prepareSend waited publishes nothing, and ends the stream it prepared", async () => {
    const hooks = fakeHooks("enforce");
    let release!: (ok: boolean) => void;
    hooks.prepareSend.mockReturnValue(new Promise<boolean>((r) => (release = r)));
    const { video, produce } = sendSession(hooks);
    const publishing = video.startCamera(fakeStream(fakeTrack("video")));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    video.leave();
    release(true);
    await expect(publishing).rejects.toThrow();
    expect(produce).not.toHaveBeenCalled();
    expect(ended(hooks)).toEqual(["camera"]);
  });

  it("pins VP8 for video in enforce, and leaves audio to its default", async () => {
    const { video, options } = sendSession(fakeHooks("enforce"));
    await video.startCamera(fakeStream(fakeTrack("video")));
    await video.startScreenShare(fakeStream(fakeTrack("video"), fakeTrack("audio")));
    expect(options(0).codec).toBe(VP8);
    expect(options(1).codec).toBe(VP8);
    expect(options(2)).not.toHaveProperty("codec");
    // Camera levels are untouched by the pin.
    expect(options(0).encodings).toHaveLength(3);
  });

  it("refuses to publish in enforce when the device has no VP8", async () => {
    const hooks = fakeHooks("enforce");
    const { video, produce } = sendSession(hooks, { codecs: [OPUS, H264] });
    await expect(video.startCamera(fakeStream(fakeTrack("video")))).rejects.toThrow(MEDIA_E2EE_NO_VP8);
    expect(hooks.prepareSend).not.toHaveBeenCalled();
    expect(produce).not.toHaveBeenCalled();
  });

  it.each([
    ["unsupported", undefined],
    ["enforce", "Chrome74"],
  ] as const)("refuses in %s mode on handler %s, before asking anything", async (mode, handlerName) => {
    const hooks = fakeHooks(mode);
    const { video, produce } = sendSession(hooks, { handlerName });
    await expect(video.startCamera(fakeStream(fakeTrack("video")))).rejects.toBeInstanceOf(MediaE2eeRefusedError);
    expect(hooks.prepareSend).not.toHaveBeenCalled();
    expect(produce).not.toHaveBeenCalled();
  });
});

describe("fail closed on the send side", () => {
  it("an attachSender that throws takes the track off the sender and refuses the produce", async () => {
    const hooks = fakeHooks("enforce");
    hooks.attachSender.mockImplementation(() => {
      throw new Error("no worker");
    });
    const { video, internals, senders, signals, producers } = sendSession(hooks);
    await expect(video.startCamera(fakeStream(fakeTrack("video")))).rejects.toBeInstanceOf(MediaE2eeRefusedError);
    expect(senders[0].replaceTrack).toHaveBeenCalledWith(null);
    // This fake resolves the produce anyway; it is closed again at once.
    expect(producers[0].close).toHaveBeenCalled();
    expect(signals).toContainEqual({ type: "ms:close-producer", producerId: "p1" });
    expect(ended(hooks)).toEqual(["camera"]);
    expect((internals.producers as Map<string, unknown>).size).toBe(0);
  });

  it("a produce whose handler never called onRtpSender is refused in enforce", async () => {
    const hooks = fakeHooks("enforce");
    const { video, producers } = sendSession(hooks, { callsOnRtpSender: false });
    await expect(video.startCamera(fakeStream(fakeTrack("video")))).rejects.toBeInstanceOf(MediaE2eeRefusedError);
    expect(producers[0].close).toHaveBeenCalled();
    expect(ended(hooks)).toEqual(["camera"]);
  });

  it("the transport's produce listener refuses an unattached sender before asking the SFU", async () => {
    const video = new MediasoupVideo();
    const f = transportFactory();
    await createTransports(video, f);
    const onProduce = f.listeners.get("produce")!;

    for (const e2ee of [
      { attached: false },
      { attached: true, error: new Error("boom") },
    ]) {
      const callback = vi.fn();
      const errback = vi.fn();
      await onProduce({ kind: "video", rtpParameters: {}, appData: { source: "camera", e2ee } }, callback, errback);
      expect(callback).not.toHaveBeenCalled();
      expect(errback.mock.calls[0][0]).toBeInstanceOf(MediaE2eeRefusedError);
    }
    expect(f.asked).toEqual(["ms:create-transport", "ms:create-transport"]);

    // Attached, or no encryption in play: produced as ever.
    for (const appData of [{ source: "camera", e2ee: { attached: true } }, { source: "camera" }]) {
      const callback = vi.fn();
      await onProduce({ kind: "video", rtpParameters: {}, appData }, callback, vi.fn());
      expect(callback).toHaveBeenCalledWith({ id: "srv-1" });
    }
  });

  it("a throw from attachSender inside a real produce fails it as a refusal", async () => {
    const hooks = fakeHooks("enforce");
    hooks.attachSender.mockImplementation(() => {
      throw new Error("no worker");
    });
    const { video, internals, transport } = sendSession(hooks);
    // This session's own produce listener, on a transport made the real way.
    const f = transportFactory();
    const device = internals.device;
    await createTransports(video, f);
    internals.device = device;
    internals.sendTransport = transport;
    const onProduce = f.listeners.get("produce")!;
    // As mediasoup-client does: onRtpSender, then the produce listener,
    // whose errback rejects the produce.
    transport.produce.mockImplementation(async (o: ProduceOptions) => {
      o.onRtpSender?.({ replaceTrack: vi.fn(async () => {}) } as unknown as RTCRtpSender);
      return new Promise((resolve, reject) => {
        void onProduce({ kind: o.track.kind, rtpParameters: {}, appData: o.appData }, resolve, reject);
      });
    });
    const publishing = video.startCamera(fakeStream(fakeTrack("video")));
    await expect(publishing).rejects.toBeInstanceOf(MediaE2eeRefusedError);
    await expect(publishing).rejects.toThrow(MEDIA_E2EE_SEND_REFUSED);
    expect(ended(hooks)).toEqual(["camera"]);
  });
});

describe("endSend: once per successful prepareSend, on every close path", () => {
  async function published() {
    const hooks = fakeHooks("enforce");
    const s = sendSession(hooks);
    const camera = fakeStream(fakeTrack("video"));
    const share = fakeStream(fakeTrack("video"), fakeTrack("audio"));
    await s.video.startCamera(camera);
    await s.video.startScreenShare(share);
    expect(hooks.endSend).not.toHaveBeenCalled();
    return { ...s, hooks, camera, share };
  }

  it("stopCamera and stopScreenShare", async () => {
    const { video, hooks } = await published();
    video.stopCamera();
    expect(ended(hooks)).toEqual(["camera"]);
    video.stopScreenShare();
    video.stopScreenShare();
    expect(ended(hooks)).toEqual(["camera", "screen", "screen-audio"]);
  });

  it("a track ending", async () => {
    const { hooks, producers } = await published();
    const trackended = producers[0].on.mock.calls.find((c) => c[0] === "trackended")![1] as () => void;
    trackended();
    trackended();
    expect(ended(hooks)).toEqual(["camera"]);
  });

  it("leave", async () => {
    const { video, hooks } = await published();
    video.leave();
    video.leave();
    expect(ended(hooks)).toEqual(["camera", "screen", "screen-audio"]);
  });

  it("a send transport rebuilt, whose republish prepares again", async () => {
    const { video, internals, hooks, transport } = await published();
    (internals.rebuildSendTransport as () => void).call(video);
    expect(transport.close).toHaveBeenCalled();
    expect(ended(hooks)).toEqual(["camera", "screen", "screen-audio"]);
    // The republish finds a transport again (ensureSendTransport is faked).
    internals.sendTransport = transport;
    await vi.waitFor(() => expect(hooks.attachSender).toHaveBeenCalledTimes(6));
    expect(hooks.prepareSend).toHaveBeenCalledTimes(6);
    video.leave();
    expect(hooks.endSend).toHaveBeenCalledTimes(6);
  });

  it("a produce that fails after prepareSend", async () => {
    const { video, hooks, produce } = await published();
    video.stopCamera();
    hooks.endSend.mockClear();
    produce.mockRejectedValueOnce(new Error("SFU said no"));
    await expect(video.startCamera(fakeStream(fakeTrack("video")))).rejects.toThrow("SFU said no");
    expect(ended(hooks)).toEqual(["camera"]);
  });

  it("a screen share whose sound fails after its video was produced", async () => {
    const hooks = fakeHooks("enforce");
    const { video, produce } = sendSession(hooks);
    const real = produce.getMockImplementation()!;
    produce.mockImplementation(async (o: ProduceOptions) => {
      if (o.track.kind === "audio") throw new Error("audio failed");
      return real(o);
    });
    await expect(video.startScreenShare(fakeStream(fakeTrack("video"), fakeTrack("audio")))).rejects.toThrow(
      "audio failed"
    );
    expect(ended(hooks)).toEqual(["screen", "screen-audio"]);
    video.leave();
    expect(hooks.endSend).toHaveBeenCalledTimes(2);
  });

  it("a rejoin, whose republish goes through the hooks again", async () => {
    const { video, internals, hooks, produce, transport } = await published();
    const device = internals.device;
    internals.currentRoomCode = "room";
    internals.currentPeerId = "me";
    internals.sessionIsLive = () => false;
    internals.join = vi.fn(async () => {
      internals.device = device;
      internals.sendTransport = transport;
    });
    await (internals.attemptRejoin as (g: number) => Promise<void>)(internals.joinGeneration as number);
    expect(ended(hooks)).toEqual(["camera", "screen", "screen-audio"]);
    expect(hooks.prepareSend).toHaveBeenCalledTimes(6);
    expect(hooks.attachSender).toHaveBeenCalledTimes(6);
    expect(produce).toHaveBeenCalledTimes(6);
  });
});

describe("republishSources", () => {
  it("closes every producer and publishes the same tracks again, each with a new prepareSend", async () => {
    const hooks = fakeHooks("enforce");
    const { video, internals, produce, signals, options } = sendSession(hooks);
    const camera = fakeStream(fakeTrack("video"));
    const share = fakeStream(fakeTrack("video"), fakeTrack("audio"));
    await video.startCamera(camera);
    await video.startScreenShare(share);
    const removed = vi.fn();
    video.on("trackRemoved", removed);

    await video.republishSources();

    const closed = signals.filter((m) => m.type === "ms:close-producer").map((m) => m.producerId);
    expect(closed.sort()).toEqual(["p1", "p2", "p3"]);
    expect(ended(hooks)).toEqual(["camera", "screen", "screen-audio"]);
    expect(hooks.prepareSend).toHaveBeenCalledTimes(6);
    expect(hooks.attachSender).toHaveBeenCalledTimes(6);
    expect(produce).toHaveBeenCalledTimes(6);
    // The same tracks, still running, and nothing told the app they ended.
    expect(options(3).track).toBe(camera.getVideoTracks()[0]);
    expect(options(4).track).toBe(share.getVideoTracks()[0]);
    expect(options(5).track).toBe(share.getAudioTracks()[0]);
    for (const t of [...camera.getTracks(), ...share.getTracks()]) expect(t.stop).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
    const live = internals.producers as Map<string, Array<{ producer: { id: string } }>>;
    expect(live.get("camera")!.map((p) => p.producer.id)).toEqual(["p4"]);
    expect(live.get("screen")!.map((p) => p.producer.id)).toEqual(["p5", "p6"]);
  });

  it("a source that can no longer be sent encrypted is turned off, not left looking live", async () => {
    const hooks = fakeHooks("enforce");
    const { video, internals } = sendSession(hooks);
    const camera = fakeStream(fakeTrack("video"));
    await video.startCamera(camera);
    hooks.prepareSend.mockResolvedValue(false);
    const removed = vi.fn();
    const errors = vi.fn();
    video.on("trackRemoved", removed);
    video.on("error", errors);

    await video.republishSources();

    expect(removed).toHaveBeenCalledWith("local", "camera", "video");
    expect(errors.mock.calls[0][0]).toBeInstanceOf(MediaE2eeRefusedError);
    expect(camera.getTracks()[0].stop).toHaveBeenCalled();
    expect((internals.producers as Map<string, unknown>).size).toBe(0);
    expect(hooks.endSend).toHaveBeenCalledTimes(1);
  });

  it("does nothing with no session", async () => {
    const video = new MediasoupVideo();
    video.setMediaE2ee(fakeHooks("enforce"));
    await expect(video.republishSources()).resolves.toBeUndefined();
  });
});

describe("consuming", () => {
  it("attaches each receiver with the sender's peer and the kind: camera, screen, screen-audio", async () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, receivers } = recvSession(hooks, { "share-audio": "audio" });
    await consume(video, "bob", "cam", "camera");
    await consume(video, "bob", "share-video", "screen");
    await consume(video, "bob", "share-audio", "screen");
    expect(hooks.attachReceiver.mock.calls).toEqual([
      [receivers[0], "bob", "camera"],
      [receivers[1], "bob", "screen"],
      [receivers[2], "bob", "screen-audio"],
    ]);
  });

  it("a camera the SFU reports as audio is still a camera", async () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video } = recvSession(hooks, { cam: "audio" });
    await consume(video, "bob", "cam", "camera");
    expect(hooks.attachReceiver.mock.calls[0][2]).toBe("camera");
  });

  it.each(["throws", "is never called"] as const)(
    "in enforce, a receiver whose attach %s never reaches the app",
    async (failure) => {
      const hooks = fakeHooks("enforce", { allReady: true });
      if (failure === "throws") {
        hooks.attachReceiver.mockImplementation(() => {
          throw new Error("no worker");
        });
      }
      const { video, internals, consumers, signals, recvTransport } = recvSession(hooks);
      if (failure === "is never called") recvTransport.callsOnRtpReceiver = false;
      const added = vi.fn();
      video.on("trackAdded", added);
      await consume(video, "bob", "cam", "camera");
      expect(consumers[0].close).toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
      expect((internals.consumers as Map<string, unknown>).size).toBe(0);
      expect(signals).toContainEqual({ type: "ms:close-consumer", producerId: "cam" });
      expect(signals).not.toContainEqual({ type: "ms:resume-consumer", producerId: "cam" });
      // Held, for when the worker is back.
      expect(queuedIds(internals)).toEqual(["cam"]);
    }
  );

  it.each(["camera", "screen"] as const)(
    "on a handler that never offers the receiver, a %s is never consumed in plain, by any path",
    async (source) => {
      const hooks = fakeHooks("enforce", { allReady: true });
      const { video, internals, recvTransport, asked } = recvSession(hooks);
      internals.device = { recvRtpCapabilities: {}, handlerName: "Chrome74" };
      const added = vi.fn();
      video.on("trackAdded", added);
      // Straight to the consume, as an unpark, a stall or a rebuild goes.
      await consume(video, "bob", "p", source);
      expect(recvTransport.consume).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
      // A camera is held before the SFU is asked; a share once its kind is known.
      expect(asked).toEqual(source === "camera" ? [] : ["p"]);
      expect(queuedIds(internals)).toEqual(["p"]);
    }
  );
});

describe("producers held back until receiveReady", () => {
  it("a camera waits for its epoch, and comes in on recheckProducers", () => {
    const hooks = fakeHooks("enforce");
    const { video, internals } = recvSession(hooks);
    const retry = vi.fn(async () => {});
    internals.consumeProducerWithRetry = retry;

    announce(video, { peerId: "bob", producerId: "cam", source: "camera" });
    expect(retry).not.toHaveBeenCalled();
    expect(hooks.receiveReadyCalls).toHaveBeenCalledWith("bob", "camera");

    video.recheckProducers();
    expect(retry).not.toHaveBeenCalled();

    hooks.ready.add("bob/camera");
    video.recheckProducers();
    expect(retry).toHaveBeenCalledWith("bob", "cam", "camera");
    expect(queuedIds(internals)).toEqual([]);
  });

  it("the roster check still comes first", () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, internals } = recvSession(hooks);
    const retry = vi.fn(async () => {});
    internals.consumeProducerWithRetry = retry;
    let admitted = false;
    video.setCallPeerAdmission(() => admitted);
    announce(video, { peerId: "bob", producerId: "cam", source: "camera" });
    video.recheckProducers();
    expect(retry).not.toHaveBeenCalled();
    admitted = true;
    video.retryDeferredProducers();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("a screen share not ready gets no tile, so it cannot be clicked", () => {
    const hooks = fakeHooks("enforce");
    const { video } = recvSession(hooks);
    const available = vi.fn();
    video.on("transmissionAvailable", available);

    announce(video, { peerId: "bob", producerId: "share", source: "screen" });
    expect(hooks.receiveReadyCalls).toHaveBeenCalledWith("bob", "screen");
    expect(available).not.toHaveBeenCalled();
    expect(video.getPendingTransmissions().size).toBe(0);

    hooks.ready.add("bob/screen");
    video.recheckProducers();
    expect(available).toHaveBeenCalledWith("bob", "share", false);
  });

  it("a share's sound has its own readiness, checked once the SFU says which producer it is", async () => {
    const hooks = fakeHooks("enforce");
    hooks.ready.add("bob/screen");
    const { video, internals, recvTransport, signals } = recvSession(hooks, { "share-audio": "audio" });

    announce(video, { peerId: "bob", producerId: "share-video", source: "screen" });
    announce(video, { peerId: "bob", producerId: "share-audio", source: "screen" });
    await video.watchTransmission("bob", "share-video");

    // The video plays; the sound was asked for, found not ready, and given back.
    expect(recvTransport.consume).toHaveBeenCalledTimes(1);
    expect(signals).toContainEqual({ type: "ms:close-consumer", producerId: "share-audio" });
    expect(internals.queuedProducers).toEqual([
      expect.objectContaining({ producerId: "share-audio", kind: "audio" }),
    ]);

    // Rechecked while still not ready: held again, against its own kind.
    video.recheckProducers();
    expect(hooks.receiveReadyCalls).toHaveBeenLastCalledWith("bob", "screen-audio");
    expect(recvTransport.consume).toHaveBeenCalledTimes(1);

    hooks.ready.add("bob/screen-audio");
    video.recheckProducers();
    await vi.waitFor(() => expect(recvTransport.consume).toHaveBeenCalledTimes(2));
    expect(hooks.attachReceiver.mock.calls.map((c) => c[2])).toEqual(["screen", "screen-audio"]);
  });

  it("a camera no longer decryptable is not consumed again (unpark, stall, rebuild), nor asked of the SFU", async () => {
    const hooks = fakeHooks("enforce");
    const { video, internals, asked } = recvSession(hooks);
    await consume(video, "bob", "cam", "camera");
    expect(asked).toEqual([]);
    expect(queuedIds(internals)).toEqual(["cam"]);
    // Asked again: still one entry.
    await consume(video, "bob", "cam", "camera");
    expect(queuedIds(internals)).toEqual(["cam"]);
  });

  it("a held producer that closes, or whose peer leaves, is forgotten", () => {
    const { video, internals } = recvSession(fakeHooks("enforce"));
    announce(video, { peerId: "bob", producerId: "cam-b", source: "camera" });
    announce(video, { peerId: "carol", producerId: "cam-c", source: "camera" });
    expect(queuedIds(internals)).toEqual(["cam-b", "cam-c"]);
    const signal = internals.handleSignal as (m: unknown) => void;
    signal.call(video, { type: "ms:producer-closed", peerId: "bob", producerId: "cam-b", source: "camera", kind: "video" });
    signal.call(video, { type: "ms:peer-left", peerId: "carol" });
    expect(queuedIds(internals)).toEqual([]);
  });

  it("unsupported holds everything, even what the session calls ready", async () => {
    const hooks = fakeHooks("unsupported", { allReady: true });
    const { video, internals, asked } = recvSession(hooks);
    const retry = vi.fn(async () => {});
    internals.consumeProducerWithRetry = retry;
    announce(video, { peerId: "bob", producerId: "cam", source: "camera" });
    announce(video, { peerId: "bob", producerId: "share", source: "screen" });
    expect(retry).not.toHaveBeenCalled();
    expect(video.getPendingTransmissions().size).toBe(0);
    await consume(video, "bob", "share-2", "screen");
    expect(asked).toEqual(["share-2"]);
    expect(queuedIds(internals)).toEqual(["cam", "share", "share-2"]);
  });

  it("enforce on a handler that never offers the receiver holds everything", () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, internals } = recvSession(hooks);
    internals.device = { recvRtpCapabilities: {}, handlerName: "Chrome74" };
    const retry = vi.fn(async () => {});
    internals.consumeProducerWithRetry = retry;
    announce(video, { peerId: "bob", producerId: "cam", source: "camera" });
    expect(retry).not.toHaveBeenCalled();
  });

  it("a resume's announcement carries the kind it knows", () => {
    const hooks = fakeHooks("enforce");
    hooks.ready.add("bob/screen");
    const { video, internals } = recvSession(hooks);
    (internals.reconcileResumed as (s: unknown) => void).call(video, {
      producers: [{ producerId: "share-audio", peerId: "bob", source: "screen", kind: "audio" }],
      peers: ["bob"],
      own: [],
    });
    expect(hooks.receiveReadyCalls).toHaveBeenCalledWith("bob", "screen-audio");
    expect(video.getPendingTransmissions().size).toBe(0);
  });
});

describe("rebuildReceiving: a dead worker's receivers are replaced", () => {
  /** A session receiving bob's camera and watching his share (video and sound). */
  async function receiving(hooks: FakeHooks) {
    const s = recvSession(hooks, { "share-audio": "audio" });
    // A rebuilt transport comes back on the next consume.
    s.internals.ensureRecvTransport = async () => {
      s.internals.recvTransport ??= s.recvTransport;
    };
    const real = s.internals.rebuildRecvTransport as () => void;
    const rebuild = vi.fn(() => real.call(s.video));
    s.internals.rebuildRecvTransport = rebuild;
    announce(s.video, { peerId: "bob", producerId: "cam", source: "camera" });
    announce(s.video, { peerId: "bob", producerId: "share-video", source: "screen" });
    announce(s.video, { peerId: "bob", producerId: "share-audio", source: "screen" });
    await s.video.watchTransmission("bob", "share-video");
    await vi.waitFor(() => expect(s.recvTransport.consume).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(s.internals.inflightConsumes).toEqual(new Map()));
    hooks.attachReceiver.mockClear();
    s.recvTransport.consume.mockClear();
    return { ...s, rebuild };
  }

  const kindsAttached = (hooks: FakeHooks) => hooks.attachReceiver.mock.calls.map((c) => c[2]).sort();

  it("consumes every camera and watched share again, each with a receiver attached afresh", async () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, consumers, recvTransport, rebuild } = await receiving(hooks);
    const removed = vi.fn();
    const added = vi.fn();
    video.on("trackRemoved", removed);
    video.on("trackAdded", added);

    video.rebuildReceiving();

    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(recvTransport.close).toHaveBeenCalledTimes(1);
    for (const c of consumers.slice(0, 3)) expect(c.close).toHaveBeenCalled();
    await vi.waitFor(() => expect(recvTransport.consume).toHaveBeenCalledTimes(3));
    expect(kindsAttached(hooks)).toEqual(["camera", "screen", "screen-audio"]);
    expect(hooks.attachReceiver.mock.calls.every((c) => c[1] === "bob")).toBe(true);
    // The app keeps each last track until its replacement arrives.
    expect(removed).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(added).toHaveBeenCalledTimes(3));
  });

  it("holds what is not ready yet, as any consume would", async () => {
    const hooks = fakeHooks("enforce");
    for (const k of ["camera", "screen", "screen-audio"]) hooks.ready.add(`bob/${k}`);
    const { video, internals, recvTransport } = await receiving(hooks);
    hooks.ready.delete("bob/camera");

    video.rebuildReceiving();

    await vi.waitFor(() => expect(recvTransport.consume).toHaveBeenCalledTimes(2));
    expect(kindsAttached(hooks)).toEqual(["screen", "screen-audio"]);
    expect(queuedIds(internals)).toEqual(["cam"]);
    hooks.ready.add("bob/camera");
    video.recheckProducers();
    await vi.waitFor(() => expect(recvTransport.consume).toHaveBeenCalledTimes(3));
  });

  it("does nothing outside a session", () => {
    const video = new MediasoupVideo();
    const internals = internalsOf(video);
    const rebuild = vi.fn();
    internals.rebuildRecvTransport = rebuild;
    video.setMediaE2ee(fakeHooks("enforce"));
    video.rebuildReceiving();
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("waits for consumes already out, then rebuilds once for every call made meanwhile", async () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, internals, rebuild, recvTransport } = await receiving(hooks);
    let answer!: () => void;
    const request = internals.request as (m: { producerId: string }) => Promise<unknown>;
    let held = false;
    // Only the first ask for carol's camera is kept waiting.
    internals.request = (m: { producerId: string }) => {
      if (m.producerId !== "cam-2" || held) return request(m);
      held = true;
      return new Promise((r) => (answer = () => r(request(m))));
    };
    const out = consume(video, "carol", "cam-2", "camera");
    for (let i = 0; i < 5; i++) await Promise.resolve();

    video.rebuildReceiving();
    video.rebuildReceiving();
    expect(rebuild).not.toHaveBeenCalled();

    answer();
    await out;
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledTimes(1));
    // carol's camera, landed before the rebuild, is consumed again with the rest.
    await vi.waitFor(() => expect(recvTransport.consume).toHaveBeenCalledTimes(5));
    expect(hooks.attachReceiver.mock.calls.filter((c) => c[1] === "carol")).toHaveLength(2);
    await vi.waitFor(() => expect(internals.receivingRebuild).toBeNull());
    video.rebuildReceiving();
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("waits for a rejoin under way, then rebuilds what it brought back", async () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, internals, rebuild } = await receiving(hooks);
    let finish!: () => void;
    internals.rejoinP = new Promise<void>((r) => (finish = r));

    video.rebuildReceiving();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(rebuild).not.toHaveBeenCalled();

    // As attemptRejoin's finally does, before its promise settles.
    internals.rejoinP = null;
    finish();
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledTimes(1));
  });

  it("a session left while it waited is not rebuilt", async () => {
    const hooks = fakeHooks("enforce", { allReady: true });
    const { video, internals, rebuild } = await receiving(hooks);
    let finish!: () => void;
    internals.rejoinP = new Promise<void>((r) => (finish = r));
    video.rebuildReceiving();
    internals.sfuWs = { readyState: WebSocket.OPEN, close: () => {} };
    video.leave();
    internals.rejoinP = null;
    finish();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(rebuild).not.toHaveBeenCalled();
  });
});

describe("hooks set mid-session", () => {
  it("rebuild both transports, so nothing made before goes on without them", () => {
    const { video, internals } = recvSession(null);
    const rebuildSend = vi.fn();
    const rebuildRecv = vi.fn();
    internals.rebuildSendTransport = rebuildSend;
    internals.rebuildRecvTransport = rebuildRecv;
    const hooks = fakeHooks("enforce");
    video.setMediaE2ee(hooks);
    expect(rebuildSend).toHaveBeenCalledTimes(1);
    expect(rebuildRecv).toHaveBeenCalledTimes(1);
    // The same hooks again change nothing.
    video.setMediaE2ee(hooks);
    expect(rebuildSend).toHaveBeenCalledTimes(1);
  });

  it("before join, are only kept", () => {
    const video = new MediasoupVideo();
    const internals = internalsOf(video);
    const rebuildSend = vi.fn();
    internals.rebuildSendTransport = rebuildSend;
    video.setMediaE2ee(fakeHooks("enforce"));
    expect(rebuildSend).not.toHaveBeenCalled();
  });
});
