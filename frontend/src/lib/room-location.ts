import { parseJoinInput } from "$lib/invite";
import { normalizeRoomCode } from "$lib/room-code";
import { parseRoomCode as parseAnyRoomCode } from "$lib/palette/query";
import { parseSecureInvitation } from "$lib/room-security/invitation-format";
import { DISCOVERY_ID_RE, b32 } from "$lib/room-security/keys";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

/**
 * The room this tab was opened for, once read out of the address bar and
 * until its join has run. Outside any component's state: a remembered
 * password unlocks by raising identityStore.initializing, which swaps the
 * app for the spinner and back - a fresh instance - and the address bar
 * was already cleared, so the invitation was simply gone: the tab showed
 * the room list, "Connecting...", and never joined or took the node.
 *
 * Here rather than in AppView because the setup and unlock screens come
 * first and AppView only loads once they are done (IdentityGate.svelte):
 * they take the code out of the address bar, AppView joins it.
 */
export const parkedRoom = {
  get code(): string | null {
    return parked ?? (parked = readParked());
  },
  set code(code: string | null) {
    parked = code;
    writeParked(code);
  },
};

let parked: string | null = null;

/*
 * An invitation also outlives a reload of the page it opened, in this tab's
 * sessionStorage, until its join has run. Memory alone lost it: a phone drops
 * a page left for another app - to put the recovery phrase somewhere, say -
 * and what came back was an app that had never heard of the room.
 *
 * Only a reload: the history entry it came in on is marked as the
 * invitation's (consumeRoomLocation), and any other entry is the user having
 * gone elsewhere, which calls the invitation off. A saved room's public id is
 * never kept here: the entry holds that one, as a place.
 *
 * Sealed under a key in localStorage, because a wipe reaches that and not a
 * tab the phone has dropped: without the key what such a tab holds is noise,
 * and it comes back with nothing. forgetParkedRooms is the same for the ways
 * of removing an account that leave localStorage alone.
 */
const PARKED_KEY = "awful:parked-invitation:v1";
const SEAL_KEY = "awful:parked-key:v1";
/** For the places below. The account's: it goes with it (identity.ts). */
export const PLACE_KEY = "awful:place-key:v1";

function readParked(): string | null {
  try {
    const held = sessionStorage.getItem(PARKED_KEY);
    if (!held) return null;
    const code = history.state?.invited === true ? unsealInvitation(held) : null;
    if (!code) sessionStorage.removeItem(PARKED_KEY);
    return code;
  } catch {
    return null;
  }
}

function writeParked(code: string | null): void {
  try {
    if (code && !DISCOVERY_ID_RE.test(code) && parseJoinInput(code).kind !== "invalid") {
      sessionStorage.setItem(PARKED_KEY, seal(code));
    } else sessionStorage.removeItem(PARKED_KEY);
  } catch {
    // No storage to be had: memory is what there is.
  }
}

/** No tab finds its parked invitation, or a room or DM it was on, again. */
export function forgetParkedRooms(): void {
  parkedRoom.code = null;
  dropKey(SEAL_KEY);
  forgetPlaces();
}

/** No tab finds a room or DM it was on again; a parked invitation stays. */
export function forgetPlaces(): void {
  dropKey(PLACE_KEY);
}

function dropKey(name: string): void {
  madeKeys.delete(name);
  formerKeys.delete(name);
  try {
    localStorage.removeItem(name);
  } catch {
    // Nothing is kept without storage.
  }
}

/*
 * The first seal makes the key. Two tabs can each find none and make one -
 * two windows a browser restores at once, say - and the one written last is
 * the key: the other tab reads it back, keeps its own in memory to open what
 * it already sealed (formerKeys), and seals its entry and its parked
 * invitation again under the stored key once it sees the change
 * (settleKeys), so both end up on the same key. Making the key cannot wait
 * on a lock: a place is sealed in the same task that takes it out of the
 * address.
 */
/** Keys this tab made, until it sees whether they stayed the key. */
const madeKeys = new Map<string, string>();
/** A key this tab made that another tab's replaced. Never another account's:
    a removed key takes this with it (dropKey, settleKeys). */
const formerKeys = new Map<string, string>();

