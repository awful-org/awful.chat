import { afterEach, expect, it, vi } from "vitest";
vi.mock("@libp2p/webrtc", () => ({ webRTC: () => ({}) }));
import { createLibp2p } from "libp2p";
import { webSockets } from "@libp2p/websockets";
import { noise } from "@libp2p/noise";
import { yamux } from "@libp2p/yamux";
import type { Connection } from "@libp2p/interface";
import { LibP2PTransport } from "./transport";
import { newRoomSecret } from "$lib/room-security/keys";
import { encode } from "$lib/utils";

// The room-stream dedup (admitRoomStream) when the two ends of a pair open
// their streams over DIFFERENT connections - the glare the transport calls
// routine ("both sides dial each other from the same rendezvous reply"),
// where libp2p's findExistingConnection hands each side its own. Nothing
// orders two connections, so the larger peer's hello can land after the
// smaller peer's own stream has proven itself - by when the larger peer has
// closed its stream in favour of the smaller peer's. Closing the proven one
// for it left both ends with no channel, and a frame sent on it in between
// was reported sent and never arrived: every run at 25 ms, now and then at
// 10 ms (once 7 of 40 rooms with no channel and 7 frames lost). The skew-0
// and no-delay cases are controls.

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((stop) => stop())); });

async function peer() {
  const node = await createLibp2p({
    addresses: { listen: ["/ip4/127.0.0.1/tcp/0/ws"] },
    transports: [webSockets()], connectionEncrypters: [noise()], streamMuxers: [yamux()],
  });
  const transport = new LibP2PTransport();
  const internal = transport as any;
  internal.node = node;
  internal.rendezvousSend = () => {};
  internal.dialPeer = async () => {};
  await internal.handleRoomStreams(node);
  cleanup.push(async () => {
    for (const room of transport.rooms()) transport.leaveRoom(room);
    await node.stop();
  });
  return { node, transport, internal };
}

function verifiedChannels(transport: LibP2PTransport, room: string): number {
  let n = 0;
  for (const entry of (transport as any).secureStreams) if (entry.room === room && entry.channel?.verified) n++;
  return n;
}

/** The stream as attachRoomStream sees it, with its `kinds` of event arriving `ms` late, in order. */
function late(stream: any, ms: number, kinds = ["message", "close"]) {
  const target = new EventTarget();
  const forward = (event: Event) => {
    const copy = Object.assign(new Event(event.type), { data: (event as any).data });
    if (kinds.includes(event.type)) setTimeout(() => target.dispatchEvent(copy), ms);
    else target.dispatchEvent(copy);
  };
  stream.addEventListener("message", forward);
  stream.addEventListener("close", forward);
  return {
    get status() { return stream.status; },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    send: (frame: Uint8Array) => stream.send(frame),
    onDrain: (options?: unknown) => stream.onDrain(options),
    abort: (err: Error) => stream.abort(err),
  };
}

/** The stream as attachRoomStream sees it, able to go deaf: no more events, and closing it sends no reset. */
function deafable(stream: any) {
  const target = new EventTarget();
  let deaf = false;
  const forward = (event: Event) => {
    if (deaf) return;
    target.dispatchEvent(Object.assign(new Event(event.type), { data: (event as any).data }));
  };
  stream.addEventListener("message", forward);
  stream.addEventListener("close", forward);
  return {
    proxy: {
      get status() { return stream.status; },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      send: (frame: Uint8Array) => stream.send(frame),
      onDrain: (options?: unknown) => stream.onDrain(options),
      abort: (err: Error) => { if (!deaf) stream.abort(err); },
    },
    goDeaf: () => { deaf = true; },
  };
}

async function twoConnections() {
  const [p1, p2] = await Promise.all([peer(), peer()]);
  const [small, large] = p1.node.peerId.toString() < p2.node.peerId.toString() ? [p1, p2] : [p2, p1];
  const smallId = small.node.peerId.toString(), largeId = large.node.peerId.toString();
  // Glare: each side dialled the other.
  const c1 = await small.node.dial(large.node.getMultiaddrs());
  const c2 = await large.node.dial(small.node.getMultiaddrs(), { force: true });
  await vi.waitFor(() => {
    expect(small.node.getConnections(large.node.peerId)).toHaveLength(2);
    expect(large.node.getConnections(small.node.peerId)).toHaveLength(2);
  });
  const c2AtSmall = small.node.getConnections(large.node.peerId).find((c) => c !== c1) as Connection;
  // Each side's own dial is the connection it opens room streams on.
  small.node.dial = (async () => c1) as any;
  large.node.dial = (async () => c2) as any;
  small.internal.connectedPeers.add(largeId);
  large.internal.connectedPeers.add(smallId);
  return { small, large, smallId, largeId, c1, c2, c2AtSmall };
}

