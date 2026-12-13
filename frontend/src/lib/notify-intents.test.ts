import { beforeEach, describe, expect, it } from "vitest";
import { notifyIdentityLock } from "./identity/lock-events";
import {
  drainNotifyIntents,
  intentChannel,
  keepDroppedReplyDraft,
  rememberRoomRef,
  storeNotifyIntent,
  takeDroppedReplyDraft,
  ROOM_REF_PREFIX,
  type NotifyIntent,
} from "./notify-intents";

// fake-indexeddb (from test-setup) backs the raw "awful-notify" DB the
// service worker writes and the app drains.

function intent(overrides: Partial<NotifyIntent> = {}): NotifyIntent {
  return {
    kind: "reply",
    roomCode: "room-1",
    text: "hello",
    ts: Date.now(),
    ...overrides,
  };
}

beforeEach(async () => {
  // Drain whatever a previous test left behind: the store must start empty.
  await drainNotifyIntents();
});

describe("notify intents", () => {
  it("drops in-memory reply drafts at lock, including late drains", async () => {
    keepDroppedReplyDraft("dm-a", "old session");
    await storeNotifyIntent(intent({ roomCode: "dm-b", ts: 1 }));
    let checks = 0;
    await expect(drainNotifyIntents(() => {
      if (++checks > 1) {
        notifyIdentityLock();
        throw new Error("Identity changed");
      }
    })).rejects.toThrow("Identity changed");
    expect(takeDroppedReplyDraft("dm-a")).toBeNull();
    expect(takeDroppedReplyDraft("dm-b")).toBeNull();
  });

  it("keeps the channel a reply belongs in, and only a well-formed one", async () => {
    await storeNotifyIntent(intent({ channel: "gamesgames" }));
    const [drained] = await drainNotifyIntents();
    expect(intentChannel(drained)).toBe("gamesgames");
    expect(intentChannel(intent({ channel: "" }))).toBe("");
    // None named (an older build's notification, a burst): the room as is.
    expect(intentChannel(intent())).toBeUndefined();
    expect(intentChannel(intent({ channel: "NOT A CHANNEL" }))).toBeUndefined();
    expect(intentChannel(intent({ channel: 5 as unknown as string }))).toBeUndefined();
    // A DM has no channels, whatever the record says.
    expect(intentChannel(intent({ channel: "gamesgames", dmPeerDid: "did:key:x" }))).toBeUndefined();
  });

  it("drains stored intents oldest first and clears the store", async () => {
    await storeNotifyIntent(intent({ text: "first" }));
    await storeNotifyIntent(intent({ text: "second", kind: "open" }));

    const drained = await drainNotifyIntents();
    expect(drained.map((i) => i.text)).toEqual(["first", "second"]);
    expect(drained[1].kind).toBe("open");

    expect(await drainNotifyIntents()).toEqual([]);
  });

  it("keeps DM addressing intact", async () => {
    await storeNotifyIntent(
      intent({ dmPeerDid: "did:key:zPeer", roomCode: "dm-x" })
    );
    const [got] = await drainNotifyIntents();
    expect(got.dmPeerDid).toBe("did:key:zPeer");
    expect(got.roomCode).toBe("dm-x");
  });

  it("turns a conversation ref back into the room code it stands for", async () => {
    const ref = `${ROOM_REF_PREFIX}0123456789abcdef`;
    await rememberRoomRef(ref, "the-real-room-code");
    await storeNotifyIntent(intent({ roomCode: ref, text: "reply" }));

    const [got] = await drainNotifyIntents();
    expect(got.roomCode).toBe("the-real-room-code");
    expect(got.text).toBe("reply");
  });

  it("drops an intent whose ref this device cannot resolve", async () => {
    // The mapping is gone (a wipe, cleared site data). Routing the reply to
    // the ref itself would send it to a conversation nobody named.
    await storeNotifyIntent(
      intent({ roomCode: `${ROOM_REF_PREFIX}deadbeefdeadbeef` })
    );
    expect(await drainNotifyIntents()).toEqual([]);
  });

  it("still routes an intent from a build that stored the room code itself", async () => {
    await storeNotifyIntent(intent({ roomCode: "plain-room" }));
    const [got] = await drainNotifyIntents();
    expect(got.roomCode).toBe("plain-room");
  });

  it("drops intents older than 24h but still clears them", async () => {
    await storeNotifyIntent(intent({ ts: Date.now() - 25 * 60 * 60 * 1000 }));
    await storeNotifyIntent(intent({ text: "fresh" }));

    const drained = await drainNotifyIntents();
    expect(drained.map((i) => i.text)).toEqual(["fresh"]);
    // The stale one was cleared, not left to reappear.
    expect(await drainNotifyIntents()).toEqual([]);
  });

  it("keeps a reply too old to send as a draft for its conversation", async () => {
    await storeNotifyIntent(
      intent({
        roomCode: "room-stale",
        text: "sorry, only seeing this now",
        ts: Date.now() - 25 * 60 * 60 * 1000,
      })
    );
    expect(await drainNotifyIntents()).toEqual([]);
    // Not sent, but not silently thrown away either: from the outside a
    // vanished reply looks exactly like one that was sent and lost.
    expect(takeDroppedReplyDraft("room-stale")).toBe(
      "sorry, only seeing this now"
    );
    // Taking it clears it: two composers must not both hold the same text.
    expect(takeDroppedReplyDraft("room-stale")).toBeNull();
  });

  it("keeps only the newest drafts", () => {
    for (let i = 0; i < 10; i++) keepDroppedReplyDraft(`room-${i}`, `d${i}`);
    expect(takeDroppedReplyDraft("room-0")).toBeNull();
    expect(takeDroppedReplyDraft("room-9")).toBe("d9");
  });

  it("ignores an empty draft", () => {
    keepDroppedReplyDraft("room-empty", "   ");
    expect(takeDroppedReplyDraft("room-empty")).toBeNull();
  });
});
