import {
  AtSign,
  Bell,
  BellOff,
  DoorOpen,
  KeyRound,
  LogIn,
  Link,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Share2,
  Trash2,
  Users,
} from "@lucide/svelte";
import { roomChannels, roomsStore, toggleRoomPin } from "$lib/rooms.svelte";
import { uiState } from "$lib/ui-state.svelte";
import { savedRoomInvitationLink } from "$lib/room-security/invitations";
import {
  roomNotifySetting,
  setRoomNotifyMode,
  type RoomNotifyMode,
} from "$lib/notify-prefs.svelte";
import { hashRef } from "$lib/storage-crypto";
import { renameRoomEverywhere } from "$lib/transport/transport.svelte";
import type { Cmd } from "../types";
import type { CmdSource } from "../host";
import { parseJoinInput } from "$lib/invite";

const NOTIFY_LABEL: Record<RoomNotifyMode, string> = {
  all: "All messages",
  mentions: "Mentions only",
  muted: "Off",
};

/**
 * Command ids for rooms and contacts, worked out once each.
 *
 * hashRef is a pure-JS SHA-256, and a catalog build used to pay one per room
 * and one per contact, every build. A room code or a peer id never changes,
 * so neither does its ref. The palette forgets them all when it unmounts,
 * which a lock does, so no room code outlives the session in here.
 */
const refs = new Map<string, string>();
/** Far above the rooms and contacts one device holds: a guard, not a budget. */
const REFS_MAX = 4096;

function ref(value: string): string {
  let out = refs.get(value);
  if (out === undefined) {
    if (refs.size >= REFS_MAX) refs.clear();
    out = hashRef(value);
    refs.set(value, out);
  }
  return out;
}

/** Drop the remembered refs. The palette calls this when it unmounts. */
export function forgetRoomRefs(): void {
  refs.clear();
}

/**
 * Room navigation, joining, and the destructive room-management actions.
 *
 * Rebuilt on every catalog refresh, so every row below reads `roomsStore`
 * and `host` directly rather than caching anything module-scoped - the one
 * exception being the id refs above, which depend on nothing that changes.
 */
