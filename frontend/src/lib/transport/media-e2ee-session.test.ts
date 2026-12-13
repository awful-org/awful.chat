import { describe, expect, it, vi } from "vitest";
import { isMediaEpoch, newMediaEpoch } from "$lib/room-security/media-crypto";
import type { MediaE2eeEvents } from "./media-e2ee";
import type { MediaE2eeApi, MediaKind, WireMediaPresence } from "./media-e2ee-types";

import { MediaE2eeSession, mediaRootFingerprint } from "./media-e2ee-session";
type Session = MediaE2eeSession;

const ROOT = new Uint8Array(32).fill(7);

/** A promise and the means to settle it from the test. */
function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeManager(api: MediaE2eeApi | null) {
  return {
    api,
    transportSettings: vi.fn(() => ({ encodedInsertableStreams: true }) as Partial<RTCConfiguration>),
    setSendKey: vi.fn(async (_kind: MediaKind, raw: Uint8Array | null) => {
      raw?.fill(0);
    }),
    setReceiveKey: vi.fn(
      async (_peer: string, _kind: MediaKind, _epoch: string, raw: Uint8Array | null, _floor?: number) => {
        raw?.fill(0);
      }
    ),
    sendCounters: vi.fn(async (): Promise<Partial<Record<MediaKind, number>>> => ({})),
    attachSender: vi.fn(),
    attachReceiver: vi.fn(),
    reset: vi.fn(),
  };
}

interface Harness {
  session: Session;
  manager: ReturnType<typeof fakeManager>;
  events: () => MediaE2eeEvents;
  deps: {
    inCall: boolean;
    voiceChannel: string;
    roots: Uint8Array[];
    rootFails: boolean;
    sendPresence: ReturnType<typeof vi.fn>;
    recheckProducers: ReturnType<typeof vi.fn>;
    republishSources: ReturnType<typeof vi.fn>;
    rebuildReceiving: ReturnType<typeof vi.fn>;
    onState: ReturnType<typeof vi.fn>;
  };
}

