import {
  playTransmissionEndedSound,
  playScreenShareStartSound,
  playTransmissionJoinSound,
  playTransmissionLeaveSound,
} from "$lib/sounds";
import { transportState, _transport, _forgetWatched } from "./transport.svelte";
import { latestWatched } from "$lib/watch-presence";
import { encode } from "../utils";
import { MessageType } from "../types/message";
import type { MediasoupVideo } from "./mediasoup";
import { cancelErrorClear, setErrorWithAutoClear } from "./call-error";

let _video: MediasoupVideo | null = null;
let _volume = 1;
let _initialized = false;

export function initTransmission(video: MediasoupVideo): void {
  if (_initialized) return;
  _initialized = true;
  _video = video;

  _video.on("trackAdded", (peerId, track, source) => {
    const existing = transportState.participants.get(peerId) ?? {
      peerId,
      audioTrack: null,
      videoTrack: null,
      screenTrack: null,
      screenAudioTrack: null,
      videoStalled: false,
      screenStalled: false,
    };
    // A landed track is the only recovery signal trackStalled gets (no
    // separate "recovered" event) - clear the stall for the source that
    // just produced a track, never the other one.
    transportState.participants = new Map(transportState.participants).set(
      peerId,
      source === "camera"
        ? { ...existing, videoTrack: track, videoStalled: false }
        : track.kind === "audio"
          ? { ...existing, screenAudioTrack: track, screenStalled: false }
          : { ...existing, screenTrack: track, screenStalled: false }
    );
  });

  _video.on("trackStalled", (peerId, source) => {
    const p = transportState.participants.get(peerId);
    if (!p) return;
    transportState.participants = new Map(transportState.participants).set(
      peerId,
      source === "camera"
        ? { ...p, videoStalled: true }
        : { ...p, screenStalled: true }
    );
  });

_video.on("trackRemoved", (peerId, source, kind) => {
  // Handle local tracks (screen share stopped via browser button)
  if (peerId === "local") {
    if (source === "screen") {
      transportState.screenSharing = false;
      transportState.localScreenStream = null;
    } else if (source === "camera") {
      transportState.cameraOff = true;
      transportState.localCameraStream = null;
    }
    return;
  }
  // Handle remote tracks. `kind` distinguishes which underlying track
  // ended - closing the screen AUDIO producer must not also null the
  // screen VIDEO track (sfu-audit finding 4: it used to tear down the
  // viewer's whole watch and leave a dead "click to watch" tile behind).
  const p = transportState.participants.get(peerId);
  if (!p) return;
  transportState.participants = new Map(transportState.participants).set(
    peerId,
    source === "camera"
      ? { ...p, videoTrack: null }
      : kind === "audio"
        ? { ...p, screenAudioTrack: null }
        : { ...p, screenTrack: null }
  );
});

  _video.on("peerLeft", (peerId) => {
    const p = transportState.participants.get(peerId);
    if (p) {
      transportState.participants = new Map(transportState.participants).set(
        peerId,
        {
          ...p,
          videoTrack: null,
          screenTrack: null,
          screenAudioTrack: null,
        }
      );
    }

    const tx = new Map(transportState.pendingTransmissions);
    tx.delete(peerId);
    transportState.pendingTransmissions = tx;

    _forgetWatched(peerId);
  });

  _video.on("transmissionAvailable", (peerId, producerId, again) => {
    // A share appearing is news to everyone in the call - same idea as the
    // join chime. Only on a NEW share, not on producer-id churn.
    if (
      !again &&
      transportState.inCall &&
      peerId !== _transport.selfId() &&
      !transportState.pendingTransmissions.has(peerId)
    ) {
      playScreenShareStartSound();
    }
    transportState.pendingTransmissions = new Map(
      transportState.pendingTransmissions
    ).set(peerId, producerId);
  });

  _video.on("transmissionEnded", (peerId) => {
    const next = new Map(transportState.pendingTransmissions);
    next.delete(peerId);
    transportState.pendingTransmissions = next;
    if (transportState.transmissionViewers.has(peerId)) {
      const viewers = new Map(transportState.transmissionViewers);
      viewers.delete(peerId);
      transportState.transmissionViewers = viewers;
    }
    if (transportState.watchingTransmissions.has(peerId)) {
      _forgetWatched(peerId);
      playTransmissionEndedSound();
      // Retract our watch for everyone now - peers who missed the share's
      // end (their producer-closed lost, or they were reconnecting) would
      // otherwise keep us in the viewer list until the next heartbeat.
      _sendWatchPresence();
    }
  });

  // As an end, but not told as one: it may be back in a moment.
  _video.on("transmissionInterrupted", (peerId) => {
    const next = new Map(transportState.pendingTransmissions);
    next.delete(peerId);
    transportState.pendingTransmissions = next;
    if (transportState.watchingTransmissions.has(peerId)) {
      _forgetWatched(peerId);
      _sendWatchPresence();
    }
  });

  _video.on("transmissionWatched", () => {
    playTransmissionJoinSound();
  });

  _video.on("transmissionRestored", (peerId, producerId) => {
    _markWatched(peerId, producerId);
    const pending = new Map(transportState.pendingTransmissions);
    pending.delete(peerId);
    transportState.pendingTransmissions = pending;
    _sendWatchPresence();
  });

  _video.on("transmissionWatchEnded", () => {
    playTransmissionLeaveSound();
  });

  let _videoErrorMessage: string | null = null;
  _video.on("error", (err) => {
    _videoErrorMessage = err.message;
    setErrorWithAutoClear(transportState, err.message);
  });

  // Video quietly healing must take its OWN banner with it, whatever the
  // message was - string-matching two fixed constants missed every
  // sfuRefusalMessage() variant and both transport-failure strings that the
  // client and server can produce (sfu-audit finding 15).
  _video.on("healed", () => {
    if (_videoErrorMessage !== null && transportState.error === _videoErrorMessage) {
      cancelErrorClear();
      transportState.error = null;
    }
    _videoErrorMessage = null;
  });
}

