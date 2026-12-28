/**
 * Asking the relay what a link leads to.
 */

import { apiUrl } from "$lib/runtime-config";

export interface OgPreview {
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  image?: string;
  imageWidth?: number;
  imageHeight?: number;
  video?: string;
  videoWidth?: number;
  videoHeight?: number;
  videoContentType?: string;
  mediaType: "video" | "image" | "none";
}

/** What there is to say of a link whose preview could not be had: its site. */
export function bareOgPreview(url: string): OgPreview {
  return { url, mediaType: "none" };
}

/**
 * The frame every preview picture is shown in: 1200x630, the size sites are
 * told to make them. One frame for all, whatever a site sent or left out, so
 * it can be held open before the preview is known.
 */
export const OG_FRAME_STYLE = "aspect-ratio: 1200 / 630;";
const FRAME_RATIO = 1200 / 630;

/**
 * How a picture sits in that frame. One of nearly its shape (a 16:9 video
 * still) fills it, losing a sliver; any other is shown whole.
 */
export function ogPictureFit(preview: OgPreview): "object-cover" | "object-contain" {
  const { imageWidth: w, imageHeight: h } = preview;
  if (!w || !h) return "object-contain";
  const off = w / h / FRAME_RATIO;
  return off > 0.9 && off < 1.1 ? "object-cover" : "object-contain";
}

/** Previews already had, so a message shown again has its card at once. */
const known = new Map<string, OgPreview>();
const KNOWN_LIMIT = 200;

/** The preview of a url this session has already been given. */
export function knownOgPreview(url: string): OgPreview | undefined {
  return known.get(url);
}

function remember(url: string, preview: OgPreview): void {
  known.delete(url);
  known.set(url, preview);
  if (known.size > KNOWN_LIMIT) known.delete(known.keys().next().value!);
}

/** The longest wait honoured. The relay's window is a minute. */
const MAX_RETRY_AFTER_S = 600;

/**
 * How many times one link is asked again. At thirty a minute that fills a
 * whole screen of history; past it, a flood of links somebody posted is not
 * worth spending the budget of the next ones on.
 */
const MAX_RETRIES = 5;

/**
 * How long a 429 asks us to wait, in ms, or null when it does not say. Bounded
 * at both ends: zero would ask again at once, forever, and so would a wait too
 * long for setTimeout, which fires straight away.
 */
export function retryAfterMs(header: string | null): number | null {
  if (!header || !/^\d+$/.test(header)) return null;
  const seconds = Number(header);
  return seconds >= 1 && seconds <= MAX_RETRY_AFTER_S ? seconds * 1000 : null;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * The preview of a url: a bare one when the relay could not get it, a rejection
 * when the relay could not be asked.
 *
 * A room can show more new links than the relay fetches for one client in a
 * minute. It answers the rest 429 and says when to ask again, so that is when
 * we do; `onWait` runs first, for the caller to show something meanwhile.
 */
export async function fetchOgPreview(
  url: string,
  signal: AbortSignal,
  onWait: () => void
): Promise<OgPreview> {
  for (let tries = 0; ; tries++) {
    const response = await fetch(
      // No hardcoded origin: an unset apiUrl means this instance never said
      // where its relay is, and defaulting to awful.frav.in would hand every
      // link its users open to a stranger's server. Empty resolves
      // same-origin and 404s, so previews are simply off.
      `${apiUrl()}/og/preview?url=${encodeURIComponent(url)}`,
      { signal }
    );
    if (response.ok) {
      const preview = (await response.json()) as OgPreview;
      remember(url, preview);
      return preview;
    }
    const ms =
      response.status === 429 && tries < MAX_RETRIES
        ? retryAfterMs(response.headers.get("Retry-After"))
        : null;
    // Every other answer is an {error} body, which is not a preview.
    if (ms === null) return bareOgPreview(url);
    onWait();
    await wait(ms, signal);
  }
}

/**
 * The address to give a video element, if this preview has one it can play.
 * Many sites (YouTube, Vimeo) name an embed page here instead, as text/html.
 */
export function playableVideo(
  preview: OgPreview,
  canPlay: (type: string) => boolean = browserPlays
): string | null {
  if (preview.mediaType !== "video" || !preview.video) return null;
  const type = preview.videoContentType;
  // With no type given, the element finds out; its error shows the link. Not
  // only video/*: Safari plays HLS, which calls itself application/*.
  return !type || /^video\//i.test(type) || canPlay(type) ? preview.video : null;
}

function browserPlays(type: string): boolean {
  return (
    typeof document !== "undefined" &&
    document.createElement("video").canPlayType(type) !== ""
  );
}
