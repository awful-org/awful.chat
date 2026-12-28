<script lang="ts">
  import { callCardSummary, parseCallCard } from "$lib/call-card";
  import { joinedDmCall } from "$lib/dm-call-joined";
  import { isShortcutModifier } from "$lib/platform";
  import { untrack } from "svelte";
  import { isLegacyArchive } from "$lib/room-security/legacy-archive";
  import LegacyArchive from "./LegacyArchive.svelte";
  import { storeSecureInvitation } from "$lib/room-security/invitations";
  import { captureSessionGuard } from "$lib/identity/session-guard";
  import { onIdentityLock } from "$lib/identity/lock-events";
  import { requireRoomSecurityRelease } from "$lib/room-security/invitation-release";
  import { deriveRoomKeys, newRoomSecret } from "$lib/room-security/keys";
  import { secureInvitationLink } from "$lib/room-security/invitation-format";
  import { legacyMoveInviteText, linkLegacyMove } from "$lib/room-security/legacy-move";
  import MoveLegacyRoomDialog from "./MoveLegacyRoomDialog.svelte";
  import { blockPerson, sendDirectMessage, unblockPerson } from "$lib/transport/dm.svelte";
  import { blocks, isBlockedDid } from "$lib/blocks.svelte";
  import { parseJoinInput } from "$lib/invite";
  import { cancelAllShortCodes } from "$lib/short-codes.svelte";
  import { isChosenName } from "$lib/room-name";
  import { claimNodeLock } from "$lib/transport/node-lock";
  import { joinInvitationPairing } from "$lib/invite-pairing";
  import { Tip } from "$lib/components/ui/tooltip";
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import { identityStore } from "$lib/identity/identity.svelte";
  import { notifyState, setBadge } from "$lib/notify.svelte";
  import { dismissCallAlert, incomingCall, type IncomingCall } from "$lib/incoming-call.svelte";
  import { startRingtone, stopRingtone } from "$lib/sounds";
  import IncomingCallDialog from "./IncomingCallDialog.svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import { clearNotificationsFor } from "$lib/announce";
  import GifImage from "$lib/components/GifImage.svelte";
  import IdentitySetup from "$lib/components/IdentitySetup.svelte";
  import UnlockIdentity from "$lib/components/UnlockIdentity.svelte";
  import RoomCreateJoin from "$lib/components/RoomCreateJoin.svelte";
  import { doorway } from "$lib/doorway.svelte";
  import ChatView from "$lib/components/ChatView.svelte";
  import { DraftSession } from "$lib/chat-drafts.svelte";
  import { dmPanel } from "$lib/dm-panel.svelte";
  import RoomSidebar from "$lib/components/RoomSidebar.svelte";
  import { sidebarColumn } from "$lib/sidebar-rail";
  import { openingChannelOf } from "$lib/channel-view.svelte";
  import {
    broadcastCallStatus,
    callBadges,
    ownCallStatus,
    peerCallStatus,
  } from "$lib/call-status.svelte";
  import TransportStatus from "$lib/components/TransportStatus.svelte";
  import AppNotices from "$lib/components/AppNotices.svelte";
  import { STORAGE_WARNING, storageWarningDue } from "$lib/app-notices";
  import {
    transportState,
    joinRoom,
    beginConversationOpen,
    leaveRoom,
    selfId,
    announceRoomName,
    removeRoomCompletely,
    connect,
    peerIdToDid, resolveMentionDisplayName,
    _transport,
    currentChannel,
    selectChannel,
    createChannel,
    renameChannel,
    deleteChannel,
    reorderChannels,
  } from "$lib/transport/transport.svelte";
  import { joinCall, leaveCall, toggleDeafen, toggleMute } from "$lib/transport/call.svelte";
  import { keybindAction, keybindCapture, keybinds } from "$lib/keybinds.svelte";
  import { currentVoiceChannel, voiceChannelsIn } from "$lib/transport/voice-channels";
  import { roomHasVoiceChannels } from "$lib/transport/voice-channel";
  import type { SidebarView } from "$lib/sidebar-rail";
  import { hasOneChat } from "$lib/channel-ui";
  import {
    DEFAULT_CHANNEL_ID,
    buildTextChannels,
    buildVoiceChannels,
    occupiedVoiceChannels,
    roomHasChannelsToPick,
    roomsWithCalls,
    voiceChannelsInView,
    type RoomCallChannel,
    type SidebarChannels,
    type SidebarVoiceChannel,
    type SidebarVoicePerson,
    type VoiceOccupant,
  } from "$lib/sidebar-channels";
  import {
    effectiveNotifyMode,
    getChannelNotifyMode,
    getRoomNotifyMode,
    roomNotifySetting,
    setChannelNotifyMode,
    setRoomNotifyMode,
    type RoomNotifyMode,
  } from "$lib/notify-prefs.svelte";
  import {
    roomsStore,
    loadRooms,
    saveRoom,
    refreshPhonebook,
    refreshDmRooms,
    setRoomOrder,
    toggleRoomPin,
    roomChannels,
    channelUnreadCount,
  } from "$lib/rooms.svelte";
  import { uiState } from "$lib/ui-state.svelte";
  import { sortRooms } from "$lib/room-order";
  import {
    getMessages,
    getLastMessage,
    getUnreadCount,
    getAllPeerProfiles,
    onMessageStored,
    markRoomSeen,
    putPhonebookEntry,
    requestPersistentStorage,
    type PhonebookEntry,
  } from "$lib/storage";
  import { DmInboxReads } from "$lib/dm-inbox-reads";
  import { MessageType } from "$lib/types/message";
  import { loadProfile } from "$lib/profile.svelte";
  import { displayPrefs, setSidebarCollapsed } from "$lib/display-prefs.svelte";
  import { consumeLatestSharedPayload } from "$lib/share-target";
  import { stripMarkdown } from "$lib/markdown";
  import CommandPalette from "./palette/CommandPalette.svelte";
  import SearchOverlay from "./SearchOverlay.svelte";
  import PluginConfirmModal from "./PluginConfirmModal.svelte";
  import { openSearch } from "$lib/search/ui.svelte";
  import type { PaletteHost } from "$lib/palette/host";
  import { Dialog } from "bits-ui";
  import { Notebook, Star, Trash2, Users, X } from "@lucide/svelte";
  import {
    Drawer,
    DrawerContent,
    DrawerHeader,
    DrawerTitle,
  } from "$lib/components/ui/drawer";
  import {
    addToPhonebook,
    closeDmPanel,
    dmConversationCodeFor,
    openDmConversation,
    removeDmConversation,
    acceptDmRequest,
    removeFromPhonebook,
  } from "$lib/transport/dm.svelte";
  import FloatingDmPanel from "$lib/components/FloatingDmPanel.svelte";
  import CallPipPanel from "$lib/components/CallPipPanel.svelte";
  // Shared with the setup and unlock screens, which read the address bar
  // before this view exists (room-location.ts).
  import {
    channelOfPlace,
    consumeRoomLocation,
    dmOfPlace,
    dmPlace,
    noteChannel,
    parkedRoom,
    placeToReopen,
    roomOfPlace,
    roomPlace,
    showPlace,
  } from "$lib/room-location";
  import { warnBeforeLeavingCall } from "$lib/call-beforeunload";
  import {
    syncSpeakersFromCall,
    watchVisibilityForCall,
  } from "$lib/call-speakers";
  import { callFocus } from "$lib/call-focus.svelte";
  import { speakers } from "$lib/speakers.svelte";
  import { spotlight } from "$lib/spotlight";
  import { callPipPanel } from "$lib/call-pip.svelte";
  import type { SpotlightTile } from "$lib/spotlight";
  import {
    spotlightStore,
    buildTilesWithTracking,
    trackStartTimes,
    autoBrowserPipHandler,
    exitBrowserPip,
  } from "$lib/call-spotlight.svelte";
  import type { CallState } from "$lib/call-tiles";
  import { closeAllPopouts, poppedOut, syncPopouts } from "$lib/call-popout.svelte";
  import { getScopedProfile } from "$lib/profile.svelte";
  import { setOnPictureInPictureEnter } from "$lib/plugins/media-session";
  import { callLayoutPrefs } from "$lib/call-layout-prefs.svelte";
  import { filterCallTiles } from "$lib/call-layout";
  import { pipLayoutVideo, setPipLayout } from "$lib/call-pip-layout";
  import { callTilesState, refreshCallTiles } from "$lib/plugins/call-tiles.svelte";
  import { callPeople } from "$lib/plugins/call-people";
  import { getManifest } from "$lib/plugins/registry";
  import { onCardStateChange } from "$lib/plugins/state.svelte";

  const queryClient = new QueryClient();

  /**
   * Generate preview text for a message in room/DM list.
   * Maps message types to renderable previews, mapping plugin cards to their
   * names and skipping plugin updates (non-renderable data messages).
   */
  function previewText(msg: { type: string; content: string }): string {
    if (msg.type === MessageType.File) return "[file]";
    if (msg.type === MessageType.PluginUpdate) return "(message)"; // Skip plugin updates
    if (msg.type === MessageType.CallEvent) {
      const card = parseCallCard(msg.content);
      return callCardSummary(card, !!card && joinedDmCall(card.callId));
    }
    if (msg.type === MessageType.PluginCard) {
      try {
        const payload = JSON.parse(msg.content);
        return `[${payload.pluginId}]`;
      } catch {
        return "[plugin]";
      }
    }
    return stripMarkdown(msg.content, resolveMentionDisplayName) || "(message)";
  }

  /** What the address bar held when this tab opened. */
  const openedWith = consumeRoomLocation() ?? parkedRoom.code;
  parkedRoom.code = openedWith;
  /** That, or the room this tab was on when it was reloaded. */
  const openingRoom = openedWith ?? roomOfPlace();
  let pendingRoomCode = $state<string | null>(openingRoom);
  /** The DM this tab was on when it was reloaded, until it is open again. */
  let pendingDm = $state<string | null>(openingRoom ? null : dmOfPlace());
  let alive = true;
  $effect(() => () => {
    alive = false;
  });
  /**
   * This tab was opened with an invitation - a link tapped in WhatsApp, say.
   * With Awful.chat already open elsewhere (another tab, the installed app)
   * that one holds the node, and this tab only queued behind it: the join
   * waited on a relay connection that never came, behind a pulsing dot. An
   * invitation opened on purpose is a clear "use this one", so it takes the
   * node the way "Use here" does. A saved room (a reload, a restored session,
   * an old address of it) is no such request and still queues.
   */
  let claimForInvite = $state(
    openedWith !== null && parseJoinInput(openedWith).kind !== "invalid"
  );
  $effect(() => {
    if (!claimForInvite) return;
    // Once this tab has run the node, the claim is spent. Kept, it came back
    // the moment ANOTHER invitation tab took the node over: this one grabbed
    // it straight back, and the two passed it to and fro, the new tab ending
    // up with neither the node nor the room.
    if (transportState.relayConnected) {
      claimForInvite = false;
      return;
    }
    if (!transportState.nodeHeldElsewhere) return;
    claimForInvite = false;
    claimNodeLock();
  });

  let joiningRoom = $state(false);
  // A short link waits on the inviter's tab, for up to a minute: say so.
  let joiningWithCode = $state(false);
  let joiningInvite = $state(false);
  let bootstrapped = $state(false);
  const draftSession = new DraftSession();
  const drafts = $derived(draftSession.current);
  $effect(() =>
    draftSession.watch(() => {
      closeDmPanel();
      clearIncomingShared();
    })
  );

  // Lock now tears down the application transport. Re-arm each unlocked
  // session, including unlocks that keep this AppView mounted.
  $effect(() => {
    if (!identityStore.isUnlocked) {
      // A lock ends the short codes this tab hosts, like everything else
      // holding a room secret in memory (short-codes.svelte.ts).
      cancelAllShortCodes();
      return;
    }
    untrack(() => {
      const guard = captureSessionGuard();
      void connect();
      void loadRooms();
      void loadProfile();
      import("$lib/transport/mailbox.svelte")
        .then(({ startMailboxCollector }) => {
          guard();
          startMailboxCollector();
        })
        .catch(() => {});
    });
  });

  // Not folded into the bootstrap effect below: that one is once-per-page,
  // while an intent stored DURING a lock must drain on the re-unlock too
  // (unlocking an already-focused tab fires no focus/SW event to catch it).
  $effect(() => {
    if (identityStore.isUnlocked) void drainNotifyIntents_();
  });

  $effect(() => {
    if (!identityStore.isUnlocked || bootstrapped) return;
    bootstrapped = true;
    // The at-rest sweep runs at unlock, fire-and-forget, so it reports through
    // a window event rather than a return value; see migrateAtRest.
    window.addEventListener(
      "awful:storage-notice",
      async (e) => {
        const dead = (e as CustomEvent<{ dead: number }>).detail?.dead ?? 0;
        if (!dead) return;
        const { _transport } = await import("$lib/transport/transport.svelte");
        _transport.announce({
          type: "app-warning",
          message: `A bad update on 2026-09-02 damaged ${dead} stored records on this device and they have been removed. Rooms, messages and profiles come back as peers re-send them; rejoin rooms from their invite links.`,
        });
      },
      { once: true }
    );
    // Persistence IS requested at every unlock, but a denial was silent -
    // and eviction on a denied origin is exactly how a phone loses its
    // identity. Say it out loud: once per page load until the user closes
    // it, then weekly (storageWarningDue). ($lib/storage is already
    // statically imported here; a dynamic import of it was a synthetic
    // no-op promise.)
    requestPersistentStorage()
      .then(async (granted) => {
        if (granted || !storageWarningDue()) return;
        const { _transport } = await import("$lib/transport/transport.svelte");
        _transport.announce({ type: "app-warning", message: STORAGE_WARNING });
      })
      .catch(() => {});
    // OS-launched backup files (file_handlers) park in launch-file.ts; the
    // restore flow in Settings > Data consumes them when opened.
    import("$lib/launch-file")
      .then(({ initLaunchQueue }) =>
        initLaunchQueue(() => {
          void import("$lib/transport/transport.svelte").then(
            ({ _transport }) =>
              _transport.announce({
                type: "app-warning",
                message:
                  "Backup file received - open Settings > Data to restore it.",
              })
          );
        })
      )
      .catch(() => {});
  });

  $effect(() => {
    if (!identityStore.isUnlocked) return;
    if (pendingRoomCode) {
      const code = pendingRoomCode;
      pendingRoomCode = null;
      joiningRoom = true;
      const { kind } = parseJoinInput(code);
      joiningWithCode = kind === "pairing";
      joiningInvite = kind !== "invalid";
      const run = ++joinRun;
      const seq = joinSeq;
      const dmSeq = selectDmSeq;
      // Join only after the stored rooms are loaded: the join saves the room,
      // and racing loadRooms() could drop it from the sidebar mirror.
      loadRooms()
        .catch(() => {})
        .then(() => {
          // What was opened meanwhile - from a notification, by Back - is newer
          // than the room this tab was on. An invitation is joined all the same.
          if (run !== joinRun) return;
          if (kind === "invalid" && (seq !== joinSeq || dmSeq !== selectDmSeq)) return;
          pickChannelOfPlace(code);
          return handleJoin(code, "");
        })
        .finally(() => {
          // A lock cut it short: the unlock has it still to run, or has begun.
          if (run !== joinRun) return;
          joiningRoom = false;
          // Done with it - unless this instance was replaced mid-join, and
          // the one that replaced it still has to open the room on screen.
          if (alive && parkedRoom.code === code) parkedRoom.code = null;
        });
    }
  });

  // A room behind another tab's node waits for as long as that tab has it, and
  // not in place of the app. An invitation takes the node over (claimForInvite).
  $effect(() => {
    if (transportState.nodeHeldElsewhere && joiningRoom && !joiningInvite) joiningRoom = false;
  });

  // The conversation opens once the node is up, which is what it needs. Until
  // then a dot, so a reload does not pass through the start screen - but once
  // that has been shown, for want of a relay or of the node, it stays.
  let openingDm = $state(untrack(() => pendingDm !== null));
  $effect(() => {
    if (!pendingDm || transportState.error || transportState.nodeHeldElsewhere) openingDm = false;
  });
  $effect(() => {
    if (!identityStore.isUnlocked || !transportState.relayConnected || !pendingDm) return;
    const code = pendingDm;
    untrack(() => {
      const guard = captureSessionGuard();
      // After a lock it waits for the next unlock, under the same code.
      const waiting = () => {
        try { guard(); return pendingDm === code; } catch { return false; }
      };
      void loadRooms()
        .catch(() => {})
        .then(() => (waiting() ? openDmByCode(code) : undefined))
        .finally(() => {
          if (waiting()) pendingDm = null;
        });
    });
  });

  $effect(() => {
    if (!identityStore.isUnlocked) return;
    consumeSharedIfPresent().catch(() => {});
  });

  // Speaker detection follows the CALL, not the stage: the tiles unmount when
  // the user navigates away from the call room and the floating panel still
  // has to show who is talking. Shared with /qc, which mounts no AppView -
  // see call-speakers.ts.
  $effect(() => {
    syncSpeakersFromCall();
  });

  watchVisibilityForCall();
  broadcastCallStatus();

  $effect(() => warnBeforeLeavingCall(transportState.inCall));

  let activeRoomCode = $state<string | null>(null);
  let activeRoomName = $state<string>("");
  let activeDmPeerId = $state<string | null>(null);
  let sidebarView = $state<SidebarView>("rooms");
  let dmPreviews = $state(new Map<string, { text: string; ts: number }>());
  let dmInbox = $state(
    new Map<
      string,
      {
        roomCode: string;
        peerId: string;
        nickname: string;
        avatarUrl: string | null;
        ts: number;
        text: string;
        request: boolean;
      }
    >()
  );
  let dmUnread = $state(new Map<string, number>());
  let dmBuildRun = 0;
  /** Moves once rows were stored into a conversation (dm-inbox-reads.ts). */
  let dmStored = $state(0);
  /** The DM list's storage reads, per conversation (dm-inbox-reads.ts). */
  const dmReads = new DmInboxReads({
    lastMessage: (roomCode) => getLastMessage(roomCode),
    unreadCount: (roomCode, lastSeenLamport) =>
      getUnreadCount(roomCode, lastSeenLamport, selfId()),
    rebuild: () => (dmStored += 1),
  });
  // Message requests keep their own badge in the list but stay out of the
  // total: a stranger does not get to light up the app icon.
  const dmUnreadTotal = $derived(
    [...dmUnread.entries()]
      .filter(([roomCode]) => !dmInbox.get(roomCode)?.request)
      .reduce((sum, [, n]) => sum + n, 0)
  );
  /** roomsStore.rooms laid out by the sidebar's pins, then its drag order. */
  const orderedRooms = $derived(
    sortRooms(roomsStore.rooms.filter((r) => !r.movedTo))
  );

  // ── The sidebar's channel column (sidebar-channels.ts) ─────────────────────
  // The open room's text channels from its channel list, with their unread
  // counts and notification state; its voice channels from the same list,
  // joined with who is in each call. Management (create, rename, delete,
  // reorder) only where channels exist at all: a protected group room - what
  // the channel list and the call layer themselves accept (see
  // channelsAllowedIn). Elsewhere the column shows the room's one chat and
  // one call, as before.

  /** Rooms with a call going on, for the live marker on their rail tiles. */
  const liveRoomCodes = $derived(
    roomsWithCalls(
      transportState.callPeerRooms,
      transportState.inCall ? transportState.callRoomCode : null
    )
  );

  /** Who someone in a room's call is, the way the call tiles name them. */
  function describeCallPeer(roomCode: string, pid: string) {
    const did = peerIdToDid(pid) || pid;
    const scoped = roomCode.startsWith("rd2_")
      ? transportState.peerRoomProfiles.get(roomCode)?.get(did)
      : undefined;
    const name =
      scoped?.nickname ||
      transportState.peerNames.get(did) ||
      transportState.peerNames.get(pid) ||
      did.slice(0, 12);
    const avatarUrl = scoped
      ? scoped.pfpURL || null
      : transportState.peerAvatars.get(did) || transportState.peerAvatars.get(pid) || null;
    return { name, avatarUrl };
  }

  /**
   * Whether a room can have channels. The list refuses DMs and legacy
   * archives (transport createChannel, _handleChannelList); the call layer
   * puts a call in a voice channel only in a protected group room
   * (call.svelte.ts _channelsAllowedIn). One answer for both kinds, so a
   * room never offers text channels it could not offer calls beside.
   */
  function channelsAllowedIn(roomCode: string): boolean {
    return (
      !isLegacyArchive(roomCode) &&
      roomHasVoiceChannels(roomCode) &&
      _transport.isSecureRoom(roomCode)
    );
  }

  /** A channel edit that did not take: said where the app's warnings go. */
  function channelEditFailed(err: unknown): void {
    _transport.announce({
      type: "app-warning",
      message: err instanceof Error ? err.message : "Could not change the channel.",
    });
  }

  /**
   * Join one of the room's voice channels: switch to it from another of the
   * room's, or leave another room's call for it, as the stage does. The
   * drawer stays open on a phone - joining is not leaving the channel list.
   */
  function joinRoomVoice(roomCode: string, channel: string): void {
    // joinCall joins the call of the room on screen: only once it is open.
    if (transportState.roomCode !== roomCode) return;
    if (transportState.connecting || transportState.joiningCall) return;
    if (transportState.inCall) {
      if (transportState.callRoomCode !== roomCode) leaveCall();
      else if (transportState.callVoiceChannel === channel) return;
    }
    joinCall(channel).catch((err) => console.warn("[call] join failed:", err));
  }

  /**
   * A room's voice channels as its column draws them, with who is in each:
   * from its channel list and the call roster, which call presence keeps for
   * every room we are in, open or not.
   */
  function roomVoiceChannels(
    code: string,
    person: (m: VoiceOccupant) => SidebarVoicePerson
  ): SidebarVoiceChannel[] {
    const view = voiceChannelsInView(
      roomChannels(code, "voice"),
      voiceChannelsIn(code),
      channelsAllowedIn(code)
    );
    const mine = currentVoiceChannel();
    return buildVoiceChannels(
      view.list,
      view.occupancy,
      mine && mine.roomCode === code ? mine.voiceChannel : null,
      person
    );
  }

  /**
   * Who is in which voice channel of each room with a call going on, for the
   * hover card of its rail tile. Only what the roster already holds: no
   * request goes out to fill it. Nobody is drawn speaking - that is known
   * only in our own call - so a voice level does not rebuild every card.
   */
  const roomCalls = $derived.by((): Map<string, RoomCallChannel[]> => {
    const calls = new Map<string, RoomCallChannel[]>();
    const self = selfId();
    for (const code of liveRoomCodes) {
      if (!orderedRooms.some((r) => r.roomCode === code)) continue;
      const own = getScopedProfile(code.startsWith("rd2_") ? code : null);
      const channels = occupiedVoiceChannels(
        roomVoiceChannels(code, (m) =>
          m.self
            ? {
                peerId: self,
                self: true,
                name: own.nickname || "You",
                avatarUrl: own.avatarUrl ?? null,
                speaking: false,
                muted: transportState.muted,
                deafened: transportState.deafened,
              }
            : {
                peerId: m.peerId,
                ...describeCallPeer(code, m.peerId),
                speaking: false,
                muted: !!transportState.callPeerStates.get(m.peerId)?.muted,
                deafened: !!transportState.callPeerStates.get(m.peerId)?.deafened,
              }
        )
      );
      if (channels.length > 0) calls.set(code, channels);
    }
    return calls;
  });

  /** A room's mode for its rail menu and tile; null for one that has none. */
  function sidebarRoomNotifyMode(code: string): RoomNotifyMode | null {
    if (isLegacyArchive(code)) return null;
    return roomNotifySetting(code, roomChannels(code, "text").map((c) => c.id));
  }

  function setRoomFromSidebar(code: string, mode: RoomNotifyMode): void {
    setRoomNotifyMode(code, mode, roomChannels(code, "text").map((c) => c.id));
  }

  const sidebarChannels = $derived.by((): SidebarChannels | null => {
    const code = activeRoomCode;
    if (!code || !orderedRooms.some((r) => r.roomCode === code)) return null;
    const manage = channelsAllowedIn(code);
    const self = getScopedProfile(code.startsWith("rd2_") ? code : null);
    const selfSpeakerId = selfId();
    // A room never counted per channel holds only its total, which is all
    // the original chat's (rooms.svelte.ts noteRoomRead).
    const counted = roomsStore.channelUnread.has(code);
    const text = buildTextChannels(
      roomChannels(code, "text"),
      (id) =>
        counted
          ? channelUnreadCount(code, id)
          : id === DEFAULT_CHANNEL_ID
            ? (roomsStore.unreadCounts.get(code) ?? 0)
            : 0,
      (id) => ({
        mode: effectiveNotifyMode(code, id),
        own: getChannelNotifyMode(code, id),
      })
    );
    const voice = roomVoiceChannels(code, (m) =>
      m.self
        ? {
            peerId: selfSpeakerId,
            self: true,
            name: self.nickname || "You",
            avatarUrl: self.avatarUrl ?? null,
            speaking: speakers.speaking.has(selfSpeakerId),
            muted: transportState.muted,
            deafened: transportState.deafened,
            badges: callBadges(ownCallStatus()),
          }
        : {
            peerId: m.peerId,
            ...describeCallPeer(code, m.peerId),
            speaking: speakers.speaking.has(m.peerId),
            muted: !!transportState.callPeerStates.get(m.peerId)?.muted,
            deafened: !!transportState.callPeerStates.get(m.peerId)?.deafened,
            badges: callBadges(peerCallStatus(m.peerId, peerIdToDid(m.peerId), code)),
          }
    );
    const channels: SidebarChannels = {
      text,
      voice,
      selectedTextId: openingChannelOf(code) ?? currentChannel(code),
      onSelectChannel: (id) => {
        // A channel picked on a phone is what the user came for: show it.
        sidebarOpen = false;
        void selectChannel(code, id);
      },
      onJoinVoice: (id) => joinRoomVoice(code, id),
    };
    if (!isLegacyArchive(code)) {
      channels.roomNotifyMode = getRoomNotifyMode(code);
      channels.onSetNotify = (id, mode) => {
        // One chat, one setting: the room's, which the header bell sets too.
        // And of a muted room the menu offers the room's.
        if (hasOneChat(text) || getRoomNotifyMode(code) === "muted") setRoomFromSidebar(code, mode ?? "all");
        else setChannelNotifyMode(code, id, mode);
      };
    }
    if (manage) {
      channels.onCreateChannel = (kind, name) => {
        createChannel(code, name, kind)
          .then((made) => {
            // A new text channel opens, the way a new room does.
            if (kind === "text" && activeRoomCode === code) void selectChannel(code, made.id);
          })
          .catch(channelEditFailed);
      };
      channels.onRenameChannel = (kind, id, name) =>
        void renameChannel(code, id, name, kind).catch(channelEditFailed);
      channels.onDeleteChannel = (kind, id) =>
        void deleteChannel(code, id, kind).catch(channelEditFailed);
      channels.onReorderChannels = (kind, order) =>
        void reorderChannels(code, order, kind).catch(channelEditFailed);
    }
    return channels;
  });

  /**
   * A room tile tapped on the rail. On a phone the drawer stays open when
   * the room has channels to pick from; a room with only its chat and call
   * opens straight onto the chat, as before.
   */
  function handleRailSelectRoom(code: string): void {
    const pick =
      channelsAllowedIn(code) &&
      roomHasChannelsToPick(roomChannels(code, "text"), roomChannels(code, "voice"));
    void handleSelectRoom(code, !pick);
  }

  // ── Moving an old room to a secure one (room-security/legacy-move.ts) ─────
  const activeLegacyRoom = $derived(
    activeRoomCode && isLegacyArchive(activeRoomCode)
      ? (roomsStore.rooms.find((r) => r.roomCode === activeRoomCode) ?? null)
      : null
  );
  let moveDialogOpen = $state(false);
  let moveBusy = $state(false);
  let moveError = $state<string | null>(null);
  /** Old rooms the popup already opened for this session, on its own. */
  const moveOffered = new Set<string>();

  // Offered once per session when an old room is opened; after that it is
  // the archive banner's button - "check your DMs first" sends the person
  // away, and they must be able to come back to it.
  $effect(() => {
    const room = activeLegacyRoom;
    if (!room || room.movedTo || moveOffered.has(room.roomCode)) return;
    moveOffered.add(room.roomCode);
    moveError = null;
    moveDialogOpen = true;
  });

  const legacyMembers = $derived(
    activeLegacyRoom?.participants.filter((did) => did !== identityStore.did) ?? []
  );

  async function moveLegacyRoom(inviteOthers: boolean): Promise<void> {
    const old = activeLegacyRoom;
    if (!old || moveBusy) return;
    moveBusy = true;
    moveError = null;
    try {
      const secret = newRoomSecret();
      const newCode = deriveRoomKeys(secret).discoveryId;
      // The ordinary join path creates, stores and opens the new room.
      await handleJoin(secret, "", old.name);
      if (activeRoomCode !== newCode) {
        moveError = joinError ?? "Could not create the new room. Try again.";
        return;
      }
      await linkLegacyMove(old.roomCode, newCode);
      await loadRooms();
      // Announce again now the link exists: the name frame carries
      // movedFrom, which is how the other members link their own history.
      announceRoomName(newCode);
      moveDialogOpen = false;
      if (inviteOthers) {
        const text = legacyMoveInviteText(old.name, secureInvitationLink(window.location.origin, secret));
        for (const did of old.participants) {
          if (did === identityStore.did) continue;
          // One at a time, and a failure is one missed invite, not a failed
          // move: the room exists, and the link can still be shared by hand.
          await sendDirectMessage(text, { peerId: did }).catch(() => {});
        }
      }
    } catch (err) {
      moveError = err instanceof Error ? err.message : "Could not move the room.";
    } finally {
      moveBusy = false;
    }
  }

  // An invitation link clicked inside a message joins here, in this tab.
  // Message links open in a new tab, and a second tab of the app only waits
  // behind "open in another tab" - the move DM's link is the case that
  // matters, but any invitation a person pastes into a chat is the same.
  $effect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      let url: URL;
      try { url = new URL(anchor.href); } catch { return; }
      if (url.origin !== window.location.origin || !/^\/r\/?$/.test(url.pathname)) return;
      // A full invitation or a short link; a saved room's own address is not one.
      const parsed = parseJoinInput(url.href);
      if (parsed.kind === "invalid") return;
      e.preventDefault();
      void handleJoin(parsed.code, "");
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  });

  // A lock closes the room and forgets its open channel, and the history
  // entry keeps it.
  $effect(() => {
    if (!activeRoomCode || transportState.roomCode !== activeRoomCode) return;
    noteChannel(activeRoomCode, currentChannel(activeRoomCode));
  });

  // Tell the transport what is actually on screen; see uiRoomCode.
  $effect(() => {
    transportState.uiRoomCode = activeRoomCode;
    // Opening a conversation answers every notification already sitting in
    // the tray for it. announce.ts clears the ones that arrive WHILE it is
    // open; this is the other half - the pile that built up before the user
    // got here, which otherwise stayed on the lock screen after being read.
    if (activeRoomCode) clearNotificationsFor(activeRoomCode);
  });

  // Mirror everything unread onto the installed app icon and the tab title,
  // so a background tab shows "(3) Awful.chat" at a glance.
  //
  // Summed over the rooms that exist, not over every key in the map: summing
  // the map wholesale meant any entry that was not a room inflated the title
  // while the sidebar, which walks the room list, stayed right - and the two
  // numbers disagreeing is the bug the reader actually notices.
  $effect(() => {
    const rooms = roomsStore.rooms.reduce(
      (sum, room) => sum + (roomsStore.unreadCounts.get(room.roomCode) ?? 0),
      0
    );
    const total = rooms + dmUnreadTotal;
    setBadge(total);
    if (typeof document !== "undefined") {
      // A tab another tab took over holds no live counts - its "(3)" would
      // be stale - so it says why it is quiet instead, beside its favicon
      // (tab-icon.ts), for tab strips too narrow to show the icon clearly.
      document.title = transportState.nodeHeldElsewhere
        ? "(!) Awful.chat"
        : total > 0
          ? `(${total}) Awful.chat`
          : "Awful.chat";
    }
  });
  const dmLatestByPeer = $derived.by(() => {
    const byPeer = new Map<
      string,
      typeof dmInbox extends Map<any, infer V> ? V : never
    >();
    for (const entry of dmInbox.values()) {
      const current = byPeer.get(entry.peerId);
      if (!current || entry.ts > current.ts) byPeer.set(entry.peerId, entry);
    }
    return byPeer;
  });
  const dmUnreadByPeer = $derived.by(() => {
    const byPeer = new Map<string, number>();
    for (const [roomCode, count] of dmUnread) {
      const entry = dmInbox.get(roomCode);
      if (!entry) continue;
      byPeer.set(entry.peerId, (byPeer.get(entry.peerId) ?? 0) + count);
    }
    return byPeer;
  });
  let lockedView = $state<"unlock" | "restore">("unlock");
  let sidebarOpen = $state(false);
  let joinError = $state<string | null>(null);
  let createJoinOpen = $state(false);
  let phonebookOpen = $state(false);
  let isMobile = $state(false);
  let incomingSharedFiles = $state<File[]>([]);
  let incomingSharedText = $state("");

  $effect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 639px)");
    const update = () => {
      isMobile = media.matches;
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  });

  async function consumeSharedIfPresent() {
    const guard = captureSessionGuard();
    const payload = await consumeLatestSharedPayload();
    guard();
    if (!payload) return;
    incomingSharedFiles = payload.files;
    incomingSharedText = payload.text ?? payload.url ?? "";
    history.replaceState(history.state, "", "/app");
  }

  /** Bumped per join so a failed one only backs out if nothing newer ran. */
  let joinSeq = 0;
  /** Bumped per pending room opened, and by a lock, which calls that off. */
  let joinRun = 0;
  /** Bumped per DM chosen, which is newer than a room still to be opened. */
  let selectDmSeq = 0;
  let pairingController: AbortController | undefined;
  $effect(() => () => pairingController?.abort());

  // A join that failed only because the relay was not up yet - a browser
  // starting with the tab restored - is retried once it is. Before, the room
  // was dropped and nothing brought it back when the relay came up.
  let awaitingRelay = $state<{ roomCode: string; roomName?: string } | null>(null);
  $effect(() => {
    if (!transportState.relayConnected || !awaitingRelay) return;
    const { roomCode, roomName } = awaitingRelay;
    awaitingRelay = null;
    untrack(() => void handleJoin(roomCode, "", roomName));
  });

  async function handleJoin(
    roomCode: string,
    _displayName: string,
    roomName?: string
  ) {
    const guard = captureSessionGuard();
    joinError = null;
    pendingDm = null;
    const current = () => {
      try { guard(); return seq === joinSeq; } catch { return false; }
    };
    const seq = ++joinSeq;
    pairingController?.abort();
    awaitingRelay = null;
    const parsed = parseJoinInput(roomCode);
    if (parsed.kind === "pairing") {
      const controller = new AbortController();
      pairingController = controller;
      try {
        requireRoomSecurityRelease();
        roomCode = await joinInvitationPairing(parsed.code, controller.signal);
        if (!current()) return;
        if (seq !== joinSeq || controller.signal.aborted) return;
      } catch (err) {
        if (current()) joinError = err instanceof Error ? err.message : "Pairing failed";
        return;
      }
    } else if (parsed.kind === "room") roomCode = parsed.code;
    if (roomCode.startsWith("r2_")) {
      try {
        requireRoomSecurityRelease();
        const imported = await storeSecureInvitation(roomCode, roomName);
        if (!current()) return;
        if (seq !== joinSeq) return;
        // Nothing to take out of the address: an incoming link left it as the
        // page loaded (main.ts), and a pasted one never was there. The entry
        // stays the place it stands for - the room this was joined from.
        roomCode = imported.roomCode;
      } catch (err) {
        if (current()) joinError = err instanceof Error ? err.message : "Invalid room invitation";
        return;
      }
    }
    const known =
      roomName || roomsStore.rooms.find((r) => r.roomCode === roomCode)?.name;
    const label = known || roomCode;
    // Switch the view on the click, not after the join: from /app nothing on
    // screen changed until history was decrypted, the roster read and the
    // profile broadcast, and the chat view's own "Connecting..." overlay
    // could not show because the chat view was not mounted yet. Now the
    // sidebar highlights, the pane mounts, and the overlay covers it until
    // the room is open. A join that fails backs the view out again.
    const prev = {
      roomCode: activeRoomCode,
      roomName: activeRoomName,
      dmPeerId: activeDmPeerId,
    };
    activeRoomCode = roomCode;
    activeRoomName = label;
    activeDmPeerId = null;
    sidebarView = "rooms";
    const backOut = () => {
      if (!current()) return;
      activeRoomCode = prev.roomCode;
      activeRoomName = prev.roomName;
      activeDmPeerId = prev.dmPeerId;
    };
    try {
      if (!(await joinRoom(roomCode))) {
        if (current() && !transportState.relayConnected) awaitingRelay = { roomCode, roomName: known || undefined };
        backOut();
        return;
      }
      if (!current()) return;
      activeRoomCode = roomCode;
      activeRoomName = label;
      activeDmPeerId = null;
      sidebarView = "rooms";
      if (isLegacyArchive(roomCode)) {
        showPlace(roomPlace(roomCode));
        return;
      }
      transportState.roomName = label;
      await saveRoom(roomCode, label, guard);
      if (!current()) return;
      // The stored name, which a member's announcement may have updated
      // while the room was opening. Then ours goes out with when it was
      // chosen: anyone on an older name takes it, anyone on a newer one
      // answers with theirs, and a placeholder is never sent (room-name.ts).
      const saved = roomsStore.rooms.find((r) => r.roomCode === roomCode);
      if (saved && isChosenName(saved)) {
        activeRoomName = saved.name;
        transportState.roomName = saved.name;
      }
      announceRoomName(roomCode);
      showPlace(roomPlace(roomCode, currentChannel(roomCode)));
    } catch (err) {
      if (!current()) return;
      backOut();
      joinError = err instanceof Error ? err.message : String(err);
    }
  }

  function handleLeave() {
    ++joinSeq;
    pairingController?.abort();
    awaitingRelay = null;
    leaveRoom();
    activeRoomCode = null;
    activeRoomName = "";
    activeDmPeerId = null;
    history.pushState({}, "", "/app");
  }

  async function handleCloseDmView() {
    activeRoomCode = null;
    activeRoomName = "";
    activeDmPeerId = null;
    transportState.chatMode = "room";
    transportState.activeDmPeerId = null;
    transportState.roomName = "";
    await refreshDmRooms();
    history.pushState({}, "", "/app");
  }

  async function handleRemoveRoom(code?: string) {
    const owner = drafts;
    if (!code) code = activeRoomCode!;
    await removeRoomCompletely(code);
    if (owner !== drafts) return;
    drafts.forget(code);
    if (activeRoomCode === code) {
      handleLeave();
    }
  }

  // What the user did on a NOTIFICATION - clicked it, or typed an inline
  // reply on Android - lands here. The service worker wrote the intent to
  // IndexedDB (the app may have been closed or locked at the time); this
  // drains it: navigate to the conversation, and send the reply through the
  // exact same path the composer uses.
  let drainingIntents = false;
  async function drainNotifyIntents_() {
    if (drainingIntents || !identityStore.isUnlocked) return;
    drainingIntents = true;
    try {
      const guard = captureSessionGuard();
      const { drainNotifyIntents, keepDroppedReplyDraft, intentChannel } = await import(
        "$lib/notify-intents"
      );
      guard();
      const intents = await drainNotifyIntents(guard);
      for (const it of intents) {
        guard();
        if (it.dmPeerDid) await handleSelectDm(it.dmPeerDid);
        else await handleSelectRoom(it.roomCode);
        guard();
        // The channel the notification was about (announce.ts) is the one
        // opened, and the one a reply goes into: the room alone would send
        // it into whichever channel the room was last left on. False when
        // that channel is gone, and then the reply is kept as a draft.
        const channel = intentChannel(it);
        const inChannel =
          channel === undefined ||
          (transportState.roomCode === it.roomCode && (await selectChannel(it.roomCode, channel)));
        if (it.kind === "reply" && it.text.trim()) {
          const { sendMessage } = await import(
            "$lib/transport/transport.svelte"
          );
          guard();
          // sendMessage targets whatever conversation is ACTIVE, and the
          // select above can be superseded (the user clicked elsewhere
          // mid-drain, or the DM open lost a race and returned early).
          // Verify the active conversation IS the intent's target before
          // sending - a reply must never land in the wrong chat.
          const activeDmDid =
            peerIdToDid(transportState.activeDmPeerId ?? "") ||
            transportState.activeDmPeerId;
          const onTarget = it.dmPeerDid
            ? transportState.chatMode === "dm" && activeDmDid === it.dmPeerDid
            : transportState.chatMode !== "dm" &&
              transportState.roomCode === it.roomCode &&
              inChannel &&
              (channel === undefined || currentChannel(it.roomCode) === channel);
          if (!onTarget) {
            console.warn("[notify] reply skipped: conversation changed");
            // Not thrown away: it becomes the draft the composer prefills
            // the next time that conversation is opened. Somebody typed it.
            keepDroppedReplyDraft(it.roomCode, it.text);
            continue;
          }
          await sendMessage(it.text.trim(), { expectedRoom: it.roomCode, channel });
        }
      }
    } catch (err) {
      console.warn("[notify] intent drain failed:", err);
    } finally {
      drainingIntents = false;
    }
  }

  $effect(() => {
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return;
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === "notify-intent") void drainNotifyIntents_();
      // A notification click can also mean "there is mail waiting". The
      // worker has no transport of its own, so it asks the page to collect.
      if (e.data?.type === "mailbox-collect") {
        void import("$lib/transport/mailbox.svelte")
          .then(({ collectMailbox }) => collectMailbox())
          .catch(() => {});
      }
    };
    const onFocus = () => void drainNotifyIntents_();
    navigator.serviceWorker.addEventListener("message", onMsg);
    window.addEventListener("focus", onFocus);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMsg);
      window.removeEventListener("focus", onFocus);
    };
  });

  async function handleSelectRoom(code: string, closeDrawer = true) {
    const room = roomsStore.rooms.find((r) => r.roomCode === code);
    // Always go through the token-claiming join, even for the room already
    // on screen: the fast paths skipped the claim, so a second quick click
    // during an in-flight switch either no-opped or wrote view state that
    // the losing join later contradicted. Last click wins, by construction.
    // The drawer closes on the tap, not once the room is open.
    if (closeDrawer) sidebarOpen = false;
    await handleJoin(code, "", room?.name);
    activeDmPeerId = null;
    sidebarView = "rooms";
  }

  /**
   * Take the user back to the call they are in. The call survives navigating
   * away - only the stage unmounts, because it is gated on the conversation on
   * screen being the call's - so getting back is pure navigation. Nothing is
   * rejoined.
   */
  async function returnToCall(): Promise<void> {
    const code = transportState.callRoomCode;
    if (!code) return;
    if (code.startsWith("dm-")) {
      const peer = roomsStore.dmRooms.find(
        (r) => r.roomCode === code
      )?.participantDid;
      if (peer) await handleSelectDm(peer);
      return;
    }
    await handleSelectRoom(code);
  }

  $effect(() => {
    if (!uiState.returnToCallRequested) return;
    uiState.returnToCallRequested = false;
    void returnToCall();
  });

  // First half of a jump-to-message: get the right conversation on screen.
  // ChatView does the scrolling and clears the request - not here, or the
  // scroll target would be gone before the history rendered.
  $effect(() => {
    const jump = uiState.jumpToMessage;
    if (!jump || transportState.roomCode === jump.roomCode) return;
    if (jump.roomCode.startsWith("dm-")) {
      const peer = roomsStore.dmRooms.find(
        (r) => r.roomCode === jump.roomCode
      )?.participantDid;
      if (peer) void handleSelectDm(peer);
      else uiState.jumpToMessage = null;
      return;
    }
    void handleSelectRoom(jump.roomCode);
  });

  /**
   * Promote the floating panel's conversation to the full DMs view. The panel
   * closes: leaving it open over the same conversation would show it twice.
   */
  async function expandDmPanel(peerId: string): Promise<void> {
    closeDmPanel();
    await handleSelectDm(peerId);
  }

  function dmTitleFor(peerId: string): string {
    const did = peerIdToDid(peerId);
    return (
      roomsStore.phonebook.find(
        (p) => p.peerId === peerId || p.did === peerId
      )?.nickname ||
      transportState.peerNames.get(did) ||
      transportState.peerNames.get(peerId) ||
      dmLatestByPeer.get(peerId)?.nickname ||
      peerId.slice(0, 12)
    );
  }

  /**
   * The channel the history entry was left on, picked before its room opens
   * so that its page is the one read. One deleted since changes nothing.
   */
  function pickChannelOfPlace(code: string): void {
    const channel = channelOfPlace(code);
    if (channel !== null) void selectChannel(code, channel);
  }

  /** A DM by its stored conversation: one deleted or blocked opens nothing. */
  async function openDmByCode(code: string): Promise<void> {
    const peer = roomsStore.dmRooms.find((r) => r.roomCode === code)?.participantDid;
    if (peer) return openDm(peer);
    history.replaceState({}, "", "/app");
    showStartScreen();
  }

  async function handleSelectDm(peerId: string): Promise<void> {
    if (!identityStore.isUnlocked) return;
    const seq = joinSeq;
    const dmSeq = ++selectDmSeq;
    awaitingRelay = null;
    pendingDm = null;
    if (_transport.selfId()) return openDm(peerId);
    // No node to open it with yet, as right after an unlock: once there is.
    await loadRooms().catch(() => {});
    if (seq !== joinSeq || dmSeq !== selectDmSeq || !identityStore.isUnlocked) return;
    const did = peerIdToDid(peerId) || peerId;
    pendingDm = roomsStore.dmRooms.find((r) => r.participantDid === did)?.roomCode ?? null;
    openingDm =
      pendingDm !== null && !activeRoomCode && !transportState.error && !transportState.nodeHeldElsewhere;
  }

  async function openDm(peerId: string) {
    // A superseded open (user clicked something else meanwhile) must not
    // write view state for the conversation it lost.
    if (!(await openDmConversation(peerId))) return;
    const resolvedPeerId = transportState.activeDmPeerId;
    if (!resolvedPeerId) return;
    // Normalize to DID since dmInbox uses participantDid which is always a DID
    const normalizedPeerId = peerIdToDid(resolvedPeerId) || resolvedPeerId;
    // After openDmConversation, the roomCode is set in transportState
    activeRoomCode =
      transportState.roomCode ??
      dmLatestByPeer.get(normalizedPeerId)?.roomCode ??
      (await dmConversationCodeFor(normalizedPeerId));
    activeRoomName = dmTitleFor(normalizedPeerId);
    transportState.roomName = activeRoomName;
    activeDmPeerId = normalizedPeerId;
    sidebarView = "dms";
    sidebarOpen = false;
    showPlace(activeRoomCode ? dmPlace(activeRoomCode) : {});
    await refreshDmRooms();
    const dmCode = activeRoomCode;
    if (!dmCode) return;
    const latest = await getLastMessage(dmCode);
    if (latest && activeRoomCode === dmCode) {
      await markSeenForDm(dmCode, latest.lamport);
    }
  }

  async function markSeenForDm(
    roomCode: string,
    lamport: number
  ): Promise<void> {
    await markRoomSeen(roomCode, lamport);
    const next = new Map(dmUnread);
    next.set(roomCode, 0);
    dmUnread = next;
    const dmRoomIndex = roomsStore.dmRooms.findIndex(
      (r) => r.roomCode === roomCode
    );
    if (dmRoomIndex !== -1) {
      roomsStore.dmRooms[dmRoomIndex] = {
        ...roomsStore.dmRooms[dmRoomIndex],
        lastSeenLamport: Math.max(
          roomsStore.dmRooms[dmRoomIndex].lastSeenLamport ?? 0,
          lamport
        ),
      };
    }
    transportState.dmVersion += 1;
  }

  async function handleRemoveDm(peerId: string) {
    const owner = drafts;
    const code = activeDmPeerId === peerId ? activeRoomCode : dmLatestByPeer.get(peerId)?.roomCode;
    if (activeDmPeerId === peerId && isDmActive) {
      await handleCloseDmView();
    }
    if (owner !== drafts) return;
    await removeDmConversation(peerId);
    if (owner !== drafts) return;
    if (code && dmPanel.roomCode === code) closeDmPanel();
    if (code) drafts.forget(code);
    await refreshPhonebook();
    await refreshDmRooms();
    dmPreviews.delete(peerId);
    dmPreviews = new Map(dmPreviews);
    const nextInbox = new Map(dmInbox);
    for (const [roomCode, entry] of dmInbox) {
      if (entry.peerId === peerId) nextInbox.delete(roomCode);
    }
    dmInbox = nextInbox;
    const nextUnread = new Map(dmUnread);
    for (const [roomCode, entry] of dmInbox) {
      if (entry.peerId === peerId) nextUnread.delete(roomCode);
    }
    dmUnread = nextUnread;
    if (activeDmPeerId === peerId) {
      activeDmPeerId = null;
      activeRoomCode = null;
      activeRoomName = "";
      transportState.roomName = "";
    }
  }

  async function handleAddToPhonebook(peerId: string) {
    await addToPhonebook(peerId);
    await refreshPhonebook();
    await refreshDmRooms();
  }

  async function handleRemoveFromPhonebook(peerId: string) {
    await removeFromPhonebook(peerId);
    await refreshPhonebook();
    await refreshDmRooms();
  }

  function openCreateJoin() {
    createJoinOpen = true;
  }

  let paletteOpen = $state(false);

  // Anything outside this tree asks for the palette through uiState, the same
  // way it asks for the settings dialog.
  $effect(() => {
    if (!uiState.paletteOpenRequested) return;
    uiState.paletteOpenRequested = false;
    if (identityStore.isUnlocked) paletteOpen = true;
    // A refused request must not leave its query for the next Cmd/Ctrl+K.
    else uiState.paletteQuery = null;
  });

  // Keep app discovery live after navigating away and unmounting the stage.
  $effect(() => {
    const room = transportState.inCall ? transportState.callRoomCode : null;
    refreshCallTiles(room, room ? callPeople(room) : undefined);
    if (room) return onCardStateChange(() => refreshCallTiles(room));
  });

  // Build the common PiP roster and held camera speaker. All three PiP paths
  // consume this scene using the stage's shared preferences and layout helpers.

  // Ticking clock: updates every 250ms while in call.
  let tickingNow = $state(0);
  let clockInterval: ReturnType<typeof setInterval> | null = null;

  $effect(() => {
    if (!transportState.inCall) {
      if (clockInterval) {
        clearInterval(clockInterval);
        clockInterval = null;
      }
      return;
    }
    if (!clockInterval) {
      tickingNow = performance.now();
      clockInterval = setInterval(() => {
        tickingNow = performance.now();
      }, 250);
    }
    return () => {
      if (clockInterval) {
        clearInterval(clockInterval);
        clockInterval = null;
      }
    };
  });

  // Previous spotlight ID, for fallback (rule 4).
  let spotlightPrevious = $state<string | null>(null);

  // Build tiles with the unified builder and track start times.
  const tiles = $derived.by<SpotlightTile[]>(() => {
    const id = selfId();
    const callState: CallState = {
      participants: transportState.participants,
      localCameraStream: transportState.localCameraStream,
      localScreenStream: transportState.localScreenStream,
      cameraOff: transportState.cameraOff,
      watchingTransmissions: transportState.watchingTransmissions,
      selfId: id,
      trackStartTimes,
    };
    return [...buildTilesWithTracking(callState), ...callTilesState.tiles.map((tile) => ({
      id: `plugin-${tile.pluginId}-${tile.cardId}`,
      kind: "plugin" as const,
      isLocal: false,
      peerId: `plugin:${tile.pluginId}`,
      videoTrack: null,
    }))];
  });

  function callDisplayName(tile: SpotlightTile): string {
    if (tile.kind === "plugin") {
      const id = tile.peerId.slice("plugin:".length);
      return getManifest(id)?.name ?? id;
    }
    const room = transportState.callRoomCode;
    if (tile.isLocal) return getScopedProfile(room?.startsWith("rd2_") ? room : null).nickname || "You";
    const did = peerIdToDid(tile.peerId) || tile.peerId;
    const scoped = room?.startsWith("rd2_") ? transportState.peerRoomProfiles.get(room)?.get(did) : undefined;
    return scoped?.nickname || transportState.peerNames.get(did) || transportState.peerNames.get(tile.peerId) || tile.peerId.slice(0, 8);
  }

  // Calculate spotlight.
  const spotlightTileId = $derived(
    spotlight(
      filterCallTiles(tiles, callLayoutPrefs).filter((tile) => tile.kind === "camera"),
      null,
      null,
      speakers,
      spotlightPrevious,
      tickingNow
    )
  );

  const spotlightTile = $derived(tiles.find((t) => t.id === spotlightTileId));

  // Update the previous spotlight when it changes.
  $effect(() => {
    spotlightPrevious = spotlightTileId;
  });

  // Update the public spotlight store for the panel and PiP to read.
  $effect(() => {
    spotlightStore.tiles = tiles;
    spotlightStore.spotlightTileId = spotlightTileId;
    spotlightStore.spotlightTile = spotlightTile ?? null;
  });

  // Bind the PiP video element to the spotlight track.
  let pipVideoElement: HTMLVideoElement | null = $state(null);
  $effect(() => {
    spotlightStore.pipVideoElement = pipVideoElement;
  });

  const hasPipVideo = $derived(filterCallTiles(tiles, callLayoutPrefs).some((tile) => !!tile.videoTrack));
  $effect(() => {
    setPipLayout(transportState.inCall ? {
      tiles: tiles.map((tile) => ({ ...tile, label: callDisplayName(tile) })),
      prefs: { ...callLayoutPrefs },
      pin: callFocus.pinnedTileId,
      speaker: spotlightTileId,
      speaking: new Set(speakers.speaking),
      lastSpokeAt: new Map(speakers.lastSpokeAt),
    } : null, (peers) => { spotlightStore.pipCameraPeers = peers; });
  });

  $effect(() => {
    if (!transportState.inCall) return;
    return () => {
      setPipLayout(null, (peers) => { spotlightStore.pipCameraPeers = peers; });
      void exitBrowserPip();
    };
  });

  // Popped-out tiles follow the call from here rather than from the stage:
  // this tile list is live whichever room the view is on, so a share in its
  // own window keeps its track while the stage is not mounted. Leaving the
  // call closes them all - the local camera tile outlives the call in
  // `tiles`, and its window must not.
  $effect(() => {
    if (!transportState.inCall) {
      closeAllPopouts();
      return;
    }
    syncPopouts(tiles, (tile) =>
      callDisplayName(tile)
    );
  });

  // Wire up browser PiP event handlers on the video element.
  $effect(() => {
    if (!pipVideoElement) return;
    const onEnter = () => {
      callPipPanel.browserPip = true;
    };
    const onLeave = () => {
      callPipPanel.browserPip = false;
    };
    pipVideoElement.addEventListener("enterpictureinpicture", onEnter);
    pipVideoElement.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      pipVideoElement?.removeEventListener("enterpictureinpicture", onEnter);
      pipVideoElement?.removeEventListener("leavepictureinpicture", onLeave);
    };
  });

  // Wire up Media Session auto-PiP handler (for Chromium tab switch).
  // When the browser's Media Session initiates PiP, this handler is called.
  // Only with the automatic setting on; the PiP button works either way.
  $effect(() => {
    setOnPictureInPictureEnter(
      autoBrowserPipHandler({
        auto: displayPrefs.callPip,
        inCall: transportState.inCall,
        hasPipElement: !!pipVideoElement,
        hasVideo: () => hasPipVideo,
        poppedOut: () => poppedOut.size > 0,
        onReturn: () => void returnToCall(),
      }),
    );
  });

  // The palette cannot navigate on its own: this component owns activeRoomCode,
  // the history push, and the room-name broadcast. Reproducing that inside the
  // palette would fork the join path, so it delegates back here.
  //
  // activeRoomCode is a getter, not a snapshot, or the palette would read a
  // stale room for the whole time it is mounted.
  const paletteHost: PaletteHost = {
    get activeRoomCode() {
      return activeRoomCode;
    },
    openRoom: (code) => void handleSelectRoom(code),
    joinRoomByCode: (code) => void handleJoin(code, ""),
    openDm: (peerId) => void handleSelectDm(peerId),
    removeRoom: (code) => void handleRemoveRoom(code),
    openCreateJoin,
    get channels() {
      return sidebarChannels;
    },
  };

  // Manifest shortcut: long-press the installed icon > "New room".
  // The param is stripped so a later reload does not reopen the dialog.
  $effect(() => {
    if (!identityStore.isUnlocked) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") !== "1") return;
    createJoinOpen = true;
    params.delete("new");
    const query = params.toString();
    // The entry's state is the place open: kept, as is the rest of the url.
    history.replaceState(
      history.state,
      "",
      window.location.pathname +
        (query ? `?${query}` : "") +
        window.location.hash
    );
  });

  async function handleJoinFromModal(
    roomCode: string,
    displayName: string,
    roomName?: string
  ) {
    await handleJoin(roomCode, displayName, roomName);
    createJoinOpen = false;
    sidebarOpen = false;
  }

  function clearIncomingShared() {
    incomingSharedFiles = [];
    incomingSharedText = "";
  }

  function handleHashChange(event: HashChangeEvent) {
    // Fragment navigation can emit popstate before hashchange. If popstate
    // already consumed/replaced this URL, don't clear its pending invitation.
    if (event.newURL === window.location.href) handlePopState();
  }

  /** Leaves a place to be opened at the next unlock. */
  function park(place: { room: string | null; dm: string | null }): void {
    pendingRoomCode = place.room;
    parkedRoom.code = place.room;
    pendingDm = place.dm;
    openingDm = pendingDm !== null && !transportState.error && !transportState.nodeHeldElsewhere;
  }

  // A lock takes the room out of the transport. Left on screen, the unlock
  // showed a room nothing had joined, under its raw id. Closed here instead,
  // it is opened again at the unlock as a reload opens it - and so is a room
  // still opening or waiting for the relay, which the history entry does not
  // name yet, and an invitation whose join the lock cut short.
  $effect(() =>
    onIdentityLock(() => {
      if (!identityStore.isUnlocked) return;
      const onScreen = activeDmPeerId || activeRoomCode?.startsWith("dm-") ? null : activeRoomCode;
      const opening = awaitingRelay?.roomCode ?? onScreen;
      ++joinRun;
      joiningRoom = false;
      showStartScreen();
      park(placeToReopen(opening));
    })
  );

  function handlePopState() {
    const code = consumeRoomLocation() ?? roomOfPlace();
    const dm = code ? null : dmOfPlace();
    pendingDm = null;
    if (!identityStore.isUnlocked) {
      park({ room: code, dm });
      return;
    }
    // Gone elsewhere than what this tab was opened for.
    parkedRoom.code = null;
    if (dm) {
      if (dm === activeRoomCode && transportState.roomCode === dm) return;
      ++joinSeq;
      awaitingRelay = null;
      if (_transport.selfId()) void openDmByCode(dm);
      else {
        showStartScreen();
        pendingDm = dm;
      }
      return;
    }
    // The entry is the truth: even if the view already names this room, the
    // transport can be elsewhere (a DM opened underneath) - re-join then.
    if (code && (code !== activeRoomCode || transportState.roomCode !== code)) {
      const room = roomsStore.rooms.find((r) => r.roomCode === code);
      pickChannelOfPlace(code);
      handleJoin(code, "", room?.name);
    } else if (!code) showStartScreen();
  }

  /** Nothing open, nor about to be: what was still opening is called off. */
  function showStartScreen(): void {
    ++joinSeq;
    pairingController?.abort();
    awaitingRelay = null;
    beginConversationOpen();
    activeRoomCode = null;
    activeRoomName = "";
    activeDmPeerId = null;
    transportState.connecting = false;
    transportState.chatMode = "room";
    transportState.activeDmPeerId = null;
    transportState.roomName = "";
  }

  const myId = $derived(selfId());
  const hasSidebar = $derived(roomsStore.rooms.length > 0);
  // On a phone the sidebar is a closed drawer, and collapsed it is the rail.
  const roomNameInSidebar = $derived(
    !isMobile &&
      !displayPrefs.sidebarCollapsed &&
      sidebarColumn(sidebarView, activeRoomCode, orderedRooms.map((r) => r.roomCode)).kind === "room"
  );
  const isDmActive = $derived(transportState.chatMode === "dm");
  const activeDmRequest = $derived(
    isDmActive &&
      !!activeRoomCode &&
      roomsStore.dmRooms.some(
        (r) => r.roomCode === activeRoomCode && r.request === true
      )
  );
  const dmEntries = $derived.by(() => {
    const map = new Map<
      string,
      {
        peerId: string;
        nickname: string;
        avatarUrl?: string | null;
        addedAt: number;
        inPhonebook: boolean;
        request: boolean;
        blocked?: boolean;
      }
    >();
    // Keyed by every identity form: dmInbox keys are DIDs while entries may
    // be keyed by peerId (or the reverse), and a one-form map made saved
    // contacts look unsaved here.
    const phonebookByPeer = new Map<string, PhonebookEntry>();
    for (const p of roomsStore.phonebook) {
      phonebookByPeer.set(p.peerId, p);
      if (p.did) phonebookByPeer.set(p.did, p);
      const mapped = peerIdToDid(p.peerId);
      if (mapped) phonebookByPeer.set(mapped, p);
    }
    for (const [_, data] of dmInbox) {
      const peerId = data.peerId;
      const pb = phonebookByPeer.get(peerId);
      const did = peerIdToDid(peerId);
      if (!map.has(peerId)) {
        map.set(peerId, {
          peerId,
          nickname:
            transportState.peerNames.get(did) ||
            transportState.peerNames.get(peerId) ||
            pb?.nickname ||
            data.nickname,
          avatarUrl:
            transportState.peerAvatars.get(did) ||
            transportState.peerAvatars.get(peerId) ||
            data.avatarUrl,
          addedAt: data.ts,
          inPhonebook: !!pb,
          request: data.request && !pb,
        });
      }
      // Keep the newest: this used to fill a gap only when nothing was set
      // yet, which pinned the preview to whichever message happened to land
      // first and never moved it again.
      const seen = dmPreviews.get(peerId);
      if (data.text && (!seen || data.ts >= seen.ts)) {
        dmPreviews.set(peerId, { text: data.text, ts: data.ts });
      }
    }
    const listed = [...map.values()].sort((a, b) => {
      const aFav = !!phonebookByPeer.get(a.peerId)?.favorite;
      const bFav = !!phonebookByPeer.get(b.peerId)?.favorite;
      if (aFav !== bFav) return aFav ? -1 : 1;
      return b.addedAt - a.addedAt;
    });
    // Conversations with someone blocked are kept out of the inbox (no
    // reads, no unread), but listed, greyed, so the block can be lifted
    // where the conversation was. Keyed by DID, which every DM path takes.
    const shown = new Set(listed.map((e) => peerIdToDid(e.peerId)));
    for (const room of roomsStore.blockedDmRooms) {
      const did = room.participantDid;
      if (!did || shown.has(did)) continue;
      shown.add(did);
      listed.push({
        peerId: did,
        nickname:
          transportState.peerNames.get(did) ||
          phonebookByPeer.get(did)?.nickname ||
          blocks.entries.find((e) => e.did === did)?.name ||
          did.slice(0, 16),
        avatarUrl: transportState.peerAvatars.get(did) ?? null,
        addedAt: 0,
        inPhonebook: phonebookByPeer.has(did),
        request: false,
        blocked: true,
      });
    }
    return listed;
  });

  /** Block or unblock from a conversation's menu in the DM list. */
  async function handleSetBlocked(peerId: string, block: boolean, shownName?: string) {
    try {
      if (!block) {
        await unblockPerson(peerIdToDid(peerId));
        return;
      }
      const name = dmEntries.find((e) => e.peerId === peerId)?.nickname ?? shownName ?? "";
      await blockPerson(peerId, name);
    } catch (err) {
      console.warn("[block] could not change the block:", err);
    }
  }

  // A blocked person's conversation is set aside, so it does not stay on
  // screen - whichever menu the block came from (DM list, a name in chat,
  // the member list) or a sync that brought it.
  $effect(() => {
    if (!isDmActive || !activeDmPeerId) return;
    if (isBlockedDid(peerIdToDid(activeDmPeerId))) {
      untrack(() => void handleCloseDmView());
    }
  });

  async function toggleFavorite(peerId: string) {
    const existing = roomsStore.phonebook.find((p) => p.peerId === peerId);
    if (!existing) return;
    await putPhonebookEntry({ ...existing, favorite: !existing.favorite });
    await refreshPhonebook();
  }

  /** User-picked nickname color for a contact row, if the peer has one. */
  function colorForPeer(peerId: string): string | undefined {
    if (!displayPrefs.showPeerNicknameColors) return undefined;
    const did = peerIdToDid(peerId);
    return (
      transportState.peerColors.get(peerId) ??
      (did ? transportState.peerColors.get(did) : undefined)
    );
  }

  async function removePhonebookContact(peerId: string) {
    await removeFromPhonebook(peerId);
    await refreshPhonebook();
  }

  const sortedPhonebook = $derived.by(() => {
    return [...roomsStore.phonebook]
      .map((entry) => {
        const did = entry.did || peerIdToDid(entry.peerId);
        return {
          ...entry,
          did,
          nickname:
            transportState.peerNames.get(did) ||
            transportState.peerNames.get(entry.peerId) ||
            dmInbox.get(entry.peerId)?.nickname ||
            entry.nickname,
          avatarUrl:
            transportState.peerAvatars.get(did) ||
            transportState.peerAvatars.get(entry.peerId) ||
            dmInbox.get(entry.peerId)?.avatarUrl ||
            null,
        };
      })
      .sort((a, b) => {
        const favDiff = Number(!!b.favorite) - Number(!!a.favorite);
        if (favDiff !== 0) return favDiff;
        return a.nickname.localeCompare(b.nickname);
      });
  });

  $effect(() => {
    if (!identityStore.isUnlocked) return;
    refreshPhonebook().catch(() => {});
    refreshDmRooms().catch(() => {});
  });

  // A conversation's reads go stale when a row is stored into it, and the
  // list is built again soon after, whatever path stored it.
  $effect(() => {
    const off = onMessageStored((m) => dmReads.noteStored(m.roomCode));
    return () => {
      off();
      dmReads.dispose();
    };
  });

  $effect(() => {
    roomsStore.dmRooms.length;
    // dmVersion bumps once per DM change; depending on messages.length would
    // re-run this for every message in every room. Not the peer name and
    // avatar maps: they are replaced on every profile frame and every room
    // open, and each replacement rebuilt the whole list from storage. Every
    // place that shows a name or an avatar reads those maps first; what this
    // list keeps is the fallback for a peer they lack, which only the stored
    // profile - read here - can supply. dmStored moves soon after rows are
    // stored into a conversation, for the paths that tell the list nothing
    // themselves (dm-inbox-reads.ts).
    transportState.dmVersion;
    dmStored;
    (async () => {
      const run = ++dmBuildRun;
      const alive = () => run === dmBuildRun;
      // Stored profiles only for a peer the live maps do not name yet - and
      // then every peer's, in one read that storage keeps until a profile is
      // written, not two decrypting reads per conversation. Untracked: the
      // maps must not become what this effect runs on.
      const unnamed = untrack(() =>
        roomsStore.dmRooms.some((room) => {
          const peer = room.participantDid;
          return !!peer && !transportState.peerNames.has(peerIdToDid(peer)) &&
            !transportState.peerNames.has(peer);
        })
      );
      const profiles = new Map(
        unnamed
          ? (await getAllPeerProfiles().catch(() => [])).map((p) => [p.did, p])
          : []
      );
      if (!alive()) return;
      // The preview only needs the newest message; loading a full page per
      // room made every keystroke in any conversation a storage sweep. Read
      // only for the conversations that changed (dm-inbox-reads.ts).
      const reads = await dmReads.read(
        roomsStore.dmRooms.filter((room) => room.participantDid),
        alive
      );
      if (!reads || !alive()) return;
      const next = new Map<string, { text: string; ts: number }>();
      const nextInbox = new Map<
        string,
        {
          roomCode: string;
          peerId: string;
          nickname: string;
          avatarUrl: string | null;
          ts: number;
          text: string;
          request: boolean;
        }
      >();
      const unreadNext = new Map<string, number>();

      for (const room of roomsStore.dmRooms) {
        const peerId = room.participantDid;
        if (!peerId) continue;

        const did = peerIdToDid(peerId);
        const read = reads.get(room.roomCode);
        let last = read?.last;

        const activeDid = peerIdToDid(transportState.activeDmPeerId ?? "");
        const roomDid = peerIdToDid(peerId);
        if (transportState.chatMode === "dm" && activeDid === roomDid) {
          const live = transportState.messages.filter(
            (m) => m.roomCode === room.roomCode
          );
          last = live[live.length - 1] ?? last;
        }

        const profile = profiles.get(did);
        // In a DM the only remote sender is the peer, so the newest message
        // carries their DID whenever they spoke last.
        const messageDid =
          last && last.senderId !== selfId() && last.senderName !== "You"
            ? last.senderId
            : undefined;
        const messageProfile = messageDid ? profiles.get(messageDid) : undefined;

        const nickname =
          messageProfile?.nickname ||
          transportState.peerNames.get(did) ||
          transportState.peerNames.get(peerId) ||
          profile?.nickname ||
          peerId.slice(0, 12);
        const avatarUrl =
          messageProfile?.pfpURL ||
          transportState.peerAvatars.get(did) ||
          transportState.peerAvatars.get(peerId) ||
          profile?.pfpURL ||
          null;

        // A DM room is created as soon as somebody is added to the phonebook,
        // so listing every room turned the DMs tab into a copy of the contact
        // list. Only conversations that have been spoken in belong here; the
        // rest are reachable through the phonebook.
        if (!last) continue;

        nextInbox.set(room.roomCode, {
          roomCode: room.roomCode,
          peerId,
          nickname,
          avatarUrl,
          ts: last.timestamp,
          text: previewText(last),
          request: room.request === true,
        });

        if (last) {
          next.set(peerId, {
            text: previewText(last),
            ts: last.timestamp,
          });
        }

        unreadNext.set(room.roomCode, read?.unread ?? 0);
      }

      if (!alive()) return;
      dmPreviews = next;
      dmInbox = nextInbox;
      dmUnread = unreadNext;
    })().catch(() => {});
  });
  const invitation = $derived(incomingCall.pending);
  const alertAllowed = $derived(
    invitation && identityStore.isUnlocked && !doorway.closing && notifyState.dmCallAlerts &&
    !transportState.joiningCall && transportState.callRoomCode !== invitation.roomCode &&
    !isBlockedDid(invitation.did) && !joinedDmCall(invitation.callId) &&
    effectiveNotifyMode(invitation.roomCode) !== "muted"
  );
  // A signed start alone could be a delayed retry. Require the caller's
  // membership-checked live presence in this exact DM as well.
  const ringing = $derived(
    invitation && alertAllowed && [...transportState.callPeerRooms].some(
      ([peer, room]) => room === invitation.roomCode && peerIdToDid(peer) === invitation.did
    ) ? invitation : null
  );
  let answering = $state(false);
  $effect(() => {
    if (invitation && !alertAllowed) dismissCallAlert();
  });
  $effect(() => {
    const call = ringing;
    if (!call) return;
    return () => {
      // Once present, leaving is a hangup, even without an end card.
      if (incomingCall.pending === call) dismissCallAlert();
    };
  });
  $effect(() => {
    if (!ringing || answering || transportState.deafened) return;
    void startRingtone().catch(() => {});
    return stopRingtone;
  });

  async function answerDmCall(call: IncomingCall) {
    if (answering || ringing !== call) return;
    answering = true;
    try {
      if (activeRoomCode !== call.roomCode) await handleSelectDm(call.did);
      if (ringing !== call || activeRoomCode !== call.roomCode ||
          transportState.roomCode !== call.roomCode) return;
      dismissCallAlert();
      if (transportState.inCall) leaveCall();
      await joinCall();
    } catch (error) {
      console.warn("[call] answer failed:", error);
    } finally {
      answering = false;
    }
  }
