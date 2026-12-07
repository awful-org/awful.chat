import { untrack } from "svelte";
import { micProblemOf } from "./call-error";
import { transportState, _transport, _dfn } from "./transport.svelte";
import {
  loadAudioPrefs,
  loadPeerVolume,
  saveAudioPrefs,
  savePeerVolume,
  saveVoiceWithheld,
  type NoiseEngine,
} from "./audio-prefs";
import { peerIdToDid } from "./transport.svelte";
import { looksLikeDid } from "$lib/identity/identity-utils";
import { shouldWithholdVoice } from "./voice-withhold";
import { blockedDids, blocks, isBlockedDid } from "$lib/blocks.svelte";
import type { LibP2PVoice } from "./libp2p/voice";
import type { DtlnProcessor } from "../audio/dtln-processor";
import {
  applyPeerQualityEvent,
  notePeerQualityTrack,
  setVoiceLink,
  setVoiceTurn,
} from "$lib/call-peer-quality.svelte";
import type { CallQualityStatusEvent } from "$lib/call-quality";

/** The noise suppression actually in use - not the setting, which a fallback leaves alone. */
export const voiceProcessing = $state({
  engine: "dfn3" as NoiseEngine | "browser",
  fallbackReason: null as string | null,
  /** The fallback is this device's limit, which no retry changes. */
  unsupported: false,
  /** The mic waits on a model to load: a join, a setting change, a rebuild. */
  loading: false,
});

/**
 * Who this device sends no voice to, by did:key. Reactive for the menus; the
 * voice layer asks withholdVoiceFrom() per peer at every point it attaches
 * the microphone, so a change here reaches a call already running.
 */
export const voiceWithheld = $state({ dids: loadAudioPrefs().voiceWithheld });

/** Every did:key this device must not send voice to, whatever the reason. */
function withheldDids(): Set<string> {
  const all = new Set(voiceWithheld.dids);
  // A soft block keeps your voice from them too.
  for (const did of blockedDids()) all.add(did);
  return all;
}

/**
 * Whether this peer must not get our voice (see shouldWithholdVoice for why
 * an unknown peer gets none while anyone is withheld). The binding of their
 * identity refreshes every link, so it flows the moment they are named.
 */
export function withholdVoiceFrom(peerId: string): boolean {
  const did = peerIdToDid(peerId);
  return shouldWithholdVoice(withheldDids(), looksLikeDid(did) ? did : null);
}

/** Re-ask every live link after a list behind withholdVoiceFrom changed. */
export function refreshVoiceWithheld(): void {
  void _voice?.refreshWithheld();
}

/** Send this person no voice, or send it again. Needs their identity. */
export function setVoiceWithheld(peerId: string, withheld: boolean): boolean {
  const did = peerIdToDid(peerId);
  if (!looksLikeDid(did)) return false;
  // From the returned list, not a reload: blocked storage must not undo
  // the choice for the call in progress. The effect in initVoice re-asks
  // every live link when this changes.
  voiceWithheld.dids = saveVoiceWithheld(did, withheld);
  return true;
}

/**
 * Why this peer gets no voice, for the tile marker: "chosen" (withheld by
 * name), "unknown" (not named yet while anyone is withheld), or null.
 */
export function voiceWithheldReason(peerId: string): "chosen" | "unknown" | null {
  void transportState.peerDidVersion;
  void voiceWithheld.dids;
  if (!withholdVoiceFrom(peerId)) return null;
  return looksLikeDid(peerIdToDid(peerId)) ? "chosen" : "unknown";
}

/**
 * This person was chosen, by name, to get no voice - the menu's toggle. A
 * block withholds too, but is undone by unblocking, not by this toggle.
 */
export function isVoiceWithheld(peerId: string): boolean {
  void voiceWithheld.dids;
  const did = peerIdToDid(peerId);
  return looksLikeDid(did) && voiceWithheld.dids.includes(did);
}

