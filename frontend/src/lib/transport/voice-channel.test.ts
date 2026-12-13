import { describe, expect, it } from "vitest";
import {
  callFromPresence,
  callPresenceFields,
  mediaFromPresence,
  isChannelId,
  isVoiceChannel,
  peersInCall,
  voiceChannelRoster,
} from "./voice-channel";
import { MessageType } from "$lib/types/message";
import { decode, encode } from "$lib/utils";
import { newMediaEpoch } from "$lib/room-security/media-crypto";

const ROOM = "rd2_room";

describe("channel ids", () => {
  it.each(["lounge01", "a".repeat(32), "0123456789"])("accepts %s", (id) => {
    expect(isChannelId(id)).toBe(true);
    expect(isVoiceChannel(id)).toBe(true);
  });

  it.each(["", "short", "a".repeat(33), "Lounge01", "lounge-01", "lounge_01", " lounge01", "lounge01\n", 12345678, null, undefined, {}])(
    "refuses %j as a channel id",
    (id) => {
      expect(isChannelId(id)).toBe(false);
    },
  );

  it("knows the default channel as a voice channel but not as a channel id", () => {
    expect(isVoiceChannel("")).toBe(true);
    expect(isChannelId("")).toBe(false);
  });
});

describe("call presence on the wire", () => {
  const frame = (fields: object) => ({ type: MessageType.CallPresence, ...fields });

  // An old client, a DM, anybody on the default call: the frame they have
  // always sent means the room's default channel.
  it("reads a frame with no channel field as the default channel", () => {
    expect(callFromPresence(frame({ inCall: true, roomCode: ROOM }))).toEqual({ roomCode: ROOM, voiceChannel: "" });
  });

  it("writes the default channel exactly as before", () => {
    expect(callPresenceFields({ roomCode: ROOM, voiceChannel: "" })).toEqual({ inCall: true, roomCode: ROOM });
    expect(callPresenceFields(null)).toEqual({ inCall: false, roomCode: undefined });
  });

  it("round-trips a channel", () => {
    const call = { roomCode: ROOM, voiceChannel: "lounge01" };
    expect(callFromPresence(frame(callPresenceFields(call)))).toEqual(call);
  });

  // What an old client reads is `inCall` and `roomCode`. A channel frame has
  // no roomCode, which to it is "in no call it can name": it does not count
  // somebody in a channel it cannot join as a member of its default call.
  it("leaves roomCode out of a channel frame, so an old client sees no call", () => {
    const fields = callPresenceFields({ roomCode: ROOM, voiceChannel: "lounge01" });
    expect(fields).not.toHaveProperty("roomCode");
    expect(fields).toEqual({ inCall: true, voiceRoomCode: ROOM, voiceChannel: "lounge01" });
  });

  it("reads leaving as no call", () => {
    expect(callFromPresence(frame({ inCall: false }))).toBeNull();
    expect(callFromPresence(frame({ inCall: false, roomCode: ROOM }))).toBeNull();
    expect(callFromPresence(frame({ inCall: false, voiceRoomCode: ROOM, voiceChannel: "lounge01" }))).toBeNull();
  });

  it.each([
    ["a malformed channel id", { inCall: true, voiceRoomCode: ROOM, voiceChannel: "LOUNGE01" }],
    ["a too-short channel id", { inCall: true, voiceRoomCode: ROOM, voiceChannel: "abc" }],
    ["a non-string channel id", { inCall: true, voiceRoomCode: ROOM, voiceChannel: 12345678 }],
    ["the default channel spelled out", { inCall: true, voiceRoomCode: ROOM, voiceChannel: "" }],
    ["a channel with no room", { inCall: true, voiceChannel: "lounge01" }],
    ["a channel naming its room both ways", { inCall: true, roomCode: ROOM, voiceRoomCode: ROOM, voiceChannel: "lounge01" }],
    ["a room in the channel field's place with no channel", { inCall: true, voiceRoomCode: ROOM }],
    ["a channel in a DM", { inCall: true, voiceRoomCode: "dm-abc", voiceChannel: "lounge01" }],
    ["a non-string room", { inCall: true, roomCode: 7 }],
    ["an empty room", { inCall: true, roomCode: "" }],
    ["inCall that is not true", { inCall: "yes", roomCode: ROOM }],
  ])("refuses %s", (_what, fields) => {
    expect(callFromPresence(frame(fields))).toBeNull();
  });

  it("refuses what is not a frame at all", () => {
    expect(callFromPresence(null)).toBeNull();
    expect(callFromPresence("call")).toBeNull();
  });
});

