import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The layout compositor draws on a canvas; none of that is under test here.
vi.mock("./call-pip-layout", () => ({
  pipLayoutVideo: () => ({ update() {}, destroy() {} }),
}));

// Node, no DOM: just enough of window, document and a <video> for the
// browser picture-in-picture paths.
const backing = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => backing.get(k) ?? null,
  setItem: (k: string, v: string) => void backing.set(k, v),
  removeItem: (k: string) => void backing.delete(k),
  clear: () => backing.clear(),
};

const { callPipPanel, callPipPanelShown, closeCallPipPanel, settleCallPipPanel } =
  await import("./call-pip.svelte");
const { displayPrefs } = await import("./display-prefs.svelte");
const {
  PANEL_ARMED_NOTICE,
  autoBrowserPipHandler,
  browserPipEndsOnTabReturn,
  callPipOpen,
  enterBrowserPip,
  exitBrowserPip,
  settleCallPip,
  spotlightStore,
  toggleCallPip,
} = await import("./call-spotlight.svelte");

const doc = { pictureInPictureElement: null as unknown, exitPictureInPicture: vi.fn(async () => {}) };

function videoWithPip() {
  const video = {
    requestPictureInPicture: vi.fn(async () => {
      doc.pictureInPictureElement = video;
    }),
  };
  return video;
}

type Listeners = Map<string, Array<() => void>>;
const on = (map: Listeners) => (type: string, fn: () => void) =>
  void map.set(type, [...(map.get(type) ?? []), fn]);
const fire = (map: Listeners, type: string) => {
  for (const fn of map.get(type) ?? []) fn();
};

/** A Document PiP window: its events fire only when the test says so. */
function fakeDocWindow() {
  const listeners: Listeners = new Map();
  const videoListeners: Listeners = new Map();
  const video = { style: {}, title: "", addEventListener: on(videoListeners) };
  return {
    innerWidth: 320,
    innerHeight: 180,
    document: {
      body: { style: { cssText: "" }, append: () => {} },
      createElement: () => video,
    },
    addEventListener: on(listeners),
    removeEventListener: () => {},
    close: vi.fn(),
    pagehide: () => fire(listeners, "pagehide"),
    clickPicture: () => fire(videoListeners, "click"),
  };
}

const onCall = { inCall: true, onCallView: true };
const away = { inCall: true, onCallView: false };
const ended = { inCall: false, onCallView: false };

function toggle(onCallView: boolean, notify = vi.fn(), onReturn = vi.fn()) {
  return toggleCallPip({ onReturn, onCallView, notify });
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).window = { focus: () => {} };
  (globalThis as Record<string, unknown>).document = doc;
  doc.pictureInPictureElement = null;
  backing.clear();
  displayPrefs.callPip = false;
  callPipPanel.browserPip = false;
  settleCallPipPanel(ended);
  settleCallPipPanel(onCall);
});

afterEach(async () => {
  await exitBrowserPip();
  spotlightStore.pipVideoElement = null;
  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).document;
});

describe("the picture-in-picture button, with a browser window", () => {
  it("opens it with the automatic setting off, and leaves the setting alone", async () => {
    const video = videoWithPip();
    spotlightStore.pipVideoElement = video as unknown as HTMLVideoElement;
    await toggle(true);
    expect(video.requestPictureInPicture).toHaveBeenCalledOnce();
    expect(callPipPanel.browserPip).toBe(true);
    expect(callPipOpen()).toBe(true);
    expect(displayPrefs.callPip).toBe(false);
    expect(backing.size).toBe(0);
  });

  it("closes it when pressed again", async () => {
    spotlightStore.pipVideoElement = videoWithPip() as unknown as HTMLVideoElement;
    await toggle(true);
    await toggle(true);
    expect(doc.exitPictureInPicture).toHaveBeenCalled();
    expect(callPipPanel.browserPip).toBe(false);
    expect(callPipOpen()).toBe(false);
  });

  it("stays open when the tab comes back somewhere other than the call", async () => {
    spotlightStore.pipVideoElement = videoWithPip() as unknown as HTMLVideoElement;
    await toggle(true);
    expect(browserPipEndsOnTabReturn(false)).toBe(false);
    // Back on the call's own view: the call is on screen again.
    expect(browserPipEndsOnTabReturn(true)).toBe(true);
  });

  it("closes when the call's view comes back in the app, not while you stay on it", async () => {
    spotlightStore.pipVideoElement = videoWithPip() as unknown as HTMLVideoElement;
    await toggle(true);
    settleCallPip(onCall);
    expect(callPipPanel.browserPip).toBe(true);
    settleCallPip(away);
    expect(callPipPanel.browserPip).toBe(true);
    settleCallPip(onCall);
    await Promise.resolve();
    expect(callPipPanel.browserPip).toBe(false);
  });
});

