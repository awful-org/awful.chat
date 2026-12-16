/**
 * Keyboard binds for calls: one to toggle the microphone mute, one to toggle
 * deafen. Device-local, like the audio prefs: a preference about this
 * keyboard. Both are unset until the user picks a key in Settings.
 *
 * A bind is a physical key plus its modifiers. It matches on
 * `KeyboardEvent.code`, not `key`, so it means the same key whatever Shift is
 * doing or whichever layout is active. Everything that needs no Svelte is a
 * plain function here so it can be tested without a browser.
 */
import { isMacLike, isShortcutModifier, shortcutLabel } from "$lib/platform";

const KEY = "awful:call-keybinds:v1";

export type KeybindAction = "mute" | "deafen";

export interface Bind {
  /** `KeyboardEvent.code`: "KeyM", "Digit1", "F8", "Numpad1", "Space". */
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface Keybinds {
  mute: Bind | null;
  deafen: Bind | null;
}

/** The parts of a `KeyboardEvent` read here, so a test can hand in its own. */
export interface KeyEventLike {
  code: string;
  key?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
}

const MODIFIER_CODES = new Set([
  "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight",
  "AltLeft", "AltRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight",
]);
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "AltGraph", "Meta", "OS", "Super", "Hyper", "Fn"]);

/** A modifier on its own: the capture waits for a real key after it. */
function isModifierEvent(e: Pick<KeyEventLike, "code" | "key">): boolean {
  return MODIFIER_CODES.has(e.code) || (e.key !== undefined && MODIFIER_KEYS.has(e.key));
}

const CODE_SHAPE = /^[A-Za-z0-9]{1,24}$/;

function parseBind(raw: unknown): Bind | null {
  if (typeof raw !== "object" || raw === null) return null;
  const b = raw as Record<string, unknown>;
  if (typeof b.code !== "string" || !CODE_SHAPE.test(b.code)) return null;
  if (MODIFIER_CODES.has(b.code)) return null;
  return {
    code: b.code,
    ctrl: b.ctrl === true,
    alt: b.alt === true,
    shift: b.shift === true,
    meta: b.meta === true,
  };
}

export function sameBind(a: Bind, b: Bind): boolean {
  return (
    a.code === b.code &&
    a.ctrl === b.ctrl &&
    a.alt === b.alt &&
    a.shift === b.shift &&
    a.meta === b.meta
  );
}

/**
 * Reads what is in storage. It is user-editable and shared between tabs and
 * versions, so anything unexpected is dropped bind by bind, never thrown: a
 * bad value means that bind is unset. A bind the app already owns, or the
 * same bind stored twice, is dropped too (the first, mute, wins).
 */
export function parseKeybinds(raw: string | null, mac: boolean = isMacLike()): Keybinds {
  const none: Keybinds = { mute: null, deafen: null };
  if (!raw) return none;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return none;
  }
  if (typeof data !== "object" || data === null) return none;
  const obj = data as Record<string, unknown>;
  const usable = (v: unknown): Bind | null => {
    const bind = parseBind(v);
    return bind && refusal(bind, mac) === null ? bind : null;
  };
  const mute = usable(obj.mute);
  let deafen = usable(obj.deafen);
  if (mute && deafen && sameBind(mute, deafen)) deafen = null;
  return { mute, deafen };
}

