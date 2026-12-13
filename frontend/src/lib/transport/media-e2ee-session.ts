/**
 * The encryption session of one client's SFU media (docs/design/video-e2ee.md):
 * which epoch each of our streams is under, which epoch each peer in our
 * call announces, and the keys that follow from both.
 *
 * mediasoup.ts asks it questions through MediaE2eeHooks and knows nothing of
 * keys or presence; the worker manager (media-e2ee.ts) holds the keys and
 * knows nothing of calls. Everything this needs from the app is injected, so
 * it runs in a test without libp2p, mediasoup or a worker.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { deriveStreamKey, newMediaEpoch } from "$lib/room-security/media-crypto";
import {
  MEDIA_E2EE_VERSION,
  MEDIA_KINDS,
  type MediaE2eeHooks,
  type MediaE2eeMode,
  type MediaKind,
  type PeerMediaE2eeState,
  type WireMediaPresence,
} from "./media-e2ee-types";
import type { MediaE2ee, MediaE2eeEvents } from "./media-e2ee";

/** What the session uses of the worker manager. */
export type MediaE2eeManager = Pick<
  MediaE2ee,
  | "api"
  | "transportSettings"
  | "setSendKey"
  | "setReceiveKey"
  | "sendCounters"
  | "attachSender"
  | "attachReceiver"
  | "reset"
>;

/** Our side of the call, as stream keys need it. */
export interface MediaE2eeCall {
  /** The voice channel of the call's room; "" is the room's default call. */
  voiceChannel: string;
  /** The peer id this device joins the SFU under, which the SFU reports for
   *  its producers. */
  selfPeerId: string;
}

export interface MediaE2eeUiState {
  mode: MediaE2eeMode;
  peers: Map<string, PeerMediaE2eeState>;
}

export interface MediaE2eeSessionDeps {
  /** Built on first use: nothing outside a call needs a worker. */
  createManager(events: MediaE2eeEvents): MediaE2eeManager;
  /** The call we are in, when it is in a secure room; null otherwise. */
  call(): MediaE2eeCall | null;
  /** A fresh copy of the call room's media root; throws when the room's keys
   *  are gone. The session zero-fills it. */
  mediaRoot(): Uint8Array;
  /** Send our CallPresence now, by every path it normally takes. */
  sendPresence(): void;
  /** MediasoupVideo.recheckProducers */
  recheckProducers(): void;
  /** MediasoupVideo.republishSources */
  republishSources(): Promise<void>;
  /** MediasoupVideo.rebuildReceiving: a new receive transport, and everything
   *  that was consumed consumed again, through the new worker. */
  rebuildReceiving(): void;
  /** The call UI's view changed; `peers` is a new Map each time. */
  onState(state: MediaE2eeUiState): void;
}

interface ReceiveKey {
  epoch: string;
  /** The worker holds it. */
  ready: boolean;
}

/** Runs `fn` and turns a synchronous throw into a rejection. */
function attempt<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err);
  }
}

/**
 * Whether two copies of a media root are the same key, without keeping
 * either: a hash, and the copy zero-filled.
 */
export function mediaRootFingerprint(root: Uint8Array): string {
  try {
    return Array.from(sha256(root), (b) => b.toString(16).padStart(2, "0")).join("");
  } finally {
    root.fill(0);
  }
}

export class MediaE2eeSession implements MediaE2eeHooks {
  private readonly deps: MediaE2eeSessionDeps;
  private managerInstance: MediaE2eeManager | null = null;

  /** Bumped by reset(): anything that awaited across it is stale. */
  private generation = 0;
  /** Our announced epoch per kind, set only once the key is with the worker. */
  private readonly sendEpochs = new Map<MediaKind, string>();
  /** The latest prepareSend/endSend per kind; an older one in flight yields. */
  private readonly sendTokens = new Map<MediaKind, number>();
  private tokenSeq = 0;
  /** Bumped by each worker loss: only the latest one rebuilds receiving. */
  private lossSeq = 0;
  /**
   * For each kind we announce, a frame counter its sealer had reached, read
   * under the epoch announced now (0 for an epoch just started). It lags the
   * true counter, which is the safe side: a receiver refuses frames below
   * it, so a value too high would drop real frames.
   */
  private readonly sendCounterCache = new Map<MediaKind, number>();
  /**
   * The `n` of our announcement: raised whenever the epochs we announce
   * change. Never below the clock, so a reload (a new session, counting
   * from nothing) still announces above what this peer id sent before.
   */
  private presenceSeq = 0;

