/**
 * What the viewer's screen says of a share, against what the SFU has: the
 * SFU client and the app each keep their own copy, and every case here once
 * left them apart - a tile with no share behind it, or a share with no tile.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ state: {} as any, chime: vi.fn() }));
vi.mock("./transport.svelte", () => ({
  transportState: h.state,
  _transport: { selfId: () => "me", peers: () => [], broadcast() {}, send() {}, isSecureRoom: () => false, sendRoom() {} },
  _forgetWatched: (p: string) => { const n = new Map(h.state.watchingTransmissions); n.delete(p); h.state.watchingTransmissions = n; },
}));
vi.mock("$lib/sounds", () => ({
  playTransmissionEndedSound() {}, playScreenShareStartSound: h.chime, playTransmissionJoinSound() {}, playTransmissionLeaveSound() {},
}));

class FakeWs {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static made: FakeWs[] = [];
  readyState = 1; sent: any[] = [];
  onopen: any; onmessage: any; onclose: any; onerror: any;
  constructor(public url = "") { FakeWs.made.push(this); }
  send(m: string) { this.sent.push(JSON.parse(m)); }
  close() { this.readyState = 3; }
}
const tick = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/** Real MediasoupVideo + real transmission.svelte wiring; only the socket and WebRTC are fake. */
async function app() {
  vi.resetModules();
  const { MediasoupVideo } = await import("./mediasoup");
  const tx = await import("./transmission.svelte");
  const video = new MediasoupVideo();
  tx.initTransmission(video);
  const i = video as any;
  const ws = new FakeWs();
  Object.assign(i, { sfuWs: ws, device: { recvRtpCapabilities: {}, rtpCapabilities: { codecs: [] } }, currentRoomCode: "room", currentPeerId: "me" });
  let n = 0;
  i.recvTransport = { connectionState: "connected", close() {}, consume: async (o: any) => {
    const c: any = { id: `c${++n}`, producerId: o.producerId, kind: o.kind, track: { id: `t${n}`, kind: o.kind }, closed: false, on() {}, close() { c.closed = true; } };
    return c;
  } };
  /** What the SFU still holds; a consume of anything else is answered consume-failed, as sfu/index.ts does. */
  const live = new Map<string, "video" | "audio">();
  const pump = async () => {
    for (let k = 0; k < 5; k++) {
      await tick();
      for (const m of ws.sent.splice(0)) if (m.type === "ms:consume") {
        i.handleSignal(live.has(m.producerId)
          ? { type: "ms:consumer-options", requestId: m.requestId, peerId: "sharer", source: "screen", options: { id: "x", producerId: m.producerId, kind: live.get(m.producerId) } }
          : { type: "ms:consume-failed", requestId: m.requestId, producerId: m.producerId });
      }
    }
  };
  const start = (id: string, kind: "video" | "audio" = "video") => { live.set(id, kind); i.handleSignal({ type: "ms:new-producer", peerId: "sharer", producerId: id, source: "screen" }); };
  const stop = (id: string, extra = {}) => { const kind = live.get(id) ?? "video"; live.delete(id); i.handleSignal({ type: "ms:producer-closed", peerId: "sharer", producerId: id, source: "screen", kind, ...extra }); };
  const watch = async () => { const p = tx.watchTransmission("sharer", h.state.pendingTransmissions.get("sharer")).catch((e: Error) => e); await pump(); return p; };
  return { video, i, ws, tx, live, start, stop, watch, pump };
}
const ui = () => ({ tile: h.state.pendingTransmissions.has("sharer"), watching: h.state.watchingTransmissions.has("sharer"), picture: !!h.state.participants.get("sharer")?.screenTrack });
const NOTHING = { tile: false, watching: false, picture: false };

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeWs);
  Object.assign(h.state, { participants: new Map(), pendingTransmissions: new Map(), watchingTransmissions: new Map(), transmissionViewers: new Map(), inCall: true, screenSharing: false, localScreenStream: null, roomCode: "room", callRoomCode: "room", error: null });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a share that is over leaves nothing behind", () => {
  it("watch, then the share ends", async () => {
    const a = await app(); a.start("v1"); expect(ui().tile).toBe(true);
    await a.watch(); expect(ui()).toEqual({ tile: false, watching: true, picture: true });
    a.stop("v1"); expect(ui()).toEqual(NOTHING);
  });
  it("never watched, then the share ends", async () => {
    const a = await app(); a.start("v1"); a.stop("v1"); expect(ui()).toEqual(NOTHING);
  });
  it("watch, stop watching, then the share ends", async () => {
    const a = await app(); a.start("v1"); await a.watch(); a.tx.stopWatchingTransmission("sharer");
    a.stop("v1"); expect(ui()).toEqual(NOTHING);
  });
  it("...and clicking a tile left over from it takes it away", async () => {
    const a = await app(); a.start("v1"); await a.watch(); a.tx.stopWatchingTransmission("sharer"); a.stop("v1");
    await a.watch(); expect(ui()).toEqual(NOTHING);
  });
  it("watch, stop watching, share ends while the viewer's SFU session is rebuilt", async () => {
    const a = await app(); a.start("v1"); await a.watch(); a.tx.stopWatchingTransmission("sharer");
    a.live.clear(); a.i.join = async () => {}; a.i.sessionIsLive = () => false;
    await a.i.attemptRejoin(a.i.joinGeneration); expect(ui()).toEqual(NOTHING);
  });
  it("a click whose consume fails (producer gone on the SFU), tile announced normally", async () => {
    const a = await app(); a.start("v1"); a.live.clear();
    await a.watch(); expect(ui()).toEqual(NOTHING);
  });
  it("a click that fails for another reason, then the share ends", async () => {
    const a = await app(); a.start("v1"); a.live.clear(); await a.watch(); a.stop("v1"); expect(ui()).toEqual(NOTHING);
  });
  it("watching, the share ends while the viewer's SFU session is rebuilt", async () => {
    const a = await app(); a.start("v1"); await a.watch(); a.live.clear();
    a.i.join = async () => {}; a.i.sessionIsLive = () => false;
    await a.i.attemptRejoin(a.i.joinGeneration); expect(ui()).toEqual(NOTHING);
  });
  it("sharer replaced on the SFU (replacing) and does not share again: tile", async () => {
    const a = await app(); a.start("v1"); a.stop("v1", { replacing: true }); expect(ui()).toEqual(NOTHING);
  });
  it("sharer replaced while being watched, and does not share again", async () => {
    const a = await app(); a.start("v1"); await a.watch(); a.stop("v1", { replacing: true }); expect(ui()).toEqual(NOTHING);
  });
});