// BENCH_PIECE=1 runs the same transport test repeatedly over both paths.
// Times are from sendDirectPiece to the authenticated message event, not
// file download times. No ICE, WebTorrent, file decryption or network shaping.
it("delivers a piece over a second libp2p connection without migrating or dialing chat", async () => {
  const { small, large, largeId, smallId, c1, c2AtSmall } = await twoConnections();
  // Real loopback Noise/yamux connections; model the first as the circuit.
  Object.defineProperty(c1, "direct", { value: false, configurable: true });
  const secret = newRoomSecret();
  const room = small.transport.joinSecureRoom(secret);
  large.transport.joinSecureRoom(secret);
  small.internal.verifyDiscoveredRoomPeer(room, largeId);
  await vi.waitFor(() => {
    expect(small.internal.liveRoomChannel(room, largeId)?.connection).toBe(c1);
    expect(large.transport.isRoomPeer(room, smallId)).toBe(true);
  });
  const dial = vi.spyOn(small.node, "dial");
  const open = vi.spyOn(c2AtSmall, "newStream");
  let complete: (at: number) => void;
  const data = encode({ type: "__file_signal", payload: {
    kind: "file-wt-signal", infoHash: "b".repeat(40), signal: { type: "piece" },
    piece: "A".repeat(174764), session: "s",
  } });
  const received = vi.fn((peer: string, bytes: Uint8Array, scope: string | null) => {
    const at = performance.now();
    expect(peer).toBe(smallId);
    expect(Buffer.compare(bytes, data)).toBe(0);
    expect(scope).toBe(room);
    complete(at);
  });
  large.transport.on("message", received);
  const benchmark = process.env.BENCH_PIECE === "1";
  const times = { direct: [] as number[], mixed: [] as number[] };
  const rounds = benchmark ? 12 : 1;
  for (let i = 0; i < rounds; i++) {
    for (const direct of benchmark ? [i % 2 === 0, i % 2 !== 0] : [false]) {
      Object.defineProperty(c1, "direct", { value: direct });
      const delivered = new Promise<number>(resolve => { complete = resolve; });
      const start = performance.now();
      expect(await small.transport.sendDirectPiece(largeId, room, data)).toBe(true);
      const ms = (await delivered) - start;
      if (i) times[direct ? "direct" : "mixed"].push(ms);
      await vi.waitFor(() => expect(small.internal.pieceStreams.size + large.internal.pieceStreams.size).toBe(0));
    }
  }
  if (benchmark) for (const [path, samples] of Object.entries(times)) {
    const median = samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    process.stdout.write(`${path} 128 KiB loopback median: ${median.toFixed(2)} ms\n`);
  }
  expect(received).toHaveBeenCalledTimes(benchmark ? 2 * rounds : 1);
  expect(open).toHaveBeenCalledTimes(rounds);
  expect(dial).not.toHaveBeenCalled();
  expect(small.internal.liveRoomChannel(room, largeId).connection).toBe(c1);
});

it("keeps one working channel when both ends open a room at once over different connections", async () => {
  const { small, large, smallId, largeId, c2AtSmall } = await twoConnections();
  // The larger peer's connection is the slower one by a few ms.
  const attach = small.internal.attachSecureStream.bind(small.internal);
  small.internal.attachSecureStream = (stream: any, connection: Connection, initiate?: unknown) =>
    attach(!initiate && connection === c2AtSmall ? late(stream, 25) : stream, connection, initiate);

  const secret = newRoomSecret();
  const room = small.transport.joinSecureRoom(secret);
  large.transport.joinSecureRoom(secret);
  // Discovery from both ends at once.
  small.internal.verifyDiscoveredRoomPeer(room, largeId);
  large.internal.verifyDiscoveredRoomPeer(room, smallId);

  await new Promise((resolve) => setTimeout(resolve, 1_000));
  // Both still count each other in...
  expect(small.transport.isRoomPeer(room, largeId)).toBe(true);
  expect(large.transport.isRoomPeer(room, smallId)).toBe(true);
  // ...and the spec says the stream the smaller peer started is kept.
  expect({ small: verifiedChannels(small.transport, room), large: verifiedChannels(large.transport, room) })
    .toEqual({ small: 1, large: 1 });
}, 20_000);