function harness(api: MediaE2eeApi | null = "script-transform"): Harness {
  const manager = fakeManager(api);
  let events: MediaE2eeEvents | null = null;
  const deps = {
    inCall: true,
    voiceChannel: "",
    roots: [] as Uint8Array[],
    rootFails: false,
    sendPresence: vi.fn(),
    recheckProducers: vi.fn(),
    republishSources: vi.fn(async () => {}),
    rebuildReceiving: vi.fn(),
    onState: vi.fn(),
  };
  const session = new MediaE2eeSession({
    createManager: (e) => {
      events = e;
      return manager;
    },
    call: () => (deps.inCall ? { voiceChannel: deps.voiceChannel, selfPeerId: "self-peer" } : null),
    mediaRoot: () => {
      if (deps.rootFails) throw new Error("Room capability unavailable");
      const copy = Uint8Array.from(ROOT);
      deps.roots.push(copy);
      return copy;
    },
    sendPresence: deps.sendPresence,
    recheckProducers: deps.recheckProducers,
    republishSources: deps.republishSources,
    rebuildReceiving: deps.rebuildReceiving,
    onState: deps.onState,
  });
  return {
    session,
    manager,
    events: () => {
      // The manager is built on first use; mode() is a use.
      session.mode();
      return events!;
    },
    deps,
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("mode", () => {
  it.each([
    ["script-transform", true, "enforce"],
    ["encoded-streams", true, "enforce"],
    [null, true, "unsupported"],
    ["script-transform", false, "off"],
    [null, false, "off"],
  ] as const)("api=%s inSecureCall=%s -> %s", (api, inCall, mode) => {
    const h = harness(api);
    h.deps.inCall = inCall;
    expect(h.session.mode()).toBe(mode);
  });

  it("builds no manager outside a call", () => {
    let built = 0;
    const s = new MediaE2eeSession({
      createManager: () => {
        built++;
        return fakeManager("script-transform");
      },
      call: () => null,
      mediaRoot: () => Uint8Array.from(ROOT),
      sendPresence() {},
      recheckProducers() {},
      republishSources: async () => {},
      rebuildReceiving() {},
      onState() {},
    });
    expect(s.mode()).toBe("off");
    expect(s.presence()).toBeUndefined();
    s.updatePeers(new Map());
    s.reset();
    expect(built).toBe(0);
  });

  it("gives transports the manager's settings only when transforms are attached", () => {
    const held = { encodedInsertableStreams: true };
    const h = harness("encoded-streams");
    expect(h.session.transportSettings("send")).toEqual(held);
    expect(h.session.transportSettings("recv")).toEqual(held);
    h.deps.inCall = false;
    expect(h.session.transportSettings("send")).toEqual({});
    expect(h.session.transportSettings("recv")).toEqual({});
    const u = harness(null);
    expect(u.session.transportSettings("send")).toEqual({});
    expect(u.session.transportSettings("recv")).toEqual({});
  });
});

describe("prepareSend", () => {
  it("in enforce: new epoch, key derived from a fresh root and zero-filled, announced", async () => {
    const h = harness();
    h.deps.voiceChannel = "general";
    expect(await h.session.prepareSend("camera")).toBe(true);
    expect(h.manager.setSendKey).toHaveBeenCalledTimes(1);
    const [kind, raw] = h.manager.setSendKey.mock.calls[0];
    expect(kind).toBe("camera");
    expect(raw).toBeInstanceOf(Uint8Array);
    expect(h.deps.roots).toHaveLength(1);
    expect(h.deps.roots[0].every((b) => b === 0)).toBe(true);
    const media = h.session.presence()!;
    expect(media.v).toBe(1);
    expect(isMediaEpoch(media.camera)).toBe(true);
    expect(media.screen).toBeUndefined();
    expect(h.deps.sendPresence).toHaveBeenCalledTimes(1);
  });

  it("the key is the one a receiver derives for this sender, channel, kind and epoch", async () => {
    const { deriveStreamKey } = await import("$lib/room-security/media-crypto");
    const h = harness();
    h.deps.voiceChannel = "ch1";
    let sent: Uint8Array | null = null;
    h.manager.setSendKey.mockImplementation(async (_k, raw) => {
      sent = Uint8Array.from(raw!);
      raw!.fill(0);
    });
    await h.session.prepareSend("screen");
    const epoch = h.session.presence()!.screen!;
    const expected = deriveStreamKey(ROOT, { voiceChannel: "ch1", senderPeerId: "self-peer", kind: "screen", epoch });
    expect(sent).toEqual(expected);
  });

  it("always mints a new epoch, even for a kind already announced", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    const first = h.session.presence()!.camera;
    await h.session.prepareSend("camera");
    const second = h.session.presence()!.camera;
    expect(second).not.toBe(first);
    expect(isMediaEpoch(second)).toBe(true);
  });

  it("out of a secure call resolves true and does nothing", async () => {
    const h = harness();
    h.deps.inCall = false;
    expect(await h.session.prepareSend("camera")).toBe(true);
    expect(h.manager.setSendKey).not.toHaveBeenCalled();
    expect(h.deps.sendPresence).not.toHaveBeenCalled();
    expect(h.deps.roots).toHaveLength(0);
  });

  it("in unsupported resolves false", async () => {
    const h = harness(null);
    expect(await h.session.prepareSend("camera")).toBe(false);
    expect(h.manager.setSendKey).not.toHaveBeenCalled();
  });

  it("fails closed when the media root is unavailable", async () => {
    const h = harness();
    h.deps.rootFails = true;
    expect(await h.session.prepareSend("camera")).toBe(false);
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
    expect(h.deps.sendPresence).not.toHaveBeenCalled();
  });

  it("fails closed when the worker cannot take the key, root still wiped", async () => {
    const h = harness();
    h.manager.setSendKey.mockImplementationOnce(async (_k, raw) => {
      raw?.fill(0);
      throw new Error("Media worker unavailable");
    });
    expect(await h.session.prepareSend("camera")).toBe(false);
    expect(h.deps.roots[0].every((b) => b === 0)).toBe(true);
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
  });

  it("fails closed when setSendKey throws synchronously", async () => {
    const h = harness();
    h.manager.setSendKey.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(await h.session.prepareSend("screen-audio")).toBe(false);
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
  });

  it("a failed republish withdraws the kind's previous epoch", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    h.deps.sendPresence.mockClear();
    h.manager.setSendKey.mockRejectedValueOnce(new Error("lost"));
    expect(await h.session.prepareSend("camera")).toBe(false);
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
    expect(h.deps.sendPresence).toHaveBeenCalledTimes(1);
    expect(h.manager.setSendKey).toHaveBeenLastCalledWith("camera", null);
  });

  it("does not announce when the call ends while the key travels", async () => {
    const h = harness();
    const key = deferred();
    h.manager.setSendKey.mockImplementationOnce(() => key.promise);
    const p = h.session.prepareSend("camera");
    h.session.reset();
    key.resolve();
    expect(await p).toBe(false);
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
    expect(h.deps.sendPresence).not.toHaveBeenCalled();
  });

  it("does not announce when the stream is stopped while the key travels", async () => {
    const h = harness();
    const key = deferred();
    h.manager.setSendKey.mockImplementationOnce(() => key.promise);
    const p = h.session.prepareSend("camera");
    h.session.endSend("camera");
    key.resolve();
    expect(await p).toBe(false);
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
  });
});

