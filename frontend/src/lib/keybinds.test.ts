import { beforeEach, describe, expect, it, vi } from "vitest";
import { shortcutKeys, shortcutLabel } from "./platform";
import {
  bindFromEvent,
  bindKeys,
  blockedWhileTyping,
  captureResult,
  keybindAction,
  keyName,
  matchesBind,
  parseKeybinds,
  refusal,
  withBind,
  type Bind,
  type KeyEventLike,
  type Keybinds,
} from "./keybinds.svelte";

// The suite runs without a DOM; the prefs only need getItem/setItem.
const backing = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => backing.get(k) ?? null,
  setItem: (k: string, v: string) => void backing.set(k, v),
  removeItem: (k: string) => void backing.delete(k),
  clear: () => backing.clear(),
};

const STORE_KEY = "awful:call-keybinds:v1";

function press(code: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods };
}

function bind(code: string, mods: Partial<Bind> = {}): Bind {
  return { code, ctrl: false, alt: false, shift: false, meta: false, ...mods };
}

beforeEach(() => backing.clear());

describe("bindFromEvent", () => {
  it("takes the physical key and the modifiers held with it", () => {
    expect(bindFromEvent(press("KeyM"))).toEqual(bind("KeyM"));
    expect(bindFromEvent(press("F8", { ctrlKey: true, shiftKey: true }))).toEqual(
      bind("F8", { ctrl: true, shift: true })
    );
  });

  it("uses the key's code, not what it printed", () => {
    expect(bindFromEvent({ ...press("KeyM"), key: "m" })?.code).toBe("KeyM");
    expect(bindFromEvent({ ...press("KeyM", { shiftKey: true }), key: "M" })?.code).toBe("KeyM");
    expect(bindFromEvent({ ...press("Digit1"), key: "&" })?.code).toBe("Digit1");
  });

  it("is nothing for a modifier pressed alone", () => {
    for (const code of ["ShiftLeft", "ControlRight", "AltLeft", "MetaLeft", "OSRight"]) {
      expect(bindFromEvent(press(code, { shiftKey: true }))).toBeNull();
    }
    expect(bindFromEvent({ ...press("Unidentified"), key: "Control" })).toBeNull();
    expect(bindFromEvent(press(""))).toBeNull();
  });
});

describe("matchesBind", () => {
  it("needs the same key", () => {
    expect(matchesBind(press("KeyM"), bind("KeyM"))).toBe(true);
    expect(matchesBind(press("KeyN"), bind("KeyM"))).toBe(false);
  });

  it("needs exactly the same modifiers, no more and no fewer", () => {
    const ctrlM = bind("KeyM", { ctrl: true });
    expect(matchesBind(press("KeyM", { ctrlKey: true }), ctrlM)).toBe(true);
    expect(matchesBind(press("KeyM"), ctrlM)).toBe(false);
    expect(matchesBind(press("KeyM", { ctrlKey: true, shiftKey: true }), ctrlM)).toBe(false);
    expect(matchesBind(press("KeyM", { ctrlKey: true, altKey: true }), ctrlM)).toBe(false);
    expect(matchesBind(press("KeyM", { ctrlKey: true, metaKey: true }), ctrlM)).toBe(false);
    expect(matchesBind(press("KeyM", { ctrlKey: true }), bind("KeyM"))).toBe(false);
  });

  it("tells the numpad from the top row", () => {
    expect(matchesBind(press("Numpad1"), bind("Digit1"))).toBe(false);
  });
});

describe("refusal", () => {
  it("refuses what the app already binds", () => {
    expect(refusal(bind("KeyK", { ctrl: true }), false)).not.toBeNull();
    expect(refusal(bind("KeyF", { ctrl: true }), false)).not.toBeNull();
    expect(refusal(bind("KeyF", { ctrl: true, shift: true }), false)).not.toBeNull();
    expect(refusal(bind("KeyB", { ctrl: true }), false)).not.toBeNull();
    expect(refusal(bind("KeyK", { meta: true }), true)).not.toBeNull();
  });

  it("names the refused combination the way this machine writes it", () => {
    expect(refusal(bind("KeyK", { ctrl: true }), false)).toContain("Ctrl+K");
    expect(refusal(bind("KeyK", { meta: true }), true)).toContain("⌘K");
  });

  it("refuses Mod+F by what it printed, for a layout that moves F", () => {
    expect(refusal(bind("KeyU", { ctrl: true }), false, "f")).not.toBeNull();
  });

  it("leaves the other platform's shortcut key alone", () => {
    // On a Mac the app's key is Cmd: Ctrl+K there is the system's own.
    expect(refusal(bind("KeyK", { ctrl: true }), true)).toBeNull();
    expect(refusal(bind("KeyK", { meta: true }), false)).toBeNull();
  });

  it("leaves Alt combinations and Mod+Shift+K free, as the handler does", () => {
    expect(refusal(bind("KeyK", { ctrl: true, alt: true }), false)).toBeNull();
    expect(refusal(bind("KeyK", { ctrl: true, shift: true }), false)).toBeNull();
    expect(refusal(bind("KeyB", { ctrl: true, shift: true }), false)).toBeNull();
  });

  it("refuses Escape, Enter and Tab with any modifiers", () => {
    for (const code of ["Escape", "Enter", "NumpadEnter", "Tab"]) {
      expect(refusal(bind(code), false)).not.toBeNull();
      expect(refusal(bind(code, { shift: true, alt: true }), false)).not.toBeNull();
    }
  });

  it("accepts ordinary binds", () => {
    expect(refusal(bind("KeyM"), false)).toBeNull();
    expect(refusal(bind("F8"), false)).toBeNull();
    expect(refusal(bind("KeyM", { ctrl: true, shift: true }), false)).toBeNull();
  });
});