export const roomCommands: CmdSource = (host) => {
  const cmds: Cmd[] = [];
  const activeCode = host.activeRoomCode;

  // Rooms are ordered by most recent activity so the room you probably want
  // is close to the top even before you type anything.
  const rooms = roomsStore.rooms
    .filter((room) => room.roomCode !== activeCode)
    .slice()
    .sort(
      (a, b) =>
        (roomsStore.lastActivity.get(b.roomCode) ?? 0) -
        (roomsStore.lastActivity.get(a.roomCode) ?? 0)
    );

  for (const room of rooms) {
    const unread = roomsStore.unreadCounts.get(room.roomCode) ?? 0;
    cmds.push({
      // Hashed, because a command id is not just an id: the MRU persists the
      // ids you used to localStorage (mru.ts), so a plaintext one wrote the
      // room code - the room's whole membership secret - into web storage,
      // where it survives every lock and outlives the room. The real code
      // stays in the closure below, which is the only place that needs it.
      id: `room.open:${ref(room.roomCode)}`,
      title: room.name || room.roomCode,
      // The room code tells two rooms with the same name apart. A room with
      // no name already shows it as its title.
      subtitle: room.name ? room.roomCode : undefined,
      group: "Rooms",
      icon: DoorOpen,
      badge: unread > 0 ? String(unread) : undefined,
      action: { kind: "act", perform: () => host.openRoom(room.roomCode) },
    });
  }

  for (const entry of roomsStore.phonebook) {
    cmds.push({
      // Hashed for the same reason as room.open above: the peer id is the
      // social graph, and the MRU would persist it verbatim.
      id: `room.dm:${ref(entry.peerId)}`,
      title: entry.nickname,
      group: "People",
      icon: Users,
      action: { kind: "act", perform: () => host.openDm(entry.peerId) },
    });
  }

  cmds.push({
    id: "room.join",
    title: "Join room by code",
    group: "Rooms",
    icon: LogIn,
    action: {
      kind: "page",
      open: () => ({
        kind: "prompt",
        id: "room.join",
        title: "Join room by code",
        placeholder: "Invite link or short code…",
        validate: (value) =>
          parseJoinInput(value).kind === "invalid"
            ? "Not an invite link or short code"
            : null,
        submit: (value) => {
          const parsed = parseJoinInput(value);
          if (parsed.kind !== "invalid") host.joinRoomByCode(parsed.code);
        },
        submitLabel: "Join",
      }),
    },
  });

  cmds.push({
    id: "room.create",
    title: "Create or join a room",
    group: "Rooms",
    icon: Plus,
    action: { kind: "act", perform: () => host.openCreateJoin() },
  });

  if (activeCode) {
    cmds.push({
      id: "room.copyLink",
      title: "Copy permanent room link",
      subtitle: "Never expires; anyone it reaches can join. A short code has limits",
      keywords: ["invite", "link", "permanent"],
      group: "Rooms",
      icon: Link,
      action: {
        kind: "act",
        perform: () => {
          // The saved invitation link, fragment form (see RoomCreateJoin's createdLink).
          // On failure the invite dialog shows the link, or why there is none.
          savedRoomInvitationLink(window.location.origin, activeCode)
            .then((url) => navigator.clipboard.writeText(url))
            .catch(() => { uiState.invitationRoomRequested = activeCode; });
        },
      },
    });

    const current = roomsStore.rooms.find((r) => r.roomCode === activeCode);
    const currentTitle = current ? current.name || activeCode : activeCode;
    cmds.push({
      id: "room.rename",
      title: "Rename room",
      group: "Rooms",
      icon: Pencil,
      action: {
        kind: "page",
        open: () => ({
          kind: "prompt",
          id: "room.rename",
          title: "Rename room",
          initial: currentTitle,
          // Without this an empty submit would blank the room name for every
          // participant, since the rename is broadcast to the room.
          validate: (value) =>
            value.trim().length === 0 ? "Room name cannot be empty" : null,
          submit: async (value) => {
            try {
              await renameRoomEverywhere(activeCode, value);
            } catch (err) {
              console.warn("rename room failed", err);
            }
          },
          submitLabel: "Rename",
        }),
      },
    });

    // The header's Invite: the invite dialog, short code first, then the
    // permanent link; and the OS share sheet where the browser has one.
    cmds.push({
      id: "room.copyShortCode",
      title: "Invite people with a short code",
      keywords: ["invite", "qr", "short code", "share", "people"],
      group: "Rooms",
      icon: KeyRound,
      action: {
        kind: "act",
        perform: () => { uiState.invitationRoomRequested = activeCode; },
      },
    });
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      cmds.push({
        id: "room.shareLink",
        title: "Share permanent room link",
        keywords: ["invite", "send"],
        group: "Rooms",
        icon: Share2,
        action: {
          kind: "act",
          perform: async () => {
            try {
              const url = await savedRoomInvitationLink(window.location.origin, activeCode);
              await navigator.share({ url });
            } catch { /* Cancelled or capability unavailable. */ }
          },
        },
      });
    }

    const pinned = current?.pinnedAt != null;
    cmds.push({
      id: "room.pin",
      title: pinned ? "Unpin room" : "Pin room to top",
      keywords: ["pin", "favorite", "top", "sidebar"],
      group: "Rooms",
      icon: pinned ? PinOff : Pin,
      action: { kind: "act", perform: () => void toggleRoomPin(activeCode) },
    });

    // The whole room's, whatever channel is open; what the room menu says.
    const textIds = roomChannels(activeCode, "text").map((c) => c.id);
    const mode = roomNotifySetting(activeCode, textIds);
    cmds.push({
      id: "room.notify",
      title: "Room notifications",
      keywords: ["mute", "mentions", "notify", "bell", "quiet"],
      group: "Rooms",
      icon: mode === "muted" ? BellOff : mode === "mentions" ? AtSign : Bell,
      badge: NOTIFY_LABEL[mode],
      action: {
        kind: "page",
        open: () => ({
          kind: "list",
          id: "room.notify",
          title: "Room notifications",
          items: () =>
            (["all", "mentions", "muted"] as const).map((m) => ({
              id: `room.notify:${m}`,
              title: NOTIFY_LABEL[m],
              group: "Notify me about",
              icon: m === "muted" ? BellOff : m === "mentions" ? AtSign : Bell,
              badge: m === mode ? "Current" : undefined,
              action: {
                kind: "act" as const,
                perform: () =>
                  setRoomNotifyMode(
                    activeCode,
                    m,
                    roomChannels(activeCode, "text").map((c) => c.id)
                  ),
              },
            })),
        }),
      },
    });

    cmds.push({
      id: "room.remove",
      title: "Leave room",
      group: "Rooms",
      icon: Trash2,
      danger: true,
      action: {
        kind: "page",
        open: () => ({
          kind: "confirm",
          id: "room.remove",
          title: "Leave room",
          message: `Remove "${currentTitle}" and its history? This cannot be undone.`,
          confirmLabel: "Remove",
          confirm: () => host.removeRoom(activeCode),
        }),
      },
    });
  }

  return cmds;
};