describe("presence after start and end", () => {
  it("carries the epoch of each live kind, and drops it on endSend", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    await h.session.prepareSend("screen");
    await h.session.prepareSend("screen-audio");
    const media = h.session.presence()!;
    expect(Object.keys(media).sort()).toEqual(["c", "camera", "n", "screen", "screen-audio", "v"]);
    h.deps.sendPresence.mockClear();
    h.session.endSend("screen");
    expect(h.manager.setSendKey).toHaveBeenLastCalledWith("screen", null);
    expect(h.deps.sendPresence).toHaveBeenCalledTimes(1);
    const after = h.session.presence()!;
    // The epochs announced changed, so the announcement is a later one.
    expect(after.n).toBeGreaterThan(media.n!);
    expect(after).toEqual({
      v: 1,
      n: after.n,
      camera: media.camera,
      "screen-audio": media["screen-audio"],
      c: { camera: 0, "screen-audio": 0 },
    });
  });

  it("endSend of a kind never announced sends no presence", () => {
    const h = harness();
    h.session.endSend("camera");
    expect(h.deps.sendPresence).not.toHaveBeenCalled();
  });

  it("announces the version even with nothing sent, unsupported browsers too", () => {
    expect(harness().session.presence()).toEqual({ v: 1, n: expect.any(Number) });
    expect(harness(null).session.presence()).toEqual({ v: 1, n: expect.any(Number) });
  });
});