describe("captureResult", () => {
  it("waits through a modifier, then takes the key", () => {
    expect(captureResult(press("ShiftLeft", { shiftKey: true }), false)).toEqual({ kind: "wait" });
    expect(captureResult(press("KeyM", { shiftKey: true }), false)).toEqual({
      kind: "bind",
      bind: bind("KeyM", { shift: true }),
    });
  });

  it("cancels on Escape, even with a modifier held", () => {
    expect(captureResult(press("Escape"), false)).toEqual({ kind: "cancel" });
    expect(captureResult(press("Escape", { ctrlKey: true }), false)).toEqual({ kind: "cancel" });
  });

  it("says why when it refuses", () => {
    const result = captureResult(press("KeyK", { ctrlKey: true }), false);
    expect(result.kind).toBe("refused");
    expect(result.kind === "refused" && result.reason).toMatch(/Ctrl\+K/);
    expect(captureResult(press("Tab"), false).kind).toBe("refused");
    expect(captureResult(press("Enter"), false).kind).toBe("refused");
  });
});

describe("withBind", () => {
  const mute = bind("KeyM");
  const deafen = bind("KeyD");

  it("sets one without touching the other", () => {
    const { binds, displaced } = withBind({ mute: null, deafen }, "mute", mute);
    expect(binds).toEqual({ mute, deafen });
    expect(displaced).toBeNull();
  });

  it("takes a key the other action had, and unsets that one", () => {
    const { binds, displaced } = withBind({ mute, deafen }, "deafen", mute);
    expect(binds).toEqual({ mute: null, deafen: mute });
    expect(displaced).toBe("mute");
  });

  it("clears with null", () => {
    expect(withBind({ mute, deafen }, "mute", null).binds).toEqual({ mute: null, deafen });
  });

  it("does not change what it was given", () => {
    const before: Keybinds = { mute, deafen };
    withBind(before, "deafen", mute);
    expect(before).toEqual({ mute, deafen });
  });
});

describe("blockedWhileTyping", () => {
  it("blocks a key that makes text, with Shift or without", () => {
    for (const code of ["KeyM", "Digit1", "Numpad1", "Space", "Comma", "Slash", "ArrowLeft", "Backspace"]) {
      expect(blockedWhileTyping(bind(code))).toBe(true);
    }
    expect(blockedWhileTyping(bind("KeyM", { shift: true }))).toBe(true);
  });

  it("lets function keys through", () => {
    for (const code of ["F1", "F8", "F12", "F24"]) expect(blockedWhileTyping(bind(code))).toBe(false);
  });

  it("lets anything with Ctrl, Alt or Cmd through", () => {
    expect(blockedWhileTyping(bind("KeyM", { ctrl: true }))).toBe(false);
    expect(blockedWhileTyping(bind("KeyM", { alt: true }))).toBe(false);
    expect(blockedWhileTyping(bind("KeyM", { meta: true }))).toBe(false);
    expect(blockedWhileTyping(bind("Space", { ctrl: true, shift: true }))).toBe(false);
  });
});

