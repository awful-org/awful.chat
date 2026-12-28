import { afterEach, expect, it, vi } from "vitest";
vi.mock("mediasoup-client", () => ({ Device: class { rtpCapabilities = { codecs: [] }; recvRtpCapabilities = {}; async load() {} } }));
import { MediasoupVideo } from "./mediasoup";
class FakeWs {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3; static made: FakeWs[] = []; static down = 0;
  readyState = 0; sent: any[] = []; onopen: any; onmessage: any; onclose: any; onerror: any;
  constructor(public url: string) {
    FakeWs.made.push(this);
    const dead = FakeWs.down-- > 0;
    queueMicrotask(() => {
      if (dead) { this.readyState = 3; this.onerror?.(); this.onclose?.({ code: 1006, reason: "" }); return; }
      this.readyState = 1; this.onopen?.(); this.rx({ type: "auth:challenge", nonce: "n" });
    });
  }
  rx(m: any) { this.onmessage?.({ data: JSON.stringify(m) }); }
  send(s: string) { const m = JSON.parse(s); this.sent.push(m); queueMicrotask(() => {
    if (m.type === "join") this.rx({ type: "auth:joined", resumeToken: "t2", answersPing: true });
    if (m.type === "ms:get-capabilities") this.rx({ type: "ms:capabilities", requestId: m.requestId, rtpCapabilities: {}, roomPeerCount: 1 });
  }); }
  close() { this.readyState = 3; }
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
it.each([0, 1])("send transport failed; SFU unreachable for %s rejoin(s), then back: share republished by the ladder itself", async (down) => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeWs); vi.stubGlobal("location", { origin: "https://x.test" });
  FakeWs.made = []; FakeWs.down = down;
  const video = new MediasoupVideo(); const i = video as any; video.setJoinSigner(() => "sig");
  const track: any = { kind: "video", readyState: "live", stop() { track.readyState = "ended"; } };
  const stream: any = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
  Object.assign(i, { currentRoomCode: "room", currentPeerId: "me", device: {}, resumeToken: "t1", sfuWs: { readyState: 1, send() {}, close() {} },
    sendTransport: { connectionState: "failed", close() {} }, producers: new Map([["screen", [{ source: "screen", stream, producer: { id: "p", close() {} } }]]]) });
  const pub = vi.fn(async () => {}); i.publish = pub;
  const localGone = vi.fn(); video.on("trackRemoved", localGone);
  i.scheduleRejoin(i.joinGeneration); // what connectionstatechange "failed" does
  await vi.advanceTimersByTimeAsync(120_000); i.stopStatsSweep();
  expect(video.isConnected()).toBe(true);
  expect(pub).toHaveBeenCalledTimes(1);
});