describe("receiving", () => {
  function peers(entries: [string, WireMediaPresence | null][]) {
    return new Map(entries);
  }

  it("keys an announced epoch and is ready once the worker holds it, then rechecks", async () => {
    const h = harness();
    const epoch = newMediaEpoch();
    const key = deferred();
    h.manager.setReceiveKey.mockImplementationOnce(() => key.promise);
    h.session.updatePeers(peers([["alice", { v: 1, camera: epoch }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", epoch, expect.any(Uint8Array), 0);
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    expect(h.session.receiveReady("alice", "screen")).toBe(false);
    key.resolve();
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    expect(h.deps.recheckProducers).toHaveBeenCalledTimes(1);
    expect(h.deps.roots.every((r) => r.every((b) => b === 0))).toBe(true);
  });

  it("derives the key the sender uses", async () => {
    const { deriveStreamKey } = await import("$lib/room-security/media-crypto");
    const h = harness();
    h.deps.voiceChannel = "ch2";
    const epoch = newMediaEpoch();
    let got: Uint8Array | null = null;
    h.manager.setReceiveKey.mockImplementationOnce(async (_p, _k, _e, raw) => {
      got = Uint8Array.from(raw!);
    });
    h.session.updatePeers(peers([["alice", { v: 1, screen: epoch }]]));
    expect(got).toEqual(deriveStreamKey(ROOT, { voiceChannel: "ch2", senderPeerId: "alice", kind: "screen", epoch }));
  });

  it("a changed epoch replaces the key; a withdrawn kind removes it", async () => {
    const h = harness();
    const e1 = newMediaEpoch();
    const e2 = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e1 }]]));
    await flush();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e2 }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e1, null);
    expect(h.manager.setReceiveKey).toHaveBeenLastCalledWith("alice", "camera", e2, expect.any(Uint8Array), 0);
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    h.session.updatePeers(peers([["alice", { v: 1 }]]));
    expect(h.manager.setReceiveKey).toHaveBeenLastCalledWith("alice", "camera", e2, null);
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
  });

  it("the same announcement again sets nothing", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledTimes(1);
  });

  it("never sets a key for an epoch it has seen replaced", async () => {
    const h = harness();
    const e1 = newMediaEpoch();
    const e2 = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e1 }]]));
    h.session.updatePeers(peers([["alice", { v: 1, camera: e2 }]]));
    h.manager.setReceiveKey.mockClear();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e1 }]]));
    // e2 goes; e1 is not set again.
    expect(h.manager.setReceiveKey).toHaveBeenCalledTimes(1);
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e2, null);
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
  });

  it("an older announcement arriving after a newer one changes nothing", async () => {
    const h = harness();
    const live = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, n: 5 }]]));
    h.session.updatePeers(peers([["alice", { v: 1, n: 6, camera: live }]]));
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    // The frame from before the camera started, late: by more than one path.
    h.session.updatePeers(peers([["alice", { v: 1, n: 5 }]]));
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    expect(h.manager.setReceiveKey).not.toHaveBeenCalledWith("alice", "camera", live, null);
    // The same after a moment off the roster.
    h.session.updatePeers(peers([]));
    h.session.updatePeers(peers([["alice", { v: 1, n: 5 }]]));
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    // A later one that withdraws it is still obeyed.
    h.session.updatePeers(peers([["alice", { v: 1, n: 7 }]]));
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
  });

  it("a peer off the roster keeps its key but is not consumed from, and drops out of the UI state", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }], ["bob", null]]));
    await flush();
    expect(h.session.state().peers.get("bob")).toEqual({ version: null, failing: [] });
    h.manager.setReceiveKey.mockClear();
    h.session.updatePeers(peers([["bob", null]]));
    // No removal: the worker keeps the key and its replay window.
    expect(h.manager.setReceiveKey).not.toHaveBeenCalled();
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    expect([...h.session.state().peers.keys()]).toEqual(["bob"]);
  });

  it("a peer back on the roster with the same epoch is decryptable again, nothing retired", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    await flush();
    h.session.updatePeers(peers([]));
    h.deps.recheckProducers.mockClear();
    h.manager.setReceiveKey.mockClear();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    expect(h.manager.setReceiveKey).not.toHaveBeenCalled();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    // Ready again at once: what was held back for it is looked at again.
    expect(h.deps.recheckProducers).toHaveBeenCalledTimes(1);
  });

  it("a peer back on the roster with a new epoch retires the old one then", async () => {
    const h = harness();
    const e1 = newMediaEpoch();
    const e2 = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e1 }]]));
    await flush();
    h.session.updatePeers(peers([]));
    h.session.updatePeers(peers([["alice", { v: 1, camera: e2 }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e1, null);
    expect(h.manager.setReceiveKey).toHaveBeenLastCalledWith("alice", "camera", e2, expect.any(Uint8Array), 0);
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
    // And e1 stays retired.
    h.manager.setReceiveKey.mockClear();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e1 }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledTimes(1);
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e2, null);
  });

  it("a peer back on the roster after a worker loss is keyed again", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    await flush();
    h.session.updatePeers(peers([]));
    h.events().onWorkerLost();
    h.manager.setReceiveKey.mockClear();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e, c: { camera: 900 } }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e, expect.any(Uint8Array), 900);
  });

  it("a peer on v 0 announces no epochs and is never ready in enforce", () => {
    const h = harness();
    h.session.updatePeers(peers([["old", { v: 0 }]]));
    expect(h.session.receiveReady("old", "camera")).toBe(false);
    expect(h.session.state().peers.get("old")).toEqual({ version: 0, failing: [] });
  });

  it("unsupported is never ready and keys nothing", () => {
    const h = harness(null);
    h.session.updatePeers(peers([["alice", { v: 1, camera: newMediaEpoch() }]]));
    expect(h.manager.setReceiveKey).not.toHaveBeenCalled();
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
  });

  it("with no media root, sets nothing and tries again on the next update", () => {
    const h = harness();
    const e = newMediaEpoch();
    h.deps.rootFails = true;
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    expect(h.manager.setReceiveKey).not.toHaveBeenCalled();
    h.deps.rootFails = false;
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e, expect.any(Uint8Array), 0);
  });

  it("a key the worker refused is offered again, and is not ready meanwhile", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.manager.setReceiveKey.mockRejectedValueOnce(new Error("Media worker unavailable"));
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
  });

  it("an epoch the manager refuses as retired is not offered again", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.manager.setReceiveKey.mockRejectedValueOnce(new Error("Media epoch retired"));
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    await flush();
    h.session.updatePeers(peers([["alice", { v: 1, camera: e }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledTimes(1);
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
  });

  it("onReceiveState fills the failing kinds for the UI", () => {
    const h = harness();
    h.session.updatePeers(peers([["alice", { v: 1 }]]));
    const events = h.events();
    h.deps.onState.mockClear();
    events.onReceiveState("alice", "screen", true);
    expect(h.deps.onState).toHaveBeenLastCalledWith({
      mode: "enforce",
      peers: new Map([["alice", { version: 1, failing: ["screen"] }]]),
    });
    events.onReceiveState("alice", "screen", false);
    expect(h.session.state().peers.get("alice")!.failing).toEqual([]);
    // Somebody not in our call is nobody's tile.
    h.deps.onState.mockClear();
    events.onReceiveState("stranger", "camera", true);
    expect(h.deps.onState).not.toHaveBeenCalled();
  });
});

describe("counter floor", () => {
  it("passes the peer's announced counter as the floor of a new key, 0 when absent", () => {
    const h = harness();
    const cam = newMediaEpoch();
    const scr = newMediaEpoch();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: cam, screen: scr, c: { camera: 4242 } }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", cam, expect.any(Uint8Array), 4242);
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "screen", scr, expect.any(Uint8Array), 0);
  });

  it("hands the newest counter to a rebuilt worker", async () => {
    const h = harness();
    const cam = newMediaEpoch();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: cam, c: { camera: 10 } }]]));
    await flush();
    // A later heartbeat: same epoch, so nothing is set, but the counter is kept.
    h.session.updatePeers(new Map([["alice", { v: 1, camera: cam, c: { camera: 5000 } }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledTimes(1);
    h.events().onWorkerLost();
    expect(h.manager.setReceiveKey).toHaveBeenLastCalledWith("alice", "camera", cam, expect.any(Uint8Array), 5000);
  });

  it("announces 0 for an epoch just started", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    expect(h.session.presence()!.c).toEqual({ camera: 0 });
  });

  it("announces what the worker read, for the kinds announced only", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    await h.session.prepareSend("screen");
    h.manager.sendCounters.mockResolvedValueOnce({ camera: 300, screen: 20, "screen-audio": 99 });
    expect(await h.session.refreshSendCounters()).toBe(true);
    expect(h.session.presence()!.c).toEqual({ camera: 300, screen: 20 });
    // Nothing went up: nothing to say again.
    h.manager.sendCounters.mockResolvedValueOnce({ camera: 300, screen: 20 });
    expect(await h.session.refreshSendCounters()).toBe(false);
  });

  it("never lets a counter go down, and ignores a malformed answer", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    h.manager.sendCounters.mockResolvedValueOnce({ camera: 300 });
    await h.session.refreshSendCounters();
    h.manager.sendCounters.mockResolvedValueOnce({ camera: 10 });
    await h.session.refreshSendCounters();
    h.manager.sendCounters.mockResolvedValueOnce({ camera: -1 } as never);
    await h.session.refreshSendCounters();
    h.manager.sendCounters.mockResolvedValueOnce({ camera: 1.5 } as never);
    await h.session.refreshSendCounters();
    expect(h.session.presence()!.c).toEqual({ camera: 300 });
  });

  it("never announces a counter read under another epoch", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    const answer = deferred();
    let counters: Partial<Record<MediaKind, number>> = {};
    h.manager.sendCounters.mockImplementationOnce(() => answer.promise.then(() => counters));
    const refresh = h.session.refreshSendCounters();
    // The stream is republished under a new epoch while the answer travels.
    await h.session.prepareSend("camera");
    counters = { camera: 7000 };
    answer.resolve();
    expect(await refresh).toBe(false);
    expect(h.session.presence()!.c).toEqual({ camera: 0 });
  });

  it("forgets a kind's counter when its stream ends, and all of them on reset", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    await h.session.prepareSend("screen");
    h.manager.sendCounters.mockResolvedValueOnce({ camera: 300, screen: 40 });
    await h.session.refreshSendCounters();
    h.session.endSend("screen");
    expect(h.session.presence()!.c).toEqual({ camera: 300 });
    h.session.reset();
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
    await h.session.prepareSend("camera");
    expect(h.session.presence()!.c).toEqual({ camera: 0 });
  });

  it("a worker that does not answer leaves the cache as it was, and never rejects", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    h.manager.sendCounters.mockRejectedValueOnce(new Error("Media worker lost"));
    expect(await h.session.refreshSendCounters()).toBe(false);
    expect(h.session.presence()!.c).toEqual({ camera: 0 });
  });

  it("asks nothing outside enforce or with nothing sent", async () => {
    const r = harness(null);
    expect(await r.session.refreshSendCounters()).toBe(false);
    const e = harness();
    expect(await e.session.refreshSendCounters()).toBe(false);
    expect(r.manager.sendCounters).not.toHaveBeenCalled();
    expect(e.manager.sendCounters).not.toHaveBeenCalled();
  });
});

