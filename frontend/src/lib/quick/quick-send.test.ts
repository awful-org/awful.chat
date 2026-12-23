import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveRoomKeys, newRoomSecret } from "$lib/room-security/keys";

const SECRET = newRoomSecret();
const ROOM = deriveRoomKeys(SECRET).discoveryId;
const HASH = "a".repeat(40);
const FILE = { infoHash: HASH, filename: "private.txt", mimeType: "text/plain", size: 6,
  encryption: { version: 2 as const, key: "A".repeat(43), id: "A".repeat(22), size: 6, chunkSize: 1048576 } };
const offer = (file = FILE) => ({ type: "__file_signal", payload: { kind: "file-seeder", file } });
const frame = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
type PreparationReport = (
  source: File,
  phase: "encrypting" | "hashing" | "caching",
  progress: number,
) => void;
class Events {
  handlers = new Map<string, Function[]>();
  on(event: string, fn: Function) { this.handlers.set(event, [...this.handlers.get(event) ?? [], fn]); }
  emit(event: string, ...args: unknown[]) { for (const fn of this.handlers.get(event) ?? []) fn(...args); }
}
class FakeTransport extends Events {
  members = new Set<string>();
  connect = vi.fn(async () => {});
  disconnect = vi.fn(async () => {});
  joinSecureRoom = vi.fn();
  leaveRoom = vi.fn();
  sendRoom = vi.fn(async (_peer: string, _room: string, _data: Uint8Array) => true);
  sendDirectPiece = vi.fn(async (_peer: string, _room: string, _data: Uint8Array, _allowed: () => boolean) => true);
  isRoomPeer(room: string, peer: string) { return room === ROOM && this.members.has(peer); }
  peersInRoom() { return [...this.members]; }
  selfId() { return "self"; }
  message(v: unknown, room: string | undefined = ROOM, peer = "friend") { this.emit("message", peer, frame(v), room); }
}
class FakeFiles extends Events {
  lookup?: (hash: string) => Promise<File | null>;
  setLocalFileLookup(fn: typeof this.lookup) { this.lookup = fn; }
  seedEncryptedFiles = vi.fn(async (_files: File[], _onProgress?: PreparationReport) => [FILE]);
  seedStoredFile = vi.fn(async () => true);
  stopSeeding = vi.fn(async (_hash: string) => {});
  disconnectFilePeers = vi.fn();
  isBeingDownloaded = vi.fn((_hash: string) => false);
  onPeerConnect = vi.fn();
  onPeerDisconnect = vi.fn();
  handleSignal = vi.fn();
  ensureDownload = vi.fn();
  destroy = vi.fn();
}
let t: FakeTransport;
let f: FakeFiles;
vi.mock("$lib/transport/libp2p/transport", () => ({ LibP2PTransport: class { constructor() { return t; } } }));
vi.mock("$lib/transport/file/webtorrent", () => ({ WebTorrentFileTransport: class { constructor() { return f; } } }));
vi.mock("$lib/transport/file/ciphertext-store", () => ({ removeCiphertext: vi.fn(async () => {}) }));
vi.mock("$lib/transport/ice-server-list", () => ({ refreshTurnCredentials: async () => {} }));
vi.mock("$lib/runtime-config", () => ({ isConfigured: () => true }));
let qs: typeof import("./quick-send.svelte");
beforeEach(async () => {
  vi.resetModules(); t = new FakeTransport(); f = new FakeFiles();
  qs = await import("./quick-send.svelte");
});
afterEach(() => { qs.stopQuickSend(); vi.unstubAllGlobals(); });
async function start() {
  await qs.startQuickSend(SECRET); t.members.add("friend"); t.emit("roomPeers", ROOM, ["friend"]);
}
/** Metadata stripping runs first; wait until the file reaches encryption. */
const seeding = () => vi.waitFor(() => expect(f.seedEncryptedFiles).toHaveBeenCalled());
function sent() { return t.sendRoom.mock.calls.map(([, room, data]) => ({ room, msg: JSON.parse(new TextDecoder().decode(data)) })); }