describe("media presence on the wire", () => {
  const frame = (fields: object) => ({ type: MessageType.CallPresence, ...fields });
  const camera = newMediaEpoch();
  const screen = newMediaEpoch();

  it("writes media beside the call, on both frame shapes", () => {
    const media = { v: 1, camera };
    expect(callPresenceFields({ roomCode: ROOM, voiceChannel: "" }, media)).toEqual({ inCall: true, roomCode: ROOM, media });
    expect(callPresenceFields({ roomCode: ROOM, voiceChannel: "lounge01" }, media)).toEqual({
      inCall: true,
      voiceRoomCode: ROOM,
      voiceChannel: "lounge01",
      media,
    });
  });

  it("never writes media on a leave, nor a field when there is none", () => {
    expect(callPresenceFields(null, { v: 1, camera })).toEqual({ inCall: false, roomCode: undefined });
    expect(callPresenceFields({ roomCode: ROOM, voiceChannel: "" }, undefined)).not.toHaveProperty("media");
  });

  it("round-trips through the wire codec", () => {
    const media = { v: 1, camera, screen, "screen-audio": newMediaEpoch() };
    const wire = decode(encode(frame(callPresenceFields({ roomCode: ROOM, voiceChannel: "lounge01" }, media))));
    expect(mediaFromPresence(wire)).toEqual(media);
    expect(callFromPresence(wire)).toEqual({ roomCode: ROOM, voiceChannel: "lounge01" });
  });

  it("reads v 0 as it is, for the call UI to call an old build", () => {
    expect(mediaFromPresence(frame({ inCall: true, roomCode: ROOM, media: { v: 0 } }))).toEqual({ v: 0 });
  });

  it("ignores unknown keys", () => {
    expect(mediaFromPresence(frame({ media: { v: 2, camera, microphone: "x", extra: { a: 1 } } }))).toEqual({ v: 2, camera });
  });

  it("reads an older build's frame, with no media, as no announcement", () => {
    expect(mediaFromPresence(frame({ inCall: true, roomCode: ROOM }))).toBeNull();
  });

  it("reads the order of an announcement, and drops a malformed one without the epochs", () => {
    expect(mediaFromPresence(frame({ media: { v: 1, n: 7 } }))).toEqual({ v: 1, n: 7 });
    for (const n of [-1, 1.5, "7", null, 2 ** 60]) {
      expect(mediaFromPresence(frame({ media: { v: 1, n } }))).toEqual({ v: 1 });
    }
  });

  it.each([
    ["media that is not an object", "v1"],
    ["media null", null],
    ["media an array", [1, camera]],
    ["no version", { camera }],
    ["a string version", { v: "1", camera }],
    ["a negative version", { v: -1 }],
    ["a fractional version", { v: 1.5 }],
    ["an unsafe version", { v: 2 ** 60 }],
    ["NaN as version", { v: Number.NaN }],
    ["a malformed epoch", { v: 1, camera: "not-an-epoch" }],
    ["an epoch of the wrong length", { v: 1, camera: camera + "A" }],
    ["a non-string epoch", { v: 1, screen: 12 }],
    ["a null epoch", { v: 1, "screen-audio": null }],
    ["one good and one bad epoch", { v: 1, camera, screen: "x" }],
  ])("treats %s as absent", (_what, media) => {
    expect(mediaFromPresence(frame({ inCall: true, roomCode: ROOM, media }))).toBeNull();
  });

  it("round-trips counters through the wire codec", () => {
    const media = { v: 1, camera, screen, c: { camera: 2 ** 32, screen: 0 } };
    const wire = decode(encode(frame(callPresenceFields({ roomCode: ROOM, voiceChannel: "" }, media))));
    expect(mediaFromPresence(wire)).toEqual(media);
  });

  it("ignores counters for unknown kinds, and an empty set of them", () => {
    expect(mediaFromPresence(frame({ media: { v: 1, camera, c: { camera: 5, microphone: 9 } } }))).toEqual({
      v: 1,
      camera,
      c: { camera: 5 },
    });
    expect(mediaFromPresence(frame({ media: { v: 1, camera, c: {} } }))).toEqual({ v: 1, camera });
  });

  it.each([
    ["counters that are not an object", 5],
    ["counters null", null],
    ["counters an array", [1, 2]],
    ["a negative counter", { camera: -1 }],
    ["a fractional counter", { camera: 1.5 }],
    ["a counter past 2^32", { camera: 2 ** 32 + 1 }],
    ["a string counter", { camera: "7" }],
    ["a null counter", { screen: null }],
    ["one good and one bad counter", { camera: 3, screen: -3 }],
  ])("treats %s as no counters, keeping the epochs", (_what, c) => {
    expect(mediaFromPresence(frame({ media: { v: 1, camera, c } }))).toEqual({ v: 1, camera });
  });

  it("does not read epochs off the prototype", () => {
    const media = Object.create({ camera }) as Record<string, unknown>;
    media.v = 1;
    expect(mediaFromPresence(frame({ media }))).toEqual({ v: 1 });
  });

  it("refuses what is not a frame at all", () => {
    expect(mediaFromPresence(null)).toBeNull();
    expect(mediaFromPresence("frame")).toBeNull();
  });

  // An old client reads `inCall` and `roomCode` off the frame, nothing else
  // (transport.svelte.ts before voice channels: _handleCallPresence(peerId,
  // msg.inCall, msg.roomCode)), and today's callFromPresence ignores fields
  // it does not know. Adding media must change neither reading.
  it("means the same to an old client with media as without", () => {
    for (const call of [{ roomCode: ROOM, voiceChannel: "" }, { roomCode: ROOM, voiceChannel: "lounge01" }]) {
      const plain = decode(encode(frame(callPresenceFields(call)))) as Record<string, unknown>;
      const withMedia = decode(encode(frame(callPresenceFields(call, { v: 1, camera })))) as Record<string, unknown>;
      expect({ inCall: withMedia.inCall, roomCode: withMedia.roomCode }).toEqual({ inCall: plain.inCall, roomCode: plain.roomCode });
      expect(callFromPresence(withMedia)).toEqual(callFromPresence(plain));
      const { media: _m, ...rest } = withMedia;
      expect(rest).toEqual(plain);
    }
  });
});