  /** Peers in our call and what they announce; null for nothing (an older build). */
  private readonly announced = new Map<string, WireMediaPresence | null>();
  /**
   * Per peer, the announcement with the highest `n` heard this call. An
   * older one arriving late is answered with this instead: taken at its
   * word it would retire the epoch the peer is sending under, for good.
   * Kept across a drop off the roster, like the keys. Only reset() wipes it.
   */
  private readonly newest = new Map<string, WireMediaPresence>();
  /**
   * Receive keys by `${peer}\n${kind}`. A peer that drops off the roster keeps
   * its keys, and with them the worker's replay window: it drops off for a
   * moment in ordinary ways (a disconnect, the ghost sweep, our own network
   * changing) while its SFU streams live on, and comes back announcing the
   * same epochs. Only reset() wipes them.
   */
  private readonly receiveKeys = new Map<string, ReceiveKey>();
  /** `${peer}\n${kind}\n${epoch}` for every epoch a present peer replaced or withdrew this call. */
  private readonly retired = new Set<string>();
  private readonly failing = new Map<string, Set<MediaKind>>();

  constructor(deps: MediaE2eeSessionDeps) {
    this.deps = deps;
  }

  private get manager(): MediaE2eeManager {
    this.managerInstance ??= this.deps.createManager({
      onWorkerLost: () => this.onWorkerLost(),
      onReceiveState: (peerId, kind, failing) => this.onReceiveState(peerId, kind, failing),
    });
    return this.managerInstance;
  }

  // ── MediaE2eeHooks ──────────────────────────────────────────────────────

  mode(): MediaE2eeMode {
    if (!this.deps.call()) return "off";
    return this.manager.api ? "enforce" : "unsupported";
  }

  transportSettings(_direction: "send" | "recv"): Partial<RTCConfiguration> {
    const mode = this.mode();
    // Chrome's older API holds every frame until a transform is attached, so
    // its setting must never reach a transport that will get none. Only
    // "enforce" attaches transforms, and then on both directions.
    return mode === "enforce" ? this.manager.transportSettings() : {};
  }

  async prepareSend(kind: MediaKind): Promise<boolean> {
    const mode = this.mode();
    if (mode === "off") return true;
    if (mode !== "enforce") return false;
    const call = this.deps.call();
    if (!call) return false;
    const generation = this.generation;
    const token = ++this.tokenSeq;
    this.sendTokens.set(kind, token);
    // Always a new epoch: every new transform draws a new nonce prefix, and a
    // receiver pins the first prefix it authenticates under a key.
    const epoch = newMediaEpoch();
    try {
      let raw: Uint8Array;
      const root = this.deps.mediaRoot();
      try {
        raw = deriveStreamKey(root, {
          voiceChannel: call.voiceChannel,
          senderPeerId: call.selfPeerId,
          kind,
          epoch,
        });
      } finally {
        root.fill(0);
      }
      await this.manager.setSendKey(kind, raw);
    } catch {
      if (generation === this.generation && this.sendTokens.get(kind) === token) {
        // Nothing announced for a stream that will not be published: a
        // previous epoch of this kind belongs to a producer that is gone.
        this.withdrawSend(kind);
      }
      return false;
    }
    // The call ended or moved, or a later start or stop of this kind took
    // over, while the key travelled: that one decides what is announced.
    if (generation !== this.generation || this.sendTokens.get(kind) !== token) return false;
    this.sendEpochs.set(kind, epoch);
    this.bumpPresenceSeq();
    // A new epoch is a new sealer, which starts counting at 0.
    this.sendCounterCache.set(kind, 0);
    this.deps.sendPresence();
    return true;
  }

