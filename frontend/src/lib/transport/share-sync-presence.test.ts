import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real transport module and SFU client, receiving real CallPresence
// frames: a sharer's libp2p connection lost for a moment clears what the app
// holds of them, while the SFU session, on its own socket, never noticed.
const s = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = new EventTarget();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  return {
    identity: { did: "did:key:z6Mkself" as string | null, isUnlocked: true },
    handlers: new Map<string, Function>(),
    joined: new Set<string>(),
    roomPeers: new Map<string, Set<string>>(),
    connected: [] as string[],
    roster: [] as string[],
    dialled: [] as string[],
    producerAdmission: null as ((peerId: string) => boolean) | null,
    upgraded: null as ((peer: string, did: string, state: unknown) => Promise<void>) | null,
    mediaRoots: new Map<string, Uint8Array>(),
    upgrade: null as (() => void) | null,
    rejoinCallSfu: vi.fn(async () => {}),
  };
});

vi.mock("$lib/identity/identity", async (original) => {
  const real = await original<typeof import("$lib/identity/identity")>();
  const { ed25519 } = await import("@noble/curves/ed25519.js");
  const privateKey = crypto.getRandomValues(new Uint8Array(32));
  const publicKey = new Uint8Array(ed25519.getPublicKey(privateKey));
  const session = { privateKey, publicKey, did: real.publicKeyToDid(publicKey) };
  return { ...real, requireSession: () => session, isUnlocked: () => true };
});
vi.mock("$lib/identity/identity.svelte", () => ({ identityStore: s.identity }));
vi.mock("./libp2p/transport", () => ({
  LibP2PTransport: class {
    on(event: string, fn: Function) { s.handlers.set(event, fn); }
    setDmIntroduction(_identity: unknown, _verified: unknown, upgraded: typeof s.upgraded) { s.upgraded = upgraded; }
    mediaRoot(room: string) {
      const root = s.mediaRoots.get(room);
      if (!root) throw new Error("Room capability unavailable");
      return Uint8Array.from(root);
    }
    selfId() { return "12D3-self"; }
    rooms() { return [...s.joined]; }
    peers() { return [...s.connected]; }
    peersInRoom(room: string) { return [...(s.roomPeers.get(room) ?? [])]; }
    isRoomPeer(room: string, peer: string) { return !!s.roomPeers.get(room)?.has(peer); }
    isSecureRoom(room: string) { return room.startsWith("rd2_") || room.startsWith("dm-"); }
    async broadcast() {}
    async sendRoom() { return true; }
    async send() { return true; }
    reconcileNow() {}
    dialNow(peer: string) { s.dialled.push(peer); }
    async checkRelayLiveness() {}
    disconnect() {}
  },
}));
vi.mock("./ice-server-list", () => ({ refreshTurnCredentials: async () => {} }));
vi.mock("./libp2p/voice", () => ({
  LibP2PVoice: class {
    setCallPeers(peers: Iterable<string>) { s.roster = [...peers].sort(); }
    activePeers() { return []; }
  },
}));
vi.mock("../audio/dtln-processor", () => ({ DtlnProcessor: class {} }));
vi.mock("./voice.svelte", () => ({ initVoice() {} }));
vi.mock("./call.svelte", () => ({
  leaveCall: vi.fn(), joinCall: vi.fn(), switchVoiceChannel: vi.fn(),
  _sendCallPresence() {}, _sendCallState() {}, rejoinCallSfu: s.rejoinCallSfu,
}));
// The DM upgrade itself is dm.svelte's; here it is only what it does to the
// room's keys, which s.upgrade stands in for.
vi.mock("./dm-pq-hooks", async (original) => ({
  ...(await original<typeof import("./dm-pq-hooks")>()),
  onIntroductionUpgraded: async () => { s.upgrade?.(); },
}));
vi.mock("./file/webtorrent", () => ({
  WebTorrentFileTransport: class {
    on() {} setLocalFileLookup() {} setSignalSender() {} resetTransfers() {} onPeerDisconnect() {}
    onPeerConnect() {} registerSeeder() {} ensureDownload() {}
  },
}));
vi.mock("../telemetry/taps", () => ({ stopTelemetryTaps: vi.fn(), installTelemetryTaps: vi.fn(), recVideoEvent() {} }));
vi.mock("./node-lock", () => ({ releaseNodeLock: vi.fn(), acquireNodeLock: async () => {} }));
vi.mock("../plugins/registry", () => ({ getPlugin: async () => null, getManifest: () => undefined }));
vi.mock("$lib/room-security/invitation-release", () => ({ ROOM_SECURITY_V2_RELEASED: true }));
vi.mock("../announce", () => ({ announceMessage: vi.fn() }));
const sounds = vi.hoisted(() => ({ join: vi.fn(), leave: vi.fn() }));
vi.mock("$lib/sounds", () => ({ playPeerJoinSound: sounds.join, playPeerLeaveSound: sounds.leave, playScreenShareStartSound() {}, playTransmissionEndedSound() {}, playTransmissionJoinSound() {}, playTransmissionLeaveSound() {} }));
vi.mock("./mailbox.svelte", () => ({
  mailboxPrefs: { enabled: true },
  collectMailbox: async () => {},
  depositDmToMailbox: async () => "sent",
}));