function getVideo(): MediasoupVideo {
  if (!_video)
    throw new Error("Video not initialized. Call initTransmission() first.");
  return _video;
}

/**
 * The share volume to come back to on unmute: what it was when it was muted,
 * or when a drag that ended at zero began. Unmuting used to jump to 100%.
 */
let _volumeBeforeMute = 1;

/** Keep the volume as it is now, as the one to come back to (if audible). */
export function rememberTransmissionVolume(): void {
  if (transportState.transmissionOutputVolume > 0) {
    _volumeBeforeMute = transportState.transmissionOutputVolume;
  }
}

export function muteTransmission(): void {
  rememberTransmissionVolume();
  setTransmissionOutputVolume(0);
}

export function unmuteTransmission(): void {
  setTransmissionOutputVolume(_volumeBeforeMute);
}

export function setTransmissionOutputVolume(volume: number): void {
  const next = Math.max(0, Math.min(1, volume));
  transportState.transmissionOutputVolume = next;
  _volume = next;
  document
    .querySelectorAll<HTMLAudioElement>("audio[data-remote]")
    .forEach((el) => {
      el.volume = next;
    });
}

/** A share is being watched (again): moved to the end, the most recent. */
function _markWatched(peerId: string, producerId: string): void {
  const next = new Map(transportState.watchingTransmissions);
  next.delete(peerId);
  next.set(peerId, producerId);
  transportState.watchingTransmissions = next;
}

/** Tell the call every share we are watching (none: an empty list). */
export function _sendWatchPresence(peerId?: string): void {
  const all = [...transportState.watchingTransmissions.keys()];
  const payload = encode({
    type: MessageType.WatchPresence,
    // Older clients read only this one: give them the latest.
    watching: latestWatched(transportState.watchingTransmissions),
    watchingAll: all,
  });
  const secureCallRoom = transportState.callRoomCode ?? transportState.roomCode;
  if (secureCallRoom && _transport.isSecureRoom(secureCallRoom)) {
    if (peerId) void _transport.sendRoom(peerId, secureCallRoom, payload);
    else _transport.broadcast(payload, secureCallRoom);
    return;
  }
  if (peerId) {
    _transport.send(peerId, payload);
    return;
  }
  const rooms = new Set(
    [transportState.callRoomCode, transportState.roomCode].filter(
      (r): r is string => !!r
    )
  );
  for (const room of rooms) _transport.broadcast(payload, room);
  // ...and directly to every connected peer, the same way call presence goes
  // out. Gossipsub is best effort and needs a formed mesh: a peer that just
  // joined the topic is in nobody's yet, and its frame is dropped with no
  // error. That is why a viewer could be watching and never appear in the
  // sharer's chip - and why the 20s heartbeat did not rescue it, since it
  // repeated the same broadcast down the same missing path. The direct
  // streams are already open and the frame is a few bytes.
  for (const pid of _transport.peers()) _transport.send(pid, payload);
}

export async function watchTransmission(
  peerId: string,
  producerId: string
): Promise<void> {
  transportState.error = null;
  try {
    await getVideo().watchTransmission(peerId, producerId);
    _markWatched(peerId, producerId);
    _sendWatchPresence();
    const next = new Map(transportState.pendingTransmissions);
    next.delete(peerId);
    transportState.pendingTransmissions = next;
  } catch (err) {
    transportState.error = err instanceof Error ? err.message : String(err);
    throw err;
  }
}

/**
 * Stop watching one share: the one named, else the most recently started.
 * Taking no argument used to mean "the only one" - with two open, every
 * stop button (a tile's own included) closed whichever started last.
 */
export function stopWatchingTransmission(peerId?: string): void {
  const target = peerId ?? latestWatched(transportState.watchingTransmissions);
  if (!target) return;
  if (!transportState.watchingTransmissions.has(target)) return;
  // Back to a tile only while there is a share behind it: a reconnect may
  // have lost it, and offers it again itself if it is still there.
  const offered = getVideo().stopWatchingTransmission(target);
  if (offered !== null) {
    transportState.pendingTransmissions = new Map(
      transportState.pendingTransmissions
    ).set(target, offered);
  }
  _forgetWatched(target);
  _sendWatchPresence();
}