  endSend(kind: MediaKind): void {
    this.sendTokens.set(kind, ++this.tokenSeq);
    this.withdrawSend(kind);
  }

  attachSender(sender: RTCRtpSender, kind: MediaKind): void {
    const mode = this.mode();
    if (mode === "enforce") {
      this.manager.attachSender(sender, kind);
      return;
    }
    // prepareSend already refused; this is the second lock on the same door.
    if (mode === "unsupported") throw new Error("This browser cannot encrypt video");
  }

  receiveReady(peerId: string, kind: MediaKind): boolean {
    const mode = this.mode();
    if (mode === "off") return true;
    if (mode === "unsupported") return false;
    // A peer off the roster keeps its key but nothing new is consumed from it.
    if (!this.announced.has(peerId)) return false;
    return this.receiveKeys.get(keyId(peerId, kind))?.ready === true;
  }

  attachReceiver(receiver: RTCRtpReceiver, peerId: string, kind: MediaKind): void {
    // A receiver that cannot be attached throws, failing the consume: what
    // it would carry could not be shown anyway.
    if (this.mode() === "enforce") this.manager.attachReceiver(receiver, peerId, kind);
  }

  // ── Presence ────────────────────────────────────────────────────────────

  /**
   * Our `media` field for CallPresence, or undefined when the feature is off.
   * `v` is MEDIA_E2EE_VERSION, the version this build encrypts with; a peer
   * that announces none, or an older one, is a build that needs updating.
   */
  presence(): WireMediaPresence | undefined {
    const mode = this.mode();
    if (mode === "off") return undefined;
    if (!this.presenceSeq) this.bumpPresenceSeq();
    const media: WireMediaPresence = { v: MEDIA_E2EE_VERSION, n: this.presenceSeq };
    const counters: Partial<Record<MediaKind, number>> = {};
    let anyCounter = false;
    for (const kind of MEDIA_KINDS) {
      const epoch = this.sendEpochs.get(kind);
      if (!epoch) continue;
      media[kind] = epoch;
      const counter = this.sendCounterCache.get(kind);
      if (counter !== undefined) {
        counters[kind] = counter;
        anyCounter = true;
      }
    }
    if (anyCounter) media.c = counters;
    return media;
  }

