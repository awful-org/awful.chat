/**
 * Model: one client's media-encryption session (media-e2ee-session.ts)
 * against a key worker that answers later, and two peers in the call whose
 * CallPresence reaches us as the network delivers it - which is not always
 * in the order it was sent (gossip and the direct stream are two paths).
 *
 * Nothing is tracked in the model: every check compares what the session
 * says with what the worker holds and what the peers announce.
 *
 * Run: pnpm test:tear (or ./node_modules/.bin/tear test <this file> --runs 500)
 */
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { deriveStreamKey, newMediaEpoch } from "../room-security/media-crypto";
import { drain } from "../tear-support/browser-fakes";
import { MediaE2eeSession, type MediaE2eeManager } from "./media-e2ee-session";
import { MEDIA_E2EE_VERSION, type MediaKind, type WireMediaPresence } from "./media-e2ee-types";

const KINDS: MediaKind[] = ["camera", "screen"];
const PEERS = ["peerA", "peerB"];
const SELF = "self";
const root = () => new Uint8Array(32).fill(7);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const keyOf = (sender: string, kind: MediaKind, epoch: string) =>
  hex(deriveStreamKey(root(), { voiceChannel: "", senderPeerId: sender, kind, epoch }));

/**
 * The worker manager (media-e2ee.ts) as the session sees it: requests are
 * answered in the order they were made, when the model says so. It keeps the
 * manager's own rule that a retired epoch is refused for the rest of the call.
 */
class FakeWorker implements MediaE2eeManager {
  api = "script-transform" as MediaE2eeManager["api"];
  sendKeys = new Map<MediaKind, string>();
  receiveKeys = new Map<string, { epoch: string; key: string }>();
  #epochs = new Map<string, { current: string | null; retired: Set<string> }>();
  #pending: { run: () => void; fail: () => void }[] = [];

  get pending(): number {
    return this.#pending.length;
  }

  ackAll(): void {
    const due = this.#pending;
    this.#pending = [];
    for (const request of due) request.run();
  }

  /** The worker died: its keys with it, and nothing asked of it is answered.
   *  What the manager remembers as retired stays, as in media-e2ee.ts. */
  lose(): void {
    const due = this.#pending;
    this.#pending = [];
    this.sendKeys.clear();
    this.receiveKeys.clear();
    for (const epochs of this.#epochs.values()) epochs.current = null;
    for (const request of due) request.fail();
  }

  #request(apply: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#pending.push({
        run: () => {
          apply();
          resolve();
        },
        fail: () => reject(new Error("Media worker lost")),
      });
    });
  }

  transportSettings = () => ({});

  setSendKey(kind: MediaKind, raw: Uint8Array | null): Promise<void> {
    const key = raw ? hex(raw) : null;
    return this.#request(() => {
      if (key) this.sendKeys.set(kind, key);
      else this.sendKeys.delete(kind);
    });
  }

  async setReceiveKey(
    peerId: string,
    kind: MediaKind,
    epoch: string,
    raw: Uint8Array | null
  ): Promise<void> {
    const id = `${peerId}\n${kind}`;
    const epochs = this.#epochs.get(id) ?? { current: null, retired: new Set<string>() };
    this.#epochs.set(id, epochs);
    if (!raw) {
      if (epochs.current) epochs.retired.add(epochs.current);
      epochs.retired.add(epoch);
      epochs.current = null;
      return this.#request(() => {
        if (this.receiveKeys.get(id)?.epoch === epoch) this.receiveKeys.delete(id);
      });
    }
    if (epochs.retired.has(epoch)) throw new Error("Media epoch retired");
    if (epochs.current && epochs.current !== epoch) epochs.retired.add(epochs.current);
    epochs.current = epoch;
    const key = hex(raw);
    return this.#request(() => void this.receiveKeys.set(id, { epoch, key }));
  }

  sendCounters = async () => ({});
  attachSender(): void {}
  attachReceiver(): void {}

  reset(): void {
    this.#epochs.clear();
    this.sendKeys.clear();
    this.receiveKeys.clear();
    this.#pending = [];
  }
}

/** A peer in our call: what it announces now, and what it announced before. */
interface Peer {
  current: WireMediaPresence;
  previous: WireMediaPresence | null;
  /** The presence of theirs we heard last. */
  delivered: WireMediaPresence;
  /** The newest presence of theirs the session has been handed. */
  heard: WireMediaPresence;
  /** In our call as the roster has it; a peer drops off it for a moment in
   *  ordinary ways (a reconnect, the ghost sweep) and comes back. */
  onRoster: boolean;
}

interface App {
  session: MediaE2eeSession;
  worker: FakeWorker;
  peers: Map<string, Peer>;
}

type Act =
  | { op: "send"; kind: MediaKind }
  | { op: "stop"; kind: MediaKind }
  | { op: "ack" }
  | { op: "peerPublish"; peer: string; kind: MediaKind }
  | { op: "peerHeartbeat"; peer: string }
  | { op: "peerStale"; peer: string }
  | { op: "peerFlap"; peer: string }
  | { op: "workerLost" };

interface Snap {
  pending: number;
  send: { kind: MediaKind; announced: boolean; sealedUnderIt: boolean }[];
  peers: {
    peer: string;
    hasPrevious: boolean;
    onRoster: boolean;
    kinds: { kind: MediaKind; announced: boolean; ready: boolean; workerHasIt: boolean }[];
  }[];
}

