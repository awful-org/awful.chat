import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibP2PVoice } from "./voice";

type Signal = { type: string; sdp: string; id?: string };

/** Enough of a peer connection to negotiate; every pc writes its own sdp. */
let pcs: FakePc[] = [];
class FakePc {
  n = pcs.push(this);
  connectionState = "new";
  signalingState = "stable";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  close = vi.fn();
  createOffer = async () => ({ type: "offer", sdp: `offer ${this.n}` });
  createAnswer = async () => ({ type: "answer", sdp: `answer ${this.n}` });
  setLocalDescription = async (d: { type: string; sdp: string }) => {
    this.localDescription = d;
    this.signalingState = d.type === "offer" ? "have-local-offer" : "stable";
  };
  setRemoteDescription = async (d: { type: string; sdp: string }) => {
    this.remoteDescription = d;
    this.signalingState = d.type === "offer" ? "have-remote-offer" : "stable";
  };
}

function setup() {
  const transport = {
    selfId: () => "zzz",
    peers: () => ["aaa"],
    isRelay: () => false,
    send: async () => true,
    on: () => {},
    off: () => {},
  };
  const internals = new LibP2PVoice(transport as never, null) as never as Record<string, unknown>;
  internals.node = {};
  internals.callPeers = new Set(["aaa"]);
  const sent: Signal[] = [];
  internals.sendSignal = async (_to: string, signal: Signal) => {
    sent.push(signal);
    return true;
  };
  const call = (name: string, ...args: unknown[]) =>
    (internals[name] as (...a: unknown[]) => Promise<void>).call(internals, ...args);
  return { sent, call };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  pcs = [];
  vi.stubGlobal("RTCPeerConnection", FakePc);
  vi.stubGlobal("Audio", class { srcObject = null; });
});
afterEach(() => vi.unstubAllGlobals());

describe("an answer goes to the offer it was made for", () => {
  it("ignores the first offer's answer once a redial has replaced it", async () => {
    const { sent, call } = setup();
    await call("dialAndOffer", "aaa");
    call("handleRedialRequest", "aaa");
    await flush();
    expect(sent.map((s) => s.sdp)).toEqual(["offer 1", "offer 2"]);
    expect(sent[0].id).not.toBe(sent[1].id);

    await call("handleSignal", "aaa", { type: "answer", sdp: "late", id: sent[0].id });
    expect(pcs[1].remoteDescription).toBeNull();
    await call("handleSignal", "aaa", { type: "answer", sdp: "real", id: sent[1].id });
    expect(pcs[1].remoteDescription?.sdp).toBe("real");
  });

  it("takes an answer without an id, from an older client", async () => {
    const { call } = setup();
    await call("dialAndOffer", "aaa");
    await call("handleSignal", "aaa", { type: "answer", sdp: "old client" });
    expect(pcs[0].remoteDescription?.sdp).toBe("old client");
  });

  it("sends an unanswered offer again under the same id", async () => {
    const { sent, call } = setup();
    await call("dialAndOffer", "aaa");
    await call("dialAndOfferInner", "aaa");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("repeats the offer's id in its answer, and adds none of its own", async () => {
    const { sent, call } = setup();
    await call("ensureRemotePeer", "aaa");
    await call("handleSignal", "aaa", { type: "offer", sdp: "theirs", id: "x1" });
    await call("handleSignal", "aaa", { type: "offer", sdp: "older client" });
    expect(sent).toEqual([
      { type: "answer", sdp: "answer 1", id: "x1" },
      { type: "answer", sdp: "answer 1" },
    ]);
  });
});