  /**
   * Read each live sealer's counter into the cache, for the next presence.
   * Resolves true when a cached value went up. A value is kept only for the
   * epoch it was read under: a start or stop of the kind while the answer
   * travelled discards it. Never rejects; a worker that does not answer
   * leaves the cache as it was.
   */
  async refreshSendCounters(): Promise<boolean> {
    if (this.mode() !== "enforce" || this.sendEpochs.size === 0) return false;
    const generation = this.generation;
    const asked = new Map<MediaKind, { epoch: string; token: number | undefined }>();
    for (const [kind, epoch] of this.sendEpochs) asked.set(kind, { epoch, token: this.sendTokens.get(kind) });
    let counters: Partial<Record<MediaKind, number>>;
    try {
      counters = await this.manager.sendCounters();
    } catch {
      return false;
    }
    if (generation !== this.generation) return false;
    let raised = false;
    for (const [kind, before] of asked) {
      const value = counters[kind];
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) continue;
      if (this.sendEpochs.get(kind) !== before.epoch || this.sendTokens.get(kind) !== before.token) continue;
      // Within one epoch the counter only climbs.
      if (value > (this.sendCounterCache.get(kind) ?? 0)) {
        this.sendCounterCache.set(kind, value);
        raised = true;
      }
    }
    return raised;
  }

  /**
   * Everyone in our call, with what each announces (null for nothing). A peer
   * missing from `peers` is off the roster: nothing new is consumed from it,
   * but its keys stay (see receiveKeys) until it announces otherwise.
   */
  updatePeers(peers: ReadonlyMap<string, WireMediaPresence | null>): void {
    let changed = false;
    for (const peerId of [...this.announced.keys()]) {
      if (peers.has(peerId)) continue;
      this.announced.delete(peerId);
      this.failing.delete(peerId);
      changed = true;
    }
    let returned = false;
    for (const [peerId, heard] of peers) {
      const media = this.inOrder(peerId, heard);
      const before = this.announced.get(peerId);
      if (before === undefined) {
        changed = true;
        // Back on the roster under a key still held: ready again at once.
        returned ||= MEDIA_KINDS.some((k) => this.receiveKeys.get(keyId(peerId, k))?.ready);
      } else if ((before?.v ?? null) !== (media?.v ?? null)) {
        changed = true;
      }
      this.announced.set(peerId, media);
    }
    this.applyReceiveKeys();
    if (returned && this.mode() === "enforce") this.deps.recheckProducers();
    if (changed) this.publishState();
  }

  // ── Worker events ───────────────────────────────────────────────────────

  onReceiveState(peerId: string, kind: MediaKind, failing: boolean): void {
    if (!this.announced.has(peerId)) return;
    const kinds = this.failing.get(peerId) ?? new Set<MediaKind>();
    if (kinds.has(kind) === failing) return;
    if (failing) kinds.add(kind);
    else kinds.delete(kind);
    if (kinds.size) this.failing.set(peerId, kinds);
    else this.failing.delete(peerId);
    this.publishState();
  }

  onWorkerLost(): void {
    // The receive keys died with the worker. Same epochs, handed to the new
    // one: they were never replaced, the peers still announce them. Until
    // the new worker acknowledges each, receiveReady is false for it. A peer
    // off the roster just now is keyed again when it comes back.
    this.receiveKeys.clear();
    const mode = this.mode();
    const generation = this.generation;
    const loss = ++this.lossSeq;
    const keys = this.applyReceiveKeys();
    if (mode === "enforce") {
      // Every receiver was attached to the dead worker, so its transform
      // carries nothing now. Consume again through the new one - once the
      // keys are back, so the producers it finds are ready to be consumed.
      // A key that failed is simply not ready; its producer waits.
      void Promise.allSettled(keys).then(() => {
        if (generation !== this.generation || loss !== this.lossSeq) return;
        try {
          this.deps.rebuildReceiving();
        } catch {
          // The SFU client reports its own failures.
        }
      });
    }
    // Our streams need a new worker and, with it, a new epoch each: the
    // republish runs prepareSend again per kind. Otherwise our screen would
    // say the camera is on while every frame is dropped.
    if (mode === "enforce") void this.deps.republishSources().catch(() => {});
  }

  // ── Call lifecycle ──────────────────────────────────────────────────────

  /** The call started, ended or moved channel: every key and epoch goes. */
  reset(): void {
    this.generation++;
    try {
      this.managerInstance?.reset();
    } catch {
      // A manager that cannot reset holds nothing worth keeping either.
    }
    this.sendEpochs.clear();
    this.bumpPresenceSeq();
    this.newest.clear();
    this.sendTokens.clear();
    this.sendCounterCache.clear();
    this.announced.clear();
    this.receiveKeys.clear();
    this.retired.clear();
    this.failing.clear();
    this.publishState();
  }

  state(): MediaE2eeUiState {
    const peers = new Map<string, PeerMediaE2eeState>();
    for (const [peerId, media] of this.announced) {
      peers.set(peerId, {
        version: media?.v ?? null,
        failing: MEDIA_KINDS.filter((k) => this.failing.get(peerId)?.has(k)),
      });
    }
    return { mode: this.mode(), peers };
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private publishState(): void {
    this.deps.onState(this.state());
  }

  private bumpPresenceSeq(): void {
    this.presenceSeq = Math.max(this.presenceSeq + 1, Date.now());
  }

  /** What a peer announces, an older frame arriving late set aside. */
  private inOrder(peerId: string, heard: WireMediaPresence | null): WireMediaPresence | null {
    if (heard?.n === undefined) {
      // No order to go by (an older build, or nothing at all): as it comes.
      this.newest.delete(peerId);
      return heard;
    }
    const newest = this.newest.get(peerId);
    if (newest?.n !== undefined && newest.n > heard.n) return newest;
    this.newest.set(peerId, heard);
    return heard;
  }

  private withdrawSend(kind: MediaKind): void {
    const had = this.sendEpochs.delete(kind);
    if (had) this.bumpPresenceSeq();
    this.sendCounterCache.delete(kind);
    if (had || this.mode() === "enforce") {
      void attempt(() => this.manager.setSendKey(kind, null)).catch(() => {});
    }
    if (had) this.deps.sendPresence();
  }

  private retireReceiveKey(peerId: string, kind: MediaKind): void {
    const id = keyId(peerId, kind);
    const current = this.receiveKeys.get(id);
    if (!current) return;
    this.receiveKeys.delete(id);
    this.retired.add(`${id}\n${current.epoch}`);
    void attempt(() => this.manager.setReceiveKey(peerId, kind, current.epoch, null)).catch(() => {});
  }

  /**
   * Bring the worker's receive keys in line with what the peers announce.
   * Returns the keys being set, each settling once the worker has answered.
   */
  private applyReceiveKeys(): Promise<void>[] {
    const mode = this.mode();
    if (mode !== "enforce") return [];
    const call = this.deps.call();
    if (!call) return [];
    const wanted: { peerId: string; kind: MediaKind; epoch: string; floor: number }[] = [];
    for (const [peerId, media] of this.announced) {
      if (peerId === call.selfPeerId) continue;
      for (const kind of MEDIA_KINDS) {
        const epoch = media?.[kind];
        const current = this.receiveKeys.get(keyId(peerId, kind));
        if (current && current.epoch === epoch) continue;
        // Replaced or withdrawn by the peer itself, present and announcing:
        // that epoch is done for this call.
        if (current) this.retireReceiveKey(peerId, kind);
        if (!epoch || this.retired.has(`${keyId(peerId, kind)}\n${epoch}`)) continue;
        // Where its sender's counter had got to: a new opener refuses
        // anything older, so the SFU cannot play earlier footage as live.
        wanted.push({ peerId, kind, epoch, floor: media?.c?.[kind] ?? 0 });
      }
    }
    if (!wanted.length) return [];
    let root: Uint8Array;
    try {
      root = this.deps.mediaRoot();
    } catch {
      // No keys for the room right now. Nothing is set, so nothing is
      // consumed; the next roster sync tries again.
      return [];
    }
    const setting: Promise<void>[] = [];
    try {
      for (const { peerId, kind, epoch, floor } of wanted) {
        let raw: Uint8Array;
        try {
          raw = deriveStreamKey(root, { voiceChannel: call.voiceChannel, senderPeerId: peerId, kind, epoch });
        } catch {
          continue;
        }
        setting.push(this.setReceiveKey(peerId, kind, epoch, raw, floor));
      }
    } finally {
      root.fill(0);
    }
    return setting;
  }

  /** Settles, never rejects, once the worker has answered. */
  private setReceiveKey(
    peerId: string,
    kind: MediaKind,
    epoch: string,
    raw: Uint8Array,
    floor: number
  ): Promise<void> {
    const id = keyId(peerId, kind);
    const entry: ReceiveKey = { epoch, ready: false };
    this.receiveKeys.set(id, entry);
    const generation = this.generation;
    return attempt(() => this.manager.setReceiveKey(peerId, kind, epoch, raw, floor)).then(
      () => {
        if (generation !== this.generation || this.receiveKeys.get(id) !== entry) return;
        entry.ready = true;
        if (this.mode() === "enforce") this.deps.recheckProducers();
      },
      (err: unknown) => {
        if (generation !== this.generation || this.receiveKeys.get(id) !== entry) return;
        this.receiveKeys.delete(id);
        // The manager remembers what it retired across worker rebuilds; one
        // it refuses as retired stays refused, so stop offering it. Any
        // other refusal (no worker yet) is offered again on the next sync.
        if (err instanceof Error && /retired/i.test(err.message)) this.retired.add(`${id}\n${epoch}`);
      }
    );
  }
}

function keyId(peerId: string, kind: MediaKind): string {
  return `${peerId}\n${kind}`;
}
