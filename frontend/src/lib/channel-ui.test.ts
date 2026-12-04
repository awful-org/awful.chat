import { describe, expect, it } from "vitest";
import {
  bellScope,
  callPlaceLabel,
  channelHeading,
  channelModeToStore,
  composerPlaceholder,
  conversationTitle,
  notifyLabel,
  notifyMenuItems,
  showsStage,
  stageCall,
} from "./channel-ui";

const general = { id: "", name: "general" };
const random = { id: "aaaaaaaaaaaaaaaa", name: "random" };

describe("the channel in the chat header", () => {
  it("is not shown in a room with only its original chat", () => {
    expect(channelHeading([general], "")).toBeNull();
    expect(channelHeading([], "")).toBeNull();
  });

  it("names the channel on screen once there is a choice, the original included", () => {
    expect(channelHeading([general, random], random.id)).toBe("random");
    expect(channelHeading([general, random], "")).toBe("general");
  });
});

describe("the composer placeholder", () => {
  it("is unchanged without channels, and names the channel with them", () => {
    expect(composerPlaceholder(null, false)).toBe("Type a message...");
    expect(composerPlaceholder(null, true)).toBe("Message...");
    expect(composerPlaceholder("random", false)).toBe("Message #random");
  });

  it("stays one short line on a phone, where the header names the channel", () => {
    expect(composerPlaceholder("random", true)).toBe("Message...");
  });
});

describe("the conversation title in the chat header", () => {
  const code = "rd2_6ew3sf2fvxjkk6vj63js42apyyb5qvf7npq23vwt4abdxpy2yxaa";

  it("is the name it was opened with", () => {
    expect(conversationTitle("Book club", code, "Room")).toBe("Book club");
    expect(conversationTitle("Alice", "dm-abc", undefined)).toBe("Alice");
  });

  it("falls back to the stored name, then the placeholder, never the room code", () => {
    expect(conversationTitle(code, code, "Room")).toBe("Room");
    expect(conversationTitle(code, code, "Book club")).toBe("Book club");
    expect(conversationTitle("", code, undefined)).toBe("Room");
    expect(conversationTitle(code, code, code)).toBe("Room");
    expect(conversationTitle("abcd-efgh", "abcdefgh", null, "abcd-efgh")).toBe("Room");
  });
});

describe("the header bell", () => {
  it("says what it acts on", () => {
    expect(notifyLabel("muted", null)).toBe("Notifications: Muted");
    expect(notifyLabel("mentions", "random")).toBe("Notifications for #random: Mentions only");
  });

  it("is the channel's on screen, the original chat's too, once there is a choice; else the room's", () => {
    expect(bellScope([general, random], "")).toBe("channel");
    expect(bellScope([general, random], random.id)).toBe("channel");
    // Wherever the original chat was moved to.
    expect(bellScope([random, general], "")).toBe("channel");
    expect(bellScope([general], "")).toBe("room");
    // A DM has no channels.
    expect(bellScope([], "")).toBe("room");
    // The label agrees: it names the channel exactly when it is the channel's.
    expect(notifyLabel("muted", channelHeading([general, random], ""))).toBe("Notifications for #general: Muted");
    expect(notifyLabel("muted", channelHeading([general], ""))).toBe("Notifications: Muted");
  });

  it("is the room's in a muted room, and says so", () => {
    expect(bellScope([general, random], random.id, "muted")).toBe("room");
    expect(bellScope([general, random], "", "muted")).toBe("room");
    expect(bellScope([general, random], random.id, "mentions")).toBe("channel");
    expect(notifyLabel("muted", "random", "muted")).toBe("Notifications: Room muted");
    expect(notifyLabel("muted", "random", "all")).toBe("Notifications for #random: Muted");
    expect(notifyLabel("muted", null, "muted")).toBe("Notifications: Muted");
  });

  it("stores a channel mode only while it differs from the room's", () => {
    expect(channelModeToStore("mentions", "mentions")).toBeNull();
    expect(channelModeToStore("all", "mentions")).toBe("all");
  });
});

