import { expect, it } from "vitest";
import { notifyState } from "$lib/notify.svelte";
import { uiState } from "$lib/ui-state.svelte";
import { parseQuery } from "../query";
import { Mru } from "../mru";
import { flatten, rank } from "../rank";
import { settingsCommands } from "./settings";

function findSetting(query: string) {
  const commands = settingsCommands({
    activeRoomCode: null,
    channels: null,
    openRoom() {},
    joinRoomByCode() {},
    openDm() {},
    removeRoom() {},
    openCreateJoin() {},
  });
  return flatten(rank(commands, parseQuery(query), new Mru()))[0].cmd;
}

it("can silence DM calls independently of message sounds and browser notifications", () => {
  const initial = { ...notifyState };
  try {
    notifyState.supported = false;
    const { action } = findSetting("ringtone");
    if (action.kind !== "act") throw new Error("Expected a toggle");
    action.perform();
    expect(notifyState.dmCallAlerts).toBe(!initial.dmCallAlerts);
    expect(notifyState.soundsEnabled).toBe(initial.soundsEnabled);
    expect(findSetting("ringtone").badge).toBe(initial.dmCallAlerts ? "Off" : "On");
  } finally {
    Object.assign(notifyState, initial);
  }
});

it.each(["mute", "deafen"])("opens the %s key editor outside a call", (key) => {
  const initial = { ...uiState };
  try {
    const { action } = findSetting(`${key} keybind`);
    if (action.kind !== "act") throw new Error("Expected a settings link");
    action.perform();
    expect(uiState).toMatchObject({
      settingsOpenRequested: true,
      settingsTab: "app",
      settingsTarget: key,
    });
  } finally {
    Object.assign(uiState, initial);
  }
});