/** Peers this device muted because they are blocked, to unmute on unblock. */
const _mutedForBlock = new Set<string>();

/** Silence a blocked peer for us, live only: their saved volume stays. */
function muteForBlock(peerId: string): void {
  _voice?.setPeerVolume(peerId, 0);
  _mutedForBlock.add(peerId);
}

/**
 * Bring every peer in the call in line with the block list: blocked ones
 * muted, ones unblocked since back at the volume remembered for them.
 */
function syncBlockMutes(): void {
  for (const peerId of transportState.participants.keys()) {
    const did = peerIdToDid(peerId);
    if (!looksLikeDid(did)) continue;
    if (isBlockedDid(did)) {
      if (!_mutedForBlock.has(peerId)) muteForBlock(peerId);
    } else if (_mutedForBlock.delete(peerId)) {
      _voice?.setPeerVolume(peerId, loadPeerVolume(did) ?? 1);
    }
  }
}

let _voice: LibP2PVoice | null = null;
let _dtln: DtlnProcessor | null = null;
let _initialized = false;

// Parked volumes: peerId -> { volume, timestamp }
// Stores volumes that couldn't be saved immediately because the DID wasn't resolved yet.
let _parkedVolumes: Map<string, { volume: number; timestamp: number }> = new Map();
let _retryInterval: ReturnType<typeof setInterval> | null = null;

export function initVoice(voice: LibP2PVoice, dtln: DtlnProcessor): void {
  if (_initialized) return;
  _initialized = true;
  _voice = voice;
  _dtln = dtln;
  _voice.setWithholdPolicy(withholdVoiceFrom);
  // A peer's identity binding can flip the answer for an unknown peer, so
  // every binding - and every change of the list - re-asks the policy for
  // every live link.
  $effect.root(() => {
    $effect(() => {
      void transportState.peerDidVersion;
      void voiceWithheld.dids;
      void blocks.version;
      void _voice?.refreshWithheld();
      // Untracked: reading the participants here re-ran every withhold check
      // on each track and stall change. A peer that joins is handled by
      // trackAdded's applyStored; a binding or a block change re-runs this.
      untrack(syncBlockMutes);
    });
  });
  _voice.on("processingChanged", (engine, reason, unsupported) => {
    voiceProcessing.engine = engine;
    voiceProcessing.fallbackReason = reason ?? null;
    voiceProcessing.unsupported = unsupported === true;
  });
  _voice.on("processingLoading", (loading) => {
    voiceProcessing.loading = loading;
  });

  _voice.on("trackAdded", (peerId, track) => {
    notePeerQualityTrack(peerId);
    // Apply the remembered volume for this identity the moment audio exists;
    // a manual change during the call still wins (it also updates storage).
    // RETRY while the did binding lands: voice ICE routinely beats the
    // profile exchange, and giving up on the first miss left the live gain
    // at 1.0 while the menu showed the stored boost - a slider already "at"
    // 250% that audibly did nothing.
    const applyStored = (attempt: number) => {
      const did = peerIdToDid(peerId);
      // Before the held-volume check: a volume is kept per peerId after they
      // leave, so a blocked peer rejoining at a volume set earlier was heard,
      // and one unblocked while away came back still muted.
      if (looksLikeDid(did) && isBlockedDid(did)) {
        muteForBlock(peerId);
        return;
      }
      if (looksLikeDid(did) && _mutedForBlock.delete(peerId)) {
        _voice?.setPeerVolume(peerId, loadPeerVolume(did) ?? 1);
        return;
      }
      if (_voice?.hasPeerVolume(peerId)) return;
      if (looksLikeDid(did)) {
        const stored = loadPeerVolume(did);
        if (stored !== null) _voice?.setPeerVolume(peerId, stored);
        return;
      }
      if (attempt < 10) setTimeout(() => applyStored(attempt + 1), 1000);
    };
    applyStored(0);
    const existing = transportState.participants.get(peerId) ?? {
      peerId,
      audioTrack: null,
      videoTrack: null,
      screenTrack: null,
      screenAudioTrack: null,
      videoStalled: false,
      screenStalled: false,
    };
    transportState.participants = new Map(transportState.participants).set(
      peerId,
      {
        ...existing,
        audioTrack: track,
      }
    );
  });

  _voice.on("trackRemoved", (peerId) => {
    const p = transportState.participants.get(peerId);
    if (!p) return;
    transportState.participants = new Map(transportState.participants).set(
      peerId,
      {
        ...p,
        audioTrack: null,
      }
    );
  });

  _voice.on("peerLeft", (peerId) => {
    const p = transportState.participants.get(peerId);
    if (!p) return;
    transportState.participants = new Map(transportState.participants).set(
      peerId,
      {
        ...p,
        audioTrack: null,
      }
    );
  });

  _voice.on("error", (err) => {
    transportState.error = err.message;
  });

  _voice.on("linkState", setVoiceLink);

  // voice.ts's own status statuses (voice-peer-left, voice-connection-
  // failed, voice-degraded, voice-dial-failed, voice-ice-connected) reach
  // nobody without this: they fire on LibP2PVoice's own handler map, and
  // TransportStatus.svelte/CallStatus.svelte/VoiceVideoCallView.svelte all
  // listen on _transport's "status" stream instead (finding 8).
  _voice.on("status", (status) => {
    _transport.announce(status);
    // Feed the shared per-peer quality map here, not in a component:
    // a verdict must exist whether or not CallStatus happens to be mounted.
    if (
      status.type === "voice-ice-connected" ||
      status.type === "voice-connection-failed" ||
      status.type === "voice-degraded" ||
      status.type === "voice-peer-left"
    ) {
      applyPeerQualityEvent(status as CallQualityStatusEvent);
    }
    // The route, kept apart from the quality verdict (call-peer-quality).
    if (status.type === "voice-ice-connected") setVoiceTurn(status.peerId, status.relayed === true);
    else if (status.type === "voice-peer-left") setVoiceTurn(status.peerId, false);
  });

  restoreVoicePrefs();
}

