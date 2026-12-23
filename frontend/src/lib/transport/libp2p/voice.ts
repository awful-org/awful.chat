import type { Libp2p } from "libp2p";
import type { VoiceTransport, VoiceEvents } from "../types";
import type { AppServices, LibP2PTransport } from "./transport";
import type { MicDenoiser } from "$lib/audio/dtln-processor";
import { dfnUnsupportedReason } from "$lib/audio/dfn-processor";
import { NOISE_ENGINE_LABELS, noiseEngineOrder, type NoiseEngine } from "../audio-prefs";
import { describeMediaError, micProblemOf } from "../call-error";
import { getIceServers, onIceServersChanged } from "../ice-server-list";
import { succeededPair } from "../ice-stats";
import { MessageType } from "$lib/types/message";
import { encode } from "$lib/utils";
import { CallAudioMixer } from "$lib/audio/call-audio-mixer";
import { CallOutput } from "$lib/audio/call-output";
import { ev } from "$lib/telemetry/event";
import { rec } from "$lib/telemetry/recorder";
import { probeTurn } from "$lib/telemetry/taps";
import { recVoiceEvent } from "$lib/telemetry/taps";

/** Same ceiling as the output slider in audio settings. */
export const MAX_PEER_VOLUME = 2.5;
/** How often the roster and the actual voice links are compared. */
const VOICE_RECONCILE_MS = 4_000;
/**
 * A link that settled on TURN is offered one look for a direct path this
 * long after it did. The other triggers are events (the network changing
 * or coming back); this is the one timer, for a link that lost the race to
 * TURN at join on a network that then never changes. A guess, so it runs
 * once per link and is not a schedule.
 */
const TURN_HEAL_RETRY_MS = 20_000;
/** Looks for a direct path per link, whatever triggered them. */
const TURN_HEAL_MAX_ATTEMPTS = 3;
/**
 * Per-peer redial backoff: a flat step up to a low ceiling, not doubling.
 * It exists only to stop a hot loop (an RTCPeerConnection with no working ICE
 * fails instantly, tears itself down and redials, at ~20 dials a second) - and
 * a flat 2s step does that just as well as doubling. Doubling to 30s meant
 * four benign failures, of the "peer not in the peerstore yet" sort, bought a
 * half-minute of silence.
 */
const VOICE_DIAL_STEP_MS = 2_000;
const VOICE_DIAL_MAX_MS = 8_000;
/**
 * How long a link may sit in a non-connected state before we call it wedged
 * and rebuild it. Covers a handshake in flight and an ICE restart; past this
 * the connection never comes back on its own.
 */
const VOICE_LINK_GRACE_MS = 20_000;
/**
 * Hard deadline for a link that has NEVER connected. The grace above is
 * measured from the last sign of progress - and ICE re-entering "checking"
 * counts as progress, so a broken pair that flaps checking/disconnected
 * refreshes it forever and the wedge timer never fires. A handshake that
 * has not completed once in 30s is not slow, it is not going to happen.
 */
const VOICE_SETUP_DEADLINE_MS = 30_000;
/** Age past which a never-connected link stops overriding the peer's redial ask. */
const VOICE_ASK_TRUMPS_HANDSHAKE_MS = 10_000;
/**
 * Wedge grace for a link that HAS connected before. Much shorter than
 * VOICE_LINK_GRACE_MS: an established link showing no progress for this
 * long is dead, and every extra second here is a second of a deaf pair.
 * The never-connected case keeps the long grace - slow TURN handshakes
 * legitimately take that long, and the setup deadline caps them anyway.
 */
const VOICE_ESTABLISHED_GRACE_MS = 8_000;
/**
 * Ceiling on ICE candidates buffered per peer while waiting on their remote
 * description: an admitted peer that never completes offer/answer should not
 * be able to grow this without bound.
 */
const MAX_PENDING_CANDIDATES = 256;
/** Rate limit on asking the other side to dial us. */
const VOICE_REDIAL_ASK_MS = 5_000;
/**
 * How long a blip on an ESTABLISHED link may still recover by itself before
 * the repair machinery treats the link as dead. An ICE restart that is going
 * anywhere shows progress ("checking" refreshes okAt) well inside this; the
 * full VOICE_LINK_GRACE_MS was gating repair decisions on it too, which
 * added up to twenty silent seconds on each side of a rebuild - the
 * "disconnects take forever to come back" experience.
 */
const VOICE_BLIP_GRACE_MS = 5_000;
/**
 * Zero-growth window for the inbound-media watchdog (finding 3). A link can
 * read "connected" - ICE never reports trouble - while the audio it is
 * supposed to be carrying has stopped arriving entirely: a dead DTLN
 * worklet, a replaceTrack that rejected mid-switch, a dropped renegotiation.
 * Nothing but bytesReceived on the inbound-rtp report can tell the
 * difference between that and a peer who is simply quiet. Twice the
 * reconcile tick, so one missed sample cannot trip it, and zero growth
 * rather than slow growth, so DTX/comfort-noise trickle and a legitimately
 * muted peer (applyMuteState flips `enabled` on live tracks, which keeps
 * RTP flowing) do not.
 */
const VOICE_MEDIA_STALL_MS = 8_000;

// The DTLN set: browser noise suppression OFF (the model replaces it), but
// echo cancellation ON. DTLN is noise suppression, not echo cancellation - a
// friend's voice out of the speakers is speech, not noise, so with AEC off
// the model passed it from the mic straight back to them. Everyone heard an
// echo whenever anyone talked, which read as "DTLN is processing inbound
// audio too" (it never touches the inbound path). AEC runs at capture,
// before the track reaches the worklet, so the two compose.
//
// AGC ON here too. With it off, speech reached the worklet at whatever level
// the hardware produced, and its noise gate has a fixed threshold: a quiet
// mic (a HyperX Cloud III sat right on it) had its gate closing inside
// words, which everyone heard as a spotty voice that only a threshold of 0
// fixed. AGC brings every mic to roughly the same level, well clear of the
// gate - the same leveling the non-DTLN path has always had.
const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: false,
  autoGainControl: true,
};

const AUDIO_CONSTRAINTS_NO_DTLN: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  // ON, as it was before the DTLN commit flipped it off with no comment.
  // This is what pulls a quiet mic toward a target level before encoding -
  // without it, everyone's loudness is whatever their hardware happens to
  // produce, and every listener compensates per friend by hand.
  autoGainControl: true,
};

/**
 * DeepFilterNet3 cannot run on this device (see dfnUnsupportedReason): told
 * once a session. It is a hardware or browser limit, so every call and
 * every settings toggle would otherwise say it again.
 */
let dfnUnsupportedNoticeShown = false;

type VoiceSignal =
  /** `id` names the offer and its answer repeats it; older clients send none. */
  | { type: "offer"; sdp: string; id?: string }
  | { type: "answer"; sdp: string; id?: string }
  | { type: "ice"; candidate: RTCIceCandidateInit };

/**
 * Narrows a JSON.parse result to VoiceSignal before it touches the
 * RTCPeerConnection. sdp's length is already bounded by MAX_FRAME_BYTES on
 * the wire, so there is nothing further to check there beyond "is a string".
 */
export function isVoiceSignal(value: unknown): value is VoiceSignal {
  if (!value || typeof value !== "object") return false;
  const v = value as { type?: unknown; sdp?: unknown; id?: unknown; candidate?: unknown };
  switch (v.type) {
    case "offer":
    case "answer":
      return typeof v.sdp === "string" && (v.id === undefined || typeof v.id === "string");
    case "ice":
      return (
        !!v.candidate &&
        typeof v.candidate === "object" &&
        typeof (v.candidate as { candidate?: unknown }).candidate === "string"
      );
    default:
      return false;
  }
}