/** The key in storage, made when there is none and asked for. */
function storedKey(name: string, make = false): string | null {
  let key = localStorage.getItem(name);
  if (!key && make) {
    const made = b32.encode(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(name, made);
    madeKeys.set(name, made);
    // Read back: another tab's may have landed over it.
    key = localStorage.getItem(name);
  }
  const made = madeKeys.get(name);
  if (key && made && key !== made) {
    formerKeys.set(name, made);
    madeKeys.delete(name);
  }
  return key;
}

/**
 * On a change to the keys from another tab (main.ts listens): a key removed
 * takes this tab's memory of it too, and a key that replaced one this tab
 * made has this tab's entry and parked invitation sealed again under it.
 */
export function settleKeys(): void {
  try {
    for (const name of [SEAL_KEY, PLACE_KEY]) {
      if (!localStorage.getItem(name)) {
        madeKeys.delete(name);
        formerKeys.delete(name);
      } else storedKey(name);
    }
    if (formerKeys.has(PLACE_KEY)) {
      const room = roomAndChannelOf(history.state);
      const dm = dmOfPlace();
      if (room) history.replaceState(roomPlace(room.room, room.channel), "");
      else if (dm) history.replaceState(dmPlace(dm), "");
    }
    if (formerKeys.has(SEAL_KEY)) writeParked(parkedRoom.code);
  } catch {
    // Nothing is kept without storage.
  }
}

/** The bytes a nonce stands for under a key. */
function keystream(key: string, nonce: Uint8Array, length: number): Uint8Array {
  return hkdf(sha256, b32.decode(key), nonce, undefined, length);
}

function seal(code: string, name = SEAL_KEY): string {
  const key = storedKey(name, true)!;
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const bytes = new TextEncoder().encode(code);
  const stream = keystream(key, nonce, bytes.length);
  return `${b32.encode(nonce)}.${b32.encode(bytes.map((b, i) => b ^ stream[i]))}`;
}

/** What was sealed, if it is an invitation; noise under another key is not. */
function unsealInvitation(held: string): string | null {
  return unseal(held, SEAL_KEY, (code) => (parseJoinInput(code).kind === "invalid" ? null : code));
}

/**
 * What was sealed under the key, or under the one this tab made before
 * another's replaced it, as `read` takes it; noise is null.
 */
function unseal<T>(held: string, name: string, read: (text: string) => T | null): T | null {
  const [nonce, sealed] = held.split(".").map((part) => b32.decode(part));
  for (const key of [storedKey(name), formerKeys.get(name)]) {
    if (!key) continue;
    const stream = keystream(key, nonce, sealed.length);
    try {
      const found = read(new TextDecoder().decode(sealed.map((b, i) => b ^ stream[i])));
      if (found !== null) return found;
    } catch {
      // Noise: not under this key.
    }
  }
  return null;
}

/*
 * Which place an entry of the tab's history stands for, for a reload and for
 * going back. No place has an address: the address stays /app, because one
 * naming the room or whom you write to would leave it in the browser's
 * history, where a wipe does not reach. The place is in the entry alone,
 * sealed like a parked invitation: a room with the channel open in it, or a
 * DM conversation.
 */

/** What an entry of the tab's history holds. */
type Place = { room?: string; dm?: string; invited?: boolean } | null;

/** The history entry for a room, on one of its channels ("" its main chat). */
export function roomPlace(roomCode: string, channel = ""): { room?: string } {
  try {
    return { room: seal(JSON.stringify({ room: roomCode, channel }), PLACE_KEY) };
  } catch {
    return {}; // No storage for the key: a reload shows the start screen.
  }
}

/** The room, and the channel open in it, this history entry stands for. */
function roomAndChannelOf(state: Place): { room: string; channel: string } | null {
  try {
    const held = state?.room;
    if (typeof held !== "string") return null;
    return unseal(held, PLACE_KEY, (opened) => {
      const { room, channel } = JSON.parse(opened);
      // A DM or an invitation is never a room's place; noise is nothing.
      if (typeof room !== "string" || !room || /^(dm-|r2_)/.test(room)) return null;
      return { room, channel: typeof channel === "string" ? channel : "" };
    });
  } catch {
    return null;
  }
}

/** The room this history entry stands for. */
export function roomOfPlace(state: Place = history.state): string | null {
  return roomAndChannelOf(state)?.room ?? null;
}

/** The history entry for a DM conversation. */
export function dmPlace(roomCode: string): { dm?: string } {
  try {
    return { dm: seal(roomCode, PLACE_KEY) };
  } catch {
    return {}; // No storage for the key: a reload shows the start screen.
  }
}

/** The DM conversation this history entry stands for. */
export function dmOfPlace(state: Place = history.state): string | null {
  try {
    const held = state?.dm;
    if (typeof held !== "string") return null;
    return unseal(held, PLACE_KEY, (code) => (code.startsWith("dm-") ? code : null));
  } catch {
    return null;
  }
}

/** The channel this history entry has open in a room ("" is its main chat);
    null when the entry is not one for that room. */
export function channelOfPlace(roomCode: string): string | null {
  const place = roomAndChannelOf(history.state);
  return place?.room === roomCode ? place.channel : null;
}

/** The channel open in a room, on the entry that stands for it. */
export function noteChannel(roomCode: string, channel: string): void {
  const place = roomAndChannelOf(history.state);
  if (place?.room !== roomCode || place.channel === channel) return;
  history.replaceState(roomPlace(roomCode, channel), "");
}

/**
 * Show a place: a new entry of the tab's history, at /app. The place the
 * entry stands for already takes no new one: a reload, or going back to it,
 * would add its own.
 */
export function showPlace(state: { room?: string; dm?: string }): void {
  const here = window.location.pathname + window.location.hash;
  const same = (s: Place) => dmOfPlace(s) ?? roomOfPlace(s);
  if (here === "/app" && same(state) === same(history.state)) history.replaceState(state, "", "/app");
  else history.pushState(state, "", "/app");
}

/** A percent-encoded URL piece, or the piece itself when it is malformed. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The room code out of the address bar, fragment form first.
 *
 * The code IS the membership secret, so it lives in `/r/#<code>` - a
 * fragment is never sent to the server, never lands in an access log and
 * never rides a Referer. `/r/<code>` still parses: links already handed out
 * do not change. For that form the palette's parser, the only one that knows
 * every shape a code has ever had and strips the `web+awfl://` scheme.
 */
function parseRoomCode(pathname: string, hash: string): string | null {
  if (hash.length <= 1) {
    const fromPath = parseAnyRoomCode(decode(pathname)) ?? pathname.slice(3).split("/")[0];
    if (!fromPath) return null;
    pathname = "/r/";
    hash = `#${fromPath}`;
  }
  const raw = hash.slice(1);
  try {
    try { return parseSecureInvitation(pathname + hash); } catch { /* Stored room navigation. */ }
    // A short link, `/r/#k5t-8r5`: handleJoin redeems it like a typed code.
    // Or an invitation with what followed it in a message: `#r2_….`
    const parsed = parseJoinInput(decodeURIComponent(raw));
    if (parsed.kind !== "invalid") return parsed.code;
    return normalizeRoomCode(decodeURIComponent(raw));
  } catch {
    return normalizeRoomCode(raw);
  }
}

/**
 * The room code in the address bar, taken out of it at once - even while the
 * identity is locked or there is none - and the address left at /app. Strip
 * malformed inputs too: they can contain a truncated or wrapped secret.
 *
 * A saved room's public id (an old bookmark, or an entry from before rooms
 * left the address) becomes the entry's place, so a reload reopens the room.
 * Anything else marks the entry as the one an invitation came in on, which a
 * parked invitation needs to outlive a reload.
 */
export function consumeRoomLocation(): string | null {
  // `/r#<code>` too: some apps drop the slash before the #.
  let { pathname } = window.location;
  if (pathname === "/r") pathname = "/r/";
  if (!pathname.startsWith("/r/")) return null;
  const code = parseRoomCode(pathname, window.location.hash);
  const state = history.state;
  history.replaceState(
    code && DISCOVERY_ID_RE.test(code)
      ? roomPlace(code, state?.roomCode === code && typeof state.channel === "string" ? state.channel : "")
      : { invited: true },
    "",
    "/app",
  );
  return code;
}

/**
 * At startup, before anything lazy loads (main.ts): an incoming link leaves
 * the address and an invitation is parked, as the setup and unlock screens
 * would do - but those come in a download of their own, which an offline
 * first visit never gets. They and AppView find it parked, and so does a
 * reload of the tab.
 */
export function takeRoomFromAddress(): void {
  const code = consumeRoomLocation();
  if (code) parkedRoom.code = code;
}

/**
 * What a lock leaves to be opened at the next unlock: the room on screen or
 * still opening, else what the address or a parked invitation holds, else
 * the place the history entry stands for - a reload's, whose room may not
 * be on screen yet when the lock comes. A DM only with no room.
 */
export function placeToReopen(opening: string | null): { room: string | null; dm: string | null } {
  const room = opening ?? consumeRoomLocation() ?? parkedRoom.code ?? roomOfPlace();
  return { room, dm: room ? null : dmOfPlace() };
}
