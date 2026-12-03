import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BAR_HEIGHT,
  HEIGHT,
  WIDTH,
  callPipPanel,
  callPipPanelShown,
  clampPanelToViewport,
  defaultPanelPosition,
  panelHeight,
  panelWidth,
  settleCallPipPanel,
} from "./call-pip.svelte";

// This suite runs in node (vitest.config.ts sets environment: "node") and the
// project has no jsdom, so a minimal global stands in for the viewport. The
// module only reads innerWidth/innerHeight behind a typeof guard.
const setViewport = (w: number, h: number) => {
  (globalThis as { window?: unknown }).window = {
    innerWidth: w,
    innerHeight: h,
  };
};

beforeEach(() => {
  setViewport(1920, 1080);
});
afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe("default position", () => {
  // It used the DM panel's own bottom-right formula, so the call panel opened
  // nested inside the DM panel - the collision the other corner exists to avoid.
  it("opens on the left, not on top of the DM panel", () => {
    const pos = defaultPanelPosition();
    expect(pos.x).toBeLessThan(1920 / 2);
    expect(pos.x + WIDTH).toBeLessThan(1920 - WIDTH);
  });

  it("keeps the whole panel on screen", () => {
    const pos = defaultPanelPosition();
    expect(pos.y + HEIGHT + BAR_HEIGHT).toBeLessThanOrEqual(1080);
  });
});

describe("width", () => {
  it("is the full width on a desktop viewport", () => {
    expect(panelWidth()).toBe(WIDTH);
  });

  it("keeps room for touch controls on a phone, and the clamp agrees", () => {
    setViewport(400, 800);
    expect(panelWidth()).toBe(WIDTH);
    callPipPanel.x = 9999;
    clampPanelToViewport();
    expect(callPipPanel.x + panelWidth()).toBeLessThanOrEqual(400);
  });

  it("reserves gutters even on a viewport narrower than the panel", () => {
    setViewport(280, 600);
    expect(panelWidth()).toBe(264);
    callPipPanel.x = 9999;
    clampPanelToViewport();
    expect(callPipPanel.x + panelWidth()).toBeLessThanOrEqual(272);
  });
});

describe("clamping on resize", () => {
  it("keeps the body on screen, not just the bar", () => {
    callPipPanel.x = 100;
    callPipPanel.y = 900;
    setViewport(1920, 700);
    clampPanelToViewport();
    expect(callPipPanel.y + HEIGHT + BAR_HEIGHT).toBeLessThanOrEqual(700);
  });

  it("only reserves the bar in a voice-only call", () => {
    expect(panelHeight(false)).toBe(BAR_HEIGHT);
    callPipPanel.x = 100;
    callPipPanel.y = 900;
    setViewport(1920, 700);
    clampPanelToViewport(false);
    expect(callPipPanel.y + BAR_HEIGHT).toBeLessThanOrEqual(700);
    expect(callPipPanel.y).toBeGreaterThan(700 - BAR_HEIGHT - 40);
  });

  it("never pushes the panel off the left or top", () => {
    callPipPanel.x = -500;
    callPipPanel.y = -500;
    clampPanelToViewport();
    expect(callPipPanel.x).toBeGreaterThanOrEqual(0);
    expect(callPipPanel.y).toBeGreaterThanOrEqual(0);
  });
});

describe("when the panel floats", () => {
  const onCall = { inCall: true, onCallView: true };
  const away = { inCall: true, onCallView: false };
  const ended = { inCall: false, onCallView: false };

  beforeEach(() => {
    settleCallPipPanel(ended);
  });

  it("does nothing by itself with the automatic setting off", () => {
    settleCallPipPanel(onCall);
    settleCallPipPanel(away);
    expect(callPipPanelShown(false, away)).toBe(false);
  });

  it("follows you away from the call with the setting on", () => {
    settleCallPipPanel(away);
    expect(callPipPanelShown(true, away)).toBe(true);
    expect(callPipPanelShown(true, onCall)).toBe(false);
  });

  it("floats once asked for by hand, setting off, until you are back on the call", () => {
    settleCallPipPanel(onCall);
    callPipPanel.requested = true; // the stage's button, pressed on the call
    settleCallPipPanel(onCall);
    expect(callPipPanel.requested).toBe(true);
    settleCallPipPanel(away);
    expect(callPipPanelShown(false, away)).toBe(true);
    settleCallPipPanel(onCall);
    expect(callPipPanel.requested).toBe(false);
    settleCallPipPanel(away);
    expect(callPipPanelShown(false, away)).toBe(false);
  });

  it("a hand-opened panel shuts with its X and with the call", () => {
    settleCallPipPanel(away);
    callPipPanel.requested = true; // from the palette, already away
    expect(callPipPanelShown(false, away)).toBe(true);
    callPipPanel.dismissed = true;
    expect(callPipPanelShown(false, away)).toBe(false);
    settleCallPipPanel(ended);
    expect(callPipPanel.requested).toBe(false);
    expect(callPipPanel.dismissed).toBe(false);
  });
});