interface RemotePeer {
  diagnostics?: import("$lib/voice-diagnostics").VoiceDiagnostics;
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  audio: HTMLAudioElement;
  sourceNode: MediaStreamAudioSourceNode | null;
  gainNode: GainNode | null;
  peerId: string;
  pendingCandidates: RTCIceCandidateInit[];
  /** The last offer sent on this pc: only its answer belongs here. */
  offerId?: string;
  /** When this RTCPeerConnection was built; never-connected links age out. */
  createdAt: number;
  /** Whether the pc has reached "connected" at least once. */
  everConnected: boolean;
  /**
   * Last moment this link made progress. Not just "when it connected": a slow
   * network (mobile, TURN) can take longer to set up than the wedge timeout,
   * and tearing that down mid-handshake is worse than the stall it guards
   * against - the rebuild gets the same budget and the pair never converges.
   */
  okAt: number;
  /**
   * Last audio inbound-rtp bytesReceived sample, or null before the first
   * poll lands. Watchdog state for finding 3 - see pollInboundMedia.
   */
  lastBytesReceived: number | null;
  /**
   * When bytesReceived last increased. Polled on the reconcile tick, so
   * this can lag live reality by up to VOICE_RECONCILE_MS.
   */
  lastBytesReceivedAt: number;
  /** A media stall was already announced for this link; reset when bytes
   *  flow again, so the degraded status fires once per episode. */
  stallSignaled: boolean;
  /** Whether the succeeded candidate pair went via TURN, remembered from the
   *  latest stats probe so stall recovery reports the current path. */
  relayed: boolean;
  /** Last healthy route published to the UI; undefined until stats arrive. */
  reportedRelayed?: boolean;
  /** A disconnect/failure notice needs a matching healthy observation. */
  recoveryPending?: boolean;
  /** Polls taken; only every third one is recorded. */
  sampleTick?: number;
  /** Looks for a direct path taken while this link was on TURN. */
  healAttempts?: number;
  /** The one settled-on-TURN retry, while it is pending. */
  healTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Which end is Firefox, when exactly one is. Every Firefox description names
 * it in the origin line.
 *
 * An ICE restart on a working link has to come from the Firefox end. Offered
 * by Chromium, and Chromium having answered the first offer, Firefox answers
 * with the wrong DTLS role; Chromium refuses it ("Failed to set SSL role for
 * the transport"), which reads as a dead link, and the call was rebuilt every
 * 22 seconds for as long as it stayed on TURN. The other way round nothing
 * throws, but Firefox stops receiving audio. Offered by Firefox, both work.
 */
function firefoxSide(pc: RTCPeerConnection): "us" | "them" | null {
  const isFirefox = (d: RTCSessionDescription | null) => /^o=mozilla/m.test(d?.sdp ?? "");
  const us = isFirefox(pc.localDescription);
  return us === isFirefox(pc.remoteDescription) ? null : us ? "us" : "them";
}

export class LibP2PVoice implements VoiceTransport {
  private node: Libp2p<AppServices> | null = null;
  private audioCtx: AudioContext | null = null;
  private callOutput: CallOutput | null = null;
  private restoreSession?: () => void;
  private callAudioMixer: CallAudioMixer | null = null;
  /**
   * Shared playback bus: every per-peer gain feeds this compressor, which
   * feeds the speakers. This is the leveling stage the chain never had -
   * nothing on the way in guarantees loudness (the DTLN path runs without
   * AGC on purpose), so listeners were riding per-friend sliders by hand.
   * The Web Audio compressor applies makeup gain from its own curve, so
   * quiet voices come up and peaks stop clipping - the receive half of what
   * Discord does. Per-peer sliders still work: they sit before the bus.
   */
  private outputBus: DynamicsCompressorNode | null = null;
  private micStream: MediaStream | null = null;
  private processedStream: MediaStream | null = null;
  private inputSource: MediaStreamAudioSourceNode | null = null;
  private inputGain: GainNode | null = null;

  private activeInputDevice: string | null = null;
  private activeOutputDevice: string | null = null;
  private currentInputGain = 1.0;
  private currentOutputVolume = 1.0;
  private muted = false;
  /**
   * getUserMedia failed and this call is listen-only. Kept here rather than
   * derived from micStream: a mic that was denied and a mic that has not been
   * asked for yet look identical from outside, and only one of them is worth
   * telling the user about.
   */
  private micUnavailable = false;

  private remotePeers = new Map<string, RemotePeer>();
  // ponytail: no per-peer signal queue anymore - the app transport's send()
  // already queues frames until the stream is confirmed and reports failure.
  /**
   * Per-peer listening volume, multiplied with the master output volume.
   * Kept outside RemotePeer so the setting survives that peer dropping and
   * rejoining. Deliberately NOT cleared by leave(): it lasts the session, and
   * the durable copy lives in audio-prefs keyed by DID.
   */
  private peerVolumes = new Map<string, number>();
  /**
   * Who must not get this device's voice. Asked per peer at every point the
   * outgoing track is attached, and again on refreshWithheld(): the answer
   * can change as identities bind or the choice is made mid-call.
   */
  private withholdFrom: (peerId: string) => boolean = () => false;
  /**
   * What a withheld peer is sent instead: a disabled clone of the outgoing
   * track. The browser encodes only silence from a disabled track, so none of
   * the microphone reaches them - but packets keep flowing, as when muted.
   * Sending nothing at all read as a dead link on their side: their stall
   * watchdog flagged "no audio arriving" and rebuilt the connection, cutting
   * their audio to us too. One clone serves every withheld peer; it follows
   * the outgoing track when that is rebuilt.
   */
  private silentTrack: MediaStreamTrack | null = null;
  private silentSource: MediaStreamTrack | null = null;
  private active = new Set<string>();
  /**
   * Who the app says shares our call. Voice links used to be created only on
   * a libp2p "connect" event or in the join sweep, so a peer who joined the
   * call over a connection that was ALREADY up got no link - and since only
   * one side of a pair dials, that was a coin flip per pair. Hence "hop out
   * and back into the call to sync": rejoining re-ran the sweep from the
   * other side. The roster plus the reconcile tick below replace that.
   */
  private callPeers = new Set<string>();
  /**
   * Whether the roster has been fed at least once. Without it, the first
   * reconcile would see an empty roster and tear down healthy links.
   */
  private rosterSeen = false;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  /** Dials in flight: two at once would attach two streams to one peer. */
  private dialing = new Set<string>();
  private nextDialAt = new Map<string, number>();
  private dialBackoff = new Map<string, number>();
  /** peerId -> when we last asked them to dial us. */
  private lastRedialAsk = new Map<string, number>();
  /** peerId -> when we last acted on their ask. */
  private lastRedialServed = new Map<string, number>();
  /**
   * Dev counters. Voice failures are invisible without them: an ICE pair can
   * die while both RTCPeerConnections still read "connected", so both sides
   * look fine while no audio crosses.
   */
  readonly debugStats = {
    offersSent: 0,
    offersIn: 0,
    answersIn: 0,
    signalsInvalid: 0,
    teardowns: 0,
    redialsAsked: 0,
    redialsServed: 0,
    tdNotConnected: 0,
    tdNotInRoster: 0,
    tdUnhealthy: 0,
    tdPeerGone: 0,
    tdPcFailed: 0,
  };
  private handlers = new Map<keyof VoiceEvents, Set<Function>>();

  /** Noise suppression on or off: the saved switch. A fallback never flips it. */
  private dtlnEnabled = true;
  /** The preferred model, and the models that failed this call. */
  private noiseEngine: NoiseEngine = "dfn3";
  private failedEngines = new Set<NoiseEngine>();
  /** Bumped by every startMic and by leave(): an older run that sees it moved stops. */
  private micGen = 0;
  /** The current startMic is waiting on a model - a first DFN3 use downloads ~12 MB. */
  private modelLoading = false;

  private onTransportConnect: ((peerId: string) => void) | null = null;
  private onTransportDisconnect: (peerId: string) => void | null = () => {};

  constructor(
    private transport: LibP2PTransport,
    private dtln: MicDenoiser | null = null,
    private dfn: MicDenoiser | null = null
  ) {
    // ICE servers are snapshotted at pc creation, so a pair built before
    // TURN credentials landed is STUN-only for its whole life - a
    // mobile/CGNAT peer then burns the full setup deadline for nothing.
    // When the list changes, rebuild every link that has never connected;
    // established links are left alone.
    onIceServersChanged(() => {
      for (const [peerId, remote] of [...this.remotePeers]) {
        if (remote.everConnected) continue;
        this.teardownRemotePeer(peerId);
        this.emit("peerLeft", peerId);
        this.nextDialAt.delete(peerId);
        this.dialBackoff.delete(peerId);
      }
      this.reconcileLinks();
    });
  }

  private securityRoom: string | null = null;

  async join(_roomCode: string): Promise<void> {
    this.securityRoom = _roomCode;
    this.node = this.transport.p2pNode;
    if (!this.node) throw new Error("Transport not connected");

    // WebKit uses the audio session to decide how to handle interruptions
    // and simultaneous microphone capture and playback on a phone.
    const session = (globalThis.navigator as Navigator & {
      audioSession?: { type: string };
    } | undefined)?.audioSession;
    if (session && navigator.maxTouchPoints > 0) {
      try {
        const previous = session.type;
        session.type = "play-and-record";
        this.restoreSession = () => {
          if (session.type === "play-and-record") session.type = previous;
        };
      } catch { /* optional platform hint */ }
    }
    this.audioCtx = new AudioContext();
    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume().catch(() => {});
    }
    // ponytail: default compressor curve (threshold -24dB, ratio 12, with
    // implicit makeup gain per the Web Audio spec); tune only if voices pump.
    this.outputBus = this.audioCtx.createDynamicsCompressor();
    const output = new CallOutput(this.audioCtx, this.outputBus);
    this.callOutput = output;
    void output.start(this.activeOutputDevice).catch(() => {
      if (this.callOutput !== output) return;
      this.activeOutputDevice = null;
      void output.start(null);
    });
    this.callAudioMixer = new CallAudioMixer(this.audioCtx);
    this.processedStream = this.callAudioMixer.outputStream();

    // A worklet that dies after init would otherwise transmit digital
    // silence forever - the track stays live, RTP keeps flowing, and
    // connectionState reads "connected" on both ends (finding 1). Rebuild
    // the mic once instead of leaving that peer permanently unheard.
    this.dtln?.onFatal((error) => this.handleDtlnFatal(error, "dtln"));
    this.dfn?.onFatal((error) => this.handleDtlnFatal(error, "dfn3"));
    // A fallback lasts one call: every join starts from the preferred model.
    if (this.failedEngines.size) this.rearmNoiseEngine();

    try {
      await this.startMic(this.activeInputDevice ?? undefined);
    } catch (err) {
      // Listen-only mode. Swallowing this silently was the bug: the call
      // joined, everyone else was audible, and nothing anywhere said the
      // mic never opened - on a phone, where a denied permission is the
      // common case, the user just looked mute for no visible reason.
      console.warn("[voice] microphone unavailable, listening only:", err);
      this.micUnavailable = true;
      this.emit("status", {
        type: "mic-unavailable",
        message: describeMediaError(err),
        problem: micProblemOf(err),
      });
    }

    // Both edges just re-run the reconcile: a peer appearing or vanishing is
    // one more reason for the links to disagree with the roster, and the
    // repair for either is the same.
    this.onTransportConnect = () => this.reconcileLinks();
    this.onTransportDisconnect = (peerId: string) => {
      if (!this.remotePeers.has(peerId)) return;
      this.debugStats.tdPeerGone++;
      this.teardownRemotePeer(peerId);
      this.emit("peerLeft", peerId);
    };

    this.transport.on("connect", this.onTransportConnect);
    this.transport.on("disconnect", this.onTransportDisconnect);
    globalThis.document?.addEventListener("visibilitychange", this.resumeCall);
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", this.resumeCall);
      window.addEventListener("online", this.onNetworkChange);
      (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener("change", this.onNetworkChange);
    }

    this.reconcileTimer ??= setInterval(
      () => this.reconcileLinks(),
      VOICE_RECONCILE_MS
    );
    this.reconcileLinks();
  }

  /**
   * Who we should have a voice link with. Fed from the call roster, which is
   * kept by presence heartbeats, so it already reflects late joiners, people
   * who left, and ghosts the TTL swept.
   */
  setCallPeers(peerIds: Iterable<string>): void {
    this.callPeers = new Set(peerIds);
    this.rosterSeen = true;
    // All voice deadlines use monotonic time: fixing the OS clock must not
    // strand retry backoffs or prematurely expire a healthy handshake.
    const now = performance.now();
    for (const [peerId, entry] of this.pendingRosterSignals) {
      if (now - entry.at > 20_000) {
        this.pendingRosterSignals.delete(peerId);
        continue;
      }
      if (!this.admitsInboundStream(peerId)) continue;
      this.pendingRosterSignals.delete(peerId);
      // Replayed through the front door so every admission rule still runs.
      for (const signal of entry.signals) this.handleWireSignal(peerId, signal);
    }
    this.reconcileLinks();
  }

  /**
   * Whether an inbound voice signal from this peer should be admitted.
   * Default deny: before setCallPeers() has run at least once, nothing is
   * admitted, roster membership or not.
   */
  private admitsInboundStream(peerId: string): boolean {
    return this.rosterSeen && this.callPeers.has(peerId);
  }

  /**
   * A VoiceSignal frame arrived on the app transport.
   *
   * Signalling rides the app's confirmed direct streams, not a dedicated
   * /voice/ protocol stream. The dedicated stream had no delivery proof: one
   * opened on a connection whose far side is gone - exactly what a reload
   * leaves behind, since the relay keeps the dead connection object looking
   * open - reported itself open while every offer vanished, and the repair
   * loop re-picked the same dead connection each rebuild. That was the call
   * that flapped "reconnecting" forever after a redeploy while chat and ping
   * worked fine, until both sides hung up and re-called. The app transport
   * pings a stream before trusting it and re-opens it elsewhere on failure,
   * so a signal either arrives or send() resolves false.
   */
  handleWireSignal(peerId: string, signal: unknown): void {
    if (!isVoiceSignal(signal)) {
      this.debugStats.signalsInvalid++;
      rec(ev("voice.signal.invalid", { peer: peerId }));
      return;
    }
    // Same default-deny the /voice/1.0.0 inbound handler enforced: an offer
    // creates the RTCPeerConnection and attaches the live mic track, so only
    // roster members may have one. Identity is the peerId the frame's stream
    // is Noise-authenticated to, never anything on the wire.
    if (!this.admitsInboundStream(peerId)) {
      // A joiner's roster can lag the dialer's first offer by a presence
      // heartbeat, and dropping that offer also cost the dialer's 10s
      // ask-refusal window on top - the "takes forever to connect" pair.
      // Park a bounded handful and replay them on admission.
      this.bufferRosterSignal(peerId, signal);
      return;
    }
    // Only an offer creates state; an answer or candidate for a peer we hold
    // nothing for is stale and handleSignal drops it.
    if (signal.type === "offer") {
      const existing = this.remotePeers.get(peerId);
      // An offer landing right after WE asked for a redial is the dialer
      // serving from a FRESH pc. Renegotiating its new DTLS fingerprint
      // into our established one is browser roulette (a silent reject in
      // the catch below); meet it with a fresh pc of our own.
      if (
        existing &&
        existing.everConnected &&
        performance.now() - (this.lastRedialAsk.get(peerId) ?? -Infinity) < VOICE_REDIAL_ASK_MS
      ) {
        this.teardownRemotePeer(peerId);
        this.emit("peerLeft", peerId);
      }
      this.ensureRemotePeer(peerId);
    }
    this.handleSignal(peerId, signal).catch(() => {
      // A swallowed offer/answer failure used to have NO repair path: the
      // pair waited out the setup deadline plus the wedge grace in
      // silence. Candidates fail benignly (stale after a rebuild); the
      // session descriptions do not. Both branches are rate-limited.
      if (signal.type === "ice") return;
      if (peerId > this.transport.selfId()) {
        this.askForRedial(peerId, performance.now());
      } else {
        this.handleRedialRequest(peerId);
      }
    });
  }

  /** Signals parked for peers the roster has not admitted yet. */
  private pendingRosterSignals = new Map<
    string,
    { at: number; signals: unknown[] }
  >();

  private bufferRosterSignal(peerId: string, signal: unknown): void {
    const entry = this.pendingRosterSignals.get(peerId);
    if (!entry && this.pendingRosterSignals.size >= 8) return;
    const target = entry ?? { at: performance.now(), signals: [] };
    if (target.signals.length >= 32) return;
    target.signals.push(signal);
    this.pendingRosterSignals.set(peerId, target);
  }

  /** Dev-only view of what the voice layer thinks it is holding. */
  debugVoice(): {
    roster: string[];
    links: Record<string, string>;
    stats: Record<string, number>;
  } {
    const links: Record<string, string> = {};
    for (const [peerId, remote] of this.remotePeers) {
      links[peerId] = remote.pc.connectionState;
    }
    return { roster: [...this.callPeers], links, stats: { ...this.debugStats } };
  }

  /**
   * Make the voice links match the roster. Runs on a tick as well as on every
   * roster and peer change, because the failures that matter here are the
   * ones where the last event is the one that got lost: a dial that failed
   * while the peer was still finishing its relay reservation, an RTCPeer
   * connection that went to "failed" and was torn down with nothing left to
   * re-create it, a peer who joined the call over a connection that was
   * already up. All of them used to need a manual leave-and-rejoin.
   *
   * Costs nothing when everything is healthy: a set walk and a state read.
   */
  private reconcileLinks(): void {
    // A phone can interrupt audio even before the first roster arrives.
    if (this.audioCtx && ["suspended", "interrupted"].includes(this.audioCtx.state)) {
      void this.audioCtx.resume().catch(() => {});
    }
    if (!this.node || !this.rosterSeen) return;
    const self = this.transport.selfId();
    const connected = new Set(this.transport.peers());
    const now = performance.now();

    // Finding 3's watchdog: sample inbound bytes for every currently-
    // connected link on this same tick. Fire-and-forget - see
    // pollInboundMedia - so it costs nothing when nobody is stalled.
    for (const remote of this.remotePeers.values()) {
      if (remote.pc.connectionState === "connected") {
        void this.pollInboundMedia(remote, now);
      }
    }

    // Drop links that should not exist or have wedged. Both sides do this:
    // a stale RTCPeerConnection on the passive side rejects the fresh offer
    // ("unexpected signaling state") and blocks the other side's repair.
    for (const [peerId, remote] of [...this.remotePeers]) {
      if (!connected.has(peerId)) this.debugStats.tdNotConnected++;
      else if (!this.callPeers.has(peerId)) this.debugStats.tdNotInRoster++;
      else if (this.dialing.has(peerId)) continue; // still being set up
      else if (!this.linkIsHealthy(remote, now)) this.debugStats.tdUnhealthy++;
      else continue;
      this.teardownRemotePeer(peerId);
      this.emit("peerLeft", peerId);
    }

    for (const peerId of this.callPeers) {
      if (!connected.has(peerId) || this.transport.isRelay(peerId)) continue;
      // One dialer per pair, the lower id waits: two simultaneous dials give
      // one peer two signaling streams and two colliding offers.
      if (peerId > self) {
        // We are not this pair's dialer, so all we can do is ask - but ask we
        // must. Measured: when the passive side's RTCPeerConnection fails it
        // is torn down, and without this it waits for the dialer to notice its
        // own side independently, which is an ICE timeout plus a reconcile
        // tick. That wait is the "I cannot hear them until I leave and rejoin"
        // window. The request rides the app transport, which already confirms
        // its streams, so it does not depend on the very link that is broken.
        const remote = this.remotePeers.get(peerId);
        if (!remote) {
          this.askForRedial(peerId, now);
        } else if (
          // An established link sitting blipped with no sign of recovery is
          // dead in all but name. Waiting for linkIsHealthy to tear it down
          // (the full wedge grace) before asking added most of the "takes
          // forever to come back" - ask now; the dialer applies the same
          // blip grace to its own end before honoring it. The second arm is
          // the deaf-pair shape: "connected" with flat inbound bytes never
          // leaves "connected", so without it nobody ever asked.
          remote.everConnected &&
          ((remote.pc.connectionState !== "connected" &&
            now - remote.okAt >= VOICE_BLIP_GRACE_MS) ||
            (remote.pc.connectionState === "connected" &&
              remote.lastBytesReceived !== null &&
              now - remote.lastBytesReceivedAt >=
                VOICE_MEDIA_STALL_MS + VOICE_BLIP_GRACE_MS))
        ) {
          this.askForRedial(peerId, now);
        }
        continue;
      }
      if (this.dialing.has(peerId) || this.remotePeers.has(peerId)) continue;
      this.dialAndOffer(peerId).catch(() => {});
    }
  }

  private askForRedial(peerId: string, now: number): void {
    if (now - (this.lastRedialAsk.get(peerId) ?? -Infinity) < VOICE_REDIAL_ASK_MS) return;
    this.lastRedialAsk.set(peerId, now);
    this.debugStats.redialsAsked++;
    rec(ev("voice.redial.ask", { peer: peerId }));
    void this.sendVoiceFrame(peerId, encode({ type: MessageType.VoiceRedial }))
      .catch(() => {});
  }

  /** The other side says its voice link to us is dead. Rebuild it now. */
  handleRedialRequest(peerId: string): void {
    // Each return below refuses the redial ask. This probe names the
    // reason. No reason had a name before this probe.
    if (!this.node || !this.callPeers.has(peerId)) {
      rec(ev("voice.redial.serve", { peer: peerId, d: { refused: "inactive" } }));
      return;
    }
    if (peerId > this.transport.selfId()) {
      rec(ev("voice.redial.serve", { peer: peerId, d: { refused: "not-dialer" } }));
      return; // we are not their dialer
    }
    // Rate limit the RECEIVING side too. The sender's limit is no protection
    // at all: a peer stuck in a redial loop (or one that simply means us harm)
    // would otherwise tear our link down on every message, and since only the
    // rebuild was rate limited, a healthy call could be flapped from outside.
    const now = performance.now();
    if (now - (this.lastRedialServed.get(peerId) ?? -Infinity) < VOICE_REDIAL_ASK_MS) {
      rec(ev("voice.redial.serve", { peer: peerId, d: { refused: "rate-limited" } }));
      return;
    }
    const remote = this.remotePeers.get(peerId);
    // Our own "connected" says nothing about THEIR end. An RTCPeerConnection
    // sits at "connected" until ICE consent expires, tens of seconds after the
    // far side closed, and the passive side only asks once its own link is
    // gone entirely - so it is the better witness and we rebuild on its word.
    // Refusing while ours read "connected" is what left one side deaf with
    // nothing able to repair it.
    //
    // A link that is still mid-handshake is the one exception: replacing it
    // hands the replacement the same budget and the pair never converges.
    // But only a YOUNG handshake earns that protection - one that has not
    // completed in 10s is not in progress, it is stuck, and refusing the ask
    // on its behalf is what starved the third caller until a manual rejoin
    // (every rebuild looked "mid-handshake" again).
    if (
      remote &&
      remote.pc.connectionState !== "connected" &&
      !remote.everConnected &&
      now - remote.createdAt < VOICE_ASK_TRUMPS_HANDSHAKE_MS &&
      // A pc still holding an UNANSWERED local offer is not "in progress":
      // the ask itself is proof the offer never landed on the other side,
      // and protecting it for 10s was most of a slow join.
      !(
        remote.pc.signalingState === "have-local-offer" &&
        remote.pc.remoteDescription === null
      ) &&
      this.linkIsHealthy(remote, now)
    ) {
      rec(ev("voice.redial.serve", { peer: peerId, d: { refused: "mid-handshake" } }));
      return;
    }
    // An ESTABLISHED link that has merely blipped: their ask must beat our
    // stale "connected", not a link actually mid-recovery. Recovery in
    // progress shows itself - "checking" refreshes okAt - so only a blip
    // still inside the short grace earns the refusal. Waiting out the full
    // linkIsHealthy grace here meant refusing asks for twenty seconds while
    // both ends already knew the link was dead.
    if (
      remote &&
      remote.everConnected &&
      remote.pc.connectionState !== "connected" &&
      now - remote.okAt < VOICE_BLIP_GRACE_MS
    ) {
      rec(ev("voice.redial.serve", { peer: peerId, d: { refused: "blip-grace" } }));
      return;
    }
    // Stamped only once we act, so a refused ask does not spend the slot the
    // next real one needs. What the limit has to bound is the teardown below,
    // and that is still one per interval however often they ask.
    this.lastRedialServed.set(peerId, now);
    this.debugStats.redialsServed++;
    rec(ev("voice.redial.serve", { peer: peerId, d: { refused: false } }));
    if (remote) {
      this.teardownRemotePeer(peerId);
      this.emit("peerLeft", peerId);
    }
    // Clearing the backoff is safe here: the serve itself is rate-limited to
    // one per VOICE_REDIAL_ASK_MS above, so a peer still cannot make us dial
    // in a loop - and leaving it meant a rebuild both sides had already
    // agreed on sat out up to VOICE_DIAL_MAX_MS for nothing.
    this.nextDialAt.delete(peerId);
    this.dialBackoff.delete(peerId);
    this.dialAndOffer(peerId).catch(() => {});
  }

  /** Note progress on a link so the wedge check does not fire mid-handshake. */
  private touchLink(peerId: string): void {
    const remote = this.remotePeers.get(peerId);
    if (remote) remote.okAt = performance.now();
  }

  private linkIsHealthy(remote: RemotePeer, now: number): boolean {
    const state = remote.pc.connectionState;
    if (state === "failed" || state === "closed") return false;
    if (state === "connected") {
      remote.everConnected = true;
      // Finding 3: "connected" proves nothing about whether audio is
      // actually arriving. A link whose inbound bytes have gone flat for
      // VOICE_MEDIA_STALL_MS gets no okAt refresh here - it falls through
      // to the same blip/wedge grace below that a stalled ICE state would,
      // instead of this short-circuit hiding the stall forever.
      if (
        remote.lastBytesReceived === null ||
        now - remote.lastBytesReceivedAt < VOICE_MEDIA_STALL_MS
      ) {
        remote.okAt = now;
        if (remote.stallSignaled) {
          remote.stallSignaled = false;
          remote.recoveryPending = false;
          remote.reportedRelayed = remote.relayed;
          rec(ev("voice.media.resume", { peer: remote.peerId }));
          // Audio resumed WITHOUT a rebuild, so no connectionstatechange
          // will ever fire - without this emit the degraded verdict (amber
          // tile ring) latches until the next reconnect.
          this.emit("status", {
            type: "voice-ice-connected",
            peerId: remote.peerId,
            relayed: remote.relayed,
            message: `Audio resumed from ${remote.peerId.slice(-8)}`,
          });
        }
        // A working link is the only proof worth resetting the backoff on:
        // opening a signalling stream says nothing about whether media flows.
        this.nextDialAt.delete(remote.peerId);
        this.dialBackoff.delete(remote.peerId);
        return true;
      }
      // Media stalled while the state machine still reads "connected" -
      // the deaf-pair shape. Say so once, so the UI can mark the tile
      // instead of showing a healthy pair that cannot hear each other.
      if (!remote.stallSignaled) {
        remote.stallSignaled = true;
        rec(ev("voice.media.stall", { peer: remote.peerId, d: { silentMs: now - remote.lastBytesReceivedAt } }));
        this.emit("status", {
          type: "voice-degraded",
          peerId: remote.peerId,
          message: `No audio arriving from ${remote.peerId.slice(-8)} - repairing...`,
        });
      }
    }
    // A link that has never worked does not get the benefit of "progress":
    // ICE flapping back into "checking" refreshes okAt forever on a pair
    // that is simply broken, and that starvation held a wedged link - and
    // with it the whole repair path - until a manual leave and rejoin.
    if (!remote.everConnected && now - remote.createdAt > VOICE_SETUP_DEADLINE_MS) {
      return false;
    }
    // "new" / "connecting" / "disconnected", or "connected" with media
    // stalled: legitimate for a moment, a wedge once it outlasts a
    // handshake and an ICE restart. A link that has ALREADY carried audio
    // earns much less patience than one still setting up.
    return (
      now - remote.okAt <
      (remote.everConnected ? VOICE_ESTABLISHED_GRACE_MS : VOICE_LINK_GRACE_MS)
    );
  }

  /** Read the last sample without creating another stats polling loop. */
  getPeerDiagnostics(peerId: string): import("$lib/voice-diagnostics").VoiceDiagnostics | null {
    const remote = this.remotePeers.get(peerId);
    if (!remote?.diagnostics) return null;
    return {
      ...remote.diagnostics,
      connectionState: remote.pc.connectionState,
      iceState: remote.pc.iceConnectionState,
    };
  }

  /**
   * Finding 3's watchdog sample. Polled from the existing reconcile tick -
   * no new timer - so linkIsHealthy always sees a value at most one tick
   * stale. Fire-and-forget: getStats() is async and reconcileLinks is not,
   * so this tick's teardown decisions still use the PREVIOUS sample, which
   * is fine at an 8s stall threshold against a 4s tick.
   */
  private async pollInboundMedia(remote: RemotePeer, now: number): Promise<void> {
    let stats;
    try {
      stats = await remote.pc.getStats();
    } catch {
      return;
    }
    // A completed sample from a replaced PC must not resurrect its UI state.
    if (this.remotePeers.get(remote.peerId) !== remote) return;
    // `getStats` yields loosely typed rows; only these fields are read.
    type Row = Record<string, unknown> & { type?: string; kind?: string };
    let inbound: Row | null = null;
    for (const report of stats.values()) {
      const row = report as Row;
      if (row.type === "inbound-rtp" && row.kind === "audio") inbound = row;
    }
    const pair = succeededPair(stats);
    if (pair) remote.relayed = pair.relayed;
    const bytes = Number(inbound?.bytesReceived) || 0;
    const previous = remote.lastBytesReceived;
    remote.diagnostics = {
      sampledAt: now,
      route: !pair || (!pair.local && !pair.remote) ? "unknown" : pair.relayed ? "relay" : "direct",
      rttMs: pair?.rttMs ?? null,
      lastAudioAt: inbound && bytes > (previous ?? 0)
        ? now : remote.diagnostics?.lastAudioAt ?? null,
      connectionState: remote.pc.connectionState,
      iceState: remote.pc.iceConnectionState,
    };
    if (inbound) {
      if (previous === null || bytes > previous) {
        remote.lastBytesReceivedAt = now;
      }
      remote.lastBytesReceived = bytes;
    }
    const mediaHealthy =
      remote.lastBytesReceived === null ||
      now - remote.lastBytesReceivedAt < VOICE_MEDIA_STALL_MS;
    if (
      pair && remote.pc.connectionState === "connected" && mediaHealthy &&
      !remote.stallSignaled &&
      (remote.reportedRelayed !== pair.relayed || remote.recoveryPending)
    ) {
      remote.reportedRelayed = pair.relayed;
      remote.recoveryPending = false;
      this.emit("status", {
        type: "voice-ice-connected",
        peerId: remote.peerId,
        relayed: pair.relayed,
        message: pair.relayed
          ? "Voice connected via relay (TURN)"
          : "Voice connected directly (P2P)",
      });
    }
    // Settled on TURN: one later look for a direct path. Asked by one side
    // only, so the two do not offer at once (glare resolves it anyway, at the
    // cost of a wasted round): Firefox when only one side is (see
    // firefoxSide), the lower id otherwise.
    if (
      pair?.relayed && remote.pc.connectionState === "connected" && mediaHealthy &&
      remote.healTimer === undefined && !remote.healAttempts &&
      (firefoxSide(remote.pc) ?? (this.transport.selfId() < remote.peerId ? "us" : "them")) === "us"
    ) {
      remote.healTimer = setTimeout(() => this.tryDirectPath(remote, "settled"), TURN_HEAL_RETRY_MS);
    }
    if (!inbound) return;

    // The watchdog above turns all of this into one verdict after 8s of
    // silence. The verdict is what repairs the link; the samples are what
    // explain it afterwards - they show WHEN audio thinned out, and whether
    // the path was relayed and losing packets while it happened, which a
    // single "stalled" event at the end cannot.
    //
    // Every third poll, so a timeline costs about one event per peer per
    // 12s rather than a third of the ring.
    remote.sampleTick = (remote.sampleTick ?? 0) + 1;
    if (remote.sampleTick % 3 !== 0) return;
    rec(
      ev("voice.media.sample", {
        peer: remote.peerId,
        d: {
          bytes,
          delta: previous === null ? 0 : bytes - previous,
          dtlnLoad: this.denoiser(this.activeNoiseEngine())?.getProcessingLoad() ?? null,
          jitter: typeof inbound.jitter === "number" ? inbound.jitter : null,
          lost:
            typeof inbound.packetsLost === "number" ? inbound.packetsLost : null,
          // The path itself: "relay" next to loss is the network, and the
          // same loss on a direct pair is a different conversation.
          path: pair ? `${pair.local ?? "?"}/${pair.remote ?? "?"}` : null,
          rtt: pair?.rttMs ?? null,
        },
      })
    );
  }

  /**
   * Look for a direct path for a voice link that is on TURN: an ICE restart
   * while it is connected. Media keeps flowing on the current pair while the
   * new checks run, and the browser moves only if a better pair succeeds; the
   * next stats probe reports the route either way. A browser never does this
   * by itself - the first working pair is kept for the life of the link - so
   * without it a call that landed on TURN stayed there.
   */
  private tryDirectPath(remote: RemotePeer, reason: "network" | "settled"): void {
    if (this.remotePeers.get(remote.peerId) !== remote) return;
    if (!remote.relayed) return;
    if (firefoxSide(remote.pc) === "them") return;
    if (remote.pc.connectionState !== "connected" || remote.pc.signalingState !== "stable") return;
    if ((remote.healAttempts ?? 0) >= TURN_HEAL_MAX_ATTEMPTS) return;
    remote.healAttempts = (remote.healAttempts ?? 0) + 1;
    const peerId = remote.peerId;
    rec(ev("voice.heal", { peer: peerId, d: { reason, attempt: remote.healAttempts } }));
    // The restart rides this one offer. restartIce() is not called: it fires
    // negotiationneeded, whose handler sends an offer of its own, and two
    // offers meant a second answer on a stable connection, a throw, and a
    // redial - every look tore the call down.
    remote.pc
      .createOffer({ iceRestart: true })
      .then((offer) =>
        remote.pc.setLocalDescription(offer).then(() =>
          this.sendOffer(remote, offer.sdp!)
        )
      )
      .catch((err) => {
        // A lost look costs nothing: the link is still up on TURN.
        if (this.remotePeers.get(peerId) === remote) {
          console.warn(`[Voice] direct-path look for ${peerId.slice(-8)} failed:`, err);
        }
      });
  }

  /** The network changed or came back: every link on TURN looks again. */
  private onNetworkChange = (): void => {
    for (const remote of this.remotePeers.values()) this.tryDirectPath(remote, "network");
  };

  private resumeCall = (): void => {
    if (globalThis.document?.hidden || !this.audioCtx) return;
    this.dtln?.resumeTransport?.();
    this.dfn?.resumeTransport?.();
    this.callOutput?.resume();
    for (const { audio } of this.remotePeers.values()) {
      if (audio.srcObject && audio.paused) void audio.play().catch(() => {});
    }
    this.reconcileLinks();
  };

  leave(): void {
    globalThis.document?.removeEventListener("visibilitychange", this.resumeCall);
    if (typeof window !== "undefined") {
      window.removeEventListener("pageshow", this.resumeCall);
      window.removeEventListener("online", this.onNetworkChange);
      (navigator as Navigator & { connection?: EventTarget }).connection?.removeEventListener("change", this.onNetworkChange);
    }
    if (this.onTransportConnect) {
      this.transport.off("connect", this.onTransportConnect);
      this.onTransportConnect = null;
    }

    if (this.onTransportDisconnect) {
      this.transport.off("disconnect", this.onTransportDisconnect);
      this.onTransportDisconnect = () => {};
    }

    for (const peerId of [...this.remotePeers.keys()]) {
      this.teardownRemotePeer(peerId);
      this.emit("peerLeft", peerId);
    }

    // A startMic still waiting on a model download stops where it is.
    this.micGen++;
    this.setModelLoading(false);
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.silentTrack?.stop();
    this.silentTrack = null;
    this.silentSource = null;
    this.dtln?.releaseTransport();
    this.dtln?.onFatal(null);
    this.dfn?.releaseTransport();
    this.dfn?.onFatal(null);
    this.callAudioMixer?.dispose();
    this.callOutput?.dispose();
    this.callOutput = null;
    this.audioCtx?.close();
    try { this.restoreSession?.(); } catch { /* optional platform hint */ }
    this.restoreSession = undefined;

    this.audioCtx = null;
    this.outputBus = null;
    this.callAudioMixer = null;
    this.micStream = null;
    this.processedStream = null;
    this.inputSource = null;
    this.inputGain = null;
    this.active.clear();
    this.callPeers.clear();
    this.rosterSeen = false;
    this.pendingRosterSignals.clear();
    this.lastRedialAsk.clear();
    this.lastRedialServed.clear();
    this.dialing.clear();
    this.nextDialAt.clear();
    this.dialBackoff.clear();
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    this.node = null;
  }

  /**
   * Decide, per peer, who gets this device's voice. A withheld peer gets
   * silence (see silentTrack), never the microphone, whatever their client.
   */
  setWithholdPolicy(policy: (peerId: string) => boolean): void {
    this.withholdFrom = policy;
    void this.refreshWithheld();
  }

  /** The silent stand-in for this outgoing track, made once per track. */
  private silenceOf(track: MediaStreamTrack): MediaStreamTrack {
    if (!this.silentTrack || this.silentSource !== track) {
      this.silentTrack?.stop();
      this.silentTrack = track.clone();
      this.silentTrack.enabled = false;
      this.silentSource = track;
    }
    return this.silentTrack;
  }

  /** What this peer's sender should carry: the voice, or silence. */
  private outgoingFor(peerId: string, track: MediaStreamTrack): MediaStreamTrack {
    return this.withholdFrom(peerId) ? this.silenceOf(track) : track;
  }

  /** Re-ask the policy for every connected peer and swap what it is sent. */
  async refreshWithheld(): Promise<void> {
    const track = this.processedStream?.getAudioTracks()[0];
    if (!track) return;
    await Promise.all([...this.remotePeers.values()].map(async (remote) => {
      const sender = remote.pc.getSenders().find((s) => s.track?.kind === "audio");
      if (!sender) return;
      const want = this.outgoingFor(remote.peerId, track);
      if (sender.track === want) return;
      try {
        await sender.replaceTrack(want);
      } catch (err) {
        console.warn(`[voice] withhold switch failed for ${remote.peerId}:`, err);
      }
    }));
  }

  mute(): void {
    this.muted = true;
    this.applyMuteState();
  }

  unmute(): void {
    this.muted = false;
    this.applyMuteState();
  }

  isMuted(): boolean {
    return this.muted;
  }

  /**
   * The audio a recorder/transcriber plugin may tap: everything this client
   * already renders or transmits. "self" is the OUTGOING stream - post
   * noise suppression, call sounds included - i.e. exactly what peers hear
   * from this user (so mute is honest: a muted mic captures silence).
   * Every stream is a CLONE: stopping a handed-out track must never kill
   * the call's own audio, and the caller owns stopping its clones.
   */
  captureStreams(): { id: string; stream: MediaStream }[] {
    const out: { id: string; stream: MediaStream }[] = [];
    if (this.processedStream) {
      out.push({ id: "self", stream: this.processedStream.clone() });
    }
    for (const [peerId, remote] of this.remotePeers) {
      if (remote.stream) out.push({ id: peerId, stream: remote.stream.clone() });
    }
    return out;
  }

  getMicStream(): MediaStream | null {
    return this.micStream;
  }

  /**
   * What peers are sent: the microphone after noise suppression, with any
   * call sounds mixed in. The speaking ring reads this rather than the raw
   * microphone, so your own ring lights up for what others actually hear,
   * as theirs do on your screen for what they send you.
   */
  getSentStream(): MediaStream | null {
    return this.processedStream;
  }

  async setInputDevice(deviceId: string): Promise<void> {
    if (!this.audioCtx) {
      this.activeInputDevice = deviceId;
      return;
    }

    await this.startMic(deviceId);

    this.activeInputDevice = deviceId;
    this.emit("deviceChanged", "input", deviceId);
  }

  async getInputDevices(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audioinput");
  }

  getActiveInputDevice(): string | null {
    return this.activeInputDevice;
  }

  setInputGain(gain: number): void {
    const clamped = Math.max(0, Math.min(2.5, gain));
    this.currentInputGain = clamped;
    if (this.inputGain) {
      this.inputGain.gain.linearRampToValueAtTime(
        clamped,
        this.audioCtx!.currentTime + 0.05
      );
    }
    // Both remember it: the mic test previews with whichever is active.
    this.dtln?.setInputGain(clamped);
    this.dfn?.setInputGain(clamped);
  }

  getInputGain(): number {
    return this.currentInputGain;
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    if (this.callOutput) await this.callOutput.select(deviceId);
    this.activeOutputDevice = deviceId || null;
    this.emit("deviceChanged", "output", deviceId);
  }

  async getOutputDevices(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audiooutput");
  }

  getActiveOutputDevice(): string | null {
    return this.activeOutputDevice;
  }

  setOutputVolume(volume: number): void {
    this.currentOutputVolume = Math.max(0, Math.min(2, volume));
    for (const peerId of this.remotePeers.keys()) this.applyPeerGain(peerId);
  }

  /** How loud one peer is for us alone; 1 is unchanged, 0 is muted. */
  setPeerVolume(peerId: string, volume: number): void {
    this.peerVolumes.set(peerId, Math.max(0, Math.min(MAX_PEER_VOLUME, volume)));
    this.applyPeerGain(peerId);
  }

  hasPeerVolume(peerId: string): boolean {
    return this.peerVolumes.has(peerId);
  }

  getPeerVolume(peerId: string): number {
    return this.peerVolumes.get(peerId) ?? 1;
  }

  private applyPeerGain(peerId: string): void {
    const remote = this.remotePeers.get(peerId);
    if (!remote?.gainNode || !this.audioCtx) return;
    // Anchor before ramping: linearRampToValueAtTime with an empty
    // automation timeline has no start event and behaves inconsistently
    // (sometimes as a no-op) - the WebAudio footgun.
    const gain = remote.gainNode.gain;
    const now = this.audioCtx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(
      this.currentOutputVolume * this.getPeerVolume(peerId),
      now + 0.05
    );
  }

  getOutputVolume(): number {
    return this.currentOutputVolume;
  }

  playCallAudio(
    blob: Blob,
    options?: { volume?: number; owner?: string }
  ): Promise<{ id: string; durationMs: number }> {
    if (!this.callAudioMixer) throw new Error("Not in a call");
    return this.callAudioMixer.play(blob, options);
  }

  stopCallAudio(filter?: { id?: string; owner?: string }): void {
    const mixer = this.callAudioMixer;
    if (!mixer) return;
    if (filter?.id) mixer.stop(filter.id, filter.owner);
    else if (filter?.owner !== undefined) mixer.stopOwner(filter.owner);
    else mixer.stopAll();
  }

  async setDtlnEnabled(enabled: boolean): Promise<void> {
    if (this.dtlnEnabled === enabled) return;
    this.dtlnEnabled = enabled;
    this.rearmNoiseEngine();
    if (this.audioCtx) {
      await this.startMic(this.activeInputDevice ?? undefined);
    }
  }

  isDtlnEnabled(): boolean {
    return this.dtlnEnabled;
  }

  async setNoiseEngine(engine: NoiseEngine): Promise<void> {
    if (this.noiseEngine === engine) return;
    this.noiseEngine = engine;
    this.rearmNoiseEngine();
    if (this.audioCtx && this.dtlnEnabled) {
      await this.startMic(this.activeInputDevice ?? undefined);
    }
  }

  getNoiseEngine(): NoiseEngine {
    return this.noiseEngine;
  }

  /**
   * A model was rebuilt with new settings (DeepFilterNet3's strength): a call
   * running through it moves onto the new one by the path a setting change
   * takes, falling back the same way if it cannot come up.
   */
  async reloadNoiseEngine(engine: NoiseEngine): Promise<void> {
    if (this.audioCtx && this.activeNoiseEngine() === engine) {
      await this.startMic(this.activeInputDevice ?? undefined);
    }
  }

  /**
   * The model the mic runs through: the preferred one, then DTLN, skipping
   * any that failed this call. Null is the browser's own suppression.
   */
  private activeNoiseEngine(): NoiseEngine | null {
    if (!this.dtlnEnabled) return null;
    return (
      noiseEngineOrder(this.noiseEngine).find(
        (e) => this.denoiser(e) && !this.failedEngines.has(e)
      ) ?? null
    );
  }

  private denoiser(engine: NoiseEngine | null): MicDenoiser | null {
    return engine === "dfn3" ? this.dfn : engine === "dtln" ? this.dtln : null;
  }

  /** Forget this call's fallbacks: the preferred model gets another go. */
  private rearmNoiseEngine(): void {
    this.failedEngines.clear();
    this.emit("processingChanged", this.activeNoiseEngine() ?? "browser");
  }

  /**
   * A model failed, or cannot run here: the next one in line carries the
   * rest of this call, and the user is told. Both used to be silent and to
   * last the whole session - noise suppression quietly gone until a reload.
   * The saved choice is left alone; the next join re-arms it.
   *
   * `unsupported`: the model cannot run on this device at all (`reason` says
   * why), which no retry changes - reported every call, said once a session.
   */
  private fallBack(engine: NoiseEngine, reason: string, unsupported = false): void {
    this.failedEngines.add(engine);
    const next = this.activeNoiseEngine();
    this.emit("processingChanged", next ?? "browser", reason, unsupported);
    const instead = next ? NOISE_ENGINE_LABELS[next] : "your browser's noise suppression";
    if (unsupported) {
      if (dfnUnsupportedNoticeShown) return;
      dfnUnsupportedNoticeShown = true;
    }
    // The toast for a device limit stays plain. The missing capability
    // travels with processingChanged above into diagnostics,
    // and Settings > Camera & audio names it next to the engine choice.
    this.emit("status", {
      type: "app-warning",
      message: unsupported
        ? "Using lighter noise suppression on this device."
        : `${NOISE_ENGINE_LABELS[engine]} noise suppression isn't available right now, so this call uses ${instead} instead.`,
    });
  }

  on<K extends keyof VoiceEvents>(event: K, handler: VoiceEvents[K]): void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
  }