describe("Document picture-in-picture (Chromium)", () => {
  function installApi(windows: ReturnType<typeof fakeDocWindow>[]) {
    const pending: Array<() => void> = [];
    const api = {
      window: null,
      requestWindow: vi.fn(
        () =>
          new Promise((resolve) => {
            const w = windows.shift()!;
            pending.push(() => resolve(w));
          }),
      ),
    };
    (window as unknown as Record<string, unknown>).documentPictureInPicture = api;
    // Let the browser hand over every window asked for so far.
    const grant = async () => {
      while (pending.length) pending.shift()!();
      await new Promise((r) => setImmediate(r));
    };
    return { api, grant };
  }

  it("a double click asks for one window, not two", async () => {
    const { api, grant } = installApi([fakeDocWindow(), fakeDocWindow()]);
    const first = toggle(true);
    const second = toggle(true);
    await grant();
    await Promise.all([first, second]);
    expect(api.requestWindow).toHaveBeenCalledOnce();
    expect(callPipPanel.browserPip).toBe(true);
  });

  it("a stale window closing late does not clear the one that replaced it", async () => {
    const a = fakeDocWindow();
    const b = fakeDocWindow();
    const { grant } = installApi([a, b]);
    const opened = toggle(true);
    await grant();
    await opened;
    await exitBrowserPip(); // a.close(); its pagehide arrives later
    expect(a.close).toHaveBeenCalled();
    const reopened = toggle(true);
    await grant();
    await reopened;
    expect(callPipPanel.browserPip).toBe(true);
    a.pagehide();
    expect(callPipPanel.browserPip).toBe(true);
    // The current window closing still clears it.
    b.pagehide();
    expect(callPipPanel.browserPip).toBe(false);
  });

  it("clicking the picture goes back to the call and closes the window", async () => {
    const w = fakeDocWindow();
    const { grant } = installApi([w]);
    const onReturn = vi.fn();
    const opened = toggleCallPip({ onReturn, onCallView: false, notify: vi.fn() });
    await grant();
    await opened;
    w.clickPicture();
    await Promise.resolve();
    expect(onReturn).toHaveBeenCalledOnce();
    expect(w.close).toHaveBeenCalled();
    expect(callPipPanel.browserPip).toBe(false);
  });
});

describe("the picture-in-picture button, without a browser window (Firefox)", () => {
  beforeEach(() => {
    spotlightStore.pipVideoElement = {} as HTMLVideoElement;
  });

  it("arms the panel on the call's view, and says so", async () => {
    const notify = vi.fn();
    await toggle(true, notify);
    expect(callPipPanel.browserPip).toBe(false);
    expect(callPipOpen()).toBe(true);
    expect(notify).toHaveBeenCalledWith(PANEL_ARMED_NOTICE);
    expect(displayPrefs.callPip).toBe(false);
    settleCallPipPanel(away);
    expect(callPipPanelShown(false, away)).toBe(true);
  });

  it("shows the panel at once when already away, with nothing to announce", async () => {
    settleCallPipPanel(away);
    const notify = vi.fn();
    await toggle(false, notify);
    expect(callPipPanelShown(false, away)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it("after the panel's X, the button reads closed and opens it again", async () => {
    await toggle(true);
    settleCallPipPanel(away);
    closeCallPipPanel(); // the panel's X
    expect(callPipPanelShown(false, away)).toBe(false);
    expect(callPipPanel.requested).toBe(false);
    expect(callPipOpen()).toBe(false);
    await toggle(false);
    expect(callPipPanelShown(false, away)).toBe(true);
    expect(callPipOpen()).toBe(true);
  });

  it("pressed again, closes what it armed", async () => {
    await toggle(true);
    await toggle(true);
    expect(callPipOpen()).toBe(false);
    settleCallPipPanel(away);
    expect(callPipPanelShown(false, away)).toBe(false);
  });

  it("with the automatic setting on, closes and restores the panel for real", async () => {
    displayPrefs.callPip = true;
    // The panel will come up on leaving, so the button reads open.
    expect(callPipOpen()).toBe(true);
    await toggle(true);
    expect(callPipOpen()).toBe(false);
    settleCallPipPanel(away);
    expect(callPipPanelShown(true, away)).toBe(false);
    await toggle(false);
    expect(callPipPanelShown(true, away)).toBe(true);
    expect(callPipOpen()).toBe(true);
    // A deliberate press never changes the setting.
    expect(displayPrefs.callPip).toBe(true);
    expect(backing.size).toBe(0);
  });
});

describe("picture-in-picture on a tab switch", () => {
  const opts = (auto: boolean) => ({
    auto,
    inCall: true,
    hasPipElement: true,
    hasVideo: () => true,
    poppedOut: () => false,
    onReturn: () => {},
  });

  it("is not registered with the automatic setting off", () => {
    expect(autoBrowserPipHandler(opts(false))).toBeNull();
  });

  it("is not registered outside a call", () => {
    expect(autoBrowserPipHandler({ ...opts(true), inCall: false })).toBeNull();
  });

  it("opens with the setting on, and closes on any return to the tab", async () => {
    const video = videoWithPip();
    spotlightStore.pipVideoElement = video as unknown as HTMLVideoElement;
    await autoBrowserPipHandler(opts(true))!();
    expect(video.requestPictureInPicture).toHaveBeenCalledOnce();
    expect(browserPipEndsOnTabReturn(false)).toBe(true);
  });

  it("leaves a voice-only call alone", async () => {
    const video = videoWithPip();
    spotlightStore.pipVideoElement = video as unknown as HTMLVideoElement;
    await autoBrowserPipHandler({ ...opts(true), hasVideo: () => false })!();
    expect(video.requestPictureInPicture).not.toHaveBeenCalled();
  });

  it("does not take over a window opened by hand", async () => {
    spotlightStore.pipVideoElement = videoWithPip() as unknown as HTMLVideoElement;
    await toggle(true);
    await enterBrowserPip(() => {}, "automatic");
    expect(browserPipEndsOnTabReturn(false)).toBe(false);
  });
});
