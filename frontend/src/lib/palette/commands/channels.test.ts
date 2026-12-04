import { describe, expect, it, vi } from "vitest";
import { channelCommands, channelNameError } from "./channels";
import type { PaletteHost } from "../host";
import type { Cmd, Page } from "../types";
import type {
  SidebarChannels,
  SidebarTextChannel,
  SidebarVoiceChannel,
} from "$lib/sidebar-channels";

function text(id: string, name: string, unread = 0): SidebarTextChannel {
  return { id, name, unread, muted: false };
}

function voice(id: string, name: string, people = 0, joined = false): SidebarVoiceChannel {
  return {
    id,
    name,
    joined,
    people: Array.from({ length: people }, (_, i) => ({
      peerId: `peer${i}`,
      name: `Peer ${i}`,
      speaking: false,
      muted: false,
      deafened: false,
    })),
  };
}

/** A room that may have channels: every handler the sidebar would get. */
function managed(over: Partial<SidebarChannels> = {}): SidebarChannels {
  return {
    text: [text("", "chat")],
    voice: [voice("", "call")],
    selectedTextId: "",
    onSelectChannel: vi.fn(),
    onJoinVoice: vi.fn(),
    onCreateChannel: vi.fn(),
    onRenameChannel: vi.fn(),
    onDeleteChannel: vi.fn(),
    onReorderChannels: vi.fn(),
    ...over,
  };
}

function hostWith(channels: SidebarChannels | null): PaletteHost {
  return {
    activeRoomCode: channels ? "rd2_room" : null,
    openRoom: () => {},
    joinRoomByCode: () => {},
    openDm: () => {},
    removeRoom: () => {},
    openCreateJoin: () => {},
    channels,
  };
}

function ids(channels: SidebarChannels | null): string[] {
  return channelCommands(hostWith(channels)).map((c) => c.id);
}

function byId(channels: SidebarChannels, id: string): Cmd {
  const cmd = channelCommands(hostWith(channels)).find((c) => c.id === id);
  if (!cmd) throw new Error(`no ${id}`);
  return cmd;
}

function pageOf(cmd: Cmd): Page {
  if (cmd.action.kind !== "page") throw new Error(`${cmd.id} opens no page`);
  return cmd.action.open();
}

