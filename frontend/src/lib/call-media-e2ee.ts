import {
  MEDIA_E2EE_VERSION,
  type MediaE2eeMode,
  type MediaKind,
  type PeerMediaE2eeState,
} from "$lib/transport/media-e2ee-types";

/**
 * What a call tile says about encrypted video (docs/design/video-e2ee.md,
 * "Receiver rules"). Only "enforce" puts anything on a tile: with "off"
 * nothing is encrypted, and with "unsupported" this browser shows no video
 * at all, which its own controls already say.
 *
 *   needs-update    the peer announces no media-encryption version, or one
 *                   below ours: an old client, or a browser that cannot
 *                   encrypt. Its video cannot be shown. Whether it sees ours
 *                   depends on which it is, so the notice does not say.
 *   cannot-decrypt  frames of this kind from the peer keep failing to decrypt
 */
export type TileMediaNotice = "needs-update" | "cannot-decrypt";

/**
 * The notice for one tile. `peer` is undefined until the peer's presence has
 * been read, which says nothing yet, so it shows nothing. An old peer wins
 * over a failing stream: its frames are bound to fail, and "Can't decrypt"
 * on a friend who only needs to update would read like an attack.
 */
export function tileMediaNotice(
  mode: MediaE2eeMode,
  peer: PeerMediaE2eeState | undefined,
  kind: MediaKind
): TileMediaNotice | null {
  if (mode !== "enforce" || !peer) return null;
  if (peer.version === null || peer.version < MEDIA_E2EE_VERSION) return "needs-update";
  if (peer.failing.includes(kind)) return "cannot-decrypt";
  return null;
}

/** The kind a call tile shows: a camera, or a screen share's picture. */
export function tileMediaKind(tileKind: "camera" | "screen" | "transmission"): MediaKind {
  return tileKind === "camera" ? "camera" : "screen";
}

/** On the tile, plus a line for screen readers that says the whole of it. */
export const TILE_MEDIA_NOTICE_COPY: Record<
  TileMediaNotice,
  { title: string; hint: string | null; spoken: string }
> = {
  "needs-update": {
    title: "Needs to update",
    hint: "Ask them to reload the app or use an up-to-date browser",
    spoken:
      "Needs to update: their video can't be shown because their app doesn't send it encrypted. Ask them to reload the app or use an up-to-date browser.",
  },
  "cannot-decrypt": {
    title: "Can't decrypt this video",
    hint: null,
    spoken: "Can't decrypt this video, so it is not shown.",
  },
};

/**
 * "unsupported": this browser has no way to encrypt or decrypt frames, so
 * the camera and screen-share controls are shown as unusable, with this as
 * the reason. Turning something OFF stays possible.
 */
export function videoUnavailable(mode: MediaE2eeMode): boolean {
  return mode === "unsupported";
}

export const VIDEO_UNAVAILABLE_REASON =
  "This browser can't encrypt video, so it can't send or show it";

/** The call's own details line, in "enforce" mode only. */
export const VIDEO_ENCRYPTED_LABEL = "End-to-end encrypted";
export const VIDEO_ENCRYPTED_TIP =
  "Cameras and screen shares in this call are end-to-end encrypted: the video server only passes them along and cannot see them.";