describe("rosters", () => {
  const rooms = new Map([
    ["alice", ROOM],
    ["bob", ROOM],
    ["carol", ROOM],
    ["dave", "rd2_other"],
  ]);
  // alice has no channel entry at all: an entry kept before channels existed
  // is the default channel.
  const channels = new Map([
    ["bob", "lounge01"],
    ["carol", ""],
    ["dave", ""],
  ]);

  it("puts in one call only the peers of that room AND that channel", () => {
    expect(peersInCall(rooms, channels, { roomCode: ROOM, voiceChannel: "" })).toEqual(["alice", "carol"]);
    expect(peersInCall(rooms, channels, { roomCode: ROOM, voiceChannel: "lounge01" })).toEqual(["bob"]);
    expect(peersInCall(rooms, channels, { roomCode: ROOM, voiceChannel: "gaming01" })).toEqual([]);
    expect(peersInCall(rooms, channels, { roomCode: "rd2_other", voiceChannel: "" })).toEqual(["dave"]);
  });

  it("groups a room by channel, the default one always there", () => {
    expect(voiceChannelRoster(rooms, channels, ROOM)).toEqual(
      new Map([["", ["alice", "carol"]], ["lounge01", ["bob"]]]),
    );
    expect(voiceChannelRoster(new Map(), new Map(), ROOM)).toEqual(new Map([["", []]]));
  });

  it("adds us to our own channel, and only in our own room", () => {
    const self = { peerId: "me", call: { roomCode: ROOM, voiceChannel: "gaming01" } };
    expect(voiceChannelRoster(rooms, channels, ROOM, self).get("gaming01")).toEqual(["me"]);
    expect([...voiceChannelRoster(rooms, channels, "rd2_other", self).values()].flat()).not.toContain("me");
    expect([...voiceChannelRoster(rooms, channels, ROOM, { peerId: "me", call: null }).values()].flat()).not.toContain("me");
  });
});
