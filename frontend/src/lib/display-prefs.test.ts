import { beforeEach, describe, expect, it, vi } from "vitest";

// The suite runs without a DOM; the prefs only need getItem/setItem.
const backing = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => backing.get(k) ?? null,
  setItem: (k: string, v: string) => void backing.set(k, v),
  removeItem: (k: string) => void backing.delete(k),
  clear: () => backing.clear(),
};

const CALL_PIP_KEY = "awful:call-pip:v1";

// The prefs are read once, when the module loads, so each case loads a fresh one.
async function load() {
  vi.resetModules();
  return import("./display-prefs.svelte");
}

beforeEach(() => backing.clear());

describe("automatic call picture-in-picture", () => {
  it("is off with nothing stored", async () => {
    const { displayPrefs } = await load();
    expect(displayPrefs.callPip).toBe(false);
  });

  it("stays on for someone who turned it on before", async () => {
    backing.set(CALL_PIP_KEY, "1");
    const { displayPrefs } = await load();
    expect(displayPrefs.callPip).toBe(true);
  });

  it("stays off for someone who turned it off", async () => {
    backing.set(CALL_PIP_KEY, "0");
    const { displayPrefs } = await load();
    expect(displayPrefs.callPip).toBe(false);
  });

  it("remembers the switch", async () => {
    const { displayPrefs, setCallPip } = await load();
    setCallPip(true);
    expect(displayPrefs.callPip).toBe(true);
    expect(backing.get(CALL_PIP_KEY)).toBe("1");
  });
});
