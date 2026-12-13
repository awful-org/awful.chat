/**
 * Shared types for end-to-end encrypted SFU media (docs/design/video-e2ee.md).
 *
 * This file is the contract between the modules of the feature; it holds
 * types and constants only, so anything may import it, the worker included.
 */

/** What a stream through the SFU carries. A screen share's sound is its own kind. */
export type MediaKind = "camera" | "screen" | "screen-audio";

export const MEDIA_KINDS: readonly MediaKind[] = ["camera", "screen", "screen-audio"];

/** The media-encryption version a client announces in CallPresence. */
export const MEDIA_E2EE_VERSION = 1;

/**
 * What this client does with SFU media.
 *
 *   off          the feature is not in play (no transform is attached)
 *   enforce      encrypt everything sent, drop whatever does not decrypt
 *   unsupported  a browser with neither transform API: nothing may be
 *                published and nothing can be received
 *
 * There is no mode that sends or shows plaintext, and no setting that
 * selects one.
 */
export type MediaE2eeMode = "off" | "enforce" | "unsupported";

/** Which browser API carries the transform. */
export type MediaE2eeApi = "script-transform" | "encoded-streams";

/** The MediaKind of a track published under a mediasoup source. */
export function mediaKindOf(source: "camera" | "screen", trackKind: string): MediaKind {
  if (source === "camera") return "camera";
  return trackKind === "audio" ? "screen-audio" : "screen";
}

/**
 * What a peer announces about its media in CallPresence (`media` field).
 * A kind that is absent is off: nothing of that kind may be consumed from
 * the peer in "enforce" mode. Epochs are base64url (no padding) of 16 bytes.
 */
export interface WireMediaPresence {
  v: number;
  camera?: string;
  screen?: string;
  "screen-audio"?: string;
  /**
   * For each kind being sent, a frame counter the sender had already reached
   * when it built this frame. Somebody who starts decrypting a stream that
   * has been running for a while (a late joiner, a rebuilt worker) refuses
   * frames numbered below it, so the SFU cannot play them the stream's
   * earlier footage as live. It may lag the true counter, never lead it.
   */
  c?: Partial<Record<MediaKind, number>>;
  /**
   * Orders one sender's announcements: it goes up every time the epochs
   * announced change, and never down. Presence travels by more than one
   * path (gossip and direct streams), so an older frame can arrive after a
   * newer one; a receiver keeps the announcement with the higher `n`. Absent
   * from an older build, whose frames are taken in arrival order.
   */
  n?: number;
}

/**
 * What the SFU client (mediasoup.ts) asks of the encryption session
 * (media-e2ee-session.ts). The SFU client knows nothing about keys, epochs
 * or presence: it asks before it produces or consumes, and hands over the
 * RTCRtpSender / RTCRtpReceiver the moment mediasoup-client creates it.
 */
export interface MediaE2eeHooks {
  mode(): MediaE2eeMode;

  /**
   * Extra RTCConfiguration for one SFU transport; {} when none is needed.
   * Chrome's older API needs `encodedInsertableStreams: true`, and with it
   * the browser HOLDS every frame until a transform is connected. So it is
   * returned only in "enforce", where every sender and receiver gets one.
   */
  transportSettings(direction: "send" | "recv"): Partial<RTCConfiguration>;

  /**
   * Before produce() of one track. In "enforce" mode: starts a new epoch for
   * the kind, derives its key, hands it to the worker and announces the epoch
   * to the room, resolving once the key is in place. Resolves false when the
   * stream must NOT be published (no key, no worker, unsupported): the caller
   * then refuses to publish. In "off" it resolves true and does nothing.
   */
  prepareSend(kind: MediaKind): Promise<boolean>;

  /** The producer of this kind is gone: announce it off and wipe its key. */
  endSend(kind: MediaKind): void;

  /**
   * From produce()'s `onRtpSender`, synchronously. In "enforce" mode attaches
   * the encrypting transform, and throws if it cannot (the caller lets the
   * throw fail the produce). A no-op in "off".
   */
  attachSender(sender: RTCRtpSender, kind: MediaKind): void;

  /**
   * Whether a producer of `kind` from `peerId` may be consumed now. Always
   * true in "off". In "enforce": true only when the peer
   * currently announces an epoch for the kind and its key is with the worker.
   * False in "unsupported". When this turns true later, the session calls
   * the `recheckProducers` function it was given.
   */
  receiveReady(peerId: string, kind: MediaKind): boolean;

  /**
   * From consume()'s `onRtpReceiver`, synchronously. Attaches the decrypting
   * transform in "enforce" (drop what does not decrypt), and throws if it
   * cannot. A no-op in "off".
   */
  attachReceiver(receiver: RTCRtpReceiver, peerId: string, kind: MediaKind): void;
}

/** How one peer's media stands, for the call UI. */
export interface PeerMediaE2eeState {
  /** The version the peer announces; null when it announces none (an older build). */
  version: number | null;
  /** Kinds whose frames are failing to decrypt right now. */
  failing: MediaKind[];
}