/** A bind from a key press; null when it is only a modifier (or no key at all). */
export function bindFromEvent(e: KeyEventLike): Bind | null {
  if (!e.code || e.code === "Unidentified" || isModifierEvent(e)) return null;
  return { code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
}

/** The same key, with exactly the same modifiers: Ctrl+M is not M. */
export function matchesBind(e: KeyEventLike, bind: Bind): boolean {
  return (
    e.code === bind.code &&
    e.ctrlKey === bind.ctrl &&
    e.altKey === bind.alt &&
    e.shiftKey === bind.shift &&
    e.metaKey === bind.meta
  );
}

/**
 * Why a combination cannot be a bind, or null when it can. Escape, Enter and
 * Tab are never offered. The rest mirrors the window handler in AppView
 * (Mod+F with or without Shift, Mod+K, Mod+B; Alt turns them off), so the two
 * must change together. `key` is what the press printed: the handler reads
 * that, not the physical key, so a layout that moves F must still be refused.
 */
export function refusal(bind: Bind, mac: boolean = isMacLike(), key?: string): string | null {
  if (bind.code === "Escape") return "Esc closes menus and dialogs, so it cannot be a bind.";
  if (bind.code === "Enter" || bind.code === "NumpadEnter") {
    return "Enter sends messages, so it cannot be a bind.";
  }
  if (bind.code === "Tab") return "Tab moves between controls, so it cannot be a bind.";
  const mod = isShortcutModifier({ metaKey: bind.meta, ctrlKey: bind.ctrl }, mac);
  const is = (letter: string) =>
    bind.code === `Key${letter.toUpperCase()}` || key?.toLowerCase() === letter;
  if (mod && !bind.alt && (is("f") || (!bind.shift && (is("k") || is("b"))))) {
    return `${shortcutLabel(bindKeys(bind, mac), mac)} already does something in Awful.chat.`;
  }
  return null;
}

export type CaptureResult =
  | { kind: "wait" }
  | { kind: "cancel" }
  | { kind: "refused"; reason: string }
  | { kind: "bind"; bind: Bind };

/** What one key press means to a bind that is waiting for its key. */
export function captureResult(e: KeyEventLike, mac: boolean = isMacLike()): CaptureResult {
  if (e.code === "Escape") return { kind: "cancel" };
  const bind = bindFromEvent(e);
  if (!bind) return { kind: "wait" };
  const reason = refusal(bind, mac, e.key);
  return reason ? { kind: "refused", reason } : { kind: "bind", bind };
}

/**
 * Giving an action a key another action already has takes it: the other one
 * becomes unset, and is named so the UI can say so.
 */
export function withBind(
  binds: Keybinds,
  action: KeybindAction,
  bind: Bind | null
): { binds: Keybinds; displaced: KeybindAction | null } {
  const other: KeybindAction = action === "mute" ? "deafen" : "mute";
  const otherBind = binds[other];
  const taken = bind !== null && otherBind !== null && sameBind(otherBind, bind);
  const next: Keybinds = { mute: binds.mute, deafen: binds.deafen };
  next[action] = bind;
  if (taken) next[other] = null;
  return { binds: next, displaced: taken ? other : null };
}

const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;
// Keys that do nothing in a text box.
const QUIET_CODES = new Set(["Pause", "ScrollLock", "PrintScreen"]);

/**
 * Whether this bind must stay out of a text box. A key with no Ctrl, Alt or
 * Cmd on it is typing there (a letter, a digit, Space, and also the caret
 * and delete keys), so it is left alone; function keys and any combination
 * with one of those three fire everywhere. Shift does not count: Shift+M is
 * still an M.
 */
export function blockedWhileTyping(bind: Bind): boolean {
  if (bind.ctrl || bind.alt || bind.meta) return false;
  return !FUNCTION_KEY.test(bind.code) && !QUIET_CODES.has(bind.code);
}

/** Focus is somewhere that takes typing. */
export function inTextField(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  return (
    el.isContentEditable === true ||
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT"
  );
}

/**
 * Which action, if any, this key press fires. Only in a call, never on a held
 * key (it would flicker the mute), never while a bind is being set, and not
 * where it would steal typing. Everything else, including `preventDefault`,
 * is the caller's, so outside a call the key behaves as it always did.
 */
export function keybindAction(
  e: KeyEventLike,
  binds: Keybinds,
  ctx: { inCall: boolean; capturing: boolean; target: EventTarget | null }
): KeybindAction | null {
  if (!ctx.inCall || ctx.capturing || e.repeat) return null;
  for (const action of ["mute", "deafen"] as const) {
    const bind = binds[action];
    if (!bind || !matchesBind(e, bind)) continue;
    return inTextField(ctx.target) && blockedWhileTyping(bind) ? null : action;
  }
  return null;
}

const KEY_NAMES: Record<string, string> = {
  Space: "Space",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Escape: "Esc",
  Delete: "Del",
  Insert: "Ins",
  PageUp: "PgUp",
  PageDown: "PgDn",
  PrintScreen: "PrtSc",
  ContextMenu: "Menu",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num -",
  NumpadMultiply: "Num *",
  NumpadDivide: "Num /",
  NumpadDecimal: "Num .",
  NumpadComma: "Num ,",
  NumpadEqual: "Num =",
  NumpadEnter: "Num Enter",
};

/** A readable name for one physical key: "KeyM" is M, "Numpad1" is Num 1. */
export function keyName(code: string): string {
  const named = KEY_NAMES[code];
  if (named) return named;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const pad = /^Numpad(\d)$/.exec(code);
  if (pad) return `Num ${pad[1]}`;
  // F8, Home, Backspace and the rest read fine as they are; "MediaPlayPause"
  // gets its spaces.
  return code.replace(/([a-z])([A-Z])/g, "$1 $2");
}

/**
 * A bind as a shortcut in platform.ts's convention, for shortcutKeys() and
 * shortcutLabel(). Cmd is "Mod" on a Mac and Control stays "Ctrl"; elsewhere
 * Ctrl is "Mod" and the Windows or Super key is "Meta".
 */
export function bindKeys(bind: Bind, mac: boolean = isMacLike()): string[] {
  const keys: string[] = [];
  if (bind.ctrl) keys.push(mac ? "Ctrl" : "Mod");
  if (bind.alt) keys.push("Alt");
  if (bind.shift) keys.push("Shift");
  if (bind.meta) keys.push(mac ? "Mod" : "Meta");
  keys.push(keyName(bind.code));
  return keys;
}

function readStored(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export const keybinds = $state<Keybinds>(parseKeybinds(readStored()));

/**
 * The action whose key Settings is waiting for, or null. The call handler
 * reads this so a press meant as a new bind never also fires the old one.
 */
export const keybindCapture = $state<{ action: KeybindAction | null }>({ action: null });

function persist(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ mute: keybinds.mute, deafen: keybinds.deafen }));
  } catch {
    // Storage blocked: the bind just does not survive a reload.
  }
}

/** Sets or, with null, clears a bind. Returns the action that lost its key to it, if any. */
export function setKeybind(action: KeybindAction, bind: Bind | null): KeybindAction | null {
  const { binds, displaced } = withBind({ mute: keybinds.mute, deafen: keybinds.deafen }, action, bind);
  keybinds.mute = binds.mute;
  keybinds.deafen = binds.deafen;
  persist();
  return displaced;
}

// A second tab changing a bind should be reflected here, not fought.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    // A null key is the whole storage being cleared.
    if (e.key !== KEY && e.key !== null) return;
    const next = parseKeybinds(e.newValue);
    keybinds.mute = next.mute;
    keybinds.deafen = next.deafen;
  });
}