describe("worker lost", () => {
  it("republishes in enforce and hands the same receive epochs to the new worker", async () => {
    const h = harness();
    const e = newMediaEpoch();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: e }]]));
    await flush();
    h.manager.setReceiveKey.mockClear();
    h.events().onWorkerLost();
    expect(h.deps.republishSources).toHaveBeenCalledTimes(1);
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e, expect.any(Uint8Array), 0);
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(true);
  });

  it("neither republishes nor rebuilds on a browser that cannot encrypt", async () => {
    const h = harness(null);
    h.events().onWorkerLost();
    await flush();
    expect(h.deps.republishSources).not.toHaveBeenCalled();
    expect(h.deps.rebuildReceiving).not.toHaveBeenCalled();
  });

  it("rebuilds receiving only once the keys are back", async () => {
    const h = harness();
    const e1 = newMediaEpoch();
    const e2 = newMediaEpoch();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: e1, screen: e2 }]]));
    await flush();
    const keys = [deferred(), deferred()];
    h.manager.setReceiveKey.mockImplementationOnce(() => keys[0].promise).mockImplementationOnce(() => keys[1].promise);
    const order: string[] = [];
    h.deps.rebuildReceiving.mockImplementation(() => {
      order.push(`rebuild ready=${h.session.receiveReady("alice", "camera")}`);
    });
    h.events().onWorkerLost();
    // The worker is down: nothing is ready in enforce until the new one holds it.
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    keys[0].resolve();
    await flush();
    expect(h.deps.rebuildReceiving).not.toHaveBeenCalled();
    // A key that fails does not hold the rebuild back.
    keys[1].reject(new Error("Media worker unavailable"));
    await flush();
    expect(order).toEqual(["rebuild ready=true"]);
    expect(h.session.receiveReady("alice", "screen")).toBe(false);
  });

  it("rebuilds receiving straight away when nobody announces anything", async () => {
    const h = harness();
    h.session.updatePeers(new Map([["alice", { v: 0 }]]));
    h.events().onWorkerLost();
    await flush();
    expect(h.deps.rebuildReceiving).toHaveBeenCalledTimes(1);
  });

  it("only the latest of two losses rebuilds, and none after the call ended", async () => {
    const h = harness();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: newMediaEpoch() }]]));
    await flush();
    h.events().onWorkerLost();
    h.events().onWorkerLost();
    await flush();
    expect(h.deps.rebuildReceiving).toHaveBeenCalledTimes(1);
    const key = deferred();
    h.manager.setReceiveKey.mockImplementationOnce(() => key.promise);
    h.events().onWorkerLost();
    h.session.reset();
    key.resolve();
    await flush();
    expect(h.deps.rebuildReceiving).toHaveBeenCalledTimes(1);
  });

  it("does not rebuild receiving outside a secure call", async () => {
    const h = harness();
    h.events();
    h.deps.inCall = false;
    h.events().onWorkerLost();
    await flush();
    expect(h.deps.rebuildReceiving).not.toHaveBeenCalled();
  });
});