describe("a channel's notification menu", () => {
  it("offers mute and mentions for a loud channel", () => {
    const items = notifyMenuItems({ scope: "channel", mode: "all", own: null, roomMode: "all" });
    expect(items.map((i) => [i.label, i.mode])).toEqual([
      ["Mute channel", "muted"],
      ["Mentions only", "mentions"],
    ]);
  });

  it("unmutes a channel muted on its own back to following its room", () => {
    const items = notifyMenuItems({ scope: "channel", mode: "muted", own: "muted", roomMode: "mentions" });
    expect(items.map((i) => [i.label, i.mode])).toEqual([
      ["Unmute channel", null],
      ["Mentions only", null],
      ["Use room setting", null],
    ]);
  });

  it("offers a channel of a muted room its room, and nothing of its own", () => {
    for (const own of [null, "all", "mentions", "muted"] as const) {
      expect(notifyMenuItems({ scope: "channel", mode: "muted", own, roomMode: "muted" })).toEqual([
        { id: "unmute", label: "Unmute room", mode: "all" },
      ]);
    }
  });

  it("offers all messages back from mentions only", () => {
    const items = notifyMenuItems({ scope: "channel", mode: "mentions", own: "mentions", roomMode: "all" });
    expect(items.map((i) => i.id)).toEqual(["mute", "all", "follow"]);
    expect(items.find((i) => i.id === "all")!.mode).toBeNull();
  });

  it("speaks of the room for a room, and for a room's only chat", () => {
    const items = notifyMenuItems({ scope: "room", mode: "muted", own: null, roomMode: "muted" });
    expect(items.map((i) => [i.label, i.mode])).toEqual([
      ["Unmute room", "all"],
      ["Mentions only", "mentions"],
    ]);
    expect(
      notifyMenuItems({ scope: "room", mode: "all", own: null, roomMode: "all" })[0]
    ).toEqual({ id: "mute", label: "Mute room", mode: "muted" });
  });
});

describe("the call the stage shows", () => {
  it("is ours when it is in the room on screen, whatever its voice channel", () => {
    const mine = { roomCode: "rd2_a", voiceChannel: "cccccccccccccccc" };
    expect(stageCall("rd2_a", mine)).toBe(mine);
  });

  it("is the room's original call otherwise", () => {
    const elsewhere = { roomCode: "rd2_b", voiceChannel: "" };
    expect(stageCall("rd2_a", elsewhere)).toEqual({ roomCode: "rd2_a", voiceChannel: "" });
    expect(stageCall("rd2_a", null)).toEqual({ roomCode: "rd2_a", voiceChannel: "" });
    expect(stageCall(null, elsewhere)).toBeNull();
  });
});

describe("the call status's name for the call", () => {
  it("is the room alone for its original call, and the room and channel otherwise", () => {
    expect(callPlaceLabel("Friends", "", null)).toBe("Friends");
    expect(callPlaceLabel("Friends", "cccccccccccccccc", "gaming")).toBe("Friends · gaming");
    expect(callPlaceLabel("Friends", "cccccccccccccccc", null)).toBe("Friends · voice channel");
  });
});

describe("showsStage", () => {
  const not = { inThisCall: false, othersInCall: false, sidebarListsCall: false };
  it("is up for the call we are in, wherever it is", () => {
    expect(showsStage({ ...not, inThisCall: true })).toBe(true);
    expect(showsStage({ inThisCall: true, othersInCall: true, sidebarListsCall: true })).toBe(true);
  });
  it("offers a call others are in only where the sidebar does not list it", () => {
    expect(showsStage({ ...not, othersInCall: true })).toBe(true);
    expect(showsStage({ ...not, othersInCall: true, sidebarListsCall: true })).toBe(false);
    expect(showsStage(not)).toBe(false);
  });
});