  off<K extends keyof VoiceEvents>(event: K, handler: VoiceEvents[K]): void {
    this.handlers.get(event)?.delete(handler);
  }

  activePeers(): string[] {
    return Array.from(this.active);
  }

  // ─── internals ────────────────────────────────────────────────────────────

  private setModelLoading(loading: boolean): void {
    if (this.modelLoading === loading) return;
    this.modelLoading = loading;
    this.emit("processingLoading", loading);
  }

  private async startMic(deviceId?: string): Promise<void> {
    const gen = ++this.micGen;
    // A run this one supersedes may have been loading; it no longer reports.
    this.setModelLoading(false);
    /**
     * A newer run took over while this one waited - a setting changed, a
     * model died, or the call was left, during a download of up to 15 s.
     * Carrying on would stack a stale model on the newer run's mic, or report
     * a failure to someone who has gone. This run drops the mic it opened and
     * leaves the rest to the newer one.
     */
    const superseded = (mic: MediaStream) => {
      if (gen === this.micGen) return false;
      mic.getTracks().forEach((t) => t.stop());
      return true;
    };
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.inputSource?.disconnect();
    this.inputGain?.disconnect();

    const unsupported = this.activeNoiseEngine() === "dfn3" && dfnUnsupportedReason();
    if (unsupported) this.fallBack("dfn3", unsupported, true);
    let engine = this.activeNoiseEngine();
    // Any model: browser noise suppression goes off only when one runs.
    const useDtln = engine !== null;

    const constraints: MediaStreamConstraints = {
      audio: deviceId
        ? {
            ...(useDtln ? AUDIO_CONSTRAINTS : AUDIO_CONSTRAINTS_NO_DTLN),
            deviceId: { exact: deviceId },
          }
        : useDtln
          ? AUDIO_CONSTRAINTS
          : AUDIO_CONSTRAINTS_NO_DTLN,
      video: false,
    };

    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      // The remembered mic may be unplugged by the time it is restored, and
      // `deviceId: {exact}` makes that a hard failure - fall back to whatever
      // the system offers rather than leaving the user with no audio at all.
      if (!deviceId) throw err;
      mic = await navigator.mediaDevices.getUserMedia({
        audio: useDtln ? AUDIO_CONSTRAINTS : AUDIO_CONSTRAINTS_NO_DTLN,
        video: false,
      });
    }
    if (superseded(mic)) return;
    this.micStream = mic;
    const track = mic.getAudioTracks()[0];
    this.activeInputDevice = track.getSettings().deviceId ?? null;