describe("reset", () => {
  it("wipes the manager and forgets every epoch, announcement and peer", async () => {
    const h = harness();
    await h.session.prepareSend("camera");
    const e1 = newMediaEpoch();
    const e2 = newMediaEpoch();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: e1 }]]));
    h.session.updatePeers(new Map([["alice", { v: 1, camera: e2 }]]));
    await flush();
    h.deps.inCall = false;
    h.session.reset();
    expect(h.manager.reset).toHaveBeenCalledTimes(1);
    expect(h.deps.onState).toHaveBeenLastCalledWith({ mode: "off", peers: new Map() });
    h.deps.inCall = true;
    expect(h.session.presence()).toEqual({ v: 1, n: expect.any(Number) });
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    // A new call: an epoch retired in the last one is a stranger again.
    h.manager.setReceiveKey.mockClear();
    h.session.updatePeers(new Map([["alice", { v: 1, camera: e1 }]]));
    expect(h.manager.setReceiveKey).toHaveBeenCalledWith("alice", "camera", e1, expect.any(Uint8Array), 0);
  });

  it("a key acknowledged after the reset does not make the peer ready", async () => {
    const h = harness();
    const key = deferred();
    h.manager.setReceiveKey.mockImplementationOnce(() => key.promise);
    h.session.updatePeers(new Map([["alice", { v: 1, camera: newMediaEpoch() }]]));
    h.session.reset();
    key.resolve();
    await flush();
    expect(h.session.receiveReady("alice", "camera")).toBe(false);
    expect(h.deps.recheckProducers).not.toHaveBeenCalled();
  });
});

