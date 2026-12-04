import { afterEach, describe, expect, it, vi } from "vitest";
import { b32, discoveryIdOf, newRoomSecret } from "$lib/room-security/keys";
import {
  channelOfPlace,
  consumeRoomLocation,
  dmOfPlace,
  dmPlace,
  forgetPlaces,
  noteChannel,
  parkedRoom,
  placeToReopen,
  roomOfPlace,
  roomPlace,
  settleKeys,
  showPlace,
} from "./room-location";

function storage() {
  const held = new Map<string, string>();
  return Object.assign(held, {
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => void held.set(k, v),
    removeItem: (k: string) => void held.delete(k),
  });
}

/**
 * A tab: its history, its address and its storage. Back and forward move
 * along the entries; a push drops the ones ahead, as a browser's does.
 */
function tab(href = "/app", state: unknown = null) {
  const device = storage();
  const session = storage();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", session);
  const entries: { state: any; url: string }[] = [{ state, url: href }];
  let at = 0;
  const address = () => new URL(entries[at].url, "https://awful.example");
  vi.stubGlobal("window", { get location() { return address(); } });
  const history = {
    get state() { return entries[at].state; },
    pushState(next: unknown, _: string, url: string) {
      entries.splice(at + 1);
      entries.push({ state: structuredClone(next), url });
      at++;
    },
    replaceState(next: unknown, _: string, url?: string) {
      entries[at] = { state: structuredClone(next), url: url ?? entries[at].url };
    },
  };
  vi.stubGlobal("history", history);
  return {
    entries,
    device,
    session,
    shown: () => address().pathname + address().search + address().hash,
    /** Back (-1) or forward (1). */
    go: (delta: number) => void (at += delta),
    /** A link followed, or an address typed: a new entry, with no state. */
    navigate: (url: string) => history.pushState(null, "", url),
  };
}

/** The module as a load of the tab, a reload say, would load it. */
async function reload() {
  vi.resetModules();
  return import("./room-location");
}

afterEach(() => vi.unstubAllGlobals());

const ID = discoveryIdOf(newRoomSecret());

