import type { Cmd } from "./types";
import type { SidebarChannels } from "$lib/sidebar-channels";

/**
 * The slice of app behaviour the palette cannot reach on its own.
 *
 * Room navigation lives in `AppView`: it owns `activeRoomCode`, pushes history,
 * persists the room, and broadcasts the room name. Reproducing that in the
 * palette would fork the join path, so the palette asks its host instead.
 *
 * Read-only fields are declared as getters by the implementor so that reads stay
 * reactive across the boundary.
 */
export interface PaletteHost {
  /** The room on screen, or `null` when none is open. */
  readonly activeRoomCode: string | null;

  /** Switch to an already-known room. A view change, not a rejoin. */
  openRoom(roomCode: string): void;

  /**
   * Join a room by code, adding it to the room list.
   * Rejects codes that are not six lowercase hex characters.
   */
  joinRoomByCode(roomCode: string): void;

  /** Open a direct-message conversation with a phonebook peer. */
  openDm(peerId: string): void;

  /** Remove a room and its history. Destructive. */
  removeRoom(roomCode: string): void;

  /** Open the existing create-or-join dialog. */
  openCreateJoin(): void;

  /**
   * The open room's channels exactly as the sidebar draws them, handlers
   * and all, so a channel made here is made the way its "+" makes one. The
   * create, rename and delete handlers are there only where the room may
   * have channels. `null` when no room is open.
   */
  readonly channels: SidebarChannels | null;
}

/**
 * A group of commands contributed by one area of the app.
 *
 * Called on every catalog rebuild, so it must read reactive state directly and
 * must not cache. It is *not* called per keystroke: the catalog depends on app
 * state, not on the query.
 */
export type CmdSource = (host: PaletteHost) => Cmd[];
