import { Hash, Pencil, Plus, Trash2, Volume2 } from "@lucide/svelte";
import { MAX_CHANNEL_NAME, sanitizeChannelName } from "$lib/channels";
import { hasOneChat } from "$lib/channel-ui";
import { DEFAULT_CHANNEL_ID } from "$lib/sidebar-channels";
import type { Cmd } from "../types";
import type { CmdSource } from "../host";

/** Why a typed channel name will not do, or null when it will. */
export function channelNameError(value: string): string | null {
  if (sanitizeChannelName(value) === null) return "Type a name for the channel";
  // The sidebar's field stops at the limit; a prompt has no maxlength, so
  // say so rather than cut the name without a word.
  if (Array.from(value.trim().replace(/\s+/g, " ")).length > MAX_CHANNEL_NAME) {
    return `Channel names are at most ${MAX_CHANNEL_NAME} characters`;
  }
  return null;
}

/**
 * The open room's channels: go to a text channel, join a voice channel, and
 * make, rename or delete one.
 *
 * Everything here is the sidebar's channel column, handlers included
 * (host.channels is the very object the sidebar draws). A handler the column
 * lacks is a thing this room cannot do - no channels in a DM or an old room -
 * and then the row is left out, as the sidebar leaves out its "+".
 */
export const channelCommands: CmdSource = (host) => {
  const ch = host.channels;
  if (!ch) return [];
  const cmds: Cmd[] = [];
  // A prompt can outlive the room it was opened in (Back switches room and
  // leaves the palette open). Its answer then belongs to a room that is no
  // longer on screen, so it is dropped, as the sidebar drops a half-typed name.
  const room = host.activeRoomCode;
  const sameRoom = () => host.activeRoomCode === room;

  // Somewhere to go: other text channels than the one on screen. A room
  // with only its chat has none, and its rooms row already opens it.
  if (!hasOneChat(ch.text)) {
    for (const channel of ch.text) {
      if (channel.id === ch.selectedTextId) continue;
      cmds.push({
        // Channel ids are random and not a secret, unlike a room code, so the
        // recency list may keep them as they are.
        id: `channel.open:${channel.id || "chat"}`,
        title: channel.name,
        subtitle: "Text channel",
        keywords: ["channel", "go to", "switch"],
        group: "Channels",
        icon: Hash,
        badge: channel.unread > 0 ? String(channel.unread) : undefined,
        action: { kind: "act", perform: () => ch.onSelectChannel(channel.id) },
      });
    }
  }

  // The voice channels beside the room's call; "Join call" already joins
  // that one, so a room with only it gets no rows here.
  if (ch.voice.some((c) => c.id !== DEFAULT_CHANNEL_ID)) {
    for (const channel of ch.voice) {
      if (channel.joined) continue;
      const count = channel.people.length;
      cmds.push({
        id: `channel.join:${channel.id || "call"}`,
        title: channel.name,
        subtitle: count > 0 ? `Join this voice channel, ${count} in it` : "Join this voice channel",
        keywords: ["voice", "call", "join", "channel"],
        group: "Channels",
        icon: Volume2,
        action: { kind: "act", perform: () => ch.onJoinVoice(channel.id) },
      });
    }
  }

  const create = ch.onCreateChannel;
  if (create) {
    for (const kind of ["text", "voice"] as const) {
      const title = `Create ${kind} channel`;
      cmds.push({
        id: `channel.create:${kind}`,
        title,
        keywords: ["new", "add", "channel", kind],
        group: "Channels",
        icon: Plus,
        action: {
          kind: "page",
          open: () => ({
            kind: "prompt",
            id: `channel.create:${kind}`,
            title,
            placeholder: "new-channel",
            validate: channelNameError,
            submit: (value) => {
              if (sameRoom()) return create(kind, value);
            },
            submitLabel: "Create",
          }),
        },
      });
    }
  }

  // The text channel on screen, the way its sidebar menu offers it.
  const current = ch.text.find((c) => c.id === ch.selectedTextId);
  const rename = ch.onRenameChannel;
  if (current && rename) {
    cmds.push({
      id: "channel.rename",
      title: "Rename channel",
      subtitle: current.name,
      keywords: ["channel", "name"],
      group: "Channels",
      icon: Pencil,
      action: {
        kind: "page",
        open: () => ({
          kind: "prompt",
          id: "channel.rename",
          title: "Rename channel",
          initial: current.name,
          validate: channelNameError,
          // An unchanged name is not sent: it would carry a newer timestamp
          // and undo a rename somebody else had just made.
          submit: (value) => {
            if (!sameRoom() || sanitizeChannelName(value) === current.name) return;
            return rename("text", current.id, value);
          },
          submitLabel: "Rename",
        }),
      },
    });
  }

  // The room's own chat is not deleted, here or in the sidebar.
  const remove = ch.onDeleteChannel;
  if (current && remove && current.id !== DEFAULT_CHANNEL_ID) {
    cmds.push({
      id: "channel.delete",
      title: "Delete channel",
      subtitle: current.name,
      keywords: ["channel", "remove"],
      group: "Channels",
      icon: Trash2,
      danger: true,
      action: {
        kind: "page",
        open: () => ({
          kind: "confirm",
          id: "channel.delete",
          title: "Delete channel",
          message: `Delete "${current.name}" for everyone in this room? Its messages will not be shown any more.`,
          confirmLabel: "Delete",
          confirm: () => {
            if (sameRoom()) return remove("text", current.id);
          },
        }),
      },
    });
  }

  return cmds;
};