describe("a share that is on can be watched", () => {
  it("watching, share comes back after a rebuild but its consume fails twice: some way to watch", async () => {
    const a = await app(); a.start("v1"); await a.watch();
    a.i.join = async () => {}; a.i.sessionIsLive = () => false;
    await a.i.attemptRejoin(a.i.joinGeneration);
    vi.useFakeTimers();
    a.i.device = { recvRtpCapabilities: {} };
    a.i.consumeProducer = async () => { throw new Error("The video server did not answer (ms:consumer-options)"); };
    a.i.handleSignal({ type: "ms:new-producer", peerId: "sharer", producerId: "v1", source: "screen" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ui().tile || ui().picture).toBe(true);
  });
  it("a stalled share whose one re-consume fails is tried again or offered again", async () => {
    const a = await app(); a.start("v1"); await a.watch();
    vi.useFakeTimers();
    const c = a.i.consumers.get("sharer")[0]; c.consumer.getStats = async () => new Map([["x", { type: "inbound-rtp", bytesReceived: 5 }]]);
    const tries = vi.fn(async () => { throw new Error("The video server did not answer (ms:consumer-options)"); }); a.i.consumeProducer = tries;
    a.i.startStatsSweep(); await vi.advanceTimersByTimeAsync(120_000); a.i.stopStatsSweep();
    expect(tries.mock.calls.length > 1 || ui().tile).toBe(true);
  });
});

describe("a share that comes back", () => {
  it("is watched again by itself, without a click, when its sharer reconnects", async () => {
    const a = await app(); a.start("v1"); await a.watch();
    a.stop("v1", { replacing: true }); expect(ui()).toEqual(NOTHING);
    a.start("v2"); await a.pump();
    expect(ui()).toEqual({ tile: false, watching: true, picture: true });
  });
  it("is a tile again, with no second chime", async () => {
    const a = await app(); a.start("v1"); h.chime.mockClear();
    a.stop("v1", { replacing: true }); a.start("v2");
    expect(ui().tile).toBe(true); expect(h.chime).not.toHaveBeenCalled();
  });
  it("long after is a new share: offered with a chime, not opened", async () => {
    const a = await app(); a.start("v1"); await a.watch(); a.stop("v1", { replacing: true });
    h.chime.mockClear(); const later = Date.now() + 61_000; const now = vi.spyOn(Date, "now").mockReturnValue(later);
    a.start("v2"); await a.pump(); now.mockRestore();
    expect(ui()).toEqual({ tile: true, watching: false, picture: false }); expect(h.chime).toHaveBeenCalledTimes(1);
  });
});

describe("the sharer's side", () => {
  const share = () => { const t: any = { kind: "video", readyState: "live", stop() { t.readyState = "ended"; }, getSettings: () => ({}) };
    return { getTracks: () => [t], getVideoTracks: () => [t], getAudioTracks: () => [] } as any; };
  it.each([0, 1])("the SFU session is rebuilt after %s failed joins: the share is published again", async (fails) => {
    const a = await app(); const stream = share();
    Object.assign(h.state, { screenSharing: true, localScreenStream: stream });
    a.i.producers = new Map([["screen", [{ source: "screen", stream, producer: { id: "mine", close() {} } }]]]);
    a.i.sessionIsLive = () => false; let k = 0;
    a.i.join = async () => { if (k++ < fails) throw new Error("Video server is unreachable"); };
    const pub = vi.fn(async () => {}); a.i.publish = pub;
    for (let r = 0; r <= fails; r++) await a.i.attemptRejoin(a.i.joinGeneration).catch(() => {});
    expect(pub.mock.calls.length > 0 || !h.state.screenSharing).toBe(true);
  });
  it("join works but the republish fails: retried, or the sharer is told", async () => {
    const a = await app(); const stream = share();
    Object.assign(h.state, { screenSharing: true, localScreenStream: stream });
    a.i.producers = new Map([["screen", [{ source: "screen", stream, producer: { id: "mine", close() {} } }]]]);
    a.i.sessionIsLive = () => false; a.i.join = async () => {}; let k = 0;
    const pub = vi.fn(async () => { if (k++ === 0) throw new Error("The video server did not answer (ms:produced)"); }); a.i.publish = pub;
    for (let r = 0; r < 3; r++) await a.i.attemptRejoin(a.i.joinGeneration).catch(() => {});
    expect(pub.mock.calls.length > 1 || !h.state.screenSharing).toBe(true);
  });
  it("browser's own Stop sharing pressed while the produce is out: the producer is closed", async () => {
    const a = await app(); const stream = share(); let done: any;
    a.i.sendTransport = { produce: () => new Promise((r) => { done = r; }) };
    const p = a.video.startScreenShare(stream); await tick();
    stream.getTracks().forEach((t: any) => t.stop()); a.video.stopScreenShare(); // what call.svelte's stopScreenShare does
    done({ id: "mine", kind: "video", on() {}, close() {} }); await p.catch(() => {});
    expect(a.ws.sent.filter((m) => m.type === "ms:close-producer")).toHaveLength(1);
  });
  it("a republish that failed is tried again on a session that is live", async () => {
    const a = await app(); const stream = share();
    a.i.producers = new Map([["screen", [{ source: "screen", stream, producer: { id: "mine", close() {} } }]]]);
    a.i.sendTransport = { connectionState: "connected", close() {} };
    vi.useFakeTimers();
    let k = 0; const pub = vi.fn(async () => { if (k++ === 0) throw new Error("The video server did not answer (ms:produced)"); }); a.i.publish = pub;
    a.i.rebuildSendTransport();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pub).toHaveBeenCalledTimes(2); expect(a.i.owed.size).toBe(0);
  });
  it("a share stopped while it was owed stays stopped", async () => {
    const a = await app(); const stream = share();
    a.i.producers = new Map([["screen", [{ source: "screen", stream, producer: { id: "mine", close() {} } }]]]);
    a.i.sessionIsLive = () => false; a.i.join = async () => { throw new Error("Video server is unreachable"); };
    await a.i.attemptRejoin(a.i.joinGeneration).catch(() => {}); expect(a.i.owed.size).toBe(1);
    a.video.stopScreenShare();
    const pub = vi.fn(async () => {}); a.i.publish = pub; a.i.join = async () => {};
    await a.i.attemptRejoin(a.i.joinGeneration); expect(pub).not.toHaveBeenCalled();
  });
});