function startParkedVolumeRetry(): void {
  if (_retryInterval !== null) return;

  _retryInterval = setInterval(() => {
    if (_parkedVolumes.size === 0) {
      if (_retryInterval !== null) {
        clearInterval(_retryInterval);
      }
      _retryInterval = null;
      return;
    }

    const now = Date.now();
    const deadline = 2 * 60 * 1000;

    for (const [peerId, entry] of _parkedVolumes.entries()) {
      if (now - entry.timestamp > deadline) {
        _parkedVolumes.delete(peerId);
        continue;
      }

      const did = peerIdToDid(peerId);
      if (looksLikeDid(did)) {
        savePeerVolume(did, entry.volume);
        _parkedVolumes.delete(peerId);
      }
    }

    if (_parkedVolumes.size === 0) {
      if (_retryInterval !== null) {
        clearInterval(_retryInterval);
      }
      _retryInterval = null;
    }
  }, 2000);
}

/**
 * Re-apply the settings from the last session. Safe to run before any call:
 * with no AudioContext yet these setters only record the preference, so
 * nothing here asks for microphone access.
 */
function restoreVoicePrefs(): void {
  const prefs = loadAudioPrefs();
  const voice = getVoice();
  voice.setInputGain(prefs.inputGain);
  voice.setOutputVolume(prefs.outputVolume);
  void voice.setDtlnEnabled(prefs.dtlnEnabled);
  void voice.setNoiseEngine(prefs.noiseEngine);
  getDtln().setNoiseGate(prefs.noiseGate);
  _dfn.setAttenuation(prefs.dfnSpeechAttenuationDb, prefs.dfnPauseAttenuationDb);
  if (prefs.inputDevice) voice.setInputDevice(prefs.inputDevice);
  if (prefs.outputDevice) voice.setOutputDevice(prefs.outputDevice);
}