    let processed: MediaStream | null = null;
    while (engine && !processed) {
      const denoiser = this.denoiser(engine)!;
      try {
        // Shown while it lasts (a join can sit here for up to 15 s).
        this.setModelLoading(true);
        try {
          await denoiser.waitUntilReady();
        } finally {
          if (gen === this.micGen) this.setModelLoading(false);
        }
        if (superseded(mic)) return;
        const stream = await denoiser.processStream(mic, this.currentInputGain);
        if (superseded(mic)) {
          // A newer run on this same model has replaced (or will replace)
          // this graph itself; releasing here could cut its graph instead.
          if (this.activeNoiseEngine() !== engine) denoiser.releaseTransport();
          return;
        }
        // The browser can reject a cross-rate stream on either side of
        // the model. Only accept it once the call graph can consume it.
        this.callAudioMixer?.connectMicrophone(stream);
        processed = stream;
      } catch (err) {
        // An abandoned run has no failure to report or fall back from.
        if (superseded(mic)) return;
        // Model unavailable (load failure, unsupported browser, crashed
        // worklet): the next one in line gets the same mic.
        console.error(`[voice] ${NOISE_ENGINE_LABELS[engine]} failed, falling back:`, err);
        denoiser.releaseTransport();
        this.fallBack(
          engine,
          err instanceof Error ? err.message : `${NOISE_ENGINE_LABELS[engine]} unavailable`
        );
        engine = this.activeNoiseEngine();
      }
    }
    if (useDtln && !processed) {
      // No model left: fall back to the plain path with the browser's own
      // noise suppression instead of joining the call with no mic at all.
      // Re-request the mic so the native processing constraints apply.
      mic.getTracks().forEach((t) => t.stop());
      try {
        mic = await navigator.mediaDevices.getUserMedia({
          audio: this.activeInputDevice
            ? {
                ...AUDIO_CONSTRAINTS_NO_DTLN,
                deviceId: { exact: this.activeInputDevice },
              }
            : AUDIO_CONSTRAINTS_NO_DTLN,
          video: false,
        });
      } catch {
        // The remembered mic may be gone - same fallback as above.
        mic = await navigator.mediaDevices.getUserMedia({
          audio: AUDIO_CONSTRAINTS_NO_DTLN,
          video: false,
        });
      }
      if (superseded(mic)) return;
      this.micStream = mic;
    }
    // Only the model in use keeps a peer-facing graph: one switched off,
    // switched away from or fallen back from stops processing the (now
    // stopped) previous mic.
    if (engine !== "dtln") this.dtln?.releaseTransport();
    if (engine !== "dfn3") this.dfn?.releaseTransport();
    if (!processed) {
      // No model: peers are fed by the plain path only.
      const ctx = this.audioCtx!;
      this.inputSource = ctx.createMediaStreamSource(this.micStream);
      this.inputGain = ctx.createGain();
      this.inputGain.gain.value = this.currentInputGain;
      const dest = ctx.createMediaStreamDestination();
      this.inputSource.connect(this.inputGain);
      this.inputGain.connect(dest);
      processed = dest.stream;
      this.callAudioMixer?.connectMicrophone(processed);
    }

