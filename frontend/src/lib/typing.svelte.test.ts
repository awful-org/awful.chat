import { afterEach, describe, expect, it, vi } from "vitest";

const blockedForTest = vi.hoisted(() => new Set<string>());
vi.mock("./blocks.svelte", () => ({ isBlockedDid: (did: string) => blockedForTest.has(did) }));

import { notifyIdentityLock } from "./identity/lock-events";
import { clearTyping, noteTyping, typersIn } from "./typing.svelte";

afterEach(() => {
  blockedForTest.clear();
  // The store is module state: a lock empties it between tests.
  notifyIdentityLock();
});

describe("typing store: blocked people", () => {
  // A soft-blocked person makes no line, no name and no announcement.
  it("never lists a blocked typer, in a room or a DM", () => {
    blockedForTest.add("did:blocked");
    noteTyping("rd2_room", "did:blocked", true);
    noteTyping("dm-abc", "did:blocked", true);
    noteTyping("rd2_room", "did:ok", true);
    expect(typersIn("rd2_room")).toEqual(["did:ok"]);
    expect(typersIn("dm-abc")).toEqual([]);
  });

  it("drops someone blocked mid-burst at once, not at expiry", () => {
    noteTyping("rd2_room", "did:x", true);
    expect(typersIn("rd2_room")).toEqual(["did:x"]);
    blockedForTest.add("did:x");
    expect(typersIn("rd2_room")).toEqual([]);
    // Their next frame takes them off the list for good.
    noteTyping("rd2_room", "did:x", true);
    blockedForTest.delete("did:x");
    expect(typersIn("rd2_room")).toEqual([]);
  });
});

describe("typing store: a message arriving", () => {
  it("takes its author's dots down at once", () => {
    noteTyping("rd2_room", "did:a", true);
    noteTyping("rd2_room", "did:b", true);
    clearTyping("rd2_room", "did:a");
    expect(typersIn("rd2_room")).toEqual(["did:b"]);
  });

  it("starts empty again after a lock", () => {
    noteTyping("dm-abc", "did:a", true);
    notifyIdentityLock();
    expect(typersIn("dm-abc")).toEqual([]);
  });
});