function syncRoster(app: App): void {
  for (const p of app.peers.values()) {
    if (p.onRoster && (p.delivered.n ?? 0) > (p.heard.n ?? 0)) p.heard = p.delivered;
  }
  app.session.updatePeers(
    new Map([...app.peers].filter(([, p]) => p.onRoster).map(([id, p]) => [id, p.delivered]))
  );
}

const call = host<App, Act, null, Snap>({
  open() {
    const worker = new FakeWorker();
    const session: MediaE2eeSession = new MediaE2eeSession({
      createManager: () => worker,
      call: () => ({ voiceChannel: "", selfPeerId: SELF }),
      mediaRoot: root,
      sendPresence() {},
      recheckProducers() {},
      // MediasoupVideo.republishSources: every stream we send, started again.
      republishSources: async () => {
        const presence = session.presence();
        for (const kind of KINDS) if (presence?.[kind]) void session.prepareSend(kind);
      },
      rebuildReceiving() {},
      onState() {},
    });
    const peers = new Map<string, Peer>();
    for (const id of PEERS) {
      const presence: WireMediaPresence = { v: MEDIA_E2EE_VERSION, n: 1 };
      peers.set(id, { current: presence, previous: null, delivered: presence, heard: presence, onRoster: true });
    }
    const app = { session, worker, peers };
    syncRoster(app);
    return app;
  },
  async act(app, a) {
    if (a.op === "send") void app.session.prepareSend(a.kind);
    else if (a.op === "stop") app.session.endSend(a.kind);
    else if (a.op === "ack") app.worker.ackAll();
    else if (a.op === "workerLost") {
      // A worker's death is a task of its own: whatever it had already
      // answered has been heard in full by then.
      await drain();
      app.worker.lose();
      app.session.onWorkerLost();
    } else {
      const peer = app.peers.get(a.peer)!;
      if (a.op === "peerPublish") {
        // A camera or share (re)started: always under a new epoch.
        peer.previous = peer.current;
        peer.current = { ...peer.current, [a.kind]: newMediaEpoch(), n: (peer.current.n ?? 0) + 1 };
        peer.delivered = peer.current;
      } else if (a.op === "peerFlap") {
        peer.onRoster = !peer.onRoster;
      } else if (a.op === "peerHeartbeat") {
        peer.delivered = peer.current;
      } else {
        // An older presence of theirs arrives after the newer one.
        peer.delivered = peer.previous!;
      }
      syncRoster(app);
    }
    await drain();
    return null;
  },
  observe(app) {
    const presence = app.session.presence();
    return {
      pending: app.worker.pending,
      send: KINDS.map((kind) => {
        const epoch = presence?.[kind];
        return {
          kind,
          announced: !!epoch,
          sealedUnderIt: !!epoch && app.worker.sendKeys.get(kind) === keyOf(SELF, kind, epoch),
        };
      }),
      peers: [...app.peers].map(([peer, p]) => ({
        peer,
        hasPrevious: p.previous !== null,
        onRoster: p.onRoster,
        kinds: KINDS.map((kind) => {
          // Whatever older frame arrived after it, the newest one stands.
          const epoch = p.heard[kind];
          const held = app.worker.receiveKeys.get(`${peer}\n${kind}`);
          return {
            kind,
            announced: !!epoch,
            ready: app.session.receiveReady(peer, kind),
            workerHasIt: !!epoch && held?.epoch === epoch && held.key === keyOf(peer, kind, epoch),
          };
        }),
      })),
    };
  },
});

export default test<Act, undefined, { call: typeof call }>({
  id: "media-e2ee-session",
  maxSteps: 12,
  concurrency: 2,
  hosts: { call },
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "ack" }, 4)];
    for (const kind of KINDS) {
      out.push(choice<Act>({ op: "send", kind }, 2), choice<Act>({ op: "stop", kind }));
    }
    for (const p of w.snapshots.call.peers) {
      for (const kind of KINDS) out.push(choice<Act>({ op: "peerPublish", peer: p.peer, kind }, 2));
      out.push(choice<Act>({ op: "peerHeartbeat", peer: p.peer }, 2));
      if (p.hasPrevious) out.push(choice<Act>({ op: "peerStale", peer: p.peer }));
      out.push(choice<Act>({ op: "peerFlap", peer: p.peer }));
    }
    out.push(choice<Act>({ op: "workerLost" }));
    return out;
  },
  act(w, a) {
    w.hosts.call.send(a);
  },
  check(w) {
    const snap = w.snapshots.call;
    // Only with the worker caught up: a key on its way is not a wrong key.
    if (snap.pending > 0) return;
    for (const s of snap.send) {
      // Peers derive our key from the epoch we announce: the sealer must be on it.
      if (s.announced) expect(s.sealedUnderIt, `announced-epoch-is-sealed:${s.kind}`).toEqual(true);
    }
    for (const p of snap.peers) {
      for (const k of p.kinds) {
        if (!p.onRoster) {
          expect(k.ready, `off-roster-not-consumed:${p.peer}:${k.kind}`).toEqual(false);
          continue;
        }
        const at = `${p.peer}:${k.kind}`;
        // Nothing is consumed from a stream the worker cannot open.
        if (k.ready) expect(k.workerHasIt, `ready-means-worker-has-key:${at}`).toEqual(true);
        // The newest a peer has announced to us, we can open.
        // (Presence once carried no order: one older frame arriving after
        // a newer one retired the epoch the peer was still sending under,
        // and that stream stayed black until the peer restarted it.)
        if (k.announced) expect(k.ready, `current-epoch-gets-key:${at}`).toEqual(true);
      }
    }
  },
});