describe("channel commands", () => {
  it("offers nothing with no room open", () => {
    expect(ids(null)).toEqual([]);
  });

  it("offers no create, rename or delete where the room cannot have channels", () => {
    // A DM or an old room: the sidebar gets no handlers, and shows no "+".
    const list = ids({
      text: [text("", "chat")],
      voice: [voice("", "call")],
      selectedTextId: "",
      onSelectChannel: vi.fn(),
      onJoinVoice: vi.fn(),
    });
    expect(list).toEqual([]);
  });

  it("creates a text or a voice channel through the sidebar's own handler", async () => {
    const channels = managed();
    for (const kind of ["text", "voice"] as const) {
      const page = pageOf(byId(channels, `channel.create:${kind}`));
      if (page.kind !== "prompt") throw new Error("not a prompt");
      await page.submit("plans");
      expect(channels.onCreateChannel).toHaveBeenLastCalledWith(kind, "plans");
    }
  });

  it("refuses an empty or an overlong channel name", () => {
    expect(channelNameError("   ")).not.toBeNull();
    expect(channelNameError("x".repeat(33))).not.toBeNull();
    expect(channelNameError("x".repeat(32))).toBeNull();
    expect(channelNameError("  plans ")).toBeNull();
  });

  it("goes to the other text channels, not the one on screen", () => {
    const channels = managed({
      text: [text("", "chat"), text("aaaaaaaaaaaaaaaa", "plans", 3)],
      selectedTextId: "",
    });
    const list = channelCommands(hostWith(channels));
    const rows = list.filter((c) => c.id.startsWith("channel.open:"));
    expect(rows.map((c) => c.title)).toEqual(["plans"]);
    expect(rows[0].badge).toBe("3");

    const row = rows[0];
    if (row.action.kind !== "act") throw new Error("not an act");
    void row.action.perform();
    expect(channels.onSelectChannel).toHaveBeenCalledWith("aaaaaaaaaaaaaaaa");
  });

  it("lists no text channel to go to in a room with only its chat", () => {
    expect(ids(managed()).some((id) => id.startsWith("channel.open:"))).toBe(false);
  });

  it("joins the voice channels you are not in, once the room has more than its call", () => {
    // Only the room's call: "Join call" is already the row for it.
    expect(ids(managed()).some((id) => id.startsWith("channel.join:"))).toBe(false);

    const channels = managed({
      voice: [voice("", "call", 0, true), voice("bbbbbbbbbbbbbbbb", "games", 2)],
    });
    const rows = channelCommands(hostWith(channels)).filter((c) =>
      c.id.startsWith("channel.join:")
    );
    expect(rows.map((c) => c.title)).toEqual(["games"]);
    expect(rows[0].subtitle).toContain("2 in it");

    const row = rows[0];
    if (row.action.kind !== "act") throw new Error("not an act");
    void row.action.perform();
    expect(channels.onJoinVoice).toHaveBeenCalledWith("bbbbbbbbbbbbbbbb");
  });

  it("renames the text channel on screen", async () => {
    const channels = managed({
      text: [text("", "chat"), text("aaaaaaaaaaaaaaaa", "plans")],
      selectedTextId: "aaaaaaaaaaaaaaaa",
    });
    const page = pageOf(byId(channels, "channel.rename"));
    if (page.kind !== "prompt") throw new Error("not a prompt");
    expect(page.initial).toBe("plans");
    await page.submit("roadmap");
    expect(channels.onRenameChannel).toHaveBeenCalledWith("text", "aaaaaaaaaaaaaaaa", "roadmap");
  });

  it("deletes the text channel on screen after a confirm, but never the room's chat", async () => {
    expect(ids(managed())).not.toContain("channel.delete");

    const channels = managed({
      text: [text("", "chat"), text("aaaaaaaaaaaaaaaa", "plans")],
      selectedTextId: "aaaaaaaaaaaaaaaa",
    });
    const cmd = byId(channels, "channel.delete");
    expect(cmd.danger).toBe(true);
    const page = pageOf(cmd);
    if (page.kind !== "confirm") throw new Error("not a confirm");
    await page.confirm();
    expect(channels.onDeleteChannel).toHaveBeenCalledWith("text", "aaaaaaaaaaaaaaaa");
  });

  it("sends no rename when the name is unchanged", async () => {
    const channels = managed({
      text: [text("", "chat"), text("aaaaaaaaaaaaaaaa", "plans")],
      selectedTextId: "aaaaaaaaaaaaaaaa",
    });
    const page = pageOf(byId(channels, "channel.rename"));
    if (page.kind !== "prompt") throw new Error("not a prompt");
    await page.submit("  plans ");
    expect(channels.onRenameChannel).not.toHaveBeenCalled();
  });

  it("drops a create, rename or delete answered after the room changed", async () => {
    const channels = managed({
      text: [text("", "chat"), text("aaaaaaaaaaaaaaaa", "plans")],
      selectedTextId: "aaaaaaaaaaaaaaaa",
    });
    const host = { ...hostWith(channels) } as { -readonly [K in keyof PaletteHost]: PaletteHost[K] };
    const cmds = channelCommands(host);
    const open = (id: string) => pageOf(cmds.find((c) => c.id === id)!);
    const create = open("channel.create:text"), rename = open("channel.rename"), remove = open("channel.delete");
    host.activeRoomCode = "rd2_other";
    if (create.kind !== "prompt" || rename.kind !== "prompt" || remove.kind !== "confirm") throw new Error("wrong pages");
    await create.submit("late");
    await rename.submit("roadmap");
    await remove.confirm();
    expect(channels.onCreateChannel).not.toHaveBeenCalled();
    expect(channels.onRenameChannel).not.toHaveBeenCalled();
    expect(channels.onDeleteChannel).not.toHaveBeenCalled();
  });
});