</script>

{#if ringing && !answering}
  {@const call = ringing}
  {#if activeRoomCode === call.roomCode}
    <div class="fixed top-4 left-1/2 z-50 flex w-max max-w-[95vw] -translate-x-1/2 flex-wrap items-center justify-center gap-3 rounded-xl border bg-background p-3 shadow-lg">
      <span role="status" class="font-mono text-sm">Incoming call</span>
      <div class="flex gap-2">
        <Button variant="outline" onclick={dismissCallAlert}>Dismiss</Button>
        <Button onclick={() => answerDmCall(call)}>
          {transportState.inCall ? "Leave & answer" : "Answer"}
        </Button>
      </div>
    </div>
  {:else}
    <IncomingCallDialog
      name={dmTitleFor(call.did)}
      avatarUrl={transportState.peerAvatars.get(call.did) ||
        dmInbox.get(call.roomCode)?.avatarUrl || dmLatestByPeer.get(call.did)?.avatarUrl}
      inCall={transportState.inCall}
      onDismiss={dismissCallAlert}
      onAnswer={() => answerDmCall(call)}
    />
  {/if}
{/if}

<svelte:window
  onpopstate={handlePopState}
  onhashchange={handleHashChange}
  onkeydown={(e) => {
    // The call binds from Settings. Before the check below: they need no Ctrl.
    const bound = keybindAction(e, keybinds, {
      inCall: transportState.inCall,
      capturing: keybindCapture.action !== null,
      target: e.target,
    });
    if (bound) {
      e.preventDefault();
      if (bound === "mute") toggleMute();
      else toggleDeafen();
      return;
    }

    // Cmd on a Mac, Ctrl elsewhere - never both (platform.ts).
    if (!isShortcutModifier(e) || e.altKey) return;

    // Cmd/Ctrl+F searches the open room (all rooms with Shift, or when no
    // room is open). It shadows the browser's find on purpose: the page
    // only ever holds one page of history, so native find searches almost
    // nothing.
    if (e.key.toLowerCase() === "f") {
      e.preventDefault();
      if (!identityStore.isUnlocked) return;
      openSearch(
        e.shiftKey || !transportState.roomCode ? null : transportState.roomCode
      );
      return;
    }

    if (e.shiftKey) return;
    const key = e.key.toLowerCase();

    // Cmd/Ctrl+K opens the command palette. preventDefault is required even
    // though nothing here claims the key: Firefox maps it to the search bar.
    // Stays enabled on mobile, unlike the sidebar shortcut, because an external
    // keyboard is the whole point of it.
    if (key === "k") {
      e.preventDefault();
      if (!identityStore.isUnlocked) return;
      paletteOpen = !paletteOpen;
      return;
    }

    // Cmd/Ctrl+B collapses the room sidebar. The composer is a plain
    // textarea, so there is no native bold to steal.
    if (key !== "b") return;
    if (isMobile) return;
    e.preventDefault();
    setSidebarCollapsed(!displayPrefs.sidebarCollapsed);
  }}
/>

<QueryClientProvider client={queryClient}>
  <!-- No "loading && !keypair" spinner here, and it must not come back.
       identityStore.loading goes true for EVERY identity operation, not just
       the first load, and keypair stays null right through signup - the
       wizard holds its new keypair locally until the last step. So enrolling
       biometrics mid-signup swapped IdentitySetup out for a spinner and back
       in again, and a remounted IdentitySetup resets to its "entry" step:
       cancelling the authenticator prompt dropped the user back on "create a
       new identity" with the password, mnemonic and keypair they had just
       generated all gone. The genuine first-load spinner is App.svelte's,
       gated on identityStore.initializing, which is what that flag is for. -->
  {#if joiningRoom || (openingDm && identityStore.isUnlocked)}
    <div class="min-h-dvh bg-background flex flex-col items-center justify-center gap-3">
      <div class="w-2 h-2 rounded-full bg-muted-foreground animate-pulse"></div>
      {#if transportState.nodeHeldElsewhere}
        <p class="font-mono text-xs text-muted-foreground">Moving Awful.chat over from your other tab...</p>
      {:else if joiningWithCode}
        <p class="font-mono text-xs text-muted-foreground">Getting the invitation from whoever shared it...</p>
      {/if}
    </div>
  {:else if !identityStore.keypair}
    <IdentitySetup />
  {:else if !identityStore.isUnlocked || doorway.closing}
    {#if lockedView === "restore"}
      <IdentitySetup
        initialStep="restore"
        onCancelToUnlock={() => {
          lockedView = "unlock";
        }}
      />
    {:else}
      <UnlockIdentity
        onRecover={() => {
          lockedView = "restore";
        }}
      />
    {/if}
  {:else}
    <div class="min-h-dvh bg-background text-foreground font-mono flex">
      <RoomSidebar
        rooms={orderedRooms}
        onReorderRooms={(order) => void setRoomOrder(order)}
        onTogglePin={(code) => void toggleRoomPin(code)}
        roomNotifyMode={sidebarRoomNotifyMode}
        onSetRoomNotify={setRoomFromSidebar}
        phonebook={dmEntries}
        {dmPreviews}
        dmUnreadCounts={dmUnreadByPeer}
        {dmUnreadTotal}
        {activeRoomCode}
        {activeDmPeerId}
        view={sidebarView}
        onChangeView={(next) => (sidebarView = next)}
        {liveRoomCodes}
        {roomCalls}
        channels={sidebarChannels}
        unreadCounts={roomsStore.unreadCounts}
        roomActivity={roomsStore.lastActivity}
        isOpen={sidebarOpen}
        onClose={() => (sidebarOpen = false)}
        onSelectRoom={handleRailSelectRoom}
        onSelectDm={handleSelectDm}
        onAddToPhonebook={handleAddToPhonebook}
        onRemoveFromPhonebook={handleRemoveFromPhonebook}
        onRemoveDmConversation={handleRemoveDm}
        onSetBlocked={handleSetBlocked}
        onRemoveRoom={handleRemoveRoom}
        onOpenCreateJoin={openCreateJoin}
        onOpenPhonebook={() => (phonebookOpen = true)}
        collapsed={!isMobile && displayPrefs.sidebarCollapsed}
        onToggleCollapsed={() =>
          // A phone has no rail to collapse to (`collapsed` is forced off
          // there), so the button closes the slide-over instead.
          isMobile
            ? (sidebarOpen = false)
            : setSidebarCollapsed(!displayPrefs.sidebarCollapsed)}
      />
      <div class="flex-1 min-w-0">
        {#if activeRoomCode}
          {#if isLegacyArchive(activeRoomCode)}
            <LegacyArchive
              roomCode={activeRoomCode}
              roomName={activeRoomName}
              moved={!!activeLegacyRoom?.movedTo}
              onMove={() => { moveError = null; moveDialogOpen = true; }}
              onOpenMoved={() => void handleJoin(activeLegacyRoom!.movedTo!, "")}
              onLeave={handleLeave}
              onOpenSidebar={hasSidebar ? () => (sidebarOpen = true) : undefined}
            />
          {:else}
          {#key drafts}
          <ChatView
            {drafts}
            roomCode={activeRoomCode}
            roomName={transportState.roomName || activeRoomName}
            nameInSidebar={roomNameInSidebar}
            selfId={myId}
            onLeave={() =>
              isDmActive && activeDmPeerId
                ? handleRemoveDm(activeDmPeerId)
                : handleRemoveRoom()}
            onOpenSidebar={hasSidebar ? () => (sidebarOpen = true) : undefined}
            onOpenDm={handleSelectDm}
            dmRequest={activeDmRequest}
            onAcceptDmRequest={() => {
              if (activeDmPeerId) void acceptDmRequest(activeDmPeerId);
            }}
            {incomingSharedFiles}
            {incomingSharedText}
            onConsumeIncomingShared={clearIncomingShared}
          />
          {/key}
          {/if}
        {:else}
          {#if incomingSharedFiles.length > 0 || incomingSharedText}
            <Dialog.Root
              open={incomingSharedFiles.length > 0 || !!incomingSharedText}
            >
              <Dialog.Portal>
                <Dialog.Overlay
                  class="fixed inset-0 z-40 bg-black/50 "
                />
                <Dialog.Content
                  class="fixed left-1/2 top-1/2 z-50 w-[90vw] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-4 shadow-lg"
                >
                  {#if incomingSharedText && incomingSharedFiles.length === 0}
                    <Dialog.Title class="font-mono text-base font-semibold">
                      Sending text
                    </Dialog.Title>
                  {:else if incomingSharedFiles.length > 0}
                    <Dialog.Title class="font-mono text-base font-semibold">
                      Sending {incomingSharedFiles.length} file{incomingSharedFiles.length ===
                      1
                        ? ""
                        : "s"}
                    </Dialog.Title>
                  {/if}

                  {#if roomsStore.rooms.length > 0}
                    <div class="mt-4 flex flex-col gap-2">
                      {#each roomsStore.rooms as room (room.roomCode)}
                        <button
                          type="button"
                          class="flex items-center justify-between rounded-md border border-border bg-card px-3 py-2 text-sm font-mono text-foreground hover:bg-muted cursor-pointer"
                          onclick={() => handleSelectRoom(room.roomCode)}
                        >
                          <span class="font-medium"
                            >{room.name || room.roomCode}</span
                          >
                          <span class="text-xs text-muted-foreground"
                            >{room.roomCode.slice(0, 8)}...</span
                          >
                        </button>
                      {/each}
                    </div>
                  {:else}
                    <p class="mt-4 text-sm text-muted-foreground">
                      No rooms available. Join or create a room first.
                    </p>
                  {/if}
                  <Tip text="Close" ignoreNonKeyboardFocus>
                    {#snippet children(tipProps)}
                      <Dialog.Close
                        {...tipProps}
                        aria-label="Close"
                        class="absolute right-2 top-3 size-8 grid place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      >
                        <X class="size-4" />
                      </Dialog.Close>
                    {/snippet}
                  </Tip>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
          {/if}
          <RoomCreateJoin
            welcome={roomsStore.loaded && roomsStore.rooms.length === 0}
            toggleSidebar={() => {
              sidebarOpen = !sidebarOpen;
            }}
            onJoin={handleJoin}
            error={joinError}
          />
        {/if}
      </div>

      {#if activeLegacyRoom && !activeLegacyRoom.movedTo}
        <MoveLegacyRoomDialog
          bind:open={moveDialogOpen}
          roomName={activeLegacyRoom.name}
          memberCount={legacyMembers.length}
          busy={moveBusy}
          error={moveError}
          onMove={(invite) => void moveLegacyRoom(invite)}
          onCheckDms={() => {
            moveDialogOpen = false;
            sidebarView = "dms";
            sidebarOpen = true;
          }}
          onClose={() => (moveDialogOpen = false)}
        />
      {/if}

      <Dialog.Root bind:open={createJoinOpen}>
        <Dialog.Portal>
          <Dialog.Overlay
            class="fixed inset-0 z-40 bg-black/50 "
          />
          <!-- Capped to the screen and scrolling: a translate-centred box
               taller than the viewport cannot be scrolled back to its top. -->
          <Dialog.Content
            aria-label="Create or join a room"
            class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[calc(100%-2rem)] max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-xl"
          >
            <RoomCreateJoin inDialog onJoin={handleJoinFromModal} error={joinError} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  {/if}

  {#if isMobile}
    <Drawer
      open={phonebookOpen}
      onOpenChange={(v) => (phonebookOpen = v)}
      direction="bottom"
    >
      <DrawerContent class="bg-card text-card-foreground overflow-hidden h-2/3">
        <DrawerHeader class="px-4 py-3 border-b border-border shrink-0">
          <DrawerTitle class="m-auto font-semibold flex items-center gap-2">
            <Users class="size-4 text-muted-foreground" />
            Phonebook
          </DrawerTitle>
        </DrawerHeader>
        <div
          class="flex-1 p-3 overflow-y-auto space-y-2 min-h-50 {sortedPhonebook.length === 0
            ? 'flex flex-col'
            : ''}"
        >
          {#if sortedPhonebook.length === 0}
            <div
              class="flex flex-1 flex-col items-center justify-center text-muted-foreground"
            >
              <Notebook class="size-12 mb-2 opacity-50" />
              <p class="text-sm">No contacts yet</p>
            </div>
          {:else}
            <!-- Starred Contacts -->
            {@const starred = sortedPhonebook.filter((e) => e.favorite)}
            {@const regular = sortedPhonebook.filter((e) => !e.favorite)}

            {#if starred.length > 0}
              <div
                class="select-none px-2 py-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider font-mono"
              >
                Starred
              </div>
              {#each starred as entry (entry.peerId)}
                <div
                  class="flex items-center gap-2 rounded-md border border-border p-2 group hover:bg-accent/50 transition-colors"
                >
                  <div
                    class="size-8 rounded-full overflow-hidden bg-secondary text-secondary-foreground text-xs font-semibold font-mono flex items-center justify-center shrink-0"
                    style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                  >
                    {#if entry.avatarUrl}
                      <GifImage
                        src={entry.avatarUrl}
                        alt={entry.nickname}
                        class="size-full object-cover"
                        animate="hover"
                      />
                    {:else}
                      <span class="initial">{(entry.nickname || "?").charAt(0).toUpperCase()}</span>
                    {/if}
                  </div>
                  <button
                    class="min-w-0 flex-1 text-left"
                    onclick={() => {
                      phonebookOpen = false;
                      const contactId = entry.did || entry.peerId;
                      handleSelectDm(contactId);
                    }}
                  >
                    <div
                      class="truncate text-sm font-medium"
                      style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                    >
                      {entry.nickname}
                    </div>
                    <div class="truncate text-xs text-muted-foreground">
                      {entry.peerId.slice(0, 16)}
                    </div>
                  </button>
                  <Tip text="Remove from favorites">
                    {#snippet children(props)}
                  <button
                    {...props}
                    class="size-8 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer"
                    onclick={() => toggleFavorite(entry.peerId)}
                  >
                    <Star class="size-4 text-yellow-500 fill-yellow-500" />
                  </button>
                    {/snippet}
                  </Tip>
                  <Tip text="Remove contact">
                    {#snippet children(props)}
                  <button
                    {...props}
                    class="size-8 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer"
                    onclick={() => removePhonebookContact(entry.peerId)}
                    aria-label="Remove contact"
                  >
                    <Trash2 class="size-4 text-destructive" />
                  </button>
                    {/snippet}
                  </Tip>
                </div>
              {/each}
            {/if}

            <!-- Regular Contacts -->
            {#if regular.length > 0}
              {#if starred.length > 0}
                <div
                  class="select-none px-2 py-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider font-mono mt-4"
                >
                  Contacts
                </div>
              {/if}
              {#each regular as entry (entry.peerId)}
                <div
                  class="flex items-center gap-2 rounded-md border border-border p-2 group hover:bg-accent/50 transition-colors"
                >
                  <div
                    class="size-8 rounded-full overflow-hidden bg-secondary text-secondary-foreground text-xs font-semibold font-mono flex items-center justify-center shrink-0"
                    style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                  >
                    {#if entry.avatarUrl}
                      <GifImage
                        src={entry.avatarUrl}
                        alt={entry.nickname}
                        class="size-full object-cover"
                        animate="hover"
                      />
                    {:else}
                      <span class="initial">{(entry.nickname || "?").charAt(0).toUpperCase()}</span>
                    {/if}
                  </div>
                  <button
                    class="min-w-0 flex-1 text-left"
                    onclick={() => {
                      phonebookOpen = false;
                      const contactId = entry.did || entry.peerId;
                      handleSelectDm(contactId);
                    }}
                  >
                    <div
                      class="truncate text-sm font-medium"
                      style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                    >
                      {entry.nickname}
                    </div>
                    <div class="truncate text-xs text-muted-foreground">
                      {entry.peerId.slice(0, 16)}
                    </div>
                  </button>
                  <Tip text="Add to favorites">
                    {#snippet children(props)}
                  <button
                    {...props}
                    class="size-9 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer transition-opacity {isMobile
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100'}"
                    onclick={() => toggleFavorite(entry.peerId)}
                  >
                    <Star class="size-4 text-gray-400" />
                  </button>
                    {/snippet}
                  </Tip>
                  <Tip text="Remove contact">
                    {#snippet children(props)}
                  <button
                    {...props}
                    class="size-8 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer"
                    onclick={() => removePhonebookContact(entry.peerId)}
                    aria-label="Remove contact"
                  >
                    <Trash2 class="size-4 text-destructive" />
                  </button>
                    {/snippet}
                  </Tip>
                </div>
              {/each}
            {/if}
          {/if}
        </div>
      </DrawerContent>
    </Drawer>
  {:else}
    <Dialog.Root open={phonebookOpen} onOpenChange={(v) => (phonebookOpen = v)}>
      <Dialog.Portal>
        <Dialog.Overlay
          class="fixed inset-0 z-40 bg-black/50 "
        />
        <Dialog.Content
          class="fixed left-1/2 top-1/2 z-50 flex w-[90vw] max-w-md flex-col -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-4 shadow-lg min-h-75"
        >
          <Dialog.Title class="font-mono text-base font-semibold flex items-center gap-2">
            <Users class="size-4" />
            Phonebook
          </Dialog.Title>
          <div
            class="mt-4 max-h-96 flex-1 overflow-y-auto space-y-2 min-h-50 {sortedPhonebook.length === 0
              ? 'flex flex-col'
              : ''}"
          >
            {#if sortedPhonebook.length === 0}
              <div
                class="flex flex-1 flex-col items-center justify-center text-muted-foreground"
              >
                <Notebook class="size-12 mb-2 opacity-50" />
                <p class="text-sm">No contacts yet</p>
              </div>
            {:else}
              <!-- Starred Contacts -->
              {@const starred = sortedPhonebook.filter((e) => e.favorite)}
              {@const regular = sortedPhonebook.filter((e) => !e.favorite)}

              {#if starred.length > 0}
                <div
                  class="select-none px-2 py-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider font-mono"
                >
                  Starred
                </div>
                {#each starred as entry (entry.peerId)}
                  <div
                    class="flex items-center gap-2 rounded-md border border-border p-2 group hover:bg-accent/50 transition-colors"
                  >
                    <div
                      class="size-8 rounded-full overflow-hidden bg-secondary text-secondary-foreground text-xs font-semibold font-mono flex items-center justify-center shrink-0"
                      style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                    >
                      {#if entry.avatarUrl}
                        <GifImage
                          src={entry.avatarUrl}
                          alt={entry.nickname}
                          class="size-full object-cover"
                          animate="hover"
                        />
                      {:else}
                        <span class="initial">{(entry.nickname || "?").charAt(0).toUpperCase()}</span>
                      {/if}
                    </div>
                    <button
                      class="min-w-0 flex-1 text-left"
                      onclick={() => {
                        phonebookOpen = false;
                        const contactId = entry.did || entry.peerId;
                        handleSelectDm(contactId);
                      }}
                    >
                      <div
                        class="truncate text-sm font-medium"
                        style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                      >
                        {entry.nickname}
                      </div>
                      <div class="truncate text-xs text-muted-foreground">
                        {entry.peerId.slice(0, 16)}
                      </div>
                    </button>
                    <Tip text="Remove from favorites">
                      {#snippet children(props)}
                    <button
                      {...props}
                      class="size-8 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer"
                      onclick={() => toggleFavorite(entry.peerId)}
                    >
                      <Star
                        class="size-4 text-yellow-500 fill-yellow-500 group-hover:hidden"
                      />
                      <Star
                        class="size-4 text-gray-400 hidden group-hover:block"
                      />
                    </button>
                      {/snippet}
                    </Tip>
                    <Tip text="Remove contact">
                      {#snippet children(props)}
                    <button
                      {...props}
                      class="size-8 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer"
                      onclick={() => removePhonebookContact(entry.peerId)}
                      aria-label="Remove contact"
                    >
                      <Trash2 class="size-4 text-destructive" />
                    </button>
                      {/snippet}
                    </Tip>
                  </div>
                {/each}
              {/if}

              <!-- Regular Contacts -->
              {#if regular.length > 0}
                {#if starred.length > 0}
                  <div
                    class="select-none px-2 py-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider font-mono mt-4"
                  >
                    Contacts
                  </div>
                {/if}
                {#each regular as entry (entry.peerId)}
                  <div
                    class="flex items-center gap-2 rounded-md border border-border p-2 group hover:bg-accent/50 transition-colors"
                  >
                    <div
                      class="size-8 rounded-full overflow-hidden bg-secondary text-secondary-foreground text-xs font-semibold font-mono flex items-center justify-center shrink-0"
                      style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                    >
                      {#if entry.avatarUrl}
                        <GifImage
                          src={entry.avatarUrl}
                          alt={entry.nickname}
                          class="size-full object-cover"
                          animate="hover"
                        />
                      {:else}
                        <span class="initial">{(entry.nickname || "?").charAt(0).toUpperCase()}</span>
                      {/if}
                    </div>
                    <button
                      class="min-w-0 flex-1 text-left"
                      onclick={() => {
                        phonebookOpen = false;
                        const contactId = entry.did || entry.peerId;
                        handleSelectDm(contactId);
                      }}
                    >
                      <div
                        class="truncate text-sm font-medium"
                        style={colorForPeer(entry.peerId) ? `color: ${colorForPeer(entry.peerId)}` : ""}
                      >
                        {entry.nickname}
                      </div>
                      <div class="truncate text-xs text-muted-foreground">
                        {entry.peerId.slice(0, 16)}
                      </div>
                    </button>
                    <Tip text="Add to favorites">
                      {#snippet children(props)}
                    <button
                      {...props}
                      class="size-9 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer transition-opacity {isMobile
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100'}"
                      onclick={() => toggleFavorite(entry.peerId)}
                    >
                      <Star class="size-4 text-gray-400" />
                    </button>
                      {/snippet}
                    </Tip>
                    <Tip text="Remove contact">
                      {#snippet children(props)}
                    <button
                      {...props}
                      class="size-8 inline-flex items-center justify-center rounded hover:bg-accent cursor-pointer"
                      onclick={() => removePhonebookContact(entry.peerId)}
                      aria-label="Remove contact"
                    >
                      <Trash2 class="size-4 text-destructive" />
                    </button>
                      {/snippet}
                    </Tip>
                  </div>
                {/each}
              {/if}
            {/if}
          </div>
          <Dialog.Close
            class="absolute right-4 top-5 rounded-sm opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X class="size-4" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  {/if}

  <!-- ReloadPrompt and InstallPrompt used to be mounted here. They live in
       App.svelte now, above the route switch, so the landing page and the
       locked app get a service worker and an install offer too; the copies
       here were inert and are gone. -->
  <TransportStatus />

  <!-- The warnings a user must see whatever their settings are, plus the
       offline / no-relay bar. TransportStatus above is debug chrome and is
       hidden by default; see AppNotices. On a phone they sit above the
       composer, and with no conversation open there is none to clear. -->
  <AppNotices overComposer={!!activeRoomCode} />

  <!--
    Here, not inside ChatView or the call view: both unmount when the user
    leaves the conversation or the call ends, and a floating panel that dies
    with the surface it was opened from is not floating.
  -->
  {#if identityStore.isUnlocked && dmPanel.roomCode && dmPanel.peerId}
    {#key dmPanel.roomCode}
      <FloatingDmPanel
        composer={drafts.forChat(dmPanel.roomCode)}
        onExpand={expandDmPanel}
      />
    {/key}
  {/if}
  <CallPipPanel />

  <!--
    Browser PiP video element: lives at app level so it is available for both
    the in-app panel and the stage's PiP button (which queries it with the
    data attribute). Only rendered when in a call. Its composed layout stream
    stays ready even when the panel is not showing.
  -->
  {#if transportState.inCall}
    <!-- Visually hidden, NOT display:none: requestPictureInPicture needs a
         video that is actually playing frames, and a display:none element is
         not rendered at all. -->
    <video
      bind:this={pipVideoElement}
      use:pipLayoutVideo={{ width: 320, height: 180, active: false }}
      data-call-pip-video
      class="fixed bottom-0 left-0 w-px h-px opacity-0 pointer-events-none"
      autoplay
      muted
      playsinline
    ></video>
  {/if}

  <!-- Also outside the unlocked branch, for the same reason: mounting it once
       here means the palette survives lock/unlock and room switches, and it is
       reachable whether or not a room is open. It is gated on isUnlocked because
       every command needs an identity, and because openSettings' consumer only
       exists in the unlocked tree. -->
  {#if identityStore.isUnlocked}
    {#if !isLegacyArchive(activeRoomCode)}
    <CommandPalette bind:open={paletteOpen} host={paletteHost} />
    <PluginConfirmModal />
    {/if}
    <SearchOverlay openRoom={(code) => handleSelectRoom(code)} />
  {/if}
</QueryClientProvider>