function getVoice(): LibP2PVoice {
  if (!_voice)
    throw new Error("Voice not initialized. Call initVoice() first.");
  return _voice;
}

function getDtln(): DtlnProcessor {
  if (!_dtln) throw new Error("DTLN not initialized. Call initVoice() first.");
  return _dtln;
}

export async function setVoiceInputDevice(deviceId: string): Promise<void> {
  saveAudioPrefs({ inputDevice: deviceId || null });
  await getVoice().setInputDevice(deviceId);
  transportState.localVoiceStream = getVoice().getSentStream();
}

/**
 * Open the microphone again after it failed to (the bar in a call, the mic
 * button): the remembered device, or the system default. Opening it clears
 * transportState.micProblem through voice.ts's mic-available; still failing,
 * the problem is updated to say why now - unplugged since, blocked since.
 */
export async function retryMicrophone(): Promise<void> {
  try {
    await setVoiceInputDevice(getVoiceActiveInputDevice() ?? "");
  } catch (err) {
    transportState.micProblem = micProblemOf(err);
  }
}

export function getVoiceInputDevices(): Promise<MediaDeviceInfo[]> {
  return getVoice().getInputDevices();
}

export function getVoiceActiveInputDevice(): string | null {
  return getVoice().getActiveInputDevice();
}

export function setVoiceInputGain(gain: number): void {
  saveAudioPrefs({ inputGain: gain });
  getVoice().setInputGain(gain);
}
export function getVoiceInputGain(): number {
  return getVoice().getInputGain();
}

export async function setVoiceOutputDevice(deviceId: string): Promise<void> {
  saveAudioPrefs({ outputDevice: deviceId || null });
  await getVoice().setOutputDevice(deviceId);
}

export function getVoiceOutputDevices(): Promise<MediaDeviceInfo[]> {
  return getVoice().getOutputDevices();
}

export function getVoiceActiveOutputDevice(): string | null {
  return getVoice().getActiveOutputDevice();
}

export function setVoiceOutputVolume(volume: number): void {
  const next = Math.max(0, volume);
  saveAudioPrefs({ outputVolume: next });
  if (!transportState.deafened) getVoice().setOutputVolume(next);
}

export function getVoiceOutputVolume(): number {
  return getVoice().getOutputVolume();
}

/** Per-peer listening volume. Local to this device and this call. */
export function setVoicePeerVolume(peerId: string, volume: number): void {
  getVoice().setPeerVolume(peerId, volume);
  // Durable, by identity: nobody wants to re-set a friend's volume every call.
  const did = peerIdToDid(peerId);
  if (looksLikeDid(did)) {
    savePeerVolume(did, volume);
  } else {
    _parkedVolumes.set(peerId, { volume, timestamp: Date.now() });
    startParkedVolumeRetry();
  }
}

export function getVoicePeerVolume(peerId: string): number {
  // The live value once one exists; before the first track (menu opened early,
  // or a fresh session) fall back to what we remembered for this identity.
  if (getVoice().hasPeerVolume(peerId)) return getVoice().getPeerVolume(peerId);
  const did = peerIdToDid(peerId);
  if (looksLikeDid(did)) {
    const stored = loadPeerVolume(did);
    if (stored !== null) return stored;
  }
  return getVoice().getPeerVolume(peerId);
}

export function setVoiceDtlnNoiseGate(threshold: number): void {
  saveAudioPrefs({ noiseGate: threshold });
  getDtln().setNoiseGate(threshold);
}

export function getVoiceDtlnNoiseGate(): number {
  return getDtln().getNoiseGate();
}

/**
 * DeepFilterNet3's strength. Saved, and when its node is built, rebuilt with
 * the new values: a call on it is moved over before this resolves. `rebuilt`
 * says a mic test running through it must move too (see AudioSettings).
 * Returns the values applied, after clamping.
 */