describe("keybindAction", () => {
  const binds: Keybinds = { mute: bind("KeyM"), deafen: bind("F9") };
  const input = { tagName: "INPUT" } as unknown as EventTarget;
  const editable = { tagName: "DIV", isContentEditable: true } as unknown as EventTarget;
  const plain = { tagName: "DIV", isContentEditable: false } as unknown as EventTarget;
  const call = { inCall: true, capturing: false, target: plain };

  it("fires the action whose bind was pressed", () => {
    expect(keybindAction(press("KeyM"), binds, call)).toBe("mute");
    expect(keybindAction(press("F9"), binds, call)).toBe("deafen");
    expect(keybindAction(press("KeyN"), binds, call)).toBeNull();
  });

  it("does nothing outside a call", () => {
    expect(keybindAction(press("KeyM"), binds, { ...call, inCall: false })).toBeNull();
  });

  it("does nothing while a bind is being set", () => {
    expect(keybindAction(press("KeyM"), binds, { ...call, capturing: true })).toBeNull();
  });

  it("ignores a held key", () => {
    expect(keybindAction(press("KeyM", { repeat: true }), binds, call)).toBeNull();
  });

  it("does nothing for an unset bind", () => {
    expect(keybindAction(press("KeyM"), { mute: null, deafen: null }, call)).toBeNull();
  });

  it("leaves typing alone in a text field", () => {
    expect(keybindAction(press("KeyM"), binds, { ...call, target: input })).toBeNull();
    expect(keybindAction(press("KeyM"), binds, { ...call, target: editable })).toBeNull();
    for (const tagName of ["TEXTAREA", "SELECT"]) {
      const target = { tagName } as unknown as EventTarget;
      expect(keybindAction(press("KeyM"), binds, { ...call, target })).toBeNull();
    }
  });

  it("fires function keys and modified combinations in a text field", () => {
    expect(keybindAction(press("F9"), binds, { ...call, target: input })).toBe("deafen");
    const ctrlM: Keybinds = { mute: bind("KeyM", { ctrl: true }), deafen: null };
    expect(keybindAction(press("KeyM", { ctrlKey: true }), ctrlM, { ...call, target: input })).toBe("mute");
  });

  it("fires a plain key outside a text field, with focus on a button", () => {
    const button = { tagName: "BUTTON" } as unknown as EventTarget;
    expect(keybindAction(press("KeyM"), binds, { ...call, target: button })).toBe("mute");
    expect(keybindAction(press("KeyM"), binds, { ...call, target: null })).toBe("mute");
  });
});

describe("display keys", () => {
  it("names keys readably", () => {
    expect(keyName("KeyM")).toBe("M");
    expect(keyName("Digit1")).toBe("1");
    expect(keyName("F8")).toBe("F8");
    expect(keyName("Space")).toBe("Space");
    expect(keyName("ArrowUp")).toBe("↑");
    expect(keyName("ArrowLeft")).toBe("←");
    expect(keyName("Backquote")).toBe("`");
    expect(keyName("Numpad1")).toBe("Num 1");
    expect(keyName("NumpadAdd")).toBe("Num +");
    expect(keyName("Home")).toBe("Home");
    expect(keyName("MediaPlayPause")).toBe("Media Play Pause");
  });

  it("tells the numpad from the top row", () => {
    expect(keyName("Numpad1")).not.toBe(keyName("Digit1"));
  });

  it("writes Ctrl as Mod off a Mac, and Cmd as Mod on one", () => {
    expect(bindKeys(bind("KeyM", { ctrl: true, shift: true }), false)).toEqual(["Mod", "Shift", "M"]);
    expect(bindKeys(bind("KeyM", { meta: true }), true)).toEqual(["Mod", "M"]);
  });

  it("keeps the other key as itself", () => {
    expect(bindKeys(bind("KeyM", { ctrl: true }), true)).toEqual(["Ctrl", "M"]);
    expect(bindKeys(bind("KeyM", { meta: true }), false)).toEqual(["Meta", "M"]);
    expect(bindKeys(bind("KeyM", { alt: true }), false)).toEqual(["Alt", "M"]);
  });

  it("renders through the platform convention", () => {
    const keys = bindKeys(bind("KeyM", { ctrl: true, alt: true, shift: true }), false);
    expect(shortcutKeys(keys, false)).toEqual(["Ctrl", "Alt", "Shift", "M"]);
    expect(shortcutLabel(keys, false)).toBe("Ctrl+Alt+Shift+M");

    const mac = bindKeys(bind("KeyM", { ctrl: true, alt: true, shift: true, meta: true }), true);
    expect(shortcutKeys(mac, true)).toEqual(["⌃", "⌥", "⇧", "⌘", "M"]);
    expect(shortcutLabel(bindKeys(bind("F8"), true), true)).toBe("F8");
    expect(shortcutLabel(bindKeys(bind("F8"), false), false)).toBe("F8");
  });
});