for (const skew of [0, 25]) {
  it(`a frame the larger peer sends on its freshly proven channel reaches the smaller one (skew ${skew} ms)`, async () => {
    const { small, large, smallId, largeId, c2AtSmall } = await twoConnections();
    if (skew) {
      const attach = small.internal.attachSecureStream.bind(small.internal);
      small.internal.attachSecureStream = (stream: any, connection: Connection, initiate?: unknown) =>
        attach(!initiate && connection === c2AtSmall ? late(stream, skew) : stream, connection, initiate);
    }
    const secret = newRoomSecret();
    const room = small.transport.joinSecureRoom(secret);
    large.transport.joinSecureRoom(secret);
    const atSmall = vi.fn();
    small.transport.on("message", atSmall);
    // What the app does on roomPeers news at the larger end: catch the new member up.
    let sent: Promise<boolean> | null = null;
    large.transport.on("roomPeers", (r: string, peers: string[]) => {
      if (r === room && peers.includes(smallId) && !sent) {
        sent = new Promise((resolve) => setTimeout(() => {
          resolve(large.transport.sendRoom(smallId, room, new Uint8Array([42])));
        }, 15));
      }
    });
    small.internal.verifyDiscoveredRoomPeer(room, largeId);
    large.internal.verifyDiscoveredRoomPeer(room, smallId);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(sent).not.toBeNull();
    const result = await sent!;
    console.log(`skew ${skew}: sendRoom returned ${result}; delivered ${atSmall.mock.calls.length}; channels small=${
      verifiedChannels(small.transport, room)} large=${verifiedChannels(large.transport, room)}`);
    expect(atSmall).toHaveBeenCalledWith(largeId, new Uint8Array([42]), room);
    // Delivered is not enough: with the crossing closing the proven channel,
    // this frame still arrived on it, and then neither end held one.
    expect({ small: verifiedChannels(small.transport, room), large: verifiedChannels(large.transport, room) })
      .toEqual({ small: 1, large: 1 });
  }, 20_000);
}

it("40 rooms discovered from both ends at once, each end on its own connection, no artificial delay", async () => {
  const { small, large, smallId, largeId } = await twoConnections();
  const secrets = Array.from({ length: 40 }, () => newRoomSecret());
  const rooms = secrets.map((secret) => small.transport.joinSecureRoom(secret));
  for (const secret of secrets) large.transport.joinSecureRoom(secret);
  // What the app does on news: catch the member up, right away.
  const sent: Array<{ room: string; ok: Promise<boolean> }> = [];
  large.transport.on("roomPeers", (room: string, peers: string[]) => {
    if (peers.includes(smallId)) sent.push({ room, ok: large.transport.sendRoom(smallId, room, new Uint8Array([7])) });
  });
  const atSmall = vi.fn();
  small.transport.on("message", atSmall);
  for (const room of rooms) {
    small.internal.verifyDiscoveredRoomPeer(room, largeId);
    large.internal.verifyDiscoveredRoomPeer(room, smallId);
  }
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const none = rooms.filter((room) => verifiedChannels(small.transport, room) === 0 && verifiedChannels(large.transport, room) === 0);
  const okCount = (await Promise.all(sent.map((s) => s.ok))).filter(Boolean).length;
  const deliveredRooms = new Set(atSmall.mock.calls.map((call) => call[2]));
  const lost = sent.filter((s) => !deliveredRooms.has(s.room)).length;
  console.log(`two connections, 40 rooms: rooms with no channel at either end ${none.length}; catch-up sends true ${okCount}/${sent.length}; lost ${lost}`);
  expect(none).toHaveLength(0);
  expect(lost).toBe(0);
}, 30_000);

