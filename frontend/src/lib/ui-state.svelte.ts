/**
 * Tiny cross-component UI requests. The settings dialog is owned by
 * SidebarControls; anything else that wants to open it (a profile card's
 * edit button, deep in the chat) writes here and the owner reacts.
 */
export const uiState = $state({
  settingsOpenRequested: false,
  settingsTab: null as string | null,
  settingsTarget: null as string | null,
  /** Room scope requested by an in-room profile card; null means Main. */
  settingsProfileRoom: null as string | null,
  /**
   * Somebody asked to be taken back to the call they are in. Only AppView knows
   * how to get there - it owns the active conversation - and the button lives
   * in the sidebar, so the request travels through here.
   */
  returnToCallRequested: false,
  /**
   * Somebody asked for the command palette. AppView owns it and binds
   * Cmd/Ctrl+K, so anything outside that tree travels through here too.
   */
  paletteOpenRequested: false,
  /** What the palette opens with typed, e.g. ">" for settings only. */
  paletteQuery: null as string | null,
  /** Open the active room's capability/PAKE invitation dialog. */
  invitationRoomRequested: null as string | null,
  /**
   * Somebody asked to navigate to one message - a pinned widget jumping to
   * its card. Two owners consume it in sequence: AppView opens the room,
   * ChatView scrolls to the row once the history is on screen and clears it.
   * `revealed`: the history up to it has been read (revealMessage), so a
   * row ChatView does not hold even then is not looked for in storage again.
   */
  jumpToMessage: null as
    | { roomCode: string; messageId: string; revealed?: boolean }
    | null,
  /**
   * The screen-share quality picker (ShareScreenDialog, owned by
   * SidebarControls). Three buttons open it - sidebar, call view, palette -
   * so it is a plain shared flag rather than a request each owner clears.
   */
  sharePickerOpen: false,
  /**
   * The camera picker (CameraPickerDialog, owned by SidebarControls), the
   * same live-preview device check /qc's green room uses. Turning the
   * camera OFF stays one click; turning it ON opens this first, since
   * "whatever was last saved" is not a choice.
   */
  cameraPickerOpen: false,
  /**
   * The room's member list (UserListSidebar, drawn by ChatView). Shared so
   * the palette can toggle it: it used to be ChatView's own $state, which
   * left Ctrl+K with no way to show it.
   */
  userListOpen: false,
  /** The open room's pinned-messages list (ChatView's header dropdown). Shared
   *  for the same reason as userListOpen: Ctrl+K opens and closes it too. */
  pinnedOpen: false,
});

export function toggleUserList(): void {
  uiState.userListOpen = !uiState.userListOpen;
}

export function togglePinnedMessages(): void {
  uiState.pinnedOpen = !uiState.pinnedOpen;
}

export function openSharePicker(): void {
  uiState.sharePickerOpen = true;
}

export function openCameraPicker(): void {
  uiState.cameraPickerOpen = true;
}

export function openSettings(
  tab: string | null = null,
  profileRoom: string | null = null,
  target: string | null = null
): void {
  uiState.settingsTab = tab;
  uiState.settingsTarget = target;
  uiState.settingsProfileRoom = profileRoom;
  uiState.settingsOpenRequested = true;
}

export function requestReturnToCall(): void {
  uiState.returnToCallRequested = true;
}

/**
 * Ask for the command palette. The palette is owned by AppView, which also binds
 * Cmd/Ctrl+K, so anything outside that tree requests it here.
 */
export function openPalette(query: string | null = null): void {
  uiState.paletteQuery = query;
  uiState.paletteOpenRequested = true;
}

export function requestJumpToMessage(
  roomCode: string,
  messageId: string,
  revealed = false
): void {
  uiState.jumpToMessage = { roomCode, messageId, revealed };
}