describe("attach", () => {
  const sender = {} as RTCRtpSender;
  const receiver = {} as RTCRtpReceiver;

  it("enforce attaches both ways", () => {
    const h = harness();
    h.session.attachSender(sender, "camera");
    h.session.attachReceiver(receiver, "alice", "screen");
    expect(h.manager.attachSender).toHaveBeenCalledWith(sender, "camera");
    expect(h.manager.attachReceiver).toHaveBeenCalledWith(receiver, "alice", "screen");
  });

  it("enforce lets an attach failure fail the produce or the consume", () => {
    const h = harness();
    h.manager.attachSender.mockImplementation(() => {
      throw new Error("Media worker unavailable");
    });
    h.manager.attachReceiver.mockImplementation(() => {
      throw new Error("Media worker unavailable");
    });
    expect(() => h.session.attachSender(sender, "camera")).toThrow();
    expect(() => h.session.attachReceiver(receiver, "alice", "camera")).toThrow();
  });

  it("off attaches nothing; unsupported refuses a sender", () => {
    const off = harness();
    off.deps.inCall = false;
    off.session.attachSender(sender, "camera");
    off.session.attachReceiver(receiver, "alice", "camera");
    expect(off.manager.attachSender).not.toHaveBeenCalled();
    expect(off.manager.attachReceiver).not.toHaveBeenCalled();
    const u = harness(null);
    expect(() => u.session.attachSender(sender, "camera")).toThrow();
  });
});

describe("mediaRootFingerprint", () => {
  it("tells roots apart and wipes the copy", () => {
    const a = Uint8Array.from(ROOT);
    const b = new Uint8Array(32).fill(9);
    const fa = mediaRootFingerprint(a);
    expect(fa).toBe(mediaRootFingerprint(Uint8Array.from(ROOT)));
    expect(fa).not.toBe(mediaRootFingerprint(b));
    expect(a.every((x) => x === 0)).toBe(true);
    expect(b.every((x) => x === 0)).toBe(true);
  });
});