// Moved out of AppView so the setup and unlock screens can run it before
// AppView has loaded; it runs there while locked, and with no account.
describe("consumeRoomLocation", () => {
  // The code in an invite link IS the room's secret.
  it("takes a secret out of the address bar as it reads it, leaving /app", () => {
    const secret = newRoomSecret();
    const t = tab(`/r/#${secret}`);
    expect(consumeRoomLocation()).toBe(secret);
    expect(t.shown()).toBe("/app");
    expect(JSON.stringify(t.entries)).not.toContain(secret.slice(3));
  });

  it("does the same with a short code, a link from before fragments and a web+awfl link", () => {
    let t = tab("/r/#K5T-8R5");
    expect(consumeRoomLocation()).toBe("k5t-8r5");
    expect(t.shown()).toBe("/app");
    const secret = newRoomSecret();
    t = tab(`/r/${secret}`);
    expect(consumeRoomLocation()).toBe(secret);
    expect(t.shown()).toBe("/app");
    // The manifest's protocol handler: `/r/#%s`, the whole link escaped.
    t = tab(`/r/#${encodeURIComponent(`web+awfl://${secret}`)}`);
    expect(consumeRoomLocation()).toBe(secret);
    expect(t.shown()).toBe("/app");
  });

  it("opens a room this device is in from an old address of it, and leaves /app", () => {
    const t = tab(`/r/#${ID}`);
    expect(consumeRoomLocation()).toBe(ID);
    expect(t.shown()).toBe("/app");
    expect(t.entries).toHaveLength(1);
    // The entry holds it now, sealed, for a reload.
    expect(roomOfPlace()).toBe(ID);
    expect(channelOfPlace(ID)).toBe("");
    expect(JSON.stringify(t.entries)).not.toContain(ID.slice(4));
  });

  it("keeps the channel an entry from before rooms left the address had open", () => {
    const t = tab(`/r/#${ID}`, { roomCode: ID, channel: "c-kept" });
    expect(consumeRoomLocation()).toBe(ID);
    expect(t.shown()).toBe("/app");
    expect(channelOfPlace(ID)).toBe("c-kept");
    expect(JSON.stringify(t.entries)).not.toContain("c-kept");
    // Another room's channel is not this one's.
    tab(`/r/#${ID}`, { roomCode: "rd2_other", channel: "c-other" });
    consumeRoomLocation();
    expect(channelOfPlace(ID)).toBe("");
  });

  it("reads nothing outside /r/, and leaves an empty /r/ at /app", () => {
    for (const href of [`/app#${newRoomSecret()}`, "/", "/qs", "/rr"]) {
      const t = tab(href);
      expect(consumeRoomLocation(), href).toBeNull();
      expect(t.shown(), href).toBe(href);
    }
    const t = tab("/r/");
    expect(consumeRoomLocation()).toBeNull();
    expect(t.shown()).toBe("/app");
  });
});

describe("an invitation passed on by an app that touched it", () => {
  it.each([
    ["no slash before the #", (s: string) => `/r#${s}`],
    ["a full stop after it", (s: string) => `/r/#${s}.`],
    ["a bracket after it", (s: string) => `/r/#${s})`],
    ["a tracking parameter", (s: string) => `/r/?fbclid=x#${s}`],
  ])("opens with %s", (_what, href) => {
    const secret = newRoomSecret();
    const t = tab(href(secret));
    expect(consumeRoomLocation()).toBe(secret);
    expect(t.shown()).toBe("/app");
  });
});

describe("parkedRoom", () => {
  const KEY = "awful:parked-invitation:v1";

  /** What IdentityGate and AppView do as they load. */
  async function opened() {
    const module = await reload();
    module.parkedRoom.code = module.consumeRoomLocation() ?? module.parkedRoom.code;
    return module.parkedRoom;
  }

  it("keeps an invitation through a reload until its join has run", async () => {
    const secret = newRoomSecret();
    const t = tab(`/r/#${secret}`);
    expect((await opened()).code).toBe(secret);
    expect(t.shown()).toBe("/app");
    const after = await opened();
    expect(after.code).toBe(secret);
    after.code = null;
    expect(t.session.size).toBe(0);
    expect((await opened()).code).toBeNull();
  });

  it("calls it off when the tab goes to another address", async () => {
    const t = tab(`/r/#${newRoomSecret()}`);
    await opened();
    t.navigate("/app");
    expect((await opened()).code).toBeNull();
    expect(t.session.size).toBe(0);
    t.go(-1);
    expect((await opened()).code).toBeNull();
  });

  it("finds it from an entry the tab left at /r/ before this version", async () => {
    const secret = newRoomSecret();
    const t = tab(`/r/#${secret}`);
    await opened();
    t.entries[0] = { state: null, url: "/r/" };
    expect((await opened()).code).toBe(secret);
    expect(t.shown()).toBe("/app");
  });

  it("holds nothing readable, and nothing at all once the device is wiped", async () => {
    const secret = newRoomSecret();
    const t = tab(`/r/#${secret}`);
    await opened();
    const held = t.session.get(KEY)!;
    expect(held).not.toContain(secret.slice(3));
    // The wipe reaches the device's storage, not a tab that is not running.
    t.device.clear();
    expect((await opened()).code).toBeNull();
    expect(t.session.size).toBe(0);
    // Nor does a key made since open it.
    (await opened()).code = "k5t-8r5";
    t.session.set(KEY, held);
    expect((await opened()).code).toBeNull();
  });

  it("is forgotten in every tab with the account", async () => {
    const t = tab(`/r/#${newRoomSecret()}`);
    await opened();
    const held = t.session.get(KEY)!;
    (await reload()).forgetParkedRooms();
    expect(t.session.size).toBe(0);
    t.session.set(KEY, held); // Another tab's copy.
    expect((await opened()).code).toBeNull();
  });

  it("keeps a short code as well, and no public room id", async () => {
    const t = tab("/r/#k5t-8r5");
    expect((await opened()).code).toBe("k5t-8r5");
    expect((await opened()).code).toBe("k5t-8r5");
    (await opened()).code = ID;
    expect(t.session.size).toBe(0);
  });

  it("works from memory where there is no storage", () => {
    vi.stubGlobal("sessionStorage", undefined);
    vi.stubGlobal("localStorage", undefined);
    parkedRoom.code = "k5t-8r5";
    expect(parkedRoom.code).toBe("k5t-8r5");
    parkedRoom.code = null;
  });
});

describe("the place a history entry stands for", () => {
  const DM = "dm-4f1c0a";
  const OTHER = discoveryIdOf(newRoomSecret());

  it("keeps a DM in the entry, sealed, and out of the address", () => {
    const t = tab();
    expect(dmOfPlace()).toBeNull();
    showPlace(dmPlace(DM));
    expect(dmOfPlace()).toBe(DM);
    expect(roomOfPlace()).toBeNull();
    expect(t.entries.at(-1)!.url).toBe("/app");
    expect(JSON.stringify(t.entries)).not.toContain("4f1c0a");
  });

  it("keeps a room and its channel in the entry, sealed, and the address at /app", () => {
    const t = tab();
    showPlace(roomPlace(ID, "c-open"));
    expect(t.shown()).toBe("/app");
    expect(roomOfPlace()).toBe(ID);
    expect(dmOfPlace()).toBeNull();
    expect(channelOfPlace(ID)).toBe("c-open");
    const kept = JSON.stringify(t.entries);
    expect(kept).not.toContain(ID.slice(4));
    expect(kept).not.toContain("c-open");
  });

  it("opens the same room and channel after a reload", async () => {
    tab();
    showPlace(roomPlace(ID));
    noteChannel(ID, "c-open");
    const after = await reload();
    expect(after.roomOfPlace()).toBe(ID);
    expect(after.channelOfPlace(ID)).toBe("c-open");
    expect(after.dmOfPlace()).toBeNull();
    // And reads nothing else from the address on the way.
    expect(after.consumeRoomLocation()).toBeNull();
  });

  it("goes back and forward between rooms, channels and DMs", () => {
    const t = tab();
    showPlace(roomPlace(ID));
    noteChannel(ID, "c-one");
    showPlace(roomPlace(OTHER));
    showPlace(dmPlace(DM));
    showPlace({});
    expect(t.entries.map((e) => e.url)).toEqual(["/app", "/app", "/app", "/app", "/app"]);
    t.go(-1);
    expect(dmOfPlace()).toBe(DM);
    t.go(-1);
    expect(roomOfPlace()).toBe(OTHER);
    expect(channelOfPlace(OTHER)).toBe("");
    t.go(-1);
    expect(roomOfPlace()).toBe(ID);
    expect(channelOfPlace(ID)).toBe("c-one");
    t.go(-1);
    expect(roomOfPlace()).toBeNull();
    expect(dmOfPlace()).toBeNull();
    t.go(2);
    expect(roomOfPlace()).toBe(OTHER);
  });

  it("opens nothing once a wipe took the key", () => {
    const t = tab();
    showPlace(roomPlace(ID, "c-open"));
    showPlace(dmPlace(DM));
    t.device.clear();
    expect(dmOfPlace()).toBeNull();
    t.go(-1);
    expect(roomOfPlace()).toBeNull();
    expect(channelOfPlace(ID)).toBeNull();
    // Nor under the next key there.
    dmPlace("dm-other");
    roomPlace(OTHER);
    expect(roomOfPlace()).toBeNull();
    t.go(1);
    expect(dmOfPlace()).toBeNull();
  });

  it("opens nothing once the places are forgotten", () => {
    const t = tab();
    t.device.set("awful:parked-key:v1", "kept");
    showPlace(roomPlace(ID));
    showPlace(dmPlace(DM));
    forgetPlaces();
    expect(dmOfPlace()).toBeNull();
    t.go(-1);
    expect(roomOfPlace()).toBeNull();
    expect([...t.device.keys()]).toEqual(["awful:parked-key:v1"]);
  });

  it("reads nothing from an entry that is not one", () => {
    const t = tab();
    dmPlace(DM);
    const dm = dmPlace(DM).dm;
    for (const held of ["", "junk", "a.b.c", 7, {}, null, dm]) {
      t.entries[0].state = { dm: held, room: held };
      expect(dmOfPlace(), String(held)).toBe(held === dm ? DM : null);
      expect(roomOfPlace(), String(held)).toBeNull();
    }
    // An entry from before rooms left the address names its room in the
    // clear: only its address (consumeRoomLocation) opens it.
    t.entries[0].state = { roomCode: ID, channel: "c" };
    expect(roomOfPlace()).toBeNull();
  });

  it("adds no entry for the place already there", () => {
    const t = tab();
    showPlace(dmPlace(DM));
    showPlace(dmPlace(DM));
    expect(t.entries).toHaveLength(2);
    showPlace(dmPlace("dm-other"));
    showPlace(roomPlace(ID));
    showPlace(roomPlace(ID, "x"));
    expect(channelOfPlace(ID)).toBe("x");
    showPlace({});
    showPlace({});
    expect(t.entries).toHaveLength(5);
  });

  it("keeps the channel of the room it is on", () => {
    tab();
    showPlace(roomPlace(ID));
    expect(channelOfPlace(ID)).toBe("");
    noteChannel(ID, "x");
    expect(channelOfPlace(ID)).toBe("x");
    noteChannel(OTHER, "y");
    expect(channelOfPlace(ID)).toBe("x");
    expect(channelOfPlace(OTHER)).toBeNull();
    noteChannel(ID, "");
    expect(channelOfPlace(ID)).toBe("");
  });
});

describe("an incoming link at startup", () => {
  /** What main.ts does, in a fresh load of the module. */
  async function started() {
    const module = await reload();
    module.takeRoomFromAddress();
    return module;
  }

  it("leaves the address before anything lazy loads, and parks the invitation", async () => {
    const secret = newRoomSecret();
    const t = tab(`/r/#${secret}`);
    const module = await started();
    expect(t.shown()).toBe("/app");
    expect(JSON.stringify(t.entries)).not.toContain(secret.slice(3));
    expect(module.parkedRoom.code).toBe(secret);
    // The setup or unlock screen, and AppView after it, find it parked.
    expect(module.consumeRoomLocation() ?? module.parkedRoom.code).toBe(secret);
  });

  it("still finds it when the screens never loaded and the tab is reloaded", async () => {
    const secret = newRoomSecret();
    tab(`/r/#${secret}`);
    await started();
    const after = await started();
    expect(after.parkedRoom.code).toBe(secret);
  });

  it("reads every form a link has had", async () => {
    const secret = newRoomSecret();
    for (const href of [
      `/r/${secret}`,
      `/r/${encodeURIComponent(`web+awfl://${secret}`)}`,
      `/r/#${encodeURIComponent(`web+awfl://${secret}`)}`,
      `/r#${secret}`,
    ]) {
      const t = tab(href);
      expect((await started()).parkedRoom.code, href).toBe(secret);
      expect(t.shown(), href).toBe("/app");
    }
    const t = tab(`/r/#${ID}`);
    const module = await started();
    expect(module.roomOfPlace()).toBe(ID);
    expect(t.shown()).toBe("/app");
  });

  it("does nothing elsewhere", async () => {
    for (const href of ["/", "/app", "/qs#k5t-8r5", "/qc#abc"]) {
      const t = tab(href);
      expect((await started()).parkedRoom.code, href).toBeNull();
      expect(t.shown(), href).toBe(href);
    }
  });
});

describe("what a lock leaves to reopen", () => {
  const DM = "dm-4f1c0a";

  it("is the room a reload was opening, before it is on screen", () => {
    tab();
    showPlace(roomPlace(ID, "c"));
    expect(placeToReopen(null)).toEqual({ room: ID, dm: null });
  });

  it("is the room on screen or opening first, then an invitation", async () => {
    const secret = newRoomSecret();
    tab(`/r/#${secret}`);
    const module = await reload();
    module.takeRoomFromAddress();
    expect(module.placeToReopen("rd2_open")).toEqual({ room: "rd2_open", dm: null });
    expect(module.placeToReopen(null)).toEqual({ room: secret, dm: null });
  });

  it("is a DM's entry when no room is", () => {
    tab();
    showPlace(dmPlace(DM));
    expect(placeToReopen(null)).toEqual({ room: null, dm: DM });
    showPlace({});
    expect(placeToReopen(null)).toEqual({ room: null, dm: null });
  });
});

describe("two tabs that each made the key", () => {
  const KEY = "awful:place-key:v1";
  const OTHER = discoveryIdOf(newRoomSecret());
  /** A key as another tab makes one. */
  const anotherKey = () => b32.encode(crypto.getRandomValues(new Uint8Array(32)));

  it("seal under the key read back, when another tab's landed first", () => {
    const t = tab();
    const theirs = anotherKey();
    const setItem = t.device.setItem;
    t.device.setItem = (k: string, v: string) => {
      setItem(k, v);
      if (k === KEY) setItem(k, theirs); // Theirs, written just after.
    };
    showPlace(roomPlace(ID));
    expect(t.device.get(KEY)).toBe(theirs);
    expect(roomOfPlace()).toBe(ID);
  });

  it("end on the stored key, the loser's entry sealed again under it", async () => {
    const t = tab();
    showPlace(roomPlace(ID));
    showPlace(roomPlace(OTHER, "c"));
    // The other tab's key, written after this one's.
    t.device.set(KEY, anotherKey());
    // What this tab sealed still opens here, and adds no entry for itself.
    expect(roomOfPlace()).toBe(OTHER);
    showPlace(roomPlace(OTHER, "c"));
    expect(t.entries).toHaveLength(3);
    settleKeys();
    // A reload, with nothing in memory: the entry opens under the stored key.
    const after = await reload();
    expect(after.roomOfPlace()).toBe(OTHER);
    expect(after.channelOfPlace(OTHER)).toBe("c");
  });

  it("forget the key another tab removed, whatever key comes next", () => {
    const t = tab();
    showPlace(roomPlace(ID));
    t.device.set(KEY, anotherKey());
    expect(roomOfPlace()).toBe(ID);
    // Another tab removed it - an erase, a restore - and then made one.
    t.device.delete(KEY);
    settleKeys();
    t.device.set(KEY, anotherKey());
    settleKeys();
    expect(roomOfPlace()).toBeNull();
  });
});