export async function setVoiceDfnAttenuation(
  speechDb: number,
  pauseDb: number
): Promise<{ speechDb: number; pauseDb: number; rebuilt: boolean }> {
  const rebuilt = _dfn.setAttenuation(speechDb, pauseDb);
  const next = _dfn.getAttenuation();
  saveAudioPrefs({ dfnSpeechAttenuationDb: next.speechDb, dfnPauseAttenuationDb: next.pauseDb });
  if (rebuilt) {
    await getVoice().reloadNoiseEngine("dfn3");
    // Restarts the mic too - see setVoiceDtlnEnabled.
    transportState.localVoiceStream = getVoice().getSentStream();
  }
  return { ...next, rebuilt };
}

export function getVoiceDfnAttenuation(): { speechDb: number; pauseDb: number } {
  return _dfn.getAttenuation();
}

export async function setVoiceDtlnEnabled(enabled: boolean): Promise<void> {
  saveAudioPrefs({ dtlnEnabled: enabled });
  await getVoice().setDtlnEnabled(enabled);
  // Toggling this restarts the mic, so the old stream's tracks are stopped.
  // Anything still holding the previous stream (the speaking-ring analyser)
  // would read silence from a dead track for the rest of the call.
  transportState.localVoiceStream = getVoice().getSentStream();
}

export function getVoiceDtlnEnabled(): boolean {
  return getVoice().isDtlnEnabled();
}

export async function setVoiceNoiseEngine(engine: NoiseEngine): Promise<void> {
  saveAudioPrefs({ noiseEngine: engine });
  await getVoice().setNoiseEngine(engine);
  // Restarts the mic too - see setVoiceDtlnEnabled.
  transportState.localVoiceStream = getVoice().getSentStream();
}

export function getVoiceNoiseEngine(): NoiseEngine {
  return getVoice().getNoiseEngine();
}

export function getCallAudioBlockedReason(): "not-in-call" | "deafened" | null {
  if (!transportState.inCall) return "not-in-call";
  if (transportState.deafened) return "deafened";
  return null;
}

export async function playCallAudio(
  blob: Blob,
  options?: { volume?: number; owner?: string }
): Promise<{ id: string; durationMs: number }> {
  const blocked = getCallAudioBlockedReason();
  if (blocked === "not-in-call") throw new Error("Join the call to play");
  if (blocked === "deafened") throw new Error("Undeafen to play");
  return getVoice().playCallAudio(blob, options);
}

export function stopCallAudio(filter?: { id?: string; owner?: string }): void {
  _voice?.stopCallAudio(filter);
}

// ── Call capture (recorder/transcriber plugins) ──────────────────────────────

export interface CallCaptureSource {
  /** "self", or the peer's DID when bound, else their peerId. */
  id: string;
  /** Display name as the roster shows it. */
  name: string;
  self: boolean;
  /** A CLONE - the caller owns it and must stop its tracks when done. */
  stream: MediaStream;
}

export function getCallCaptureBlockedReason(): "not-in-call" | null {
  return transportState.inCall ? null : "not-in-call";
}

/**
 * One entry per audible participant, self included. Snapshot semantics:
 * call again (see onCallCaptureChange) when people join or leave. "self" is
 * the outgoing stream - what peers hear from this user, mute included.
 */
export function getCallCaptureStreams(): CallCaptureSource[] {
  if (!transportState.inCall || !_voice) return [];
  return _voice.captureStreams().map(({ id, stream }) => {
    if (id === "self") return { id, name: "You", self: true, stream };
    const did = peerIdToDid(id);
    const name =
      (did ? transportState.peerNames.get(did) : undefined) ??
      transportState.peerNames.get(id) ??
      id.slice(0, 8);
    return { id: did || id, name, self: false, stream };
  });
}

/** Fires when the set of audible participants changes. Returns unsubscribe. */
export function onCallCaptureChange(cb: () => void): () => void {
  const voice = getVoice();
  const handler = () => cb();
  voice.on("trackAdded", handler);
  voice.on("trackRemoved", handler);
  return () => {
    voice.off("trackAdded", handler);
    voice.off("trackRemoved", handler);
  };
}