describe("protected quick send", () => {
  it("joins a validated capability and sends only on the derived room", async () => {
    await start(); expect(t.joinSecureRoom).toHaveBeenCalledWith(SECRET);
    await qs.offerFiles([new File(["secret"], "private.txt")]);
    expect(f.seedEncryptedFiles).toHaveBeenCalledOnce();
    expect(sent()).toContainEqual({ room: ROOM, msg: offer() });
    expect(await f.lookup?.(HASH)).toBeNull();
  });
  it("knows when somebody is downloading a file offered here, and only then", async () => {
    await start();
    f.isBeingDownloaded.mockImplementation(hash => hash === HASH);
    // Theirs, being passed on from here, is not this person's file to guard.
    t.message(offer());
    expect(qs.isOfferBeingDownloaded()).toBe(false);
    await qs.offerFiles([new File(["secret"], "private.txt")]);
    expect(qs.isOfferBeingDownloaded()).toBe(true);
    f.isBeingDownloaded.mockReturnValue(false);
    expect(qs.isOfferBeingDownloaded()).toBe(false);
    f.isBeingDownloaded.mockReturnValue(true);
    qs.stopQuickSend();
    expect(qs.isOfferBeingDownloaded()).toBe(false);
  });
  it("shows selected files while their ciphertext and torrent are prepared", async () => {
    await start(); let finish!: (files: typeof FILE[]) => void;
    f.seedEncryptedFiles.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    const pending = qs.offerFiles([new File(["secret"], "private.txt")]);
    await seeding();
    expect(qs.quickSend.preparing).toEqual([
      { id: expect.any(Number), filename: "private.txt", size: 6, phase: "encrypting", progress: 0 },
    ]);
    expect(qs.quickSend.offered).toEqual([]);
    finish([FILE]); await pending;
    expect(qs.quickSend.preparing).toEqual([]);
    expect(qs.quickSend.offered).toEqual([FILE]);
  });
  it("reports overall encryption, hashing and browser-cache progress", async () => {
    await start();
    let finish!: (files: typeof FILE[]) => void;
    let report!: PreparationReport;
    f.seedEncryptedFiles.mockImplementationOnce((_files, onProgress) => new Promise((resolve) => {
      report = onProgress!;
      finish = resolve;
    }));
    const source = new File(["secret"], "private.txt");
    const pending = qs.offerFiles([source]);
    await seeding();
    report(source, "encrypting", 0.5);
    expect(qs.quickSend.preparing[0]).toMatchObject({ phase: "encrypting", progress: 1 / 6 });
    report(source, "hashing", 0.5);
    expect(qs.quickSend.preparing[0]).toMatchObject({ phase: "hashing", progress: 0.5 });
    report(source, "caching", 1);
    expect(qs.quickSend.preparing[0]).toMatchObject({ phase: "caching", progress: 1 });
    finish([FILE]); await pending;
    expect(qs.quickSend.preparing).toEqual([]);
  });
  it("removes an offer, stops its torrent and deletes its cached ciphertext", async () => {
    await start(); await qs.offerFiles([new File(["secret"], "private.txt")]);
    await qs.removeOfferedFile(HASH);
    const { removeCiphertext } = await import("$lib/transport/file/ciphertext-store");
    expect(f.stopSeeding).toHaveBeenCalledWith(HASH);
    expect(removeCiphertext).toHaveBeenCalledWith(HASH);
    expect(qs.quickSend.offered).toEqual([]);
    expect(qs.quickSend.transfers.size).toBe(0);
    // A late wire from the withdrawn seed must not be served either.
    t.message({ type: "__file_signal", payload: { kind: "file-wt-signal", infoHash: HASH, signal: {} } });
    expect(f.handleSignal).not.toHaveBeenCalled();
  });
  it("declines an offer for the session, even when it is announced again", async () => {
    await start(); t.message(offer());
    await qs.declineFile(HASH);
    expect(qs.quickSend.incoming).toEqual([]);
    f.handleSignal.mockClear();
    t.message(offer());
    expect(qs.quickSend.incoming).toEqual([]);
    expect(f.stopSeeding).not.toHaveBeenCalled();
    expect(f.handleSignal).not.toHaveBeenCalled();
  });
  it("cancels a running download and deletes what it fetched", async () => {
    await start(); t.message(offer()); qs.acceptFile(HASH);
    f.emit("transfer", { ...FILE, status: "downloading", progress: 0.4 });
    await qs.declineFile(HASH);
    const { removeCiphertext } = await import("$lib/transport/file/ciphertext-store");
    expect(f.stopSeeding).toHaveBeenCalledWith(HASH);
    expect(removeCiphertext).toHaveBeenCalledWith(HASH);
    expect(qs.quickSend.incoming).toEqual([]);
    expect(qs.quickSend.transfers.size).toBe(0);
    f.handleSignal.mockClear();
    t.message({ type: "__file_signal", payload: { kind: "file-wt-signal", infoHash: HASH, signal: {} } });
    expect(f.handleSignal).not.toHaveBeenCalled();
  });
  it("a withdrawn offer does not come back as somebody else's", async () => {
    await start(); await qs.offerFiles([new File(["secret"], "private.txt")]);
    await qs.removeOfferedFile(HASH);
    t.message(offer());
    expect(qs.quickSend.incoming).toEqual([]);
  });
  it("ignores late transfer events for a declined file", async () => {
    await start(); t.message(offer()); qs.acceptFile(HASH);
    await qs.declineFile(HASH);
    f.emit("transfer", { ...FILE, status: "downloading", progress: 0.9 });
    expect(qs.quickSend.transfers.size).toBe(0);
  });
  it("mints a high-entropy capability", async () => {
    await qs.startQuickSend(); expect(qs.quickSend.code).toMatch(/^r2_[a-z2-7]{52}$/);
    expect(qs.quickSend.isHost).toBe(true);
  });
  it.each(["7QK3M9AB2C", ROOM, "", `${SECRET}junk`])("rejects non-capability %s without fallback", async code => {
    await qs.startQuickSend(code); expect(qs.quickSend.status).toBe("failed");
    expect(t.connect).not.toHaveBeenCalled();
  });
  it("does not treat relay discovery as membership", async () => {
    await qs.startQuickSend(SECRET);
    t.emit("roomPeers", ROOM, ["stranger"]); t.emit("connect", "stranger"); t.message(offer(), ROOM, "stranger");
    expect(f.onPeerConnect).not.toHaveBeenCalled(); expect(f.handleSignal).not.toHaveBeenCalled();
    expect(t.sendRoom).not.toHaveBeenCalled();
  });
  it("rejects wrong-room and unauthenticated frames from a real member", async () => {
    await start(); t.message(offer(), "rd2_wrong"); t.emit("message", "friend", frame(offer()));
    expect(qs.quickSend.incoming).toEqual([]); expect(f.handleSignal).not.toHaveBeenCalled();
  });
  it("surfaces protected offers and downloads only after consent", async () => {
    await start(); t.message(offer()); expect(qs.quickSend.incoming).toEqual([FILE]);
    expect(f.ensureDownload).not.toHaveBeenCalled(); qs.acceptFile("unknown"); expect(f.ensureDownload).not.toHaveBeenCalled();
    qs.acceptFile(HASH); expect(f.ensureDownload).toHaveBeenCalledWith(FILE, { retry: false });
  });
  it("rejects plaintext, malformed signals and descriptor substitution", async () => {
    await start();
    for (const payload of [{ kind: "file-seeder" }, { kind: "file-seeder", file: { ...FILE, encryption: undefined } },
      { kind: "file-seeder", file: { ...FILE, size: 7 } }, { kind: "file-seeder", file: { ...FILE, infoHash: "bad" } },
      { kind: "file-wt-signal", infoHash: HASH, signal: {} }, { kind: "unknown", infoHash: HASH }]) {
      expect(() => t.message({ type: "__file_signal", payload })).not.toThrow();
    }
    expect(f.handleSignal).not.toHaveBeenCalled();
    t.message(offer()); t.message(offer({ ...FILE, filename: "substituted.txt" }));
    t.message(offer({ ...FILE, encryption: { ...FILE.encryption, key: "B".repeat(42) + "A" } }));
    expect(f.handleSignal).toHaveBeenCalledOnce(); expect(qs.quickSend.incoming).toEqual([FILE]);
  });
  it("announces the retained ciphertext after authentication without reseeding plaintext", async () => {
    await start(); t.message(offer()); qs.acceptFile(HASH); t.sendRoom.mockClear();
    f.emit("downloaded", HASH, new Blob(["secret"]));
    expect(sent()).toContainEqual({ room: ROOM, msg: offer() });
    expect(f.seedEncryptedFiles).not.toHaveBeenCalled(); expect(await f.lookup?.(HASH)).toBeNull();
    expect(f.seedStoredFile).toHaveBeenCalledWith(FILE);
  });
  it.each(["once", "save-data"])("does not reshare received ciphertext under %s", async mode => {
    await start();
    if (mode === "once") { t.message({ type: "__qs_mode", mode: "once" }); t.message({ type: "__qs_mode", mode: "multi" }); }
    else vi.stubGlobal("navigator", { connection: { saveData: true } });
    t.message(offer()); qs.acceptFile(HASH); t.sendRoom.mockClear(); f.emit("downloaded", HASH, new Blob(["secret"]));
    f.emit("signal", "friend", { kind: "file-seeder", file: FILE });
    expect(sent().map(s => s.msg)).toEqual([{ type: "__qs_ack", infoHash: HASH }]);
    expect(f.onPeerDisconnect).toHaveBeenCalledWith("friend");
    expect(await f.lookup?.(HASH)).toBeNull();
    expect(f.seedStoredFile).not.toHaveBeenCalled();
    f.handleSignal.mockClear(); t.message({ type: "__file_signal", payload: { kind: "file-wt-signal", infoHash: HASH, signal: {} } });
    expect(f.handleSignal).not.toHaveBeenCalled();
  });
  it("closes a once link only for an authenticated acknowledgement of its offer", async () => {
    await start(); qs.setQuickSendMode("once"); await qs.offerFiles([new File(["secret"], "private.txt")]);
    t.message({ type: "__qs_ack", infoHash: HASH }); expect(qs.quickSend.closed).toBe(false);
    t.message({ type: "__file_signal", payload: { kind: "file-wt-signal", infoHash: HASH, signal: { type: "offer", sdp: "v=0\r\n" } } });
    t.message({ type: "__qs_ack", infoHash: HASH }, "wrong"); expect(qs.quickSend.closed).toBe(false);
    t.message({ type: "__qs_ack", infoHash: "b".repeat(40) }); expect(qs.quickSend.closed).toBe(false);
    t.message({ type: "__qs_ack", infoHash: HASH }); expect(qs.quickSend.closed).toBe(true);
    expect(t.leaveRoom).toHaveBeenCalledWith(ROOM); expect(f.onPeerDisconnect).toHaveBeenCalledWith("friend");
  });
  it("reserves a once link across competing offers, direct replies and a lost acknowledgement", async () => {
    await start(); qs.setQuickSendMode("once"); await qs.offerFiles([new File(["secret"], "private.txt")]);
    t.members.add("second"); t.emit("roomPeers", ROOM, ["second"]);
    const request = { kind: "file-wt-signal", infoHash: HASH, signal: { type: "offer", sdp: "v=0\r\n" } };
    const ask = (peer: string, wantPiece: boolean) =>
      t.message({ type: "__file_signal", payload: { ...request, wantPiece } }, ROOM, peer);
    expect(qs.hasPendingHandover()).toBe(false);
    ask("friend", true); ask("second", false);
    expect(qs.hasPendingHandover()).toBe(true);
    expect(f.handleSignal).toHaveBeenCalledTimes(1);
    expect(f.handleSignal).toHaveBeenCalledWith("friend", expect.objectContaining({ wantPiece: true }));
    f.emit("signal", "second", { ...request, piece: "data" });
    expect(t.sendDirectPiece).not.toHaveBeenCalled();
    t.message({ type: "__qs_ack", infoHash: HASH }, ROOM, "second");
    expect(qs.quickSend.closed).toBe(false);
    t.emit("disconnect", "friend"); ask("second", true);
    expect(qs.hasPendingHandover()).toBe(true);
    expect(f.handleSignal).toHaveBeenCalledTimes(1);
    t.emit("connect", "friend"); ask("friend", false);
    expect(f.handleSignal).toHaveBeenCalledTimes(2);
    t.message({ type: "__qs_ack", infoHash: HASH });
    expect(qs.quickSend.closed).toBe(true);
    expect(qs.hasPendingHandover()).toBe(false);
  });
  it("invalidates a queued multi-recipient piece when the sender switches to once", async () => {
    await start(); await qs.offerFiles([new File(["secret"], "private.txt")]);
    f.emit("signal", "friend", { kind: "file-wt-signal", infoHash: HASH, piece: "data" });
    const allowed = t.sendDirectPiece.mock.calls[0][3];
    expect(allowed()).toBe(true);
    qs.setQuickSendMode("once");
    expect(f.disconnectFilePeers).toHaveBeenCalledWith(HASH);
    expect(allowed()).toBe(false);
    expect(f.onPeerDisconnect).not.toHaveBeenCalled();
  });
  it("unwires revoked members and rejects their subsequent frames", async () => {
    await start(); t.members.clear(); t.emit("roomPeers", ROOM, []); t.message(offer());
    expect(f.onPeerDisconnect).toHaveBeenCalledWith("friend"); expect(qs.quickSend.incoming).toEqual([]);
  });
  it("invalid replacement tears down the old session and stale callbacks cannot revive it", async () => {
    await start(); await qs.startQuickSend("bad"); f.emit("transfer", { infoHash: HASH }); t.message(offer());
    expect(t.disconnect).toHaveBeenCalled(); expect(f.destroy).toHaveBeenCalled();
    expect(qs.quickSend.transfers.size).toBe(0); expect(qs.quickSend.incoming).toEqual([]);
  });
  it("stopping while connect is pending prevents late joins", async () => {
    let finish!: () => void; t.connect.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    const pending = qs.startQuickSend(SECRET); qs.stopQuickSend(); finish(); await pending;
    expect(t.joinSecureRoom).not.toHaveBeenCalled(); expect(qs.quickSend.status).toBe("idle");
  });
  it("stopping before encryption starts seeds nothing", async () => {
    await start();
    const pending = qs.offerFiles([new File(["secret"], "private.txt")]); qs.stopQuickSend(); await pending;
    expect(f.seedEncryptedFiles).not.toHaveBeenCalled();
  });
  it("deletes retained ciphertext and discards a late encryption result", async () => {
    await start(); let finish!: (files: typeof FILE[]) => void;
    f.seedEncryptedFiles.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    const pending = qs.offerFiles([new File(["secret"], "private.txt")]); await seeding();
    qs.stopQuickSend(); finish([FILE]); await pending;
    const { removeCiphertext } = await import("$lib/transport/file/ciphertext-store");
    expect(removeCiphertext).toHaveBeenCalledWith(HASH); expect(qs.quickSend.offered).toEqual([]);
  });
});