for (const skew of [3, 10]) {
  it(`40 rooms at once, the larger peer's connection ${skew} ms slower`, async () => {
    const { small, large, smallId, largeId, c2AtSmall } = await twoConnections();
    const attach = small.internal.attachSecureStream.bind(small.internal);
    small.internal.attachSecureStream = (stream: any, connection: Connection, initiate?: unknown) =>
      attach(!initiate && connection === c2AtSmall ? late(stream, skew) : stream, connection, initiate);
    const secrets = Array.from({ length: 40 }, () => newRoomSecret());
    const rooms = secrets.map((secret) => small.transport.joinSecureRoom(secret));
    for (const secret of secrets) large.transport.joinSecureRoom(secret);
    const sent: Array<{ room: string; ok: Promise<boolean> }> = [];
    large.transport.on("roomPeers", (room: string, peers: string[]) => {
      if (peers.includes(smallId)) sent.push({ room, ok: large.transport.sendRoom(smallId, room, new Uint8Array([7])) });
    });
    const atSmall = vi.fn();
    small.transport.on("message", atSmall);
    for (const room of rooms) {
      small.internal.verifyDiscoveredRoomPeer(room, largeId);
      large.internal.verifyDiscoveredRoomPeer(room, smallId);
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const none = rooms.filter((room) => verifiedChannels(small.transport, room) === 0 && verifiedChannels(large.transport, room) === 0);
    const okCount = (await Promise.all(sent.map((s) => s.ok))).filter(Boolean).length;
    const deliveredRooms = new Set(atSmall.mock.calls.map((call) => call[2]));
    const lost = sent.filter((s) => !deliveredRooms.has(s.room)).length;
    console.log(`skew ${skew} ms, 40 rooms: no channel at either end ${none.length}; catch-up sendRoom true ${okCount}/${sent.length}; never arrived ${lost}`);
    expect(none).toHaveLength(0);
    expect(lost).toBe(0);
  }, 30_000);
}

it("lets the larger peer replace a channel it lost moments after it proved, and its frame arrives", async () => {
  const { small, large, smallId, largeId } = await twoConnections();
  // The smaller end hears that its stream ended only late - its reset still on
  // the way - so ours is live here, and young, when their new hello lands.
  const attach = small.internal.attachSecureStream.bind(small.internal);
  small.internal.attachSecureStream = (stream: any, connection: Connection, initiate?: unknown) =>
    attach(initiate ? late(stream, 3_000, ["close"]) : stream, connection, initiate);
  const secret = newRoomSecret();
  const room = small.transport.joinSecureRoom(secret);
  large.transport.joinSecureRoom(secret);
  small.internal.verifyDiscoveredRoomPeer(room, largeId);
  await vi.waitFor(() => {
    expect(small.transport.isRoomPeer(room, largeId)).toBe(true);
    expect(large.transport.isRoomPeer(room, smallId)).toBe(true);
  });
  // The larger end loses its end of it - reloaded, or closed it - at once.
  for (const entry of [...large.internal.secureStreams]) entry.close();
  const atSmall = vi.fn();
  small.transport.on("message", atSmall);
  // Its fresh stream is no crossing: let in, it proves, and it takes over.
  expect(await large.transport.sendRoom(smallId, room, new Uint8Array([9]))).toBe(true);
  await vi.waitFor(() => expect(atSmall).toHaveBeenCalledWith(largeId, new Uint8Array([9]), room));
  expect({ small: verifiedChannels(small.transport, room), large: verifiedChannels(large.transport, room) })
    .toEqual({ small: 1, large: 1 });
}, 20_000);

it("holds what the smaller peer sends while the larger peer's fresh stream proves, and it arrives", async () => {
  const { small, large, smallId, largeId } = await twoConnections();
  // The larger end's view of the streams the smaller one opens can go deaf.
  const deafen: Array<() => void> = [];
  const attach = large.internal.attachSecureStream.bind(large.internal);
  large.internal.attachSecureStream = (stream: any, connection: Connection, initiate?: unknown) => {
    if (initiate) return attach(stream, connection, initiate);
    const view = deafable(stream);
    deafen.push(view.goDeaf);
    return attach(view.proxy, connection, initiate);
  };
  const secret = newRoomSecret();
  const room = small.transport.joinSecureRoom(secret);
  large.transport.joinSecureRoom(secret);
  small.internal.verifyDiscoveredRoomPeer(room, largeId);
  await vi.waitFor(() => {
    expect(small.transport.isRoomPeer(room, largeId)).toBe(true);
    expect(large.transport.isRoomPeer(room, smallId)).toBe(true);
  });
  // The larger end loses its end of the smaller peer's young channel with no
  // reset reaching the smaller one - a reload over a circuit still reading open.
  for (const goDeaf of deafen) goDeaf();
  for (const entry of [...large.internal.secureStreams]) entry.close();
  // The smaller end sends the moment the larger peer's fresh hello is let in.
  let duringHandshake: Promise<boolean> | null = null;
  const admit = small.internal.admitRoomStream.bind(small.internal);
  small.internal.admitRoomStream = (entry: any, r: string) => {
    const ok = admit(entry, r);
    if (ok && !duringHandshake) duringHandshake = small.transport.sendRoom(largeId, room, new Uint8Array([5]));
    return ok;
  };
  const atLarge = vi.fn();
  large.transport.on("message", atLarge);
  expect(await large.transport.sendRoom(smallId, room, new Uint8Array([9]))).toBe(true);
  await vi.waitFor(() => expect(duringHandshake).not.toBeNull());
  // It used to go on the old channel, whose far end was gone: reported sent, and lost.
  expect(await duringHandshake!).toBe(true);
  await vi.waitFor(() => expect(atLarge).toHaveBeenCalledWith(smallId, new Uint8Array([5]), room));
  expect({ small: verifiedChannels(small.transport, room), large: verifiedChannels(large.transport, room) })
    .toEqual({ small: 1, large: 1 });
}, 20_000);
