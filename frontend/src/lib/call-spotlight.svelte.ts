/**
 * Shared PiP tile state and browser window utilities.
 *
 * AppView manages the speaker hold and tile roster. PiP surfaces use the same
 * layout preferences as the call stage, not just the held speaker's video.
 */

import { buildCallTiles, type CallState } from "./call-tiles";
import type { SpotlightTile } from "./spotlight";
import {
  callPipPanel,
  callPipPanelFloats,
  closeCallPipPanel,
  requestCallPipPanel,
  settleCallPipPanel,
  type CallPipView,
} from "./call-pip.svelte";
import { displayPrefs } from "./display-prefs.svelte";
import { requestElementPip } from "./plugins/media-session";
import { pipLayoutVideo } from "./call-pip-layout";

export interface SpotlightState {
  /** Current spotlight tile ID */
  spotlightTileId: string | null;
  /** The full tile object for the current spotlight */
  spotlightTile: SpotlightTile | null;
  /** All tiles in the call */
  tiles: SpotlightTile[];
  /** Browser PiP video element, bound/passed by AppView */
  pipVideoElement: HTMLVideoElement | null;
  /** Remote cameras actually visible in any active PiP layout. */
  pipCameraPeers: string[];
}

// Module-level track start time tracking across rebuilds
export const trackStartTimes = new Map<string, number>();

/**
 * Build tiles with track start time tracking.
 *
 * Automatically records the first time each track appears so startedAt
 * is stable across spotlight changes.
 */
export function buildTilesWithTracking(callState: CallState): SpotlightTile[] {
  // No clock parameter on purpose: taking the ticking clock made the tile
  // list a dependency of it, so every tile object was rebuilt four times a
  // second and everything downstream (the srcObject swap included) re-ran.
  // First sight is the only time that matters, and startedAt is already read
  // off the map by the builder.
  const tiles = buildCallTiles({ ...callState, trackStartTimes });
  for (const tile of tiles) {
    if (tile.startedAt !== undefined && !trackStartTimes.has(tile.id)) {
      trackStartTimes.set(tile.id, tile.startedAt);
    }
  }
  for (const id of [...trackStartTimes.keys()]) {
    if (!tiles.some((t) => t.id === id)) trackStartTimes.delete(id);
  }
  return tiles;
}

/**
 * Public store for the full spotlight state.
 *
 * AppView owns the speaker/tiles and hidden browser video; active PiP surfaces
 * report their visible cameras so SFU subscriptions outlive the main stage.
 */
export const spotlightStore = $state<SpotlightState>({
  spotlightTileId: null,
  spotlightTile: null,
  tiles: [],
  pipVideoElement: null,
  pipCameraPeers: [],
});

// ── Browser picture-in-picture ────────────────────────────────────────────
//
// Document PiP first (Chromium): it is what Meet uses, so a window manager
// rule that already floats Meet floats this too - on a tiling WM the element
// PiP window was getting tiled like any other window. Element PiP on the hidden
// app-level <video> is the fallback for Firefox and Safari.

interface DocPipWindow extends Window {}
declare global {
  interface Window {
    documentPictureInPicture?: {
      requestWindow(opts?: { width?: number; height?: number }): Promise<DocPipWindow>;
      window: DocPipWindow | null;
    };
  }
}

let docPipWindow: DocPipWindow | null = null;

export function browserPipSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    !!window.documentPictureInPicture ||
    !!spotlightStore.pipVideoElement?.requestPictureInPicture ||
    (!!spotlightStore.pipVideoElement &&
      "webkitSetPresentationMode" in spotlightStore.pipVideoElement)
  );
}

async function openDocumentPip(onReturn: () => void, automatic: boolean): Promise<void> {
  const api = window.documentPictureInPicture!;
  if (api.window) return;
  const w = await api.requestWindow({ width: 320, height: 180 });
  docPipWindow = w;
  const d = w.document;
  d.body.style.cssText =
    "margin:0;background:#000;overflow:hidden;font:12px system-ui,sans-serif;color:#fff";
  const video = d.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;cursor:pointer";
  const surface = pipLayoutVideo(video, { width: w.innerWidth, height: w.innerHeight, active: true });
  const resize = () => surface.update({ width: w.innerWidth, height: w.innerHeight, active: true });
  w.addEventListener("resize", resize);
  video.title = "Back to the call";
  // Back to the call, which is then on screen: the window has done its job.
  // Closed here, not left to the tab coming back - that can fire before the
  // navigation has moved the room, and an in-app click fires none at all.
  video.addEventListener("click", () => {
    window.focus();
    onReturn();
    void exitBrowserPip();
  });
  d.body.append(video);
  callPipPanel.browserPip = true;
  openedAutomatically = automatic;
  w.addEventListener("pagehide", () => {
    w.removeEventListener("resize", resize);
    surface.destroy();
    // Only if this is still THE window: a stale one closing must not clear
    // the state of the window that replaced it.
    if (docPipWindow !== w) return;
    docPipWindow = null;
    callPipPanel.browserPip = false;
  });
}

// Opened by the tab switch (autoBrowserPipHandler), not by a button. Only
// meaningful while callPipPanel.browserPip is set.
let openedAutomatically = false;