import { _video, transportState } from "./transport.svelte";
import { encode } from "$lib/utils";
import { MessageType } from "$lib/types/message";

const ROOM = "rd2_room";
const A = "12D3-alice";
const join = () => s.handlers.get("message")!(A, encode({ type: MessageType.CallPresence, inCall: true, roomCode: ROOM }), ROOM);
const v = _video as any;
beforeEach(() => {
  s.joined = new Set([ROOM]); s.roomPeers = new Map([[ROOM, new Set([A])]]); s.connected = [A];
  Object.assign(transportState, { inCall: true, callRoomCode: ROOM, roomCode: ROOM, callVoiceChannel: "" , pendingTransmissions: new Map(), watchingTransmissions: new Map(), participants: new Map()});
  _video.setMediaE2ee(null); v.device = {}; v.pendingTransmissions.clear(); v.pendingScreenProducerIds.clear(); v.consumers.clear(); v.active.clear(); v.parkedCameras.clear();
});
const seen = () => transportState.pendingTransmissions.has(A);
const announce = (id = "v1") => v.handleSignal({ type: "ms:new-producer", peerId: A, producerId: id, source: "screen" });
it("the tile shows, also when the SFU's word beats presence", () => { announce(); expect(seen()).toBe(false); join(); expect(seen()).toBe(true); });
it("a libp2p drop and return of the sharer, SFU untouched, keeps the tile", () => {
  join(); announce(); expect(seen()).toBe(true);
  s.handlers.get("disconnect")!(A); join();
  expect(transportState.callPeerRooms.get(A)).toBe(ROOM);
  expect(seen()).toBe(true);
});
it("a libp2p drop of the sharer: a share or camera being received keeps its picture", () => {
  join(); v.active.add(A);
  for (const [src, id] of [["screen", "v1"], ["camera", "c1"]]) { v.consumers.set(A, [...(v.consumers.get(A) ?? []), { source: src, consumer: { producerId: id, kind: "video", track: { id, kind: "video" }, close() {}, closed: false } }]); v.emit("trackAdded", A, { id, kind: "video" }, src); }
  v.emit("transmissionRestored", A, "v1");
  s.handlers.get("disconnect")!(A); join(); announce();
  const p = transportState.participants.get(A);
  expect(p?.screenTrack && p?.videoTrack).toBeTruthy();
});
it("survives one presence frame that arrives while the relay's member list lacks the sharer", () => {
  join(); announce(); s.roomPeers = new Map(); join(); s.roomPeers = new Map([[ROOM, new Set([A])]]); join();
  expect(seen()).toBe(true);
});
it("a camera nothing was showing is asked for again, or it would count as off", () => {
  join(); v.parkedCameras.set("cam", A);
  const consume = vi.spyOn(v, "consumeProducer").mockResolvedValue(undefined);
  s.handlers.get("disconnect")!(A); join();
  expect(consume).toHaveBeenCalledWith(A, "cam", "camera");
  consume.mockRestore();
});