describe("parseKeybinds", () => {
  const good = JSON.stringify({ mute: bind("KeyM"), deafen: bind("F9", { shift: true }) });

  it("reads what it stored", () => {
    expect(parseKeybinds(good, false)).toEqual({ mute: bind("KeyM"), deafen: bind("F9", { shift: true }) });
  });

  it("is unset with nothing stored", () => {
    expect(parseKeybinds(null, false)).toEqual({ mute: null, deafen: null });
    expect(parseKeybinds("", false)).toEqual({ mute: null, deafen: null });
  });

  it("is unset for anything that is not an object of binds", () => {
    for (const raw of ["not json", "{", "null", "7", '"KeyM"', "[]", "true"]) {
      expect(parseKeybinds(raw, false)).toEqual({ mute: null, deafen: null });
    }
  });

  it("drops a bad bind and keeps the good one", () => {
    const raw = JSON.stringify({ mute: "KeyM", deafen: bind("F9") });
    expect(parseKeybinds(raw, false)).toEqual({ mute: null, deafen: bind("F9") });
    const noCode = JSON.stringify({ mute: { ctrl: true }, deafen: { code: 7 } });
    expect(parseKeybinds(noCode, false)).toEqual({ mute: null, deafen: null });
    const odd = JSON.stringify({ mute: { code: "Key M<script>" }, deafen: { code: "x".repeat(500) } });
    expect(parseKeybinds(odd, false)).toEqual({ mute: null, deafen: null });
  });

  it("treats a modifier stored as the key as unset", () => {
    expect(parseKeybinds(JSON.stringify({ mute: { code: "ShiftLeft" } }), false).mute).toBeNull();
  });

  it("reads missing or non-boolean modifiers as off", () => {
    const raw = JSON.stringify({ mute: { code: "KeyM", ctrl: "yes", alt: 1, shift: null } });
    expect(parseKeybinds(raw, false).mute).toEqual(bind("KeyM"));
  });

  it("drops a stored bind the app owns", () => {
    const raw = JSON.stringify({ mute: bind("KeyK", { ctrl: true }), deafen: bind("F9") });
    expect(parseKeybinds(raw, false)).toEqual({ mute: null, deafen: bind("F9") });
    expect(parseKeybinds(raw, true).mute).toEqual(bind("KeyK", { ctrl: true }));
  });

  it("drops the second of two identical binds", () => {
    const raw = JSON.stringify({ mute: bind("F9"), deafen: bind("F9") });
    expect(parseKeybinds(raw, false)).toEqual({ mute: bind("F9"), deafen: null });
  });
});

describe("the stored binds", () => {
  // Read once, when the module loads, so each case loads a fresh one.
  async function load() {
    vi.resetModules();
    return import("./keybinds.svelte");
  }

  it("start unset", async () => {
    const { keybinds } = await load();
    expect(keybinds).toEqual({ mute: null, deafen: null });
  });

  it("come back after a reload", async () => {
    backing.set(STORE_KEY, JSON.stringify({ mute: bind("KeyM"), deafen: null }));
    const { keybinds } = await load();
    expect(keybinds.mute).toEqual(bind("KeyM"));
    expect(keybinds.deafen).toBeNull();
  });

  it("start unset when storage holds rubbish", async () => {
    backing.set(STORE_KEY, "{{{");
    const { keybinds } = await load();
    expect(keybinds).toEqual({ mute: null, deafen: null });
  });

  it("save as soon as one is set, and say what it displaced", async () => {
    const { keybinds, setKeybind } = await load();
    expect(setKeybind("mute", bind("F9"))).toBeNull();
    expect(JSON.parse(backing.get(STORE_KEY)!)).toEqual({ mute: bind("F9"), deafen: null });
    expect(setKeybind("deafen", bind("F9"))).toBe("mute");
    expect(keybinds).toEqual({ mute: null, deafen: bind("F9") });
    expect(JSON.parse(backing.get(STORE_KEY)!)).toEqual({ mute: null, deafen: bind("F9") });
  });

  it("clear back to unset", async () => {
    const { keybinds, setKeybind } = await load();
    setKeybind("mute", bind("F9"));
    setKeybind("mute", null);
    expect(keybinds.mute).toBeNull();
    expect(JSON.parse(backing.get(STORE_KEY)!)).toEqual({ mute: null, deafen: null });
  });

  it("keep working when storage refuses a write", async () => {
    const { keybinds, setKeybind } = await load();
    const store = (globalThis as unknown as { localStorage: Storage }).localStorage;
    const original = store.setItem;
    store.setItem = () => {
      throw new Error("blocked");
    };
    try {
      expect(() => setKeybind("mute", bind("F9"))).not.toThrow();
      expect(keybinds.mute).toEqual(bind("F9"));
    } finally {
      store.setItem = original;
    }
  });
});