/**
 * Open the browser's PiP surface for the call layout. `onReturn` runs when the
 * person clicks the picture (Document PiP only; an element PiP window has no
 * click we can see). `how` says who asked: a window the tab switch opened
 * closes when the tab is back, one opened by hand stays until the call is on
 * screen again (browserPipEndsOnTabReturn).
 */
export function enterBrowserPip(
  onReturn: () => void,
  how: "manual" | "automatic" = "manual",
): Promise<void> {
  // Already floating: keep the window, and how it was opened.
  if (callPipPanel.browserPip) return Promise.resolve();
  // Already opening: a second click while the browser is still making the
  // first window would ask for another and orphan one of them.
  if (opening) return opening;
  opening = openBrowserPip(onReturn, how === "automatic").finally(() => {
    opening = null;
  });
  return opening;
}

let opening: Promise<void> | null = null;

async function openBrowserPip(onReturn: () => void, automatic: boolean): Promise<void> {
  try {
    if (window.documentPictureInPicture) {
      await openDocumentPip(onReturn, automatic);
      return;
    }
    const el = spotlightStore.pipVideoElement;
    if (!el) return;
    // The same element-PiP dance the plugin API offers, kept in one place.
    if (await requestElementPip(el)) {
      callPipPanel.browserPip = true;
      openedAutomatically = automatic;
    }
  } catch (err) {
    console.warn("[pip] could not open:", err);
  }
}

/** Said when the PiP button arms the panel while the call is on screen. */
export const PANEL_ARMED_NOTICE = "The call will float when you leave this view.";

/**
 * The PiP button, wherever it sits. A deliberate click, so it works whatever
 * the automatic setting (displayPrefs.callPip) says, and never changes it.
 * The browser's own window where there is one. Elsewhere (Firefox has no API
 * for it) the in-app panel: closed for this visit if it floats (by the
 * setting or by hand), asked for if not. The panel only shows away from the
 * call, so asking for it on the call's view says so through `notify`.
 */
export async function toggleCallPip(opts: {
  onReturn: () => void;
  /** The call's own view is on screen. */
  onCallView: boolean;
  /** The app's notice: seen, and read out by a screen reader. */
  notify: (message: string) => void;
}): Promise<void> {
  if (callPipPanel.browserPip) return exitBrowserPip();
  if (browserPipSupported()) return enterBrowserPip(opts.onReturn);
  if (callPipPanelFloats(displayPrefs.callPip)) {
    closeCallPipPanel();
    return;
  }
  requestCallPipPanel();
  if (opts.onCallView) opts.notify(PANEL_ARMED_NOTICE);
}

/**
 * The PiP button shows as pressed: a browser window is open, or (without
 * one) the panel is up or comes up when you leave the call's view.
 */
export function callPipOpen(): boolean {
  if (callPipPanel.browserPip) return true;
  return !browserPipSupported() && callPipPanelFloats(displayPrefs.callPip);
}

/**
 * Settle the floating state against what is on screen (settleCallPipPanel).
 * The call's own view coming back closes a browser window too, however it
 * was opened: the call is on screen again.
 */
export function settleCallPip(view: CallPipView): void {
  if (settleCallPipPanel(view) && callPipPanel.browserPip) void exitBrowserPip();
}

/**
 * Chromium's picture-in-picture on a tab switch, or null when it must not be
 * registered: the automatic setting off, no call, or no element to float.
 */
export function autoBrowserPipHandler(opts: {
  auto: boolean;
  inCall: boolean;
  hasPipElement: boolean;
  /** Read when the tab switches, not when this is built. */
  hasVideo: () => boolean;
  poppedOut: () => boolean;
  onReturn: () => void;
}): (() => Promise<void>) | null {
  if (!opts.auto || !opts.inCall || !opts.hasPipElement) return null;
  return async () => {
    // Nothing to see in a voice-only call: an avatar floating over another
    // tab is noise, not a call. The user can still open it by hand.
    if (!opts.hasVideo()) return;
    // A stream already in a window of its own stays in view whatever tab
    // is on top - that is what the window is for - so a floating copy of
    // the call on a tab switch is a second picture of the same thing. The
    // PiP button still opens one on purpose.
    if (opts.poppedOut()) return;
    await enterBrowserPip(opts.onReturn, "automatic");
  };
}

/**
 * The tab is visible again: does the browser window go? One the tab switch
 * opened always does - it stood in for the tab. One opened by hand stays
 * until the call's own view is what came back.
 */
export function browserPipEndsOnTabReturn(onCallView: boolean): boolean {
  return callPipPanel.browserPip && (openedAutomatically || onCallView);
}

export async function exitBrowserPip(): Promise<void> {
  try {
    if (docPipWindow) {
      docPipWindow.close();
      docPipWindow = null;
    }
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      const el = spotlightStore.pipVideoElement;
      if (el && "webkitSetPresentationMode" in el) {
        (el as unknown as { webkitSetPresentationMode(m: string): void })
          .webkitSetPresentationMode("inline");
      }
    }
  } catch {
    // Already closed.
  }
  callPipPanel.browserPip = false;
}
