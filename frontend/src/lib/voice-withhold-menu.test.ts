import { describe, expect, it } from "vitest";
import {
  canWithholdVoiceFrom,
  voiceWithholdRow,
  voiceWithholdTip,
} from "./voice-withhold-menu";
import { buildTileMenu, tileMenuState } from "./call-tile-menu";

const SELF = "did:key:z6MkSelf";
const OTHER = "did:key:z6MkOther";

describe("canWithholdVoiceFrom", () => {
  it("offers the choice for someone else with a known identity", () => {
    expect(canWithholdVoiceFrom(OTHER, SELF)).toBe(true);
  });

  it("never for yourself", () => {
    expect(canWithholdVoiceFrom(SELF, SELF)).toBe(false);
  });

  it("never for a peer whose identity is not known yet", () => {
    expect(canWithholdVoiceFrom("12D3KooWExample", SELF)).toBe(false);
    expect(canWithholdVoiceFrom("", SELF)).toBe(false);
    expect(canWithholdVoiceFrom(null, SELF)).toBe(false);
    expect(canWithholdVoiceFrom(undefined, SELF)).toBe(false);
  });

  it("still offers it before your own identity is loaded", () => {
    expect(canWithholdVoiceFrom(OTHER, null)).toBe(true);
  });
});

describe("voiceWithholdRow", () => {
  it("offers to stop sending your voice", () => {
    expect(voiceWithholdRow(false, true)).toEqual({
      label: "Don't send my voice",
      icon: "mic-off",
      action: "withhold-voice",
    });
  });

  it("offers the way back once withheld", () => {
    expect(voiceWithholdRow(true, true)).toEqual({
      label: "Send my voice again",
      icon: "mic",
      action: "send-voice",
    });
  });

  it("keeps the way back even when the choice could not be offered now", () => {
    expect(voiceWithholdRow(true, false)?.action).toBe("send-voice");
  });

  it("offers nothing for someone it cannot apply to", () => {
    expect(voiceWithholdRow(false, false)).toBeNull();
  });

  it("reads the same as the call tile's menu", () => {
    for (const withheld of [false, true]) {
      const row = voiceWithholdRow(withheld, true)!;
      const tile = buildTileMenu(
        tileMenuState({
          kind: "camera",
          label: "Ana",
          voiceWithheld: withheld,
          canWithholdVoice: true,
        }),
      );
      const item = tile.find(
        (r) => r.type === "item" && r.action.kind === row.action,
      );
      expect(item).toMatchObject({ label: row.label, icon: row.icon });
    }
  });
});

describe("voiceWithholdTip", () => {
  it("says what each direction does", () => {
    expect(voiceWithholdTip(false)).toMatch(/next time you join/);
    expect(voiceWithholdTip(true)).toMatch(/hear you/);
  });
});