    this.processedStream = this.callAudioMixer?.outputStream() ?? processed;

    const newTrack = this.processedStream.getAudioTracks()[0] ?? null;
    if (newTrack) {
      for (const remote of this.remotePeers.values()) {
        try {
          const sender = remote.pc
            .getSenders()
            .find((s) => s.track?.kind === "audio");
          const want = this.outgoingFor(remote.peerId, newTrack);
          if (sender) {
            await sender.replaceTrack(want);
          } else {
            remote.pc.addTrack(want, this.processedStream);
          }
        } catch (err) {
          // A peer torn down mid-switch (reconcile tick, redial) rejects
          // here with InvalidStateError. One stopped transceiver must not
          // starve every peer after it in Map iteration order, nor skip
          // applyMuteState below (finding 2).
          console.warn(`[voice] track switch failed for ${remote.peerId}:`, err);
        }
      }
    }

    this.applyMuteState();

    // Withdraw the listen-only badge: a device switch, a DTLN rebuild or a
    // re-grant all land here, and a flag that is only ever raised is worse
    // than no flag at all.
    if (this.micUnavailable) {
      this.micUnavailable = false;
      this.emit("status", {
        type: "mic-available",
        message: "Microphone available",
      });
    }
  }

  /**
   * The worklet crashed after init (finding 1): its context is suspended
   * and the destination node feeding every RTCRtpSender has no input, but
   * the track itself stays live so nothing else notices. Rebuilding the mic
   * replaces the track on every peer with the next model in line (or native
   * suppression), using the same path as a manual device switch.
   */
  private handleDtlnFatal(error: Error, engine: NoiseEngine): void {
    // An idle model dying is not this call's problem.
    if (!this.audioCtx || this.activeNoiseEngine() !== engine) return;
    // A model that cannot keep up must not be restarted into the same
    // overload loop: the next one in line carries the rest of this call.
    this.fallBack(engine, error.message);
    void this.startMic(this.activeInputDevice ?? undefined).catch((err) => {
      console.error(`[voice] mic rebuild after ${NOISE_ENGINE_LABELS[engine]} crash failed:`, err);
    });
  }

  private async dialAndOffer(peerId: string): Promise<void> {
    if (!this.node || this.transport.isRelay(peerId)) return;

    // The reconcile tick can fire again mid-dial; a second dial would race
    // two colliding offers at the same peer.
    if (this.dialing.has(peerId)) return;
    // Every path that dials comes through here - the reconcile tick, the
    // signalling stream's close handler, and a peer asking us to redial - so
    // the rate limit lives here rather than in each of them. Measured the hard
    // way: an RTCPeerConnection that fails immediately (no working ICE) tore
    // itself down, which triggered an instant redial, which failed again, at
    // ~20 dials a second on both sides at once.
    const now = performance.now();
    if (now < (this.nextDialAt.get(peerId) ?? 0)) return;
    const wait = Math.min(
      (this.dialBackoff.get(peerId) ?? 0) + VOICE_DIAL_STEP_MS,
      VOICE_DIAL_MAX_MS
    );
    this.dialBackoff.set(peerId, wait);
    this.nextDialAt.set(peerId, now + wait);
    this.dialing.add(peerId);
    try {
      await this.dialAndOfferInner(peerId);
    } finally {
      this.dialing.delete(peerId);
    }
  }

  private async dialAndOfferInner(peerId: string): Promise<void> {
    if (!this.node) return;
    const remote = this.ensureRemotePeer(peerId);

    // Offer/answer already exchanged (they offered first) - nothing to start.
    if (remote.pc.remoteDescription) return;

    let sdp: string | undefined;
    const resend = remote.pc.signalingState === "have-local-offer";
    if (resend) {
      // We already offered and the answer never came; re-sending the offer we
      // still hold costs one frame and usually settles it immediately.
      sdp = remote.pc.localDescription?.sdp;
    } else {
      const offer = await remote.pc.createOffer();
      await remote.pc.setLocalDescription(offer);
      sdp = offer.sdp;
    }
    if (!sdp) return;

    this.debugStats.offersSent++;
    rec(ev("voice.offer.out", { peer: peerId, d: { via: "dial" } }));
    const ok = await this.sendOffer(remote, sdp, resend);
    if (!ok) {
      // send() resolving false means the app stream to this peer is provably
      // down right now. Tear the link down so the reconcile tick rebuilds it
      // (under the dial backoff) once the transport has healed, instead of
      // letting a pc that offered into the void sit out the 30s deadline.
      this.emit("status", {
        type: "voice-dial-failed",
        peerId,
        message: `Could not reach ${peerId.slice(-8)} for voice - retrying`,
      });
      this.teardownRemotePeer(peerId);
      this.emit("peerLeft", peerId);
    }
  }

  /**
   * Ship one signal over the app transport's confirmed streams. Resolves
   * false only when the transport gave up on delivering it - see
   * handleWireSignal for why this replaced the dedicated /voice/ stream.
   */
  private sendSignal(peerId: string, signal: VoiceSignal): Promise<boolean> {
    return this.sendVoiceFrame(peerId, encode({ type: MessageType.VoiceSignal, signal }))
      .catch(() => false);
  }

  /** Send an offer under a new id, or again under the one it already has. */
  private sendOffer(remote: RemotePeer, sdp: string, resend = false): Promise<boolean> {
    if (!resend || !remote.offerId) remote.offerId = crypto.randomUUID();
    return this.sendSignal(remote.peerId, { type: "offer", sdp, id: remote.offerId });
  }

  private sendVoiceFrame(peerId: string, data: Uint8Array): Promise<boolean> {
    return this.securityRoom && (this.securityRoom.startsWith("rd2_") || this.securityRoom.startsWith("dm-"))
      ? this.transport.sendRoom(peerId, this.securityRoom, data)
      : this.transport.send(peerId, data);
  }

  private ensureRemotePeer(peerId: string): RemotePeer {
    if (this.remotePeers.has(peerId)) return this.remotePeers.get(peerId)!;

    // See the note in file/webtorrent.ts: iceCandidatePoolSize pre-gathers a
    // full candidate set per pool, which is a TURN allocation per pool per
    // server, and pays for itself only when the connection is built well
    // before the offer. Here the offer follows immediately.
    const pc = new RTCPeerConnection({
      iceServers: getIceServers(),
    });
    rec(ev("voice.pc.new", { peer: peerId }));

    if (this.processedStream) {
      for (const track of this.processedStream.getAudioTracks()) {
        pc.addTrack(this.outgoingFor(peerId, track), this.processedStream);
      }
    }

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        void this.sendSignal(peerId, {
          type: "ice",
          candidate: candidate.toJSON(),
        });
      }
    };

    pc.ontrack = ({ track, streams }) => {
      if (track.kind !== "audio") return;
      const stream = streams[0] ?? new MediaStream([track]);
      this.setupRemoteAudio(peerId, stream, track);
    };

    // A track added to an already-established connection needs a new
    // offer/answer, and there was none: join with the mic denied (listen-only)
    // and grant it later and your audio never reached anybody, with the link
    // still "connected" so the wedge check never rebuilt it - leave and rejoin
    // was the only cure, which is the very symptom this file exists to remove.
    // Guarded so it cannot interfere with the initial negotiation: only once a
    // remote description exists and we are back in "stable".
    pc.onnegotiationneeded = () => {
      if (pc.signalingState !== "stable" || !pc.remoteDescription) return;
      void (async () => {
        try {
          const offer = await pc.createOffer();
          if (pc.signalingState !== "stable") return;
          await pc.setLocalDescription(offer);
          this.debugStats.offersSent++;
          rec(ev("voice.offer.out", { peer: peerId, d: { via: "renegotiate" } }));
          void this.sendOffer(remote, offer.sdp!);
        } catch (err) {
          console.warn(`[LibP2PVoice] renegotiation failed for ${peerId}:`, err);
        }
      })();
    };

    // ICE reaching "checking" is real progress on a slow path; without this
    // the wedge check counts from before the dial even started.
    pc.oniceconnectionstatechange = () => {
      const st = pc.iceConnectionState;
      rec(ev("voice.ice.state", { peer: peerId, d: { state: st } }));
      if (st === "checking" || st === "connected" || st === "completed") {
        this.touchLink(peerId);
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      rec(ev("voice.pc.state", { peer: peerId, d: { state } }));
      // A replaced link's late events must not speak for its successor.
      if (this.remotePeers.get(peerId) === remote) {
        this.emit("linkState", peerId, state === "connected");
      }
      if (state === "connected") {
        // Reconcile also polls: routes can change without a state transition,
        // and the first connected event can precede candidate-pair stats.
        void this.pollInboundMedia(remote, performance.now());
      } else if (state === "failed") {
        this.emit("status", {
          type: "voice-connection-failed",
          peerId,
          message: `Voice connection failed for ${peerId.slice(-8)}`,
        });
        // Ask the network at the instant the app gave up. A TURN allocation
        // taken now is what separates "TURN was down for this user" from "the
        // app never used it" - the two look identical in every other event,
        // and they are the two halves of "is it my internet or your code".
        // Rate-limited inside probeTurn, so a room full of failing links
        // still costs one allocation a minute.
        void probeTurn(getIceServers());
        this.debugStats.tdPcFailed++;
        this.teardownRemotePeer(peerId);
        this.emit("peerLeft", peerId);
      } else if (state === "disconnected") {
        remote.recoveryPending = true;
        this.emit("status", {
          type: "voice-degraded",
          peerId,
          message: `Voice signal lost from ${peerId.slice(-8)} - reconnecting...`,
        });
        // attempt ICE restart; signalling rides the app transport, which
        // queues and confirms delivery itself
        if (remote.pc.signalingState === "stable") {
          rec(ev("voice.restart", { peer: peerId }));
          // No restartIce(): its negotiationneeded would send a second offer
          // (see tryDirectPath).
          remote.pc
            .createOffer({ iceRestart: true })
            .then((offer) => {
              rec(ev("voice.offer.out", { peer: peerId, d: { via: "ice-restart" } }));
              return remote.pc.setLocalDescription(offer).then(() =>
                this.sendOffer(remote, offer.sdp!)
              );
            })
            .then((sent) => {
              // A restart offer lost to a transport hiccup is otherwise
              // unrecoverable until the 5s blip ask - unlike the initial
              // offer and the answer, this send's result used to be
              // discarded via `void` (finding 10).
              if (!sent) this.askForRedial(peerId, performance.now());
            })
            .catch((err) => {
              if (
                this.remotePeers.get(peerId) !== remote ||
                remote.pc.connectionState === "connected"
              ) return;
              console.warn(
                `[LibP2PVoice] ICE restart failed for ${peerId}:`,
                err
              );
              this.emit("status", {
                type: "voice-connection-failed",
                peerId,
                message: `Voice ICE restart failed for ${peerId.slice(-8)}`,
              });
            });
        }
      }
    };

    const audio = new Audio();
    audio.autoplay = true;

    const remote: RemotePeer = {
      peerId,
      pc,
      stream: null,
      audio,
      sourceNode: null,
      gainNode: null,
      pendingCandidates: [],
      createdAt: performance.now(),
      everConnected: false,
      okAt: performance.now(),
      lastBytesReceived: null,
      lastBytesReceivedAt: performance.now(),
      stallSignaled: false,
      relayed: false,
    };
    this.remotePeers.set(peerId, remote);
    return remote;
  }

  private setupRemoteAudio(
    peerId: string,
    stream: MediaStream,
    track: MediaStreamTrack
  ): void {
    const remote = this.remotePeers.get(peerId);
    if (!remote || !this.audioCtx) return;

    remote.sourceNode?.disconnect();
    remote.gainNode?.disconnect();

    const sourceNode = this.audioCtx.createMediaStreamSource(stream);
    const gainNode = this.audioCtx.createGain();
    gainNode.gain.value = this.currentOutputVolume * this.getPeerVolume(peerId);

    sourceNode.connect(gainNode);
    gainNode.connect(this.outputBus ?? this.audioCtx.destination);

    remote.audio.srcObject = stream;
    remote.audio.volume = 0;
    remote.audio.muted = true;
    // autoplay=true above only takes effect on the initial srcObject
    // assignment - if this element is ever paused (finding 11), nothing
    // resumes it and that ONE peer goes silent permanently while
    // connectionState still reads connected. play() is idempotent on an
    // already-playing element, so calling it here costs nothing on the
    // common path and repairs the rare one.
    remote.audio.play().catch(() => {});

    remote.stream = stream;
    remote.sourceNode = sourceNode;
    remote.gainNode = gainNode;

    this.active.add(peerId);
    this.emit("trackAdded", peerId, track);
  }

  private teardownRemotePeer(peerId: string): void {
    const remote = this.remotePeers.get(peerId);
    if (!remote) return;
    this.debugStats.teardowns++;
    rec(ev("voice.teardown", { peer: peerId }));

    remote.sourceNode?.disconnect();
    remote.gainNode?.disconnect();
    remote.audio.srcObject = null;
    remote.stream?.getTracks().forEach((t) => t.stop());
    remote.pc.close();
    clearTimeout(remote.healTimer);

    this.remotePeers.delete(peerId);
    this.active.delete(peerId);

    // pc.close() fires no connectionstatechange, so say it here.
    this.emit("linkState", peerId, false);
    this.emit("trackRemoved", peerId);

    // The single choke point every teardown path passes through (finding
    // 8): without this, six of seven teardown paths told the UI nothing,
    // and a torn-down peer rendered as present and connected forever.
    this.emit("status", {
      type: "voice-peer-left",
      peerId,
      message: `Voice link with ${peerId.slice(-8)} closed`,
    });
  }

  private async handleSignal(
    peerId: string,
    signal: VoiceSignal
  ): Promise<void> {
    const remote = this.remotePeers.get(peerId);
    if (!remote) return;

    switch (signal.type) {
      case "offer": {
        this.debugStats.offersIn++;
        rec(ev("voice.offer.in", { peer: peerId }));
        const state = remote.pc.signalingState;

        if (state === "have-local-offer") {
          // glare: higher peerId yields
          if (this.transport.selfId() > peerId) {
            await remote.pc.setLocalDescription({ type: "rollback" });
          } else {
            return;
          }
        } else if (state !== "stable") {
          // unexpected state - the offer is unrecoverable at this
          // signalling layer, and connectionState still reads "connected"
          // so linkIsHealthy never notices (finding 4). Ask for a fresh
          // dial instead of dropping it forever.
          console.warn(
            `[Voice] unexpected signaling state ${state} on offer from ${peerId}`
          );
          this.askForRedial(peerId, performance.now());
          return;
        }

        await remote.pc.setRemoteDescription({
          type: "offer",
          sdp: signal.sdp,
        });
        this.touchLink(peerId);
        await this.drainCandidates(remote); // drain buffered ICE
        const answer = await remote.pc.createAnswer();
        await remote.pc.setLocalDescription(answer);
        const sent = await this.sendSignal(peerId, {
          type: "answer",
          sdp: answer.sdp!,
          ...(signal.id !== undefined && { id: signal.id }),
        });
        if (!sent) {
          // The dialer is left holding an unanswered offer and would only
          // notice at its setup deadline. Tear our half down and ask for a
          // fresh dial (rate-limited) instead of letting both ends wait.
          this.teardownRemotePeer(peerId);
          this.emit("peerLeft", peerId);
          this.askForRedial(peerId, performance.now());
        }
        break;
      }

      case "answer": {
        this.debugStats.answersIn++;
        // A redial can replace the pc while the answer to its first offer is
        // still on the way. Taken as the answer to the new offer, it shut the
        // real one out, and the link failed 11s later.
        const stale = signal.id !== undefined && signal.id !== remote.offerId;
        rec(ev("voice.answer.in", { peer: peerId, ...(stale && { d: { stale } }) }));
        if (stale) return;
        // An answer with no offer of ours outstanding is a stale duplicate.
        // Applying it throws, and a throw here is read as a dead link.
        if (remote.pc.signalingState !== "have-local-offer") return;
        await remote.pc.setRemoteDescription({
          type: "answer",
          sdp: signal.sdp,
        });
        this.touchLink(peerId);
        await this.drainCandidates(remote); // drain buffered ICE
        break;
      }
      case "ice": {
        if (!remote.pc.remoteDescription) {
          // Bounded: a peer that never completes the handshake would
          // otherwise buffer every trickled candidate for the life of the
          // call. Early candidates (host/srflx) are the ones worth keeping,
          // so once full, drop the newest rather than evict what already
          // arrived.
          if (remote.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
            remote.pendingCandidates.push(signal.candidate);
          }
          return;
        }
        await remote.pc.addIceCandidate(signal.candidate).catch(() => {});
        break;
      }
    }
  }

  private async drainCandidates(remote: RemotePeer): Promise<void> {
    for (const c of remote.pendingCandidates.splice(0)) {
      await remote.pc.addIceCandidate(c).catch(() => {});
    }
  }

  private applyMuteState(): void {
    if (!this.micStream) return;
    for (const track of this.micStream.getAudioTracks()) {
      track.enabled = !this.muted;
    }
  }

  private emit<K extends keyof VoiceEvents>(
    event: K,
    ...args: Parameters<VoiceEvents[K]>
  ): void {
    recVoiceEvent(event as string, args);
    this.handlers.get(event)?.forEach((h) => (h as Function)(...args));
  }
}
