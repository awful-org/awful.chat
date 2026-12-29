<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { ChatDrafts } from "$lib/chat-drafts.svelte";
  import { blocks, isBlockedDid } from "$lib/blocks.svelte";
  import { foldBlocked } from "$lib/blocked-folds";
  import { foldCallCards } from "$lib/call-card";
  import type { Message } from "$lib/transport/transport.svelte";
  import { MAX_MESSAGE_FILES, MAX_CHAT_CONTENT_LENGTH } from "$lib/transport/verify-incoming";
  import { roomMemberCount } from "$lib/room-members";
  import { highlightBusy } from "$lib/actions/message-body";
  import { attachmentsSettling } from "$lib/transport/files.svelte";
  import type { ReplyTo } from "$lib/types/message";
  import { MessageType } from "$lib/types/message";
  import {
    LogOut,
    Menu,
    Phone,
    PhoneCall,
    Loader2,
    MessageCircle,
    Send,
    Users,
    Copy,
    Check,
    ImagePlay,
    SquareSlash,
    ChevronUp,
    Smile,
    Reply,
    X,
    Pin,
    PinOff,
    Search,
    Paperclip,
    FileText,
    ArrowDown,
    UserPlus,
    Pencil,
    UserRound,
    UserRoundMinus,
    Trash2,
    Eye,
    EyeOff,
    Angry,
    Annoyed,
    Laugh,
    Meh,
    Frown,
    Baby,
    Dog,
    Skull,
    Ghost,
    Cat,
    Bot,
    PartyPopper,
    Heart,
    Star,
    ChessQueen,
    ThumbsUp,
    CornerUpLeft,
    Bell,
    BellOff,
    AtSign,
    Share2,
    RefreshCw,
    MailX,
    EllipsisVertical,
    Ban,
    Mic,
    MicOff,
  } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button";
  import { Badge } from "$lib/components/ui/badge";
  import { LazyTip, Tip } from "$lib/components/ui/tooltip";
  import KeyHint from "$lib/components/palette/KeyHint.svelte";
  import { Separator } from "$lib/components/ui/separator";
  import {
    Drawer,
    DrawerContent,
    DrawerHeader,
    DrawerTitle,
  } from "$lib/components/ui/drawer";
  import VoiceVideoCallView from "./VoiceVideoCallView.svelte";
  import {
    voiceProcessing,
    isVoiceWithheld,
    setVoiceWithheld,
  } from "$lib/transport/voice.svelte";
  import {
    canWithholdVoiceFrom,
    voiceWithholdRow,
    voiceWithholdTip,
  } from "$lib/voice-withhold-menu";
  import MsgRender from "./MsgRender.svelte";
  import LocalPluginCard from "./LocalPluginCard.svelte";
  import { closeLocalCard, localPluginCards } from "$lib/plugins/local-cards.svelte";
  import {
    dismissPluginErrors,
    dismissPluginErrorsFor,
    freshErrorsFor,
    showPluginError,
  } from "$lib/plugins/plugin-errors.svelte";
  import PluginErrorRow from "./PluginErrorRow.svelte";
  import TypingIndicator from "./TypingIndicator.svelte";
  import GifPicker from "./GifPicker.svelte";
  import GifImage from "./GifImage.svelte";
  import EmojiPickerPopup from "./EmojiPickerPopup.svelte";
  import MessageContextMenu from "./MessageContextMenu.svelte";
  import { canOpenMessageMenu, getCopyableMessageText } from "$lib/message-context-menu";
  import { SALUTE_KAOMOJI } from "$lib/kaomoji";
  import MentionInput from "./MentionInput.svelte";
  import UserListSidebar from "./UserListSidebar.svelte";
  import { SELF_MENU, profileScopeFor, type SelfMenuAction } from "$lib/self-menu";
  import { profileStore, getScopedProfile, loadProfile } from "$lib/profile.svelte";
  import { displayPrefs, setCallChatWidth } from "$lib/display-prefs.svelte";
  import { resolveSplit } from "$lib/call-split";
  import SplitHandle from "./SplitHandle.svelte";
  import { resolveChatFontStack } from "$lib/chat-font";
  import { formatTime } from "$lib/chat-time";
  import { nameEffectStyle } from "$lib/name-effect";
  import { viewportHeight } from "$lib/actions/viewport-height";
  import {
    transportState,
    sendMessage,
    requireComposerRoom,
    selfId,
    isSelfSender,
    peerId as myPeerId,
    didToPeerId,
    peerIdToDid,
    sendReply,
    sendRoomTyping,
    sendFiles,
    toggleReaction,
    editMessage,
    loadMoreMessages,
    markSeen,
    requestFileDownload,
    resolveMentionDisplayName,
    trimMessageView,
    currentChannel,
  } from "$lib/transport/transport.svelte";
  import { currentVoiceChannel } from "$lib/transport/voice-channels";
  import { peersInCall, roomHasVoiceChannels } from "$lib/transport/voice-channel";
  import { messageChannel } from "$lib/channels";
  import {
    NOTIFY_NEXT,
    bellScope,
    channelHeading,
    channelModeToStore,
    composerPlaceholder,
    conversationTitle,
    notifyLabel,
    showsStage,
    stageCall,
  } from "$lib/channel-ui";
  import { startsMessageGroup } from "$lib/message-group";
  import { MENU_ITEM, MENU_PANEL } from "$lib/menu-item";
  import { syncProgress } from "$lib/transport/sync-progress.svelte";
  import { compareMessages } from "$lib/transport/message-order";
  import { dmReceiptIds } from "$lib/dm-receipt";
  import { stripMarkdown } from "$lib/markdown";
  import {
    pinnedMessagesOf,
    refreshPhonebook,
    roomChannels,
    toggleMessagePin,
  } from "$lib/rooms.svelte";
  import { getMessage } from "$lib/storage";
  import { openSearch } from "$lib/search/ui.svelte";
  import { revealInFlight, revealMessage, revealStored } from "$lib/reveal-message";
  import {
    around,
    hold,
    planJump,
    showNewer,
    showOlder,
    trimPoint,
    windowRange,
    type ChatWindow,
  } from "$lib/chat-window";
  import { REPLY_THRESHOLD, dragOffset, swipeAction } from "$lib/swipe";
  import { isBlankMessageSpot } from "$lib/message-dblclick";
  import { isGifUrl } from "$lib/media-url";
  import { formatReactorNames } from "$lib/reaction-names";
  import { tallyReactions, type ReactionTally } from "$lib/reaction-tally";
  import { applyEdits, isEditable, latestEditable } from "$lib/edits";
  import { isLegacyArchive } from "$lib/room-security/legacy-archive";
  import {
    addToPhonebook,
    dmInboxNoticeFor,
    openDmPanel,
    removeFromPhonebook,
    isInPhonebook,
    sendDmTyping,
    blockPerson,
    unblockPerson,
  } from "$lib/transport/dm.svelte";
  import {
    TypingAnnouncer,
    nextTypingAnnouncement,
    typingKey,
    typingLine,
    typingParts,
  } from "$lib/typing";
  import { typersIn, typingPrefs } from "$lib/typing.svelte";
  import { mailboxPrefs } from "$lib/transport/mailbox.svelte";
  import { joinCall } from "$lib/transport/call.svelte";
  import {
    ALL_CANDIDATE,
    ALL_MENTION,
    buildMentionCandidates,
    filterMentionCandidates,
    mentionsMe,
    segmentDraft,
    serialize,
    type MentionCandidate,
  } from "$lib/mentions";
  import { makeHostApi } from "$lib/plugins/host";
  import PluginIcon from "$lib/plugins/PluginIcon.svelte";
  import UserProfileCard from "./UserProfileCard.svelte";
  import {
    openSettings,
    requestReturnToCall,
    toggleUserList,
    uiState,
  } from "$lib/ui-state.svelte";
  import { identityStore } from "$lib/identity/identity.svelte";
  import { getRegistry, getPlugin } from "$lib/plugins/registry";
  import { isPluginEnabled } from "$lib/plugins/prefs.svelte";
  import type { HostApi } from "$lib/plugins/api";
  import { formatSize, seededRandom } from "$lib/utils";
  import { safeObjectURL, showsAsImage } from "$lib/safe-mime";
  import { isSpoilerImage, shownFileName, withSpoiler } from "$lib/spoiler-file";
  import { QUOTE_SHOWN_CHARS, getQuotableText } from "$lib/quote-helper";
  import InvitationDialog from "./InvitationDialog.svelte";
  import ArchivedHistory from "./ArchivedHistory.svelte";
  import { roomsStore } from "$lib/rooms.svelte";
  import {
    effectiveNotifyMode,
    getRoomNotifyMode,
    setChannelNotifyMode,
    setRoomNotifyMode,
  } from "$lib/notify-prefs.svelte";
  import { takeDroppedReplyDraft } from "$lib/notify-intents";
  import { formatRoomCode } from "$lib/room-code";
  import type { PeerProfile } from "$lib/storage";

  $effect(() => {
    loadProfile();
  });

  interface Props {
    drafts?: ChatDrafts;
    roomCode: string;
    /**
     * The room's name is on screen at the top of the sidebar: the header
     * beside it names the channel alone, rather than both say it twice.
     */
    nameInSidebar?: boolean;
    roomName: string;
    selfId: string;
    onLeave: () => void;
    /**
     * What the leave control says. Defaults to the room/DM wording; /qc passes
     * "Leave call", because a quick call is not a room anybody is deleting -
     * there is nothing saved to delete.
     */
    /**
     * This conversation is not kept: it is a quick call, and closing it
     * destroys everything it held.
     *
     * One flag rather than the four settings it used to be, because they were
     * four spellings of the same fact and could only ever be set together.
     * What it decides:
     *
     *  - the leave control says "Leave call" rather than "Leave room", since
     *    there is no saved room to remove;
     *  - it needs no second click, because hanging up already takes
     *    everything and a confirm nothing signposts reads as a broken button;
     *  - hanging up in the call bar LEAVES rather than just ending the call,
     *    the way it does in every other call app - here the two are the same
     *    act, which is why onLeave can serve as both;
     *  - the tile menus drop message, profile and phonebook, which are all
     *    about a person who exists for as long as their tab does.
     */
    ephemeral?: boolean;
    /**
     * The link the invite menu hands out, when it is not the saved room's
     * `/r/#` link. A quick call's guests arrive through `/qc#`.
     */
    inviteLink?: string;
    onOpenSidebar?: () => void;
    onOpenDm?: (peerId: string) => Promise<void> | void;
    incomingSharedFiles?: File[];
    incomingSharedText?: string;
    onConsumeIncomingShared?: () => void;
    /** This DM is a message request (storage.ts DMRoom.request). */
    dmRequest?: boolean;
    onAcceptDmRequest?: () => void;
  }

  let {
    drafts = new ChatDrafts(),
    roomCode,
    roomName,
    onLeave,
    ephemeral = false,
    nameInSidebar = false,
    inviteLink,
    onOpenSidebar,
    onOpenDm,
    incomingSharedFiles = [],
    incomingSharedText = "",
    onConsumeIncomingShared,
    dmRequest = false,
    onAcceptDmRequest,
  }: Props = $props();

  /**
   * The channel of the room on screen (channels.ts): "" for its original
   * chat, and always "" in a DM, which has none. selectChannel swaps the
   * page; what is per conversation here is reset when it changes too.
   */
  const channel = $derived(roomCode.startsWith("dm-") ? "" : currentChannel(roomCode));
  const textChannels = $derived(roomCode.startsWith("dm-") ? [] : roomChannels(roomCode, "text"));
  /** "#name" in the header, once the room has more than its original chat. */
  const heading = $derived(channelHeading(textChannels, channel));
  const channelName = $derived(textChannels.find((c) => c.id === channel)?.name ?? null);
  /** The header's name for this conversation: as the sidebar names it, never the room code. */
  const headerTitle = $derived(
    conversationTitle(
      roomName,
      roomCode,
      roomsStore.rooms.find((r) => r.roomCode === roomCode)?.name,
      formatRoomCode(roomCode)
    )
  );

  // Reset scroll state when the room or its channel changes
  $effect(() => {
    roomCode;
    channel;
    initialScrollDone = false;
    untrack(beginSettling);
    autoScroll = true;
    chatWindow = null;
    // hasMoreHistory too. This component is not keyed by room, so switching
    // rooms does not remount it: paging to the top of one room set this false
    // and every other room then opened with no way to page back for the rest
    // of the session.
    hasMoreHistory = true;
  });

  let {
    peers,
    roomUsers,
    messages,
    inCall,
    callRoomCode,
    callPeerIds,
    callPeerRooms,
    peerNames,
    peerAvatars,
    peerColors,
    peerProfileMeta,
    peerRoomProfiles,
    fileTransfers,
    connecting,
  } = $derived(transportState);

  // The call the stage shows here (channel-ui.ts stageCall): ours when it is
  // in this room, whichever voice channel; else the room's original call,
  // the one "Join call" joins.
  const peersInThisRoom = $derived.by(() => {
    void callPeerIds;
    const call = stageCall(roomCode, currentVoiceChannel());
    if (!call) return [];
    const me = myPeerId();
    return peersInCall(callPeerRooms, transportState.callPeerVoiceChannels, call).filter(
      (peerId) => peerId !== me
    );
  });

  const showCallView = $derived(
    showsStage({
      inThisCall: inCall && callRoomCode === roomCode,
      othersInCall: peersInThisRoom.length > 0,
      sidebarListsCall: !ephemeral && roomHasVoiceChannels(roomCode),
    })
  );
  const showUserList = $derived(uiState.userListOpen);

  const composer = $derived(drafts.forChat(roomCode, channel));
  let disposed = false;
  onDestroy(() => { disposed = true; });
  function stillHere(target: typeof composer) {
    return !disposed && target.active && target === composer;
  }
  const draft = $derived(composer.text);
  let commandPopupOpen = $state(false);
  let commandSelectedIndex = $state(0);
  let commandHint = $state<string | null>(null);
  let sendError = $state<string | null>(null);
  let commandHintTimer: ReturnType<typeof setTimeout> | undefined;
  let mentionPopupOpen = $state(false);
  let mentionPrefix = $state("");
  let mentionSelectedIndex = $state(0);
  /**
   * Names the user picked from the popup this draft, mapped to dids. Reactive
   * because the composer highlight is derived from it - a plain Map would
   * leave a freshly picked mention unhighlighted until the next keystroke.
   */
  const draftMentionMap = $derived(composer.mentions);
  let replyTargetId = $state<string | null>(null);
  let reactionPickerFor = $state<string | null>(null);
  let reactionAnchor = $state<DOMRect | null>(null);
  let reactionReturnFocus: HTMLElement | null = null;
  let messageMenu = $state<{ msg: Message; row: HTMLElement; x: number; y: number; room: string } | null>(null);
  let messageCopyNotice = $state("");
  let messageCopyTimer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(messageCopyTimer));

  async function copyMessage(msg: Message) {
    const text = getCopyableMessageText(msg);
    if (!text) return;
    closeMessageMenu();
    try {
      await navigator.clipboard.writeText(text);
      messageCopyNotice = "Message copied";
    } catch {
      messageCopyNotice = "Could not copy. Select the message text and copy it manually.";
    }
    clearTimeout(messageCopyTimer);
    messageCopyTimer = setTimeout(() => (messageCopyNotice = ""), 3000);
  }

  function closeMessageMenu(restoreFocus = true) {
    if (restoreFocus) messageMenu?.row.focus({ preventScroll: true });
    messageMenu = null;
  }

  function openMessageMenu(msg: Message, e: MouseEvent | KeyboardEvent) {
    if (e.defaultPrevented) return;
    const row = e.currentTarget as HTMLElement;
    if (!canOpenMessageMenu(e.target, row, window.getSelection())) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = row.getBoundingClientRect();
    const pointer = e instanceof MouseEvent && (e.clientX !== 0 || e.clientY !== 0);
    closeUserMenu();
    reactionPickerFor = null;
    activeMessageId = null;
    messageMenu = { msg, row, room: roomCode, x: pointer ? e.clientX : rect.left + 16, y: pointer ? e.clientY : rect.top + 16 };
  }

  $effect(() => {
    if (messageMenu && (messageMenu.room !== roomCode || !messageById.has(messageMenu.msg.id))) {
      messageMenu = null;
    }
  });
  let composerEmojiOpen = $state(false);
  // Idle toy: each hover of the emoji button steps to the next icon, and it
  // STAYS there until the next hover. Deliberately not persisted - a refresh
  // starts back at Smile.
  const emojiCycle = [
    Smile,
    Angry,
    Annoyed,
    Laugh,
    Meh,
    Frown,
    Baby,
    Dog,
    Skull,
    Ghost,
    Cat,
    Bot,
    PartyPopper,
    Heart,
    Star,
    ChessQueen,
    ThumbsUp,
  ];
  let emojiCycleIdx = $state(0);
  let composerEmojiAnchor = $state<DOMRect | null>(null);
  let gifPickerOpen = $state(false);
  let hasMoreHistory = $state(true);
  let loadingMore = $state(false);

  /**
   * Is there anything older to fetch?
   *
   * hasMoreHistory alone is an optimistic guess - it starts true and only
   * learns otherwise from a page request that comes back short, so a brand
   * new room offered "Load older messages" the moment it held one message,
   * with nothing behind it.
   *
   * historyCapped is the honest answer, taken where the page is actually
   * read: did that read hit the cap? Counting the messages in hand instead
   * looked equivalent and was not - the cap applies to sealed rows and
   * undecryptable ones are dropped afterwards, so one bad row returns 49 of
   * 50 and would have hidden the rest of the room's history behind a button
   * that never rendered.
   */
  const canLoadOlder = $derived(
    hasMoreHistory && transportState.historyCapped
  );
  /**
   * A history push in flight for THIS conversation. Repair frames land in
   * storage first and reach the screen in bursts (see sync-view.ts), so
   * without this the room read as "that is all there is" while it was still
   * catching up. Single-frame pushes are not shown: they are over before
   * the pill could mean anything.
   */
  const syncing = $derived.by(() => {
    const p = syncProgress.get(roomCode);
    if (!p || p.total < 2) return null;
    return Math.min(99, Math.floor((p.batches / p.total) * 100));
  });
  let activeMessageId = $state<string | null>(null);
  let stagedFiles = $state<File[]>([]);
  // Names of files between "Enter pressed" and "message echoed" - hashing
  // for seeding happens in that window and it is silent otherwise.
  /**
   * The message that is on its way but does not exist yet.
   *
   * A file only becomes a real message once it has been fingerprinted and
   * hashed for seeding, which is seconds of nothing on a large one. This
   * stands in for it, in the chat where the message will land, rather than
   * as a line of text above the input describing what is happening
   * elsewhere.
   */
  type SendingPreview = {
    name: string;
    size: number;
    type: string;
    /** Its own object URL - see beginSendingPreview. */
    url: string | null;
  };
  let sendingPreviews = $state<SendingPreview[]>([]);
  let sendingCaption = $state("");
  /**
   * Which send the preview on screen belongs to.
   *
   * Sends overlap. A slow one finishing used to clear the preview of a
   * faster one started after it, revoking its object URLs on the way, and
   * the second send was left with no indicator at all - which is the dead
   * air this whole thing exists to remove.
   */
  let sendingToken = 0;

  function beginSendingPreview(files: File[], caption: string): number {
    clearSendingPreview();
    sendingPreviews = files.map((file) => ({
      name: file.name,
      size: file.size,
      type: file.type,
      // A fresh URL, not the staged one: clearStagedFiles revokes those, and
      // it runs the moment this send starts, well before it finishes.
      url:
        showsAsImage(file.type) || file.type.startsWith("video/")
          ? safeObjectURL(file)
          : null,
    }));
    sendingCaption = caption;
    return ++sendingToken;
  }

  /** Pass the token from beginSendingPreview to clear only your own send. */
  function clearSendingPreview(token?: number) {
    if (token !== undefined && token !== sendingToken) return;
    for (const p of sendingPreviews) if (p.url) URL.revokeObjectURL(p.url);
    sendingPreviews = [];
    sendingCaption = "";
  }
  let fileInputEl = $state<HTMLInputElement | null>(null);
  let dragOverlayActive = $state(false);
  let dragDepth = $state(0);
  let stagedPreviewUrls = $state(new Map<string, string>());
  const stagedFileFingerprints = new Map<string, string>();

  type SwipeDirection = "undecided" | "horizontal" | "vertical";
  let swipeStartX = $state(0);
  let swipeStartY = $state(0);
  /** Raw horizontal finger travel; the row is drawn at dragOffset() of it. */
  let swipeDelta = $state(0);
  let swipeMessageId = $state<string | null>(null);
  let isSwiping = $state(false);
  let swipeDirection: SwipeDirection = $state("undecided");
  /** Replies start from the right half of the row, clear of the thumb's scroll path. */
  let swipeCanReply = false;
  /** Set once the swipe has replied, so holding past the threshold does not reply again. */
  let swipeFired = false;
  const SWIPE_DEADZONE = 20;
  const SWIPE_DIRECTION_RATIO = 1.75;

  let isMobile = $state(false);
  let messagesEl = $state<HTMLDivElement | null>(null);
  /** Everything in the list, as one box to measure. */
  let messagesContentEl = $state<HTMLDivElement | null>(null);
  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let copied = $state(false);
  let autoScroll = $state(true);
  // Tracks whether the initial scroll-to-bottom on mount has happened
  let initialScrollDone = $state(false);
  let userMenu = $state<{
    peerId: string | null;
    senderId: string;
    x: number;
    y: number;
    /** The message whose author it is: its profile card opens from here. */
    msg: Message;
    /** Your own message: the menu is your own (self-menu.ts). */
    own?: Message;
  } | null>(null);
  /** Who the author menu acts on; offline authors too, by DID. */
  const userMenuContact = $derived(
    userMenu ? (userMenu.peerId ?? dmTargetFor(userMenu.senderId)) : null
  );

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

  // Allowlist, not a blocklist: history sync stores any verified message
  // regardless of type, so a build that predates a future message type (the
  // plugin surface is the planned case) would otherwise render its raw
  // content as a chat line. Shipping this ahead of that surface means stale
  // tabs hide unknown types instead of showing JSON.
  const RENDERABLE_TYPES = new Set<string>([
    MessageType.Text,
    MessageType.Reply,
    MessageType.File,
    MessageType.PluginCard,
    MessageType.CallEvent,
  ]);
  /** DM call cards, each end folded into its start (call-card.ts). */
  const callCards = $derived(
    foldCallCards(messages.filter((m) => m.roomCode === roomCode), MessageType.CallEvent)
  );
  // The roomCode check is the backstop for switch races: writes that land in
  // the shared array mid-switch (a sync batch for the room being left, a live
  // append during the open's awaits) must never RENDER in the wrong
  // conversation, whatever the transport layer let through.
  // Channels the same: the page is the open channel's, and a row of another
  // channel landing mid-switch does not render in this one.
  // Each message with its author's latest edit (edits.ts). A message that
  // was not edited is the same object it was, so its row is left alone.
  let lastEdited: Map<string, Message> | undefined;
  const editedMessages = $derived.by(() => {
    const { shown, byTarget } = applyEdits(
      messages,
      // My rows can be filed under my peerId (sent while the binding was
      // unknown); they are mine all the same.
      (senderId) => (isSelfSender(senderId) ? selfId() : senderDid(senderId) || senderId),
      lastEdited
    );
    lastEdited = byTarget;
    return shown;
  });
  const visibleMessages = $derived(
    editedMessages.filter(
      (m) =>
        RENDERABLE_TYPES.has(m.type) &&
        m.roomCode === roomCode &&
        (roomCode.startsWith("dm-") || messageChannel(m) === channel) &&
        !callCards.foldedEnds.has(m.id)
    )
  );

  // Only text and its mention bindings follow the conversation.
  $effect(() => {
    void composer;
    untrack(() => {
      replyTargetId = null;
      messageMenu = null;
      editingId = null;
      editDraft = "";
      editMentions.clear();
      gifPickerOpen = false;
      composerEmojiOpen = false;
      reactionPickerFor = null;
      commandPopupOpen = false;
      commandHint = null;
      mentionPopupOpen = false;
      mentionPrefix = "";
      sendError = null;
      autoResize();
    });
    return () =>
      untrack(() => {
        clearTimeout(commandHintTimer);
        clearStagedFiles();
        clearSendingPreview();
      });
  });

  /**
   * Which of them are mounted (chat-window.ts): null follows the newest; a
   * window held still keeps the reader's place while they are up in
   * history. Every row is a whole component tree, and mounting every message
   * held was a frozen frame of seconds when a catch-up landed hundreds.
   */
  let chatWindow = $state<ChatWindow>(null);
  const range = $derived(windowRange(visibleMessages, chatWindow));
  const renderedMessages = $derived(visibleMessages.slice(range.from, range.to));
  /** The room's people, counted as the member list draws them (room-members.ts). */
  const memberCount = $derived(
    roomMemberCount(roomUsers, [identityStore.did ?? "", selfId(), myPeerId()], senderDid)
  );
  /** The newest message held is mounted. */
  const atNewest = $derived(range.to >= visibleMessages.length);
  /**
   * Following the newest at the bottom. The list is pinned to the bottom
   * then, so the browser's own scroll anchoring is switched off: as rows
   * left the top of the window it moved the view to keep them in place,
   * and the scroll that made read as the reader scrolling away.
   */
  const following = $derived(chatWindow === null && autoScroll);
  const visibleLocalCards = $derived(
    localPluginCards.entries.filter((entry) => entry.roomCode === roomCode)
  );

  // Esc closes the newest private plugin card (a soundboard), the way it
  // closes any other panel - after anything that used the key first: the
  // command and mention popups, staged files, an open dialog or menu.
  // Typing in a field inside the card, the first Esc only leaves the field,
  // so a half-typed name is not thrown away by reflex.
  $effect(() => {
    if (visibleLocalCards.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      const active = document.activeElement as HTMLElement | null;
      const inCard = active?.closest("[data-local-card]");
      if (inCard && active?.matches("input, textarea, select, [contenteditable='true']")) {
        e.preventDefault();
        active.blur();
        return;
      }
      const newest = visibleLocalCards[visibleLocalCards.length - 1];
      e.preventDefault();
      closeLocalCard(newest.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // Re-derived when the room or the notes change, which is when age matters:
  // a stale note for this room is not shown on the way in.
  const visiblePluginErrors = $derived(freshErrorsFor(roomCode));

  const messageById = $derived(new Map(visibleMessages.map((m) => [m.id, m])));

  const replyTarget = $derived(
    replyTargetId ? (messageById.get(replyTargetId) ?? null) : null
  );

  // Rebuilt whenever the list changes, but a message whose reactions did
  // not change keeps the same Map (reaction-tally.ts), so its chips are left
  // alone when a message lands somewhere else.
  let lastReactions: ReactionTally | undefined;
  const reactionsByMessage = $derived.by(() => {
    // Normalize to the DID: a reaction added before the sender's binding
    // was known (peerId form) must cancel against one added after.
    lastReactions = tallyReactions(
      messages,
      (senderId) => senderDid(senderId) || senderId,
      lastReactions
    );
    return lastReactions;
  });

  // Coalesce instant scrolls to one per frame. Three independent paths ask
  // for a scroll on new content (the message-count effect, the send preview,
  // and the MutationObserver below - which fires once per DOM change), and a
  // sync burst triggers all of them repeatedly. Each call re-measured and
  // re-set scrollTop, fighting the browser's own scroll anchoring - the
  // visible jitter while history poured in. One rAF, one measurement.
  let _scrollQueued = false;
  function scrollToBottom(behavior: ScrollBehavior = "instant") {
    if (behavior === "instant") {
      if (_scrollQueued) return;
      _scrollQueued = true;
      requestAnimationFrame(() => {
        _scrollQueued = false;
        // Asked for while following; the reader may have been taken
        // elsewhere since (a jump to a message), and that wins.
        if (!messagesEl || !autoScroll) return;
        messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: "instant" });
      });
      return;
    }
    _scrollToBottomNow(behavior);
  }

  function _scrollToBottomNow(behavior: ScrollBehavior) {
    if (!messagesEl) return;
    messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior });
  }

  /** A window move is being anchored: the scrolling it causes is not the
   *  reader's. */
  let shifting = false;

  /** Where the last scroll event left the view, to tell up from growth. */
  let lastScrollTop = 0;

  function handleScroll() {
    if (!messagesEl) return;
    const { scrollHeight, scrollTop, clientHeight } = messagesEl;
    const fromBottom = scrollHeight - scrollTop - clientHeight;
    // "At the bottom" within 120px: the old 40px meant stopping half a
    // message short of the end - one flick of momentum scroll on mobile -
    // silently stopped the view from following new arrivals. The bottom of
    // a window short of the newest messages is not the end.
    const atBottom = fromBottom < 120;
    const movedUp = scrollTop < lastScrollTop - 1;
    lastScrollTop = scrollTop;
    // Only the reader scrolling up leaves the bottom. The list growing under
    // a view that follows it is not that: a code block highlighting, a
    // picture loading or a synced page landing between our own scroll to
    // the bottom and that scroll's event made the event read as "left the
    // bottom", and the view stopped following - a conversation opened
    // mid-history, under "New messages below". It follows on instead.
    if (autoScroll && atNewest && !atBottom && !movedUp) {
      scrollToBottom();
      return;
    }
    autoScroll = atBottom && atNewest;
    if (!initialScrollDone || shifting) return;
    if (chatWindow === null && !atBottom) {
      // The reader left the bottom: hold the window, so what arrives below
      // does not push the rows being read off its top.
      chatWindow = hold(visibleMessages, range);
    } else if (chatWindow !== null && autoScroll) {
      // Back at the newest: follow it again, with only its rows mounted.
      void anchored(() => (chatWindow = null)).then(trimHeld);
      return;
    }
    // Reaching the top fetches the next page - the button alone was gated on
    // 50+ VISIBLE messages, and a page full of invisible rows (reactions,
    // plugin updates) kept the count below that forever: two weeks of
    // history with no way to scroll to it.
    if (scrollTop < 80) void showOlderRows();
    else if (!atNewest && fromBottom < 400) void showNewerRows();
  }

  /** The next older rows: those already held first, then a page from
   *  storage. */
  async function showOlderRows() {
    if (shifting || loadingMore) return;
    if (range.from === 0) {
      if (!canLoadOlder) return;
      // Hold the window first, so the page lands above it unmounted until
      // the anchored move below shows it.
      if (chatWindow === null) chatWindow = hold(visibleMessages, range);
      await handleLoadMore();
      if (range.from === 0) return;
    }
    await anchored(() => (chatWindow = showOlder(visibleMessages, range)));
  }

  async function showNewerRows() {
    if (shifting || atNewest) return;
    await anchored(() => (chatWindow = showNewer(visibleMessages, range)));
  }

  /**
   * Change what is mounted without moving what is on screen: the row at the
   * top of the view stays where it was, whatever went in or came out above
   * it. Browsers that anchor scrolling would do this for rows added; Safari
   * does not, and rows taken away need it everywhere.
   */
  async function anchored(change: () => void): Promise<void> {
    const el = messagesEl;
    if (!el) {
      change();
      return;
    }
    shifting = true;
    try {
      const anchor = topRow(el);
      const before = anchor?.getBoundingClientRect().top ?? 0;
      change();
      await tick();
      if (anchor?.isConnected) {
        el.scrollTop += anchor.getBoundingClientRect().top - before;
      }
    } finally {
      shifting = false;
    }
  }

  /** The first message row at least partly in view. */
  function topRow(el: HTMLElement): HTMLElement | null {
    const top = el.getBoundingClientRect().top;
    for (const row of el.querySelectorAll<HTMLElement>('[id^="msg-"]')) {
      if (row.getBoundingClientRect().bottom > top) return row;
    }
    return null;
  }

  /**
   * Drop held rows the window no longer needs, while it follows the newest
   * at the bottom: the view held every message it was ever given for as long
   * as the room was open. They are in storage; scrolling back reads them.
   * Never while a jump is filling in the history it is about to show, and
   * never the message being replied to: the reply is built from it.
   */
  function trimHeld(): void {
    if (chatWindow !== null || !autoScroll || loadingMore) return;
    if (revealInFlight() || uiState.jumpToMessage?.roomCode === roomCode) return;
    const keepFrom = trimPoint(visibleMessages, replyTarget);
    if (!keepFrom) return;
    // Pins on their way out stay where the pinned panel looks for what is
    // not held, rather than showing as gone until storage is read again.
    const leaving = pinnedIds.flatMap((id) => {
      const msg = messageById.get(id);
      return msg && compareMessages(msg, keepFrom) < 0 ? [msg] : [];
    });
    if (leaving.length > 0) {
      const next = new Map(pinnedFromStore);
      for (const msg of leaving) next.set(msg.id, msg);
      pinnedFromStore = next;
    }
    trimMessageView(roomCode, keepFrom);
    hasMoreHistory = true;
  }

  // The list emptied while the same conversation stays open: it is being
  // opened again - selecting the room on screen re-joins it, which reloads
  // its newest page - and it lands on its newest rows like any opening. A
  // window held back in history would mount nothing of that page.
  $effect(() => {
    if (visibleMessages.length > 0) return;
    chatWindow = null;
    autoScroll = true;
    initialScrollDone = false;
    hasMoreHistory = true;
    untrack(beginSettling);
  });

  // New rows at the newest end are what grows the held list while it is
  // followed; rows loaded at the old end are there to be read.
  let newestSeen: string | undefined;
  $effect(() => {
    const newest = visibleMessages.at(-1)?.id;
    if (newest === newestSeen) return;
    newestSeen = newest;
    untrack(trimHeld);
  });

  // Sending - or anything else that asks the view to follow - while the
  // window sits back in history brings the newest rows back, or what was
  // just sent would land out of sight. Scrolling never asks this: it
  // follows only once the newest rows are on.
  $effect(() => {
    if (autoScroll && chatWindow !== null && !atNewest) untrack(toNewest);
  });

  /** "New messages below": the newest rows, mounted if they are not. */
  function toNewest() {
    if (atNewest) {
      scrollToBottom("smooth");
      autoScroll = true;
      return;
    }
    // A smooth scroll through a list being swapped under it goes nowhere:
    // put the newest rows up, then go to them at once.
    chatWindow = null;
    autoScroll = true;
    void tick().then(() => {
      scrollToBottom();
      trimHeld();
    });
  }

  $effect(() => {
    if (initialScrollDone || !messagesEl || visibleMessages.length === 0)
      return;
    // Opening a conversation lands on its newest message, whatever a scroll
    // event said while it was being laid out - and at once: a frame later,
    // the page is painted from its top first.
    autoScroll = true;
    _scrollToBottomNow("instant");
    initialScrollDone = true;
  });

  /**
   * Opening a conversation lands in several steps: the stored page renders,
   * the view jumps to its newest row, code blocks and pictures settle to
   * their final height, then the history peers push in arrives and the view
   * moves again. Each step moved what was on screen, and together they read
   * as the chat flickering. So the rows render under a cover until they have
   * landed, and are shown once, in place. The cover is there from the first
   * frame: put up later, it took away rows already being read. It is bare to
   * begin with and draws its skeleton only for an open slow enough to need
   * one (.late-in).
   *
   * Landed is checked each frame, not guessed with a delay: the stored page
   * is in, the view sits at the newest row (or the room is empty), no code
   * block is waiting to be highlighted, the room's pictures are read back
   * and shown (attachmentsSettling), every picture on screen has loaded, and
   * the list's height held still from one frame to the next. A history push
   * is waited for only while there is nothing to show: its rows land without
   * moving the view, so stored ones need not be kept back for it. SETTLE_FALLBACK_MS is not a guess at
   * any of these; it is only there so something that never reports done
   * cannot keep the conversation covered.
   */
  const SETTLE_FALLBACK_MS = 5000;
  let settling = $state(true);
  let settleFrame = 0;
  let settleStarted = 0;
  let lastHeight = -1;

  function beginSettling() {
    settling = true;
    settleStarted = performance.now();
    lastHeight = -1;
    if (!settleFrame) settleFrame = requestAnimationFrame(checkSettled);
  }

  function endSettling() {
    if (settleFrame) cancelAnimationFrame(settleFrame);
    settleFrame = 0;
    if (!settling) return;
    if (autoScroll) _scrollToBottomNow("instant");
    settling = false;
  }

  function picturesOnScreenLoaded(el: HTMLElement): boolean {
    const box = el.getBoundingClientRect();
    for (const img of el.querySelectorAll("img")) {
      if (img.complete) continue;
      const r = img.getBoundingClientRect();
      if (r.bottom > box.top && r.top < box.bottom) return false;
    }
    return true;
  }

  function checkSettled() {
    settleFrame = 0;
    if (!settling) return;
    const el = messagesEl;
    const height = el?.scrollHeight ?? -1;
    const still = height === lastHeight;
    lastHeight = height;
    const empty = visibleMessages.length === 0;
    const landed =
      !!el &&
      transportState.historyRoom === roomCode &&
      (empty || initialScrollDone) &&
      !highlightBusy() &&
      !attachmentsSettling(roomCode) &&
      !(empty && syncing !== null) &&
      // OG cards arrive after the message body: wait for their metadata too,
      // then picturesOnScreenLoaded waits for the image those cards mount.
      !el.querySelector('[data-og-loading="true"]') &&
      picturesOnScreenLoaded(el) &&
      still;
    if (landed || performance.now() - settleStarted > SETTLE_FALLBACK_MS) {
      endSettling();
      return;
    }
    settleFrame = requestAnimationFrame(checkSettled);
  }

  onDestroy(() => {
    if (settleFrame) cancelAnimationFrame(settleFrame);
  });

  // Following the newest: held at the bottom through everything that changes
  // the list's height (messages, pictures, highlighted code) or the view's
  // (the keyboard, the composer). A ResizeObserver reports between layout and
  // paint, so no frame is ever drawn with the list grown and the view not yet
  // moved. Scrolling from a later frame drew one, and that was the flicker as
  // synced history landed.
  $effect(() => {
    if (!messagesEl || !messagesContentEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (autoScroll && initialScrollDone) _scrollToBottomNow("instant");
    });
    observer.observe(messagesContentEl);
    observer.observe(messagesEl);
    return () => observer.disconnect();
  });

  const SALUTE_COMMAND = { name: "salute", usage: "Send a salute", icon: "🫡" };
  const SALUTE_TRIGGER = `/${SALUTE_COMMAND.name}`;

  /** Built-in and enabled plugin commands matching the draft's "/prefix". */
  const filteredCommands = $derived.by(() => {
    if (!commandPopupOpen) return [];
    const m = draft.match(/^\/([a-z0-9-]*)$/);
    if (!m) return [];
    const prefix = m[1];
    const out: Array<{ name: string; usage: string; icon: string }> = [];
    if (SALUTE_COMMAND.name.startsWith(prefix)) out.push(SALUTE_COMMAND);
    for (const [pluginId, registered] of getRegistry()) {
      if (!isPluginEnabled(pluginId)) continue;
      for (const cmd of registered.manifest.commands ?? []) {
        if (cmd.name !== SALUTE_COMMAND.name && cmd.name.startsWith(prefix)) {
          out.push({ ...cmd, icon: registered.manifest.icon });
        }
      }
    }
    return out;
  });

  function updateCommandState() {
    // Only a lone "/word" at the start of the draft is a command in
    // progress; anything after a space is prose.
    commandPopupOpen = /^\/[a-z0-9-]*$/.test(draft);
    commandSelectedIndex = 0;
    if (commandHint) commandHint = null;
  }

  /** The slash button: same popup as typing "/", click again to undo. */
  function toggleCommandPalette() {
    if (commandPopupOpen) {
      composer.text = draft.replace(/^\//, "");
      updateCommandState();
      return;
    }
    if (!draft.startsWith("/")) composer.text = "/" + draft;
    updateCommandState();
    requestAnimationFrame(() => {
      textareaEl?.focus();
      if (textareaEl) {
        textareaEl.selectionStart = textareaEl.selectionEnd = draft.length;
      }
    });
  }

  function selectCommand(cmd: { name: string; usage: string }) {
    composer.text = `/${cmd.name} `;
    commandPopupOpen = false;
    requestAnimationFrame(() => {
      textareaEl?.focus();
      if (textareaEl) {
        textareaEl.selectionStart = textareaEl.selectionEnd = draft.length;
      }
    });
  }

  function handleCommandKeydown(e: KeyboardEvent) {
    if (!commandPopupOpen || filteredCommands.length === 0) return;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      commandSelectedIndex = Math.max(0, commandSelectedIndex - 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      commandSelectedIndex = Math.min(
        filteredCommands.length - 1,
        commandSelectedIndex + 1
      );
    } else if (e.key === "Tab" || e.key === "Enter") {
      // A fully typed salute is ready to send on the first Enter.
      if (
        e.key === "Enter" &&
        draft === SALUTE_TRIGGER &&
        filteredCommands[commandSelectedIndex]?.name === SALUTE_COMMAND.name
      ) return;
      // Enter autocompletes like the mention popup; the completed command
      // (with its trailing space) closes the popup, so the NEXT Enter runs it.
      e.preventDefault();
      selectCommand(filteredCommands[commandSelectedIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      commandPopupOpen = false;
    }
  }

  /** `@all` is for rooms; in a DM the one other person is pinged anyway. */
  const draftOptions = $derived({ all: !roomCode.startsWith("dm-") });

  /**
   * What the composer highlights. It runs the same tokenizer the wire
   * serializer uses, so the chips mark exactly the text that will ship as a
   * signed @[did] token - a hand-typed @Name stays plain (`@all` aside), and
   * breaking a picked name un-highlights it immediately.
   */
  const draftSegments = $derived(segmentDraft(draft, draftMentionMap, draftOptions));

  /**
   * `roomUsers` is DID-keyed and seeded on join from the persisted participant
   * list, and `peerNames` is seeded from stored peer profiles, so an offline
   * member is still mentionable by name. The selection rules live in
   * `mentions.ts` because they are testable there and this file is not.
   */
  const mentionCandidates = $derived([
    ...(draftOptions.all ? [ALL_CANDIDATE] : []),
    // A member who calls themselves "all" would share a name with everyone:
    // picked, the draft could not tell the two apart. Where @all is offered
    // they are not.
    ...buildMentionCandidates({
      dmPeerId: roomCode.startsWith("dm-")
        ? (transportState.roomCode === roomCode ? transportState.activeDmPeerId : null)
        : undefined,
      roomUsers,
      peers,
      toDid: senderDid,
      nameOf: (id) => peerNames.get(id),
      selfIds: [identityStore.did ?? "", selfId(), myPeerId()],
    }).filter((c) => !draftOptions.all || c.name !== ALL_MENTION),
  ]);

  const filteredMembersForMention = $derived.by(() => {
    if (!mentionPopupOpen) return [];
    return filterMentionCandidates(mentionCandidates, mentionPrefix);
  });

  function updateMentionState() {
    if (!textareaEl) return;
    const cursor = textareaEl.selectionStart;
    const before = draft.slice(0, cursor);
    const at = before.lastIndexOf("@");
    // Only an @ at the start or after whitespace opens the popup - emails
    // and mid-word @s must not.
    if (at === -1 || (at > 0 && !/\s/.test(before[at - 1]))) {
      mentionPopupOpen = false;
      return;
    }
    const prefix = before.slice(at + 1);
    if (/[\s]/.test(prefix)) {
      mentionPopupOpen = false;
      return;
    }
    mentionPrefix = prefix;
    mentionSelectedIndex = 0;
    mentionPopupOpen = true;
  }

  function selectMentionMember(member: MentionCandidate) {
    if (!textareaEl) return;
    const cursor = textareaEl.selectionStart;
    const beforeText = draft.slice(0, cursor);
    const at = beforeText.lastIndexOf("@");
    composer.text = `${draft.slice(0, at)}@${member.name} ${draft.slice(cursor)}`;
    // A typed @all already counts; a member named "all" picked earlier must
    // not take this one over.
    if (member.all) composer.setMention(ALL_MENTION, null);
    else composer.setMention(member.name, member.did);
    mentionPopupOpen = false;
    mentionPrefix = "";
    requestAnimationFrame(() => {
      if (!textareaEl) return;
      const pos = at + member.name.length + 2;
      textareaEl.selectionStart = textareaEl.selectionEnd = pos;
      textareaEl.focus();
      autoResize();
    });
  }

  function handleMentionKeydown(e: KeyboardEvent) {
    if (!mentionPopupOpen || filteredMembersForMention.length === 0) return;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      mentionSelectedIndex = Math.max(0, mentionSelectedIndex - 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      mentionSelectedIndex = Math.min(
        filteredMembersForMention.length - 1,
        mentionSelectedIndex + 1
      );
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      selectMentionMember(filteredMembersForMention[mentionSelectedIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      mentionPopupOpen = false;
    }
  }

  function messageIsMentioningMe(msg: Message): boolean {
    // Your own @all pings the others, not you.
    return mentionsMe(msg.content ?? "", [selfId(), myPeerId()], !isSelfSender(msg.senderId));
  }

  function handleKeydown(e: KeyboardEvent) {
    if (commandPopupOpen) {
      handleCommandKeydown(e);
      if (e.defaultPrevented) return;
    }
    if (mentionPopupOpen) {
      handleMentionKeydown(e);
      if (e.defaultPrevented) return;
    }
    if (e.key === "Escape" && stagedFiles.length > 0) {
      e.preventDefault();
      clearStagedFiles();
      return;
    }
    // Up in an empty composer edits my last message, as in Discord.
    if (
      e.key === "ArrowUp" &&
      !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
      draft === "" &&
      stagedFiles.length === 0 &&
      !isLegacyArchive(roomCode)
    ) {
      const mine = latestEditable(visibleMessages, isSelfSender);
      if (mine) {
        e.preventDefault();
        startEdit(mine);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  // ── Editing one of my messages, in place ─────────────────────────────────
  let editingId = $state<string | null>(null);
  let editDraft = $state("");
  /** Names in the text being edited, back to the DIDs they stand for. */
  let editMentions = new Map<string, string>();
  let editEl = $state<HTMLTextAreaElement | null>(null);

  function startEdit(msg: Message) {
    if (!isEditable(msg) || !isSelfSender(msg.senderId)) return;
    // Mentions are @[did] tokens on the wire; the editor shows the names,
    // and each goes back to its token on save.
    // A name that stands for two people (two "Alex", or two names nobody
    // knows) stays as its token: turned into a name and back, both would
    // come out as the same person.
    const tokens = [...(msg.content ?? "").matchAll(/@\[([^\[\]]+)\]/g)].map((m) => m[1]);
    const nameOf = new Map(tokens.map((did) => [did, resolveMentionDisplayName(did)]));
    const didsByName = new Map<string, Set<string>>();
    for (const [did, name] of nameOf) {
      if (!didsByName.has(name)) didsByName.set(name, new Set());
      didsByName.get(name)!.add(did);
    }
    editMentions = new Map();
    editDraft = (msg.content ?? "").replace(/@\[([^\[\]]+)\]/g, (token, did: string) => {
      const name = nameOf.get(did)!;
      if (didsByName.get(name)!.size > 1) return token;
      editMentions.set(name, did);
      return `@${name}`;
    });
    editingId = msg.id;
    messageMenu = null;
    // Mounted first when it is out of the window (scrolled up in history).
    const index = visibleMessages.findIndex((m) => m.id === msg.id);
    if (index !== -1 && (index < range.from || index >= range.to)) {
      autoScroll = false;
      chatWindow = around(visibleMessages, index);
    }
    void tick().then(() =>
      requestAnimationFrame(() => {
        document.getElementById(`msg-${msg.id}`)?.scrollIntoView({ block: "nearest" });
        if (!editEl) return;
        editEl.focus();
        editEl.selectionStart = editEl.selectionEnd = editEl.value.length;
        sizeEditor();
      })
    );
  }

  function stopEdit() {
    editingId = null;
    editDraft = "";
    requestAnimationFrame(() => textareaEl?.focus());
  }

  async function saveEdit() {
    const origin = composer;
    const target = editingId ? messageById.get(editingId) : null;
    const text = serialize(editDraft, editMentions).trim();
    stopEdit();
    if (!stillHere(origin) || !target || target.roomCode !== origin.roomCode ||
        !text || text === (target.content ?? "").trim()) return;
    try {
      requireComposerRoom(origin.roomCode);
      await editMessage(target, text);
    } catch (err) {
      if (!stillHere(origin)) return;
      sendError = err instanceof Error ? err.message : "Could not save the edit";
    }
  }

  function sizeEditor() {
    if (!editEl) return;
    editEl.style.height = "auto";
    editEl.style.height = `${Math.min(editEl.scrollHeight, 320)}px`;
  }

  function handleEditKeydown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      stopEdit();
    } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void saveEdit();
    }
  }

  async function submit() {
    // Sends may overlap. Offline DMs wait on transport and storage, and
    // dropping every Enter until that finishes loses the user's next
    // messages entirely. Drafts/replies are captured per invocation, and
    // sending previews already carry their own generation tokens.
    const text = draft.trim();
    if (!text && stagedFiles.length === 0) return;
    const submittedComposer = composer;
    if (!stillHere(submittedComposer)) return;
    const clearSubmitted = composer.captureSend();
    const submittedRoom = submittedComposer.roomCode;
    const destination = { expectedRoom: submittedRoom, channel: submittedComposer.channel };
    const submittedFiles = [...stagedFiles];
    const sentReplyId = replyTargetId;
    sendError = null;
    try {
    requireComposerRoom(submittedRoom);
    if (replyTarget && replyTarget.roomCode !== submittedRoom) throw new Error("Conversation changed");

    const salute = text === SALUTE_TRIGGER;
    if (salute) commandPopupOpen = false;

    // Plugin commands run their own handlers. The salute uses the composer send path.
    const slashMatch = salute ? null : text.match(/^\/([a-z0-9-]+)\s?(.*)$/);
    if (slashMatch) {
      const [, commandName, args] = slashMatch;
      const registry = getRegistry();
      let found = false;

      for (const [pluginId, registered] of registry) {
        if (!isPluginEnabled(pluginId)) continue;
        const plugin = await getPlugin(pluginId);
        if (!stillHere(submittedComposer)) return;
        requireComposerRoom(submittedRoom);
        if (!plugin || !plugin.commands || !(commandName in plugin.commands))
          continue;

        found = true;
        const handler = plugin.commands[commandName];
        const hostApi: HostApi = makeHostApi(pluginId, submittedRoom);
        // A retry supersedes the complaint about the last attempt.
        dismissPluginErrorsFor(pluginId, submittedRoom);
        // What was on screen before this run: a command that works clears
        // it, whichever plugin complained - but not what this run itself
        // says on the way (/ping's "pinging the rest").
        const before = freshErrorsFor(submittedRoom).map((e) => e.id);

        try {
          await handler(args, hostApi);
          if (!submittedComposer.active) return;
          dismissPluginErrors(before);
          if (!clearSubmitted() || !stillHere(submittedComposer)) return;
          stopTyping();
          clearSentReply(sentReplyId);
          autoScroll = true;
          requestAnimationFrame(() => {
            if (!stillHere(submittedComposer)) return;
            autoResize();
            textareaEl?.focus();
          });
        } catch (err) {
          if (!submittedComposer.active) return;
          // The plugin's own words, in the chat where they were asked for;
          // the draft stays for fixing.
          // The room it was typed in, not whichever is open once it threw.
          showPluginError(
            pluginId,
            submittedRoom,
            err instanceof Error && err.message ? err.message : `/${commandName} did not work. Your draft has been kept.`,
          );
          autoScroll = true;
        }
        return;
      }

      if (!found) {
        if (!stillHere(submittedComposer)) return;
        commandHint = `Unknown command /${commandName} - type / to see what is available`;
        // Typing clears it too, but a hint left alone must fade by itself.
        clearTimeout(commandHintTimer);
        commandHintTimer = setTimeout(() => (commandHint = null), 5000);
        return;
      }
    }

    // Mentions ride the wire as signed @[did] tokens; the input kept names.
    const wireText = salute ? SALUTE_KAOMOJI : serialize(text, draftMentionMap, draftOptions);

    if (stagedFiles.length > 0) {
      const sendToken = beginSendingPreview(stagedFiles, wireText);
      const replyTo = replyTarget
        ? {
            id: replyTarget.id,
            senderName: displayName(replyTarget),
            content: getQuotableText(replyTarget),
          }
        : undefined;
      // The message is on screen already, where it will land (the sending
      // row), so the composer empties now, as in any chat app. It used to
      // hold the draft, the staged picture and a "Saving and sending" line
      // until the send finished - a second copy of the message, off to the
      // side. A send that fails hands everything back.
      clearStagedFiles();
      stopTyping();
      const finish = submittedComposer.beginSend();
      replyTargetId = null;
      mentionPopupOpen = false;
      autoScroll = true;
      requestAnimationFrame(() => { if (stillHere(submittedComposer)) autoResize(); });
      try {
        await sendFiles(submittedFiles, wireText, { ...destination, replyTo });
        finish(true);
      } catch (err) {
        // Back into the composer, unless something new was started there.
        if (finish(false) && stillHere(submittedComposer) && stagedFiles.length === 0) {
          replyTargetId ??= sentReplyId;
          stagedFiles = submittedFiles;
          requestAnimationFrame(() => { if (stillHere(submittedComposer)) autoResize(); });
        }
        throw err;
      } finally {
        clearSendingPreview(sendToken);
      }
      requestAnimationFrame(() => { if (stillHere(submittedComposer)) textareaEl?.focus(); });
      return;
    }

    // Consume this edit synchronously. Another Enter must see an empty
    // composer, but a newly typed message can go out without waiting.
    const reply = replyTarget;
    const finish = submittedComposer.beginSend();
    stopTyping();
    clearSentReply(sentReplyId);
    mentionPopupOpen = false;
    autoScroll = true;
    // The composer grew with the multiline draft; clearing the value does
    // not fire input, so shrink it back explicitly.
    requestAnimationFrame(() => {
      if (!stillHere(submittedComposer)) return;
      autoResize();
      textareaEl?.focus();
    });
    try {
      if (reply) await sendReply(wireText, reply, submittedRoom);
      else await sendMessage(wireText, destination);
      finish(true);
    } catch (err) {
      if (finish(false) && stillHere(submittedComposer)) {
        replyTargetId ??= sentReplyId;
        requestAnimationFrame(() => { if (stillHere(submittedComposer)) autoResize(); });
      }
      throw err;
    }
    } catch (err) {
      if (!stillHere(submittedComposer)) return;
      sendError = err instanceof Error ? err.message : "Could not send. Your draft and files have been kept.";
    }
  }

  /**
   * A send that finishes clears the reply it went out with - not one started
   * while it was on its way. Sends overlap (see submit), and clearing
   * whatever was current dropped a reply picked during the last one's send.
   */
  function clearSentReply(sentReplyId: string | null) {
    if (replyTargetId === sentReplyId) replyTargetId = null;
  }

  /** Folded runs a reader chose to open. */
  const revealedBlocked = new SvelteSet<string>();

  /** A soft-blocked person's messages, folded (blocked-folds.ts). */
  const blockedFolds = $derived.by(() => {
    void blocks.version;
    return foldBlocked(
      renderedMessages,
      (senderId) => {
        const did = senderDid(senderId) || senderId;
        return isBlockedDid(did) ? did : null;
      },
      isSelfSender,
      revealedBlocked,
    );
  });

  function startReply(msg: Message) {
    replyTargetId = msg.id;
    reactionPickerFor = null;
    requestAnimationFrame(() => textareaEl?.focus());
  }

  /**
   * Double-click a message's empty space to reply to it (desktop; phones have
   * the swipe). Text, links, media and buttons keep their own double click.
   */
  function replyOnDoubleClick(msg: Message, e: MouseEvent) {
    const row = e.currentTarget as HTMLElement;
    if (!isBlankMessageSpot(e.target, row, e.clientX, e.clientY)) return;
    window.getSelection()?.removeAllRanges();
    startReply(msg);
  }

  /** The second press of a double click selects the nearest word, even from
   *  empty space beside a line; on empty space that selection is not wanted. */
  function blockBlankSelection(e: MouseEvent) {
    if (e.button !== 0 || e.detail < 2) return;
    if (isBlankMessageSpot(e.target, e.currentTarget as HTMLElement, e.clientX, e.clientY)) {
      e.preventDefault();
    }
  }

  function openReactionPicker(msgId: string, trigger: HTMLElement) {
    reactionReturnFocus = null;
    reactionAnchor = trigger.getBoundingClientRect();
    reactionPickerFor = msgId;
  }

  function closeReactionPicker() {
    reactionPickerFor = null;
    activeMessageId = null;
    reactionReturnFocus?.focus({ preventScroll: true });
    reactionReturnFocus = null;
  }

  /** Drop an emoji in at the caret, replacing any selection. */
  function insertEmoji(emoji: string) {
    const el = textareaEl;
    if (!el) {
      composer.text += emoji;
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    composer.text = draft.slice(0, start) + emoji + draft.slice(end);
    // The value lands on the next flush, so the caret has to wait for it.
    requestAnimationFrame(() => {
      if (!textareaEl) return;
      const caret = start + emoji.length;
      textareaEl.focus();
      textareaEl.setSelectionRange(caret, caret);
      autoResize();
    });
  }

  // Second half of a cross-component jump (see ui-state): AppView got this
  // room on screen; scroll to the row once the history has rendered.
  $effect(() => {
    const jump = uiState.jumpToMessage;
    if (!jump || jump.roomCode !== roomCode || !initialScrollDone) return;
    uiState.jumpToMessage = null;
    untrack(() => jumpToMessage(jump.messageId, jump.revealed));
  });

  /** Scroll to a message and flash it - one this view does not hold, from
   *  storage (chat-window.ts, planJump). */
  function jumpToMessage(messageId: string, revealed = false) {
    // A blocked person's message is folded and has no row to scroll to:
    // jumping to it (a reply's quote, search, a pin) opens it first.
    revealedBlocked.add(messageId);
    const plan = planJump(visibleMessages, range, messageId, revealed);
    if (plan.kind === "reveal") void revealStored(roomCode, messageId);
    if (plan.kind !== "show" || !messagesEl) return;
    // Held but not mounted: a window around it first, held still so the
    // rows around it stay while it is read.
    const moved = !plan.mounted;
    if (moved) {
      autoScroll = false;
      chatWindow = around(visibleMessages, plan.index);
    }
    void tick().then(() =>
      requestAnimationFrame(() => {
        const el = document.getElementById(`msg-${messageId}`);
        if (!el || !messagesEl) return;
        el.scrollIntoView({ behavior: moved ? "instant" : "smooth", block: "center" });
        el.classList.add("ring-1", "ring-primary/60", "bg-primary/5");
        setTimeout(() => {
          el.classList.remove("ring-1", "ring-primary/60", "bg-primary/5");
        }, 900);
      })
    );
  }

  // Pinned messages: private to this user, stored on the room record.
  const pinnedIds = $derived(pinnedMessagesOf(roomCode));
  const pinnedSet = $derived(new Set(pinnedIds));
  /** Pinned messages older than the loaded page, read from storage. */
  let pinnedFromStore = $state(new Map<string, Message | null>());

  $effect(() => {
    if (!uiState.pinnedOpen) return;
    const loaded = new Set(messages.map((m) => m.id));
    const missing = pinnedIds.filter(
      (id) => !loaded.has(id) && !pinnedFromStore.has(id)
    );
    if (missing.length === 0) return;
    void Promise.all(missing.map((id) => getMessage(id).catch(() => undefined))).then(
      (rows) => {
        const next = new Map(pinnedFromStore);
        missing.forEach((id, i) => next.set(id, rows[i] ?? null));
        pinnedFromStore = next;
      }
    );
  });

  /** Newest pin first; a pin whose message is gone shows as unavailable. */
  const pinnedEntries = $derived(
    [...pinnedIds].reverse().map((id) => ({
      id,
      msg: messageById.get(id) ?? messages.find((m) => m.id === id) ?? pinnedFromStore.get(id) ?? null,
    }))
  );

  /**
   * Pictures a pinned message carries, as thumbnails: image attachments
   * (drawn once this device holds the bytes) and a message that is just a
   * gif link, the way the chat itself renders one inline.
   */
  function pinnedImages(msg: Message): { key: string; url: string | null; alt: string; gif: boolean; spoiler?: boolean }[] {
    if (msg.type === MessageType.File) {
      return (msg.meta?.files ?? [])
        .filter((f) => showsAsImage(f.mimeType))
        .slice(0, 4)
        .map((f) => ({
          key: f.infoHash,
          url: fileTransfers.get(f.infoHash)?.blobURL ?? null,
          alt: shownFileName(f.filename, f.mimeType),
          gif: f.mimeType === "image/gif",
          spoiler: isSpoilerImage(f.filename, f.mimeType),
        }));
    }
    const text = (msg.content ?? "").trim();
    return isGifUrl(text) ? [{ key: text, url: text, alt: "GIF", gif: true }] : [];
  }

  /** The words beside the pictures: the caption and any non-image files. */
  function pinnedPreview(msg: Message): string {
    if (msg.type === MessageType.File) {
      const caption = stripMarkdown(msg.content ?? "", resolveMentionDisplayName);
      const others = (msg.meta?.files ?? [])
        .filter((f) => !showsAsImage(f.mimeType))
        .map((f) => f.filename);
      return [caption, ...others].filter(Boolean).join(" · ");
    }
    if (isGifUrl(msg.content ?? "")) return "";
    return stripMarkdown(msg.content ?? "", resolveMentionDisplayName);
  }

  function openPinned(msg: Message): void {
    uiState.pinnedOpen = false;
    void revealMessage(roomCode, msg.id, msg.lamport);
  }

  async function sendOrReplyWithMessage(content: string): Promise<void> {
    const origin = composer;
    if (!stillHere(origin)) return;
    // Send a message (text or URL) with reply context if set. Mirrors the
    // reply branching logic from submit() so GIF selections preserve reply targets.
    const sentReplyId = replyTargetId;
    try {
      if (replyTarget) await sendReply(content, replyTarget, origin.roomCode);
      else await sendMessage(content, { expectedRoom: origin.roomCode, channel: origin.channel });
    } catch (err) {
      if (!stillHere(origin)) return;
      sendError = err instanceof Error ? err.message : "Could not send this GIF; please try again.";
      return;
    }
    if (!stillHere(origin)) return;
    // Clear reply state exactly as submit() does.
    clearSentReply(sentReplyId);
    autoScroll = true;
  }

  function handleGifSelect(url: string) {
    sendOrReplyWithMessage(url);
  }

  function handleGifFileSelect(file: File) {
    const origin = composer;
    if (!stillHere(origin) || (replyTarget && replyTarget.roomCode !== origin.roomCode)) return;
    // A saved uploaded gif re-enters as a fresh file send: re-seeded, and
    // inlined into the message when small enough.
    const sendToken = beginSendingPreview([file], "");
    const sentReplyId = replyTargetId;
    sendFiles([file], "", {
      expectedRoom: origin.roomCode,
      channel: origin.channel,
      replyTo: replyTarget
        ? {
            id: replyTarget.id,
            senderName: displayName(replyTarget),
            content: getQuotableText(replyTarget),
          }
        : undefined,
    })
      .catch((err) => {
        if (stillHere(origin)) sendError = err instanceof Error ? err.message : "Could not send this GIF; please try again.";
      })
      .finally(() => {
        clearSendingPreview(sendToken);
        if (!stillHere(origin)) return;
        // Clear reply state exactly as submit() does.
        clearSentReply(sentReplyId);
        autoScroll = true;
      });
  }

  async function handleLoadMore() {
    if (loadingMore || !canLoadOlder || messages.length === 0) return;
    loadingMore = true;
    const oldest = messages[0];
    const more = await loadMoreMessages(oldest);
    hasMoreHistory = more;
    loadingMore = false;
  }

  /** The same for a picture marked as a spoiler and not, so marking one keeps
   *  its tile, its preview and its fingerprint. */
  function fileKey(file: File): string {
    return `${shownFileName(file.name, file.type)}:${file.size}:${file.lastModified}`;
  }

  async function fingerprintFile(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function addFilesToStage(files: FileList | File[]) {
    const target = composer;
    const incoming = Array.from(files);
    if (!incoming.length || !stillHere(target)) return;
    target.changed();

    const dedup = new Map(stagedFiles.map((file) => [fileKey(file), file]));
    const existingFingerprints = new Set<string>();

    for (const file of stagedFiles) {
      const key = fileKey(file);
      let fp = stagedFileFingerprints.get(key);
      if (!fp) {
        fp = await fingerprintFile(file);
        if (!stillHere(target)) return;
        stagedFileFingerprints.set(key, fp);
      }
      existingFingerprints.add(fp);
    }

    for (const file of incoming) {
      // Receivers refuse a message carrying more than MAX_MESSAGE_FILES, so
      // stop staging there rather than let a send be rejected on arrival.
      if (dedup.size >= MAX_MESSAGE_FILES) break;
      const key = fileKey(file);
      const fp = await fingerprintFile(file);
      if (!stillHere(target)) return;
      if (existingFingerprints.has(fp)) continue;
      existingFingerprints.add(fp);
      stagedFileFingerprints.set(key, fp);
      dedup.set(key, file);
    }

    stagedFiles = [...dedup.values()];
    dragOverlayActive = false;
    dragDepth = 0;
  }

  function toggleStagedSpoiler(target: File) {
    const marked = withSpoiler(target, !isSpoilerImage(target.name, target.type));
    stagedFiles = stagedFiles.map((file) => (file === target ? marked : file));
  }

  function removeStagedFile(target: File) {
    const key = fileKey(target);
    stagedFiles = stagedFiles.filter((file) => fileKey(file) !== key);

    const url = stagedPreviewUrls.get(key);
    if (url) {
      URL.revokeObjectURL(url);
      const map = new Map(stagedPreviewUrls);
      map.delete(key);
      stagedPreviewUrls = map;
    }
    stagedFileFingerprints.delete(key);
  }

  function clearStagedFiles() {
    for (const url of stagedPreviewUrls.values()) {
      URL.revokeObjectURL(url);
    }
    stagedPreviewUrls = new Map();
    stagedFiles = [];
    stagedFileFingerprints.clear();
    if (fileInputEl) fileInputEl.value = "";
  }

  function isPreviewable(file: File): boolean {
    return showsAsImage(file.type) || file.type.startsWith("video/");
  }

  function getStagedPreviewURL(file: File): string | null {
    if (!isPreviewable(file)) return null;
    return stagedPreviewUrls.get(fileKey(file)) ?? null;
  }

  function hasFilesInDataTransfer(dt: DataTransfer | null): boolean {
    if (!dt) return false;
    if (dt.items && dt.items.length > 0)
      return Array.from(dt.items).some((item) => item.kind === "file");
    if (dt.files && dt.files.length > 0) return true;
    return Array.from(dt.types).includes("Files");
  }

  function handleRootDragEnter(e: DragEvent) {
    if (!hasFilesInDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth += 1;
    dragOverlayActive = true;
  }

  function handleRootDragOver(e: DragEvent) {
    if (!hasFilesInDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    dragOverlayActive = true;
  }

  function handleRootDragLeave(e: DragEvent) {
    if (!hasFilesInDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragOverlayActive = false;
  }

  function handleRootDrop(e: DragEvent) {
    if (!hasFilesInDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth = 0;
    dragOverlayActive = false;
    if (!e.dataTransfer?.files?.length) return;
    void addFilesToStage(e.dataTransfer.files).then(() => focusComposer("drop"));
  }

  /**
   * How we look in this room. Resolved once, not four or five times in
   * every message of ours: it reads the room list, which moves with every
   * unread count anywhere.
   */
  const ownProfile = $derived(
    getScopedProfile(roomCode.startsWith("rd2_") ? roomCode : null)
  );

  /** The old room this one was moved from, if any (legacy-move.ts). */
  const movedFromRoom = $derived.by(() => {
    const code = roomsStore.rooms.find((r) => r.roomCode === roomCode)?.archiveOf;
    return code ? (roomsStore.rooms.find((r) => r.roomCode === code) ?? null) : null;
  });

  let copyMenuOpen = $state(false);
  /** The phone header's overflow sheet: what the header has no room for. */
  let moreOpen = $state(false);

  /** Leave/delete asks twice unless it is an ephemeral call. */
  function leaveOrConfirm() {
    if (!ephemeral && !confirmingDelete) {
      confirmingDelete = true;
      setTimeout(() => (confirmingDelete = false), 3000);
      return;
    }
    confirmingDelete = false;
    moreOpen = false;
    onLeave();
  }
  let invitationOpen = $state(false);
  $effect(() => {
    if (uiState.invitationRoomRequested === roomCode) {
      uiState.invitationRoomRequested = null;
      invitationOpen = true;
    }
  });
  // Copy and share are a quick call's: a room's Invite opens the invite
  // dialog instead (short code first), so only `inviteLink` is ever sent.
  async function copyCode() {
    copyMenuOpen = false;
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
    } catch {
      return;
    }
    copied = true;
    setTimeout(() => (copied = false), 2000);
  }

  // The OS share sheet, where there is one. Only offered when the browser
  // actually has it, or the menu would carry two entries that do the same
  // thing; the catch still falls back to the clipboard, because a share can
  // fail on a page the sheet refuses to hand on.
  const canShare = $derived(
    typeof navigator !== "undefined" && typeof navigator.share === "function"
  );

  async function shareLink() {
    copyMenuOpen = false;
    if (!inviteLink) return;
    try {
      await navigator.share({ url: inviteLink });
    } catch (err) {
      // Dismissing the sheet is not a failure and must not silently copy
      // something the user decided not to send.
      if ((err as Error)?.name === "AbortError") return;
      await copyCode();
    }
  }

  /**
   * How loud this conversation is allowed to be, cycled from the header.
   *
   * Three states rather than a mute toggle: a busy room you still want to be
   * pulled out of by name is the common case, and it had no expression at all.
   * The icon carries the state, because "is this room muted" is a question you
   * ask by glancing at the header, not by opening a menu.
   */
  /**
   * The bell is the channel's on screen (notify-prefs.svelte.ts), the
   * original chat's too: its own mode, or the room's while it follows the
   * room, and its label names it. With one chat it is the room's, as it was
   * before channels, and in a muted room it is the room's too (bellScope).
   */
  const notifyMode = $derived(effectiveNotifyMode(roomCode, channel));
  const roomNotify = $derived(getRoomNotifyMode(roomCode));
  const notifyText = $derived(notifyLabel(notifyMode, heading, roomNotify));
  function cycleNotify(): void {
    const next = NOTIFY_NEXT[notifyMode];
    if (bellScope(textChannels, channel, roomNotify) === "room")
      setRoomNotifyMode(roomCode, next, textChannels.map((c) => c.id));
    else setChannelNotifyMode(roomCode, channel, channelModeToStore(next, roomNotify));
  }

  /**
   * A reply typed into a notification that could not be sent - the user had
   * moved on by the time the intent drained - waits as a draft. Opening the
   * conversation it was meant for hands it back rather than losing it.
   *
   * The composer is read through untrack so this is an effect about the room
   * changing, not one that re-runs on every keystroke, and anything already
   * in the box wins: clobbering half a sentence somebody is writing is worse
   * than making them open the conversation twice.
   */
  $effect(() => {
    const code = roomCode;
    if (untrack(() => draft).trim()) return;
    const pending = takeDroppedReplyDraft(code);
    if (!pending) return;
    composer.text = pending;
    void tick().then(autoResize);
  });

  function handleMessageClick(msgId: string) {
    if (!isMobile) return;
    activeMessageId = activeMessageId === msgId ? null : msgId;
  }

  function autoResize() {
    if (!textareaEl) return;
    textareaEl.style.height = "auto";
    textareaEl.style.height = textareaEl.scrollHeight + "px";
  }

  function resetSwipe() {
    swipeMessageId = null;
    swipeDirection = "undecided";
    isSwiping = false;
    swipeDelta = 0;
    swipeFired = false;
  }

  function handleTouchStart(msgId: string, e: TouchEvent) {
    if (e.touches.length !== 1) {
      resetSwipe();
      return;
    }

    const touch = e.touches[0];
    const rowEl = e.currentTarget as HTMLElement | null;
    const rect = rowEl?.getBoundingClientRect();
    swipeCanReply = !rect || touch.clientX >= rect.left + rect.width * 0.5;

    swipeStartX = touch.clientX;
    swipeStartY = touch.clientY;
    swipeDelta = 0;
    swipeFired = false;
    swipeMessageId = msgId;
    swipeDirection = "undecided";
    isSwiping = false;
  }

  function handleTouchMove(msgId: string, e: TouchEvent) {
    if (swipeMessageId !== msgId || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const deltaX = touch.clientX - swipeStartX;
    const deltaY = touch.clientY - swipeStartY;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    if (absX < SWIPE_DEADZONE && absY < SWIPE_DEADZONE) return;

    if (swipeDirection === "undecided") {
      if (absX > absY * SWIPE_DIRECTION_RATIO) {
        swipeDirection = "horizontal";
      } else if (absY > absX) {
        swipeDirection = "vertical";
        swipeMessageId = null;
        isSwiping = false;
        return;
      }
    }

    if (swipeDirection !== "horizontal") return;

    // Only leftward moves the row, and only from a right-half touch; a
    // rightward swipe is the message area's (regionTouchMove), and the row
    // stays put for it.
    const raw = deltaX < 0 && swipeCanReply ? deltaX : 0;
    isSwiping = true;
    swipeDelta = raw;

    // Act the moment the threshold is crossed rather than on touchend: the
    // browser can cancel the touch mid-gesture, and then no touchend comes.
    if (swipeAction(raw) === "reply" && !swipeFired) {
      swipeFired = true;
      const msg = visibleMessages.find((m) => m.id === msgId);
      if (msg) {
        navigator.vibrate?.(10);
        startReply(msg);
        activeMessageId = null;
      }
    }
  }

  function handleTouchEnd(msgId: string) {
    if (swipeMessageId !== msgId) return;
    resetSwipe();
  }

  /**
   * Swiping right anywhere in the message area opens the rooms sidebar.
   * On the area rather than the rows so it works with no messages, and the
   * rows do not move for it: it is navigation, not something done to a
   * message.
   */
  let regionSwipe: { x: number; y: number; dir: SwipeDirection } | null = null;

  function regionTouchStart(e: TouchEvent) {
    const t = e.touches.length === 1 ? e.touches[0] : null;
    regionSwipe = t ? { x: t.clientX, y: t.clientY, dir: "undecided" } : null;
  }

  function regionTouchMove(e: TouchEvent) {
    if (!regionSwipe || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - regionSwipe.x;
    const absX = Math.abs(dx);
    const absY = Math.abs(t.clientY - regionSwipe.y);
    if (absX < SWIPE_DEADZONE && absY < SWIPE_DEADZONE) return;
    if (regionSwipe.dir === "undecided") {
      if (absX > absY * SWIPE_DIRECTION_RATIO) regionSwipe.dir = "horizontal";
      else if (absY > absX) {
        regionSwipe = null;
        return;
      }
    }
    if (regionSwipe.dir === "horizontal" && swipeAction(dx) === "sidebar") {
      regionSwipe = null;
      resetSwipe();
      onOpenSidebar?.();
    }
  }

  $effect(() => {
    const handler = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[id^="msg-"]'))
        activeMessageId = null;
    };
    window.addEventListener("click", handler);
    return () => window.removeEventListener("click", handler);
  });

  $effect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (!files || files.length === 0) return;
      e.preventDefault();
      void addFilesToStage(files).then(() => focusComposer("paste"));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  $effect(() => {
    if (!incomingSharedFiles.length) return;
    void addFilesToStage(incomingSharedFiles);
    if (incomingSharedText && !draft.trim()) composer.text = incomingSharedText;
    onConsumeIncomingShared?.();
  });

  $effect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // A reply in progress is the most immediate thing to back out of.
      if (replyTargetId) {
        e.preventDefault();
        replyTargetId = null;
        return;
      }
      if (stagedFiles.length === 0) return;
      e.preventDefault();
      clearStagedFiles();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  $effect(() => {
    const onWindowDragEnter = (e: DragEvent) => {
      if (!hasFilesInDataTransfer(e.dataTransfer)) return;
      e.preventDefault();
      dragDepth += 1;
      dragOverlayActive = true;
    };
    const onWindowDragOver = (e: DragEvent) => {
      if (!hasFilesInDataTransfer(e.dataTransfer)) return;
      e.preventDefault();
      dragOverlayActive = true;
    };
    const onWindowDragLeave = (e: DragEvent) => {
      if (!hasFilesInDataTransfer(e.dataTransfer)) return;
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dragOverlayActive = false;
    };
    const onWindowDrop = (e: DragEvent) => {
      if (!hasFilesInDataTransfer(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer?.files?.length)
        void addFilesToStage(e.dataTransfer.files).then(() => focusComposer("drop"));
      dragDepth = 0;
      dragOverlayActive = false;
    };

    window.addEventListener("dragenter", onWindowDragEnter);
    window.addEventListener("dragover", onWindowDragOver);
    window.addEventListener("dragleave", onWindowDragLeave);
    window.addEventListener("drop", onWindowDrop);

    return () => {
      window.removeEventListener("dragenter", onWindowDragEnter);
      window.removeEventListener("dragover", onWindowDragOver);
      window.removeEventListener("dragleave", onWindowDragLeave);
      window.removeEventListener("drop", onWindowDrop);
    };
  });

  $effect(() => {
    const nextMap = new Map(stagedPreviewUrls);
    const activeKeys = new Set<string>();

    for (const file of stagedFiles) {
      if (!isPreviewable(file)) continue;
      const key = fileKey(file);
      activeKeys.add(key);
      if (!nextMap.has(key)) nextMap.set(key, safeObjectURL(file));
    }

    for (const [key, url] of nextMap) {
      if (activeKeys.has(key)) continue;
      URL.revokeObjectURL(url);
      nextMap.delete(key);
    }

    const changed =
      nextMap.size !== stagedPreviewUrls.size ||
      [...nextMap.entries()].some(([k, v]) => stagedPreviewUrls.get(k) !== v);
    if (changed) stagedPreviewUrls = nextMap;
  });

  $effect(() => {
    return () => {
      for (const url of stagedPreviewUrls.values()) URL.revokeObjectURL(url);
    };
  });

  // Untracked: markSeen reads the room's record and then writes its read
  // mark to that same record. Tracked, it was its own trigger, and a room
  // left on any channel but the original one marked itself read, and wrote
  // the record to storage, as fast as the page could run.
  $effect(() => {
    void roomCode;
    void channel;
    if (messages.length > 0) untrack(() => void markSeen().catch(() => {}));
  });

  // markSeen refuses to run while the page is hidden, so the room the user was
  // parked on keeps its unread count in a background tab. Catch it up the
  // moment they look again.
  function markSeenOnReturn(): void {
    if (document.visibilityState === "visible") markSeen().catch(() => {});
  }

  /**
   * Put the caret in the composer when a conversation opens or the window
   * comes back, so typing just works. Only where there is a real keyboard -
   * on a touch screen this would throw up the on-screen one over the chat -
   * and never over something the user is already in: another field, an open
   * dialog, or text they have selected to copy.
   *
   * Also once a pasted or dropped file is staged, so Enter sends it. Selected
   * text does not hold that back. A drop is aimed at this chat, so it takes
   * the caret from another field too; a paste does not, or the rest of what
   * was being typed there would land in this conversation.
   */
  function focusComposer(staged?: "paste" | "drop"): void {
    if (!textareaEl || isMobile) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== textareaEl &&
      active.closest(
        staged === "drop"
          ? "[role='dialog'], [role='alertdialog']"
          : "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog']"
      )
    ) {
      return;
    }
    if (!staged && window.getSelection()?.isCollapsed === false) return;
    textareaEl.focus({ preventScroll: true });
  }

  $effect(() => {
    void roomCode;
    uiState.pinnedOpen = false;
  });

  $effect(() => {
    void roomCode;
    // After the frame that swaps the conversation in, and after the sidebar
    // button or palette row that was pressed has had its own focus handling.
    const frame = requestAnimationFrame(() => focusComposer());
    return () => cancelAnimationFrame(frame);
  });

  // Coming back to the window restores whatever was focused before, so only
  // step in when that was nothing at all.
  function focusComposerOnReturn(): void {
    if (document.activeElement && document.activeElement !== document.body) return;
    focusComposer();
  }

  function shouldShowHeader(current: Message, previous?: Message): boolean {
    return startsMessageGroup(current, previous, (id) => senderDid(id) || id);
  }

  function shouldShowDateSep(current: number, previous?: number): boolean {
    if (!previous) return true;
    return (
      new Date(current).toDateString() !== new Date(previous).toDateString()
    );
  }

  function formatDate(ts: number): string {
    const date = new Date(ts);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return "Today";
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    return date.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: date.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
    });
  }

  /**
   * senderId is usually a DID, but messages stored before the sender's DID was
   * known carry their peerId instead - and peerNames/peerAvatars are keyed by
   * DID only, so looking up the raw senderId silently missed and the message
   * kept whatever name it was saved with, with no avatar at all.
   */
  function senderDid(senderId: string): string {
    return peerIdToDid(senderId);
  }

  function initials(msg: Message): string {
    return (displayName(msg) || msg.senderId).charAt(0).toUpperCase();
  }

  /**
   * The sender's profile for this room, when they have one (room-profile.ts).
   * It is the WHOLE presentation in this room: the sender resolved it against
   * their main profile before sending, so a field it lacks was cleared on
   * purpose and must not be filled in from the main profile.
   */
  function roomProfileOf(senderId: string): PeerProfile | undefined {
    return roomCode.startsWith("rd2_")
      ? peerRoomProfiles.get(roomCode)?.get(senderDid(senderId))
      : undefined;
  }

  function senderAvatar(senderId: string): string | undefined {
    const scoped = roomProfileOf(senderId);
    if (scoped) return scoped.pfpURL;
    return peerAvatars.get(senderDid(senderId)) ?? peerAvatars.get(senderId);
  }

  /** User-picked nickname color, keyed like names (by DID, peerId fallback). */
  function senderColor(senderId: string): string | undefined {
    if (!displayPrefs.showPeerNicknameColors) return undefined;
    const scoped = roomProfileOf(senderId);
    if (scoped) return scoped.color;
    return peerColors.get(senderDid(senderId)) ?? peerColors.get(senderId);
  }

  /** The name-effect fields, from the room profile or else the main one. */
  function senderMeta(senderId: string) {
    const did = senderDid(senderId);
    return roomProfileOf(senderId) ?? peerProfileMeta.get(did) ?? peerProfileMeta.get(senderId);
  }

  /** Name effect, keyed like names (by DID, peerId fallback). Respects showPeerNicknameColors. */
  function senderEffect(senderId: string): string | undefined {
    if (!displayPrefs.showPeerNicknameColors) return undefined;
    return senderMeta(senderId)?.nameEffect;
  }

  /** Gradient stops for the gradient effect, keyed like names. */
  function senderGradients(senderId: string): {
    g2?: string;
    g3?: string;
  } {
    const meta = senderMeta(senderId);
    return { g2: meta?.gradient2 ?? undefined, g3: meta?.gradient3 ?? undefined };
  }

  /** Shimmer state for the name effect, keyed like names. Respects showPeerNicknameColors. */
  function senderShimmer(senderId: string): boolean | undefined {
    if (!displayPrefs.showPeerNicknameColors) return undefined;
    return senderMeta(senderId)?.nameShimmer;
  }

  /** Glow state for the name effect, keyed like names. Respects showPeerNicknameColors. */
  function senderGlow(senderId: string): boolean | undefined {
    if (!displayPrefs.showPeerNicknameColors) return undefined;
    return senderMeta(senderId)?.nameGlow;
  }

  /** Tag chip, keyed like names. Deliberately NOT behind
   *  showPeerNicknameColors: the tag is content, like the name; the colors
   *  pref governs decoration of the name itself. */
  function senderTag(
    senderId: string
  ): { text: string; textColor: string; chipColor: string } | null {
    const meta = senderMeta(senderId);
    if (!meta?.tagText) return null;
    return {
      text: meta.tagText,
      textColor: meta.tagTextColor ?? "#000000",
      chipColor: meta.tagChipColor ?? "#e5e7eb",
    };
  }

  /** Live name wins over the one stored with the message, so a rename shows up
   *  on everything that person ever said, not just what they say next. */
  function displayNameFor(senderId: string, stored?: string): string {
    return (
      roomProfileOf(senderId)?.nickname || peerNames.get(senderDid(senderId)) ||
      peerNames.get(senderId) ||
      stored ||
      senderId.slice(0, 8)
    );
  }

  function displayName(msg: Message): string {
    return displayNameFor(msg.senderId, msg.senderName);
  }

  // ── Typing indicator ──────────────────────────────────────────────────
  const typing = new TypingAnnouncer<{ roomCode: string; dmPeerId: string | null; channel: string }>(
    (to, on) => {
      if (to.dmPeerId) sendDmTyping(to.dmPeerId, on);
      else sendRoomTyping(to.roomCode, on, to.channel);
    }
  );

  /** On every keystroke. A message request stays silent until accepted. */
  function noteDraftTyping() {
    const hasText = typingPrefs.sendTyping && !dmRequest && draft.trim().length > 0;
    typing.input(hasText, Date.now(), () => {
      if (!roomCode.startsWith("dm-")) return { roomCode, dmPeerId: null, channel };
      if (roomCode !== transportState.roomCode) return null;
      const dmPeerId = transportState.activeDmPeerId;
      return dmPeerId ? { roomCode, dmPeerId, channel: "" } : null;
    });
  }

  function stopTyping() {
    typing.stop();
  }

  // The "stop" goes to the conversation (and channel) being left.
  $effect(() => {
    void roomCode;
    void channel;
    return () => untrack(stopTyping);
  });

  /** Where this conversation's typers are tracked: the room, or its channel. */
  const typingRoom = $derived(typingKey(roomCode, channel));
  const typingNames = $derived(typersIn(typingRoom).map((did) => displayNameFor(did)));
  /** The line under the chat, names set apart. */
  const typingPieces = $derived(typingParts(typingNames));
  /** The same words as plain text, for the live region. */
  const typingText = $derived(typingLine(typingNames));
  /** What the live region says: the words when typing starts, then quiet. */
  let typingAnnounced = { room: "", text: "" };
  const typingSpoken = $derived.by(
    () => (typingAnnounced = nextTypingAnnouncement(typingAnnounced, typingRoom, typingText)).text
  );

  /** What a reply should QUOTE.
   *
   *  The reply snapshot travels unsigned: no canonical version covers
   *  replyTo.senderName or replyTo.content, so any room member can take a
   *  genuine signed message, rewrite the words it appears to be quoting, and
   *  have it verify honestly - and because sync puts by id, their copy
   *  overwrites the original on peers that already hold it. Whenever we hold
   *  the quoted message ourselves, its own signed content is the truth and the
   *  snapshot is ignored. The snapshot is still the fallback for a quote whose
   *  target we never received.
   *
   *  `held` is the quoted message, when we have it. It is looked up by the
   *  row on its own: the lookup re-runs whenever the list changes, and the
   *  quote - with its markdown stripping - only when what it quotes does. */
  function quotedName(r: ReplyTo, held: Message | undefined): string {
    return held ? displayName(held) : r.senderName;
  }

  function quotedText(r: ReplyTo, held: Message | undefined): string {
    if (held) {
      // Use quotable text for held messages so image-only messages show
      // [image] instead of empty content. Held message is the source of truth.
      // Far more than the 160-character snapshot: it is stripped of markdown
      // before it shows and the line truncates itself, so a cut through a
      // link never reaches the screen.
      return getQuotableText(held, QUOTE_SHOWN_CHARS);
    }
    // Snapshot from the wire is already built with quotable text
    return r.content;
  }

  function reactorNames(users: Set<string>): string {
    const names: string[] = [];
    let self = false;
    for (const id of users) {
      if (isSelfSender(id)) self = true;
      else names.push(displayNameFor(id));
    }
    return formatReactorNames(names, self);
  }

  function peerIdForSender(senderId: string): string | null {
    if (peers.includes(senderId)) return senderId;
    const mapped = didToPeerId(senderId);
    if (mapped) return mapped;
    if (senderId.startsWith("12D3") || senderId.startsWith("Qm"))
      return senderId;
    return null;
  }

  /**
   * Who a DM from a profile card goes to: their live peerId when connected,
   * else their DID - a DM works offline too (the queue, and the mailbox when
   * both inboxes are on), so being offline is no reason to hide Message.
   */
  function dmTargetFor(senderId: string): string | null {
    return peerIdForSender(senderId) ?? (senderId.startsWith("did:") ? senderId : null);
  }

  let profileCardFor = $state<{
    did: string;
    name: string;
    avatarUrl?: string;
    color?: string;
  } | null>(null);

  function openProfileFromMessage(msg: Message): void {
    const own = isSelfSender(msg.senderId);
    const did = own ? selfId() : senderDid(msg.senderId);
    profileCardFor = {
      did,
      name: own ? ownProfile.nickname || "You" : displayName(msg),
      avatarUrl: own
        ? (ownProfile.avatarUrl ?? undefined)
        : (senderAvatar(msg.senderId) ?? undefined),
      color: own
        ? (ownProfile.color ?? undefined)
        : senderColor(msg.senderId),
    };
  }

  function openUserMenuFromMessage(msg: Message, e: MouseEvent): void {
    e.stopPropagation();
    const pos = clampMenu(e.clientX, e.clientY);
    if (isSelfSender(msg.senderId)) {
      userMenu = { peerId: null, senderId: msg.senderId, x: pos.x, y: pos.y, msg, own: msg };
      return;
    }
    const peerId = peerIdForSender(msg.senderId);
    userMenu = { peerId, senderId: msg.senderId, x: pos.x, y: pos.y, msg };
  }

  function runSelfAction(action: SelfMenuAction, msg: Message): void {
    closeUserMenu();
    if (action === "profile") openProfileFromMessage(msg);
    else if (action === "edit") openSettings("profile", profileScopeFor(roomCode));
    else
      void navigator.clipboard?.writeText(selfId()).catch(() => {
        // Clipboard blocked: the ID is on the profile card to select by hand.
      });
  }

  function clampMenu(x: number, y: number): { x: number; y: number } {
    if (typeof window === "undefined") return { x, y };
    const menuWidth = 240;
    const menuHeight = 170;
    const pad = 8;
    return {
      x: Math.max(pad, Math.min(x, window.innerWidth - menuWidth - pad)),
      y: Math.max(pad, Math.min(y, window.innerHeight - menuHeight - pad)),
    };
  }

  function closeUserMenu(): void {
    userMenu = null;
  }

  // A person can be referenced by raw peerId or by DID depending on where
  // the reference came from, and a phonebook entry carries both. Compare
  // every form, or the header button shows "Add" for someone already saved
  // (and its toggle then silently removes them).
  async function startDmFromMenu(peerId: string): Promise<void> {
    if (onOpenDm) {
      await onOpenDm(peerId);
    } else {
      // No host to switch the view for us, so the panel: openDmConversation
      // only moves the transport, leaving this pane rendering the room it is
      // still keyed to and the DM invisible.
      await openDmPanel(peerId);
    }
    closeUserMenu();
  }

  async function addFromMenu(peerId: string): Promise<void> {
    await addToPhonebook(peerId);
    await refreshPhonebook();
    closeUserMenu();
  }

  async function removeFromMenu(peerId: string): Promise<void> {
    await removeFromPhonebook(peerId);
    await refreshPhonebook();
    closeUserMenu();
  }

  /**
   * Send this author none of your voice, or send it again: the call tile's
   * toggle and its list, so it holds for the next call too.
   */
  function setVoiceWithheldFromMenu(did: string, withheld: boolean): void {
    closeUserMenu();
    setVoiceWithheld(did, withheld);
  }

  /** Soft block from the author menu: local, and undone the same way. */
  async function toggleBlockFromMenu(senderId: string): Promise<void> {
    const did = senderDid(senderId);
    closeUserMenu();
    try {
      if (isBlockedDid(did)) await unblockPerson(did);
      else await blockPerson(did, transportState.peerNames.get(did) ?? "");
    } catch (err) {
      console.warn("[block] could not change the block:", err);
    }
  }

  // Deleting destroys stored history, so the header button arms first.
  let confirmingDelete = $state(false);

  const isDmChat = $derived(
    transportState.chatMode === "dm" && !!transportState.activeDmPeerId
  );
  /**
   * The header names the channel alone: beside a sidebar that names the
   * room, and on a phone in a room with more than one text channel, where
   * the room's name and the channel's together left room for a bare "#". A
   * room with only its chat keeps its name there: nothing else on a phone
   * says which room this is.
   */
  const channelOnly = $derived((nameInSidebar && !!channelName) || (isMobile && !!heading));
  const receiptIds = $derived(
    // Every message held, not the mounted window: scrolled up, the window's
    // last row is not the end of its run.
    new Set(isDmChat ? dmReceiptIds(visibleMessages, isSelfSender) : [])
  );

  /** What the leave control says, in the words of the sidebar's menus and
   *  the palette: it removes the room or conversation, and its history, from
   *  this device; nobody else loses it. /qc says "Leave call": a quick call
   *  has nothing saved to remove. */
  const leaveText = $derived(
    ephemeral
      ? "Leave call"
      : isDmChat
        ? "Remove conversation"
        : "Leave room"
  );
  /** The door, for a removal too: it reads as "out of this room" at a glance. */
  const LeaveIcon = LogOut;

  // Desktop only: below sm there is no room for two columns, and the call
  // stage would squeeze the messages to nothing.
  const callBeside = $derived(displayPrefs.callChatBeside && !isMobile);

  // The stored pref is a stack id or a custom family name; the resolver turns
  // either into a complete CSS stack, and sanitises the custom case because the
  // value lands in an inline style attribute.
  const chatFontStack = $derived(
    resolveChatFontStack(displayPrefs.chatFontFamily),
  );
  // Opening the user list widens the chat column instead of crushing the
  // message text into what the w-60 aside leaves behind.
  // ── Chat width beside the call ────────────────────────────────────────────
  //
  // The line between the call and the chat can be dragged (SplitHandle), the
  // same way as the one under a stacked stage. The width is the chat's own,
  // the user list's 240px added on top when it is open, so opening the list
  // does not squeeze the conversation. Defaults are magnetic (call-split.ts):
  // the standard 384px and an even split; letting go on 384 returns to it.
  const CHAT_DEFAULT_PX = 384;
  const CHAT_MIN_PX = 320;
  const USER_LIST_PX = 240;
  /** One tile column plus the controls. */
  const STAGE_MIN_WIDTH_PX = 360;

  let splitRowWidth = $state(0);
  let chatDragPx = $state<number | null>(null);
  let chatSnap = $state<number | null>(null);
  let chatDragFrom = 0;

  const chatExtraPx = $derived(showUserList && !isDmChat ? USER_LIST_PX : 0);
  const chatBounds = $derived({
    min: CHAT_MIN_PX,
    max: splitRowWidth - chatExtraPx - STAGE_MIN_WIDTH_PX,
    snaps: [CHAT_DEFAULT_PX, Math.round(splitRowWidth / 2 - chatExtraPx)],
  });
  const chatPx = $derived.by(() => {
    if (chatDragPx !== null) return chatDragPx;
    const chosen = displayPrefs.callChatWidth;
    if (chosen === null || splitRowWidth === 0) return CHAT_DEFAULT_PX;
    return resolveSplit(chosen * splitRowWidth, { ...chatBounds, snaps: [] }).px;
  });

  function chatDragStart(): void {
    chatDragFrom = chatPx;
    chatDragPx = chatPx;
  }

  function chatDragMove(delta: number): void {
    // The handle is the chat's LEFT edge: dragging left widens it.
    const at = resolveSplit(chatDragFrom - delta, chatBounds);
    chatDragPx = at.px;
    chatSnap = at.snap;
  }

  function chatDragEnd(): void {
    if (chatDragPx === null) return;
    setCallChatWidth(
      chatSnap === CHAT_DEFAULT_PX || splitRowWidth === 0
        ? null
        : chatDragPx / splitRowWidth
    );
    chatDragPx = null;
    chatSnap = null;
  }

  function chatStep(direction: -1 | 1): void {
    if (splitRowWidth === 0) return;
    // +1 moves the line right: the call wider, the chat narrower.
    const at = resolveSplit(chatPx - direction * splitRowWidth * 0.05, {
      ...chatBounds,
      snaps: [],
    });
    setCallChatWidth(at.px / splitRowWidth);
  }

  const chatBesideCall = $derived(callBeside && showCallView);
  const chatColClass = $derived(
    chatBesideCall
      ? `shrink-0 border-l border-border transition-[width] ease-out motion-reduce:transition-none ${
          chatDragPx !== null ? "duration-75" : "duration-200"
        }`
      : "flex-1"
  );
  const chatColStyle = $derived(
    chatBesideCall ? `width:${chatPx + chatExtraPx}px` : ""
  );

  /** Offline and either inbox off: this DM only lands while you both are online. */
  const dmInboxWarning = $derived(
    isDmChat && !ephemeral && transportState.activeDmPeerId
      ? dmInboxNoticeFor(transportState.activeDmPeerId, !mailboxPrefs.enabled)
      : null
  );

  const dmPeerInPhonebook = $derived.by(() => {
    const peerId = transportState.activeDmPeerId;
    if (!peerId) return false;
    return isInPhonebook(peerId);
  });

  /**
   * The person a DM is with, for its header: their picture and whether they
   * are online. Online is the member list's test (peer-online-status.ts):
   * connected, and the connection proven to carry traffic; connected but not
   * yet proven is "connecting".
   */
  const dmPeer = $derived.by(() => {
    // The pane's own conversation too: switching to a room, the transport
    // is still on the DM for a moment.
    const peerId = isDmChat && roomCode.startsWith("dm-") ? transportState.activeDmPeerId : null;
    if (!peerId) return null;
    const did = senderDid(peerId);
    const connected = peers.filter((p) => p === peerId || senderDid(p) === did);
    const proven = connected.some((p) => transportState.provenPeers.has(p));
    return {
      avatarUrl: senderAvatar(peerId),
      color: senderColor(peerId),
      status: proven ? "Online" : connected.length > 0 ? "Connecting" : "Offline",
    };
  });

  async function toggleActiveDmPhonebook(): Promise<void> {
    const peerId = transportState.activeDmPeerId;
    if (!peerId) return;
    // Re-check current state to avoid stale closure issues
    const currentlyInPhonebook = isInPhonebook(peerId);
    if (currentlyInPhonebook) await removeFromPhonebook(peerId);
    else await addToPhonebook(peerId);
    await refreshPhonebook();
  }
</script>

{#key roomCode}
  <InvitationDialog {roomCode} bind:open={invitationOpen} />
{/key}

<svelte:window
  onclick={(e) => {
    closeUserMenu();
    if (copyMenuOpen && !(e.target as HTMLElement).closest("[data-copy-menu]"))
      copyMenuOpen = false;
    // composedPath, not target.closest: unpinning removes the row that was
    // clicked before this runs, and a detached target is inside nothing -
    // which read as a click outside and closed the list on every unpin.
    // A click inside a dialog is not a click on the page either: picking
    // "Show pinned messages" in Ctrl+K opened the list and that same click,
    // reaching here, shut it again.
    if (
      uiState.pinnedOpen &&
      !e
        .composedPath()
        .some(
          (n) =>
            n instanceof Element &&
            (n.hasAttribute("data-pinned-menu") || n.getAttribute("role") === "dialog")
        )
    )
      uiState.pinnedOpen = false;
  }}
  onkeydown={(e) => {
    if (e.key === "Escape") {
      closeUserMenu();
      copyMenuOpen = false;
      uiState.pinnedOpen = false;
      closeReactionPicker();
      activeMessageId = null;
    }
  }}
  onfocus={focusComposerOnReturn}
/>

<svelte:document onvisibilitychange={markSeenOnReturn} />

<!--
  The two chat font properties are declared here and consumed by the message
  body. They are purpose-named on purpose: overriding Tailwind's `--font-mono`
  instead would also retarget every shiki code block, because Preflight resolves
  `code`/`pre`/`kbd`/`samp` from that token.
-->
<div
  use:viewportHeight
  style="--chat-font-family: {chatFontStack}"
  class="relative flex flex-col bg-background text-foreground font-(family-name:--chat-font-family) overflow-hidden"
  role="main"
  ondragenter={handleRootDragEnter}
  ondragover={handleRootDragOver}
  ondragleave={handleRootDragLeave}
  ondrop={handleRootDrop}
>
  {#if dragOverlayActive}
    <div
      class="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-background/85 backdrop-blur-sm border-2 border-dashed border-primary/60"
    >
      <div
        class="rounded-lg bg-card/90 px-4 py-2 text-sm text-foreground shadow-lg"
      >
        Drop files to attach
      </div>
    </div>
  {/if}

  <!-- h-13 keeps this row exactly level with the sidebar header (RoomSidebar),
       and the status-bar inset is ADDED to that height in both places rather
       than eaten out of it - the app paints under a translucent status bar
       (viewport-fit=cover), so without this the room name sat under the
       clock on a phone. -->
  <!-- One list, two frames: a dropdown under the pin on a desktop, a
       bottom drawer on a phone, where a 20rem popover off the header's edge
       is cramped and hard to dismiss. -->
  {#snippet pinnedList()}
    <div class="flex items-center justify-between gap-2 px-3 py-2 text-[10px] font-mono text-muted-foreground">
      <span>Pinned · only you see these</span>
      <span class="tabular-nums" aria-label="{pinnedIds.length} pinned">{pinnedIds.length}</span>
    </div>
    <div class="overflow-y-auto">
      {#each pinnedEntries as entry (entry.id)}
        <div class="group/pin flex items-start gap-1 border-t border-border/60 px-1 py-1">
          {#if entry.msg}
            {@const msg = entry.msg}
            {@const images = pinnedImages(msg)}
            {@const preview = pinnedPreview(msg)}
            <button
              type="button"
              role="menuitem"
              onclick={() => openPinned(msg)}
              class="min-w-0 flex-1 rounded px-2 py-1 text-left hover:bg-muted cursor-pointer"
            >
              <div class="flex items-baseline gap-2 text-xs">
                <span class="truncate font-medium text-foreground">{displayName(msg)}</span>
                <span class="shrink-0 text-[10px] text-muted-foreground">{formatDate(msg.timestamp)}</span>
              </div>
              {#if images.length > 0}
                <div class="mt-1 flex flex-wrap gap-1">
                  {#each images as img (img.key)}
                    {#if img.url}
                      <span class="block size-16 overflow-hidden rounded">
                        <GifImage
                          src={img.url}
                          alt={img.spoiler ? "Spoiler" : img.alt}
                          class="size-16 rounded object-cover {img.spoiler ? 'blur-xl' : ''}"
                          animated={img.gif}
                          animate={img.spoiler ? false : "hover"}
                        />
                      </span>
                    {:else}
                      <!-- Not on this device yet; the chat
                           fetches it, the list only shows it. -->
                      <span class="flex size-16 items-center justify-center rounded bg-muted text-[10px] text-muted-foreground">
                        image
                      </span>
                    {/if}
                  {/each}
                </div>
              {/if}
              {#if preview}
                <p class="line-clamp-2 break-words text-xs text-muted-foreground">
                  {preview}
                </p>
              {:else if images.length === 0}
                <p class="text-xs italic text-muted-foreground">Attachment</p>
              {/if}
            </button>
          {:else}
            <p class="min-w-0 flex-1 px-2 py-1 text-xs italic text-muted-foreground">
              {pinnedFromStore.has(entry.id) ? "Message no longer on this device" : "Loading..."}
            </p>
          {/if}
          <Tip text="Unpin">
            {#snippet children(props)}
              <button
                {...props}
                type="button"
                aria-label="Unpin message"
                onclick={() => void toggleMessagePin(roomCode, entry.id)}
                class="mt-1 inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <PinOff class="size-3.5" />
              </button>
            {/snippet}
            </Tip>
          </div>
        {:else}
          <!-- Taller in the phone drawer: at py-4 the empty sheet was barely
               taller than its own drag handle. -->
          <p class="border-t border-border/60 px-3 {isMobile ? 'py-10' : 'py-4'} text-center text-xs text-muted-foreground">
            No pinned messages. {isMobile ? "Tap" : "Hover"} a message and press the pin to keep it here.
          </p>
        {/each}
      </div>
  {/snippet}

  <header
    class="flex h-[calc(3.25rem+env(safe-area-inset-top))] items-center border-b border-border px-4 pt-[env(safe-area-inset-top)] shrink-0"
  >
    <div class="flex w-full items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        {#if onOpenSidebar}
          <Button
            variant="ghost"
            size="icon"
            onclick={onOpenSidebar}
            aria-label="Open rooms sidebar"
            class="sm:hidden shrink-0 cursor-pointer -ml-1 text-muted-foreground hover:text-foreground"
          >
            <Menu class="size-4" />
          </Button>
        {/if}
        {#if dmPeer}
          <!-- Who the DM is with, as the DM list draws them, and whether
               they are there to answer. -->
          <span class="relative shrink-0" aria-hidden="true">
            <span
              class="flex size-6 items-center justify-center overflow-hidden rounded-full bg-secondary text-[11px] font-bold text-secondary-foreground"
              style={dmPeer.color ? `color: ${dmPeer.color}` : ""}
            >
              {#if dmPeer.avatarUrl}
                <GifImage src={dmPeer.avatarUrl} alt="" class="size-full object-cover" animate="hover" />
              {:else}
                <span class="initial">{headerTitle.charAt(0).toUpperCase()}</span>
              {/if}
            </span>
            <span
              class="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border-2 border-background {dmPeer.status ===
              'Online'
                ? 'bg-green-500'
                : dmPeer.status === 'Connecting'
                  ? 'bg-yellow-500'
                  : 'bg-muted-foreground'}"
            ></span>
          </span>
        {/if}
        <!-- select-text, against the heading rule in app.css: a room name is
             something people copy and paste to each other, not a label. -->
        <h1 class="select-text text-sm font-semibold truncate text-foreground">
          {#if channelOnly}
            <span class="sr-only">{headerTitle}, channel </span><span aria-hidden="true">#</span>{channelName}
          {:else}
            {headerTitle}
          {/if}
          {#if dmPeer}<span class="sr-only">, {dmPeer.status}</span>{/if}
        </h1>
        {#if heading && !channelOnly}
          <span class="select-text min-w-0 truncate text-sm text-muted-foreground">
            <!-- "#general" is one token, as everywhere else the app writes
                 a channel's name in text. -->
            <span class="sr-only">channel </span><span aria-hidden="true">#</span>{heading}
          </span>
        {/if}
        {#if !isDmChat}
          <!-- Not on a phone: the channel's name needs the room more. -->
          <Badge
            variant="outline"
            class="gap-1 text-xs shrink-0 border-border text-muted-foreground max-sm:hidden"
          >
            <Users class="size-3" />
            {memberCount}
          </Badge>
        {/if}
      </div>
      <div class="flex items-center gap-2 shrink-0">
        {#if !isDmChat}
          <!-- Desktop only: the phone header has no room for it next to the
               room name; its overflow sheet carries the same actions. -->
          <div class="relative hidden sm:block" data-copy-menu>
            <!-- A room's Invite opens the invite dialog, short code first: the
                 permanent link is the least private invite there is, so it is
                 no longer the one-click default. A quick call's link is the
                 call itself and has no short code: that keeps its menu. -->
            <Tip text={inviteLink ? (copied ? "Copied" : "Copy invite") : "Invite people"}>
              {#snippet children(props)}
            <Button
              {...props}
              variant="ghost"
              size="icon"
              onclick={() => (inviteLink ? (copyMenuOpen = !copyMenuOpen) : (invitationOpen = true))}
              aria-label={inviteLink ? "Copy invite" : "Invite people"}
              aria-haspopup={inviteLink ? "menu" : "dialog"}
              aria-expanded={inviteLink ? copyMenuOpen : undefined}
              class="flex text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {#if !inviteLink}
                <UserPlus class="size-4" />
              {:else if copied}
                <Check class="size-4 text-primary" />
              {:else}
                <Copy class="size-4" />
              {/if}
            </Button>
              {/snippet}
            </Tip>
            {#if copyMenuOpen}
              <div
                role="menu"
                class="absolute right-0 top-full mt-2 z-20 w-56 rounded-lg border border-border bg-popover text-popover-foreground shadow-md p-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onclick={copyCode}
                  class="w-full text-left rounded-md px-2 py-1.5 text-sm hover:bg-muted cursor-pointer"
                >
                  Copy link
                </button>
                {#if canShare}
                  <button
                    type="button"
                    role="menuitem"
                    onclick={shareLink}
                    class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted cursor-pointer"
                  >
                    <Share2 class="size-3.5" />
                    Share link
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
        <Tip text={notifyText} keepOnClick>
          {#snippet children(props)}
            <Button
              {...props}
              variant="ghost"
              size="icon"
              onclick={cycleNotify}
              aria-label="{notifyText}. Tap to change."
              class="size-11 sm:size-9 cursor-pointer hover:text-foreground {notifyMode ===
              'all'
                ? 'text-muted-foreground'
                : 'text-amber-500'}"
            >
              {#if notifyMode === "muted"}
                <BellOff class="size-4" />
              {:else if notifyMode === "mentions"}
                <AtSign class="size-4" />
              {:else}
                <Bell class="size-4" />
              {/if}
            </Button>
          {/snippet}
        </Tip>
        {#if !ephemeral}
          <!-- Search is where people look for a room or a setting too: the
               tip points them at the palette, which finds those. -->
          <Tip text="Search messages">
            {#snippet content()}
              <span class="flex items-center gap-2">
                Search messages
                <KeyHint keys={["Mod", "F"]} class="text-muted-foreground" />
              </span>
              <KeyHint text="finds rooms and actions" class="mt-1 text-muted-foreground" />
            {/snippet}
            {#snippet children(props)}
              <Button
                {...props}
                variant="ghost"
                size="icon"
                onclick={() => openSearch(roomCode)}
                aria-label="Search messages"
                class="hidden sm:flex text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Search class="size-4" />
              </Button>
            {/snippet}
          </Tip>
          <div class="relative" data-pinned-menu>
            <!-- Shut while the list is open: it would sit on top of it. -->
            <Tip text="Pinned messages" suppressed={uiState.pinnedOpen}>
              {#snippet children(props)}
                <Button
                  {...props}
                  variant="ghost"
                  size="icon"
                  onclick={() => (uiState.pinnedOpen = !uiState.pinnedOpen)}
                  aria-label="Pinned messages"
                  aria-haspopup="menu"
                  aria-expanded={uiState.pinnedOpen}
                  class="flex text-muted-foreground hover:text-foreground cursor-pointer {uiState.pinnedOpen
                    ? 'text-primary'
                    : ''}"
                >
                  <Pin class="size-4" />
                </Button>
              {/snippet}
            </Tip>
            {#if uiState.pinnedOpen && !isMobile}
              <div
                role="menu"
                aria-label="Pinned messages"
                class="absolute right-0 top-full z-50 mt-1 flex max-h-96 w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-md border border-border bg-popover shadow-lg"
              >
                {@render pinnedList()}
              </div>
            {/if}
          </div>
        {/if}
        <!-- Right beside the user list, outlined in the accent so it reads as
             the way into the call. The slot stays filled, at the same size,
             in a call too: when it emptied, every button to its left slid
             over and a second click landed on "Pinned messages". -->
        {#if !inCall}
          <!-- The only join control in the pane when no stage is up, so it is
               the one that says a first DeepFilterNet3 download is the wait. -->
          {@const loadingModel = transportState.joiningCall && voiceProcessing.loading}
          <!-- On a phone the voice channels are in the closed drawer, and
               this is all that says a call is on. -->
          {@const waiting = isMobile && !showCallView ? peersInThisRoom.length : 0}
          {@const joinLabel = loadingModel
            ? "Loading noise suppression…"
            : waiting
              ? `Join call, ${waiting} in it`
              : "Join call"}
          <Tip text={joinLabel}>
            {#snippet children(props)}
              <Button
                {...props}
                variant="ghost"
                size={waiting ? "sm" : "icon"}
                onclick={() => joinCall()}
                disabled={transportState.connecting || transportState.joiningCall}
                aria-busy={transportState.joiningCall}
                aria-label={joinLabel}
                class="border border-primary/60 text-primary hover:bg-primary/10 hover:text-primary cursor-pointer {transportState.joiningCall
                  ? 'animate-pulse'
                  : ''}"
              >
                {#if loadingModel}
                  <Loader2 class="size-4 animate-spin" />
                {:else}
                  <Phone class="size-4" />
                {/if}
                {#if waiting}<span class="font-mono text-xs tabular-nums">{waiting}</span>{/if}
              </Button>
            {/snippet}
          </Tip>
        {:else if callRoomCode && callRoomCode !== roomCode}
          <!--
            The call is live in another conversation and its stage is not on
            screen. The sidebar chip also leads back, but below sm the sidebar
            is off-canvas - so the way back has to exist here too, and this slot
            is empty in exactly this state.
          -->
          <Tip text="Back to the call you are in">
            {#snippet children(props)}
              <Button
                {...props}
                variant="ghost"
                size="icon"
                onclick={requestReturnToCall}
                aria-label="Back to call"
                class="relative border border-primary/60 bg-primary/10 text-primary hover:bg-primary/20 hover:text-primary cursor-pointer"
              >
                <CornerUpLeft class="size-4" />
                <span
                  aria-hidden="true"
                  class="absolute right-1 top-1 size-1.5 rounded-full bg-primary animate-pulse"
                ></span>
              </Button>
            {/snippet}
          </Tip>
        {:else if !ephemeral}
          <!-- In this call: its stage is up there with the controls, so this
               only says so, and holds the place. On a phone it keeps the
               count the join button showed, and with it its width. -->
          {@const others = isMobile ? peersInThisRoom.length : 0}
          <Tip text="You are in this call">
            {#snippet children(props)}
              <Button
                {...props}
                variant="ghost"
                size={others ? "sm" : "icon"}
                aria-disabled="true"
                aria-label="You are in this call"
                class="border border-primary/60 bg-primary/15 text-primary hover:bg-primary/15 hover:text-primary cursor-default"
              >
                <PhoneCall class="size-4" />
                {#if others}<span class="font-mono text-xs tabular-nums">{others}</span>{/if}
              </Button>
            {/snippet}
          </Tip>
        {/if}
        {#if !isDmChat}
          <Tip text={showUserList ? "Hide users" : "Show users"}>
            {#snippet children(props)}
              <Button
                {...props}
                variant="ghost"
                size="icon"
                onclick={toggleUserList}
                aria-label="Toggle user list"
                class="hidden sm:flex text-muted-foreground hover:text-foreground cursor-pointer {showUserList
                  ? 'text-primary'
                  : ''}"
              >
                <Users class="size-4" />
              </Button>
            {/snippet}
          </Tip>
        {/if}
        {#if isDmChat}
          <Tip
            text={dmPeerInPhonebook
              ? "Remove from phonebook"
              : "Add to phonebook"}
          >
            {#snippet children(props)}
          <Button
            {...props}
            variant="ghost"
            size="icon"
            onclick={toggleActiveDmPhonebook}
            aria-label={dmPeerInPhonebook
              ? "Remove from phonebook"
              : "Add to phonebook"}
            class="hidden sm:inline-flex {dmPeerInPhonebook
              ? 'text-red-400 hover:text-destructive! hover:bg-destructive/10!'
              : 'text-green-400 hover:text-green-500! hover:bg-green-500/10!'}"
          >
            {#if dmPeerInPhonebook}
              <UserRoundMinus class="size-4" />
            {:else}
              <UserPlus class="size-4" />
            {/if}
          </Button>
            {/snippet}
          </Tip>
        {/if}
        <Tip text={confirmingDelete ? "Click again to confirm" : leaveText}>
          {#snippet children(props)}
            <Button
              {...props}
              variant="ghost"
              size="icon"
              onclick={leaveOrConfirm}
              aria-label={leaveText}
              class="hidden sm:inline-flex text-red-400 hover:bg-destructive/10! hover:text-destructive! {confirmingDelete
                ? 'bg-destructive/20!'
                : ''}"
            >
              <LeaveIcon class="size-4" />
            </Button>
          {/snippet}
        </Tip>
        <!-- Phone: the header keeps notify, pinned and call; the rest sits
             behind this, rightmost. -->
        <Button
          variant="ghost"
          size="icon"
          onclick={() => (moreOpen = true)}
          aria-label="More"
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          class="sm:hidden text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <EllipsisVertical class="size-4" />
        </Button>
      </div>
    </div>
  </header>

  {#if isMobile}
    <Drawer
      open={uiState.pinnedOpen}
      onOpenChange={(o) => (uiState.pinnedOpen = o)}
      direction="bottom"
    >
      <!-- data-pinned-menu: the window click handler closes the list on a
           click outside it, and the drawer is portalled out of the header. -->
      <DrawerContent
        data-pinned-menu
        class="bg-card text-card-foreground overflow-hidden max-h-[75dvh] pb-[env(safe-area-inset-bottom)]"
      >
        <DrawerTitle class="sr-only">Pinned messages</DrawerTitle>
        <div class="flex min-h-0 flex-col pt-2">
          {@render pinnedList()}
        </div>
      </DrawerContent>
    </Drawer>

    <Drawer open={moreOpen} onOpenChange={(o) => (moreOpen = o)} direction="bottom">
      <DrawerContent
        class="bg-card text-card-foreground overflow-hidden pb-[env(safe-area-inset-bottom)]"
      >
        <DrawerHeader class="px-4 py-3 border-b border-border shrink-0">
          <!-- Full width, not m-auto: centred by its margins it took the
               width of its text and ran off the sheet instead of truncating. -->
          <DrawerTitle class="w-full min-w-0 truncate text-center font-semibold">
            {headerTitle}
          </DrawerTitle>
        </DrawerHeader>
        <div class="flex flex-col p-2">
          {#if !ephemeral}
            <button
              type="button"
              onclick={() => {
                moreOpen = false;
                openSearch(roomCode);
              }}
              class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted cursor-pointer"
            >
              <Search class="size-4 text-muted-foreground" />
              Search messages
            </button>
          {/if}
          {#if !isDmChat}
            <button
              type="button"
              onclick={() => {
                moreOpen = false;
                toggleUserList();
              }}
              class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted cursor-pointer"
            >
              <Users class="size-4 text-muted-foreground" />
              {showUserList ? "Hide users" : "Show users"}
            </button>
            {#if inviteLink}
              <button
                type="button"
                onclick={() => {
                  moreOpen = false;
                  void copyCode();
                }}
                class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted cursor-pointer"
              >
                <Copy class="size-4 text-muted-foreground" />
                Copy invite link
              </button>
              {#if canShare}
                <button
                  type="button"
                  onclick={() => {
                    moreOpen = false;
                    void shareLink();
                  }}
                  class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted cursor-pointer"
                >
                  <Share2 class="size-4 text-muted-foreground" />
                  Share invite link
                </button>
              {/if}
            {:else}
              <!-- Short code first, as on desktop (the invite dialog). -->
              <button
                type="button"
                onclick={() => { moreOpen = false; invitationOpen = true; }}
                class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted cursor-pointer"
              >
                <UserPlus class="size-4 text-muted-foreground" />
                Invite people
              </button>
            {/if}
          {:else}
            <button
              type="button"
              onclick={() => {
                moreOpen = false;
                void toggleActiveDmPhonebook();
              }}
              class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted cursor-pointer {dmPeerInPhonebook
                ? 'text-red-400'
                : 'text-green-400'}"
            >
              {#if dmPeerInPhonebook}
                <UserRoundMinus class="size-4" />
                Remove from phonebook
              {:else}
                <UserPlus class="size-4" />
                Add to phonebook
              {/if}
            </button>
          {/if}
          <button
            type="button"
            onclick={leaveOrConfirm}
            class="flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm text-red-400 hover:bg-destructive/10 cursor-pointer {confirmingDelete
              ? 'bg-destructive/20'
              : ''}"
          >
            <LeaveIcon class="size-4" />
            {confirmingDelete ? "Tap again to confirm" : leaveText}
          </button>
        </div>
      </DrawerContent>
    </Drawer>
  {/if}

  {#if connecting}
    <div
      class="absolute inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center"
    >
      <div class="flex flex-col items-center gap-3">
        <div
          class="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin"
        ></div>
        <p class="text-sm text-muted-foreground">Connecting...</p>
      </div>
    </div>
  {/if}

  <!-- Call and chat. Stacked by default, side by side when callBeside. The
       wrapper is always mounted: a remount would rebind messagesEl and drop
       the scroll position on every switch. -->
  <div
    bind:clientWidth={splitRowWidth}
    class="flex flex-1 min-h-0 overflow-hidden {callBeside
      ? 'flex-row'
      : 'flex-col'}"
  >
    {#if showCallView}
      <!-- Own column: the call view also renders an error banner, which must
           not become a second column of the row. -->
      <div
        class="flex min-h-0 flex-col {callBeside
          ? 'min-w-0 flex-1'
          : 'shrink-0'}"
      >
        <!-- In a call nobody keeps, hanging up and leaving are one act. -->
        <VoiceVideoCallView
          beside={callBeside}
          onHangUp={ephemeral ? onLeave : undefined}
          personActions={!ephemeral}
          showDeviceSettings={ephemeral}
        />
      </div>
    {/if}
    {#if chatBesideCall && splitRowWidth > 0}
      <!-- Zero-width, between the columns: inside the chat column its
           overflow-hidden would clip half the grab strip away. -->
      <div class="relative w-0 shrink-0">
        <SplitHandle
          orientation="column"
          label="Resize the chat"
          valueNow={((chatPx + chatExtraPx) / splitRowWidth) * 100}
          snapped={chatSnap !== null}
          class="left-0 -translate-x-1/2"
          onstart={chatDragStart}
          onmove={chatDragMove}
          onend={chatDragEnd}
          onreset={() => setCallChatWidth(null)}
          onstep={chatStep}
        />
      </div>
    {/if}
    <div
      style={chatColStyle}
      class="flex min-h-0 min-w-0 flex-col overflow-hidden {chatColClass}"
    >

  <div class="relative flex flex-1 min-h-0 overflow-hidden">
    <!-- Private plugin surfaces float OVER the chat, they are not part of
         it: a control panel that lives in the message flow scrolls away
         with the history and shoves the conversation around every time it
         opens. z-40 sits above message content but below the app's chrome
         layer (menus and dialogs at z-50). -->
    {#if visibleLocalCards.length > 0}
      <div
        class="pointer-events-none absolute inset-x-0 bottom-0 z-40 flex max-h-full flex-col items-end gap-2 p-3"
      >
        {#each visibleLocalCards as entry (entry.id)}
          <div
            data-local-card
            class="pointer-events-auto w-full max-w-sm overflow-y-auto rounded-lg shadow-xl"
            style="max-height: min(70vh, 100%)"
          >
            <LocalPluginCard {entry} />
          </div>
        {/each}
      </div>
    {/if}
    {#if syncing !== null}
      <!-- Over the list, not in it: a row in the flow would scroll away
           with the history it is announcing. -->
      <div
        class="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center"
      >
        <div
          role="status"
          aria-live="polite"
          class="flex items-center gap-1.5 rounded-full border border-border bg-background/95 px-2.5 py-1 text-xs text-muted-foreground shadow-md backdrop-blur"
        >
          <RefreshCw class="size-3 animate-spin" />
          <span>Syncing history · {syncing}%</span>
        </div>
      </div>
    {/if}
    <!-- The list and, while it lands, a skeleton over it (see beginSettling).
         Covered, not hidden or unmounted: the rows lay out and the view
         anchors and follows behind it exactly as it does in plain sight, so
         what is revealed is already in place. -->
    <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <!-- The touch handlers are the swipe-right-for-sidebar gesture; the
           header button is its accessible equivalent. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        bind:this={messagesEl}
        onscroll={handleScroll}
        ontouchstart={isMobile && onOpenSidebar ? regionTouchStart : undefined}
        ontouchmove={isMobile && onOpenSidebar ? regionTouchMove : undefined}
        ontouchend={isMobile ? () => (regionSwipe = null) : undefined}
        ontouchcancel={isMobile ? () => (regionSwipe = null) : undefined}
        style="--chat-font-size: {displayPrefs.chatFontSize}px;{isMobile
          ? ' touch-action: pan-y;'
          : ''}{following ? ' overflow-anchor: none;' : ''}"
        class="chat-messages flex-1 overflow-y-auto overflow-x-hidden px-4 py-2 min-h-0"
      >
        <div bind:this={messagesContentEl} class="flex min-h-full flex-col">
        <!-- A room moved from an old one carries that room's history on top,
             once the new room's own history has run out above. -->
        {#if movedFromRoom && !canLoadOlder && range.from === 0}
          <ArchivedHistory roomCode={movedFromRoom.roomCode} roomName={movedFromRoom.name} />
        {/if}
        {#if (canLoadOlder || range.from > 0) && visibleMessages.length > 0}
          <div class="flex justify-center py-2">
            <Button
              variant="ghost"
              size="sm"
              onclick={showOlderRows}
              disabled={loadingMore}
              class="gap-1.5 text-xs text-muted-foreground font-mono cursor-pointer"
            >
              <ChevronUp class="size-3.5" />
              {loadingMore ? "Loading..." : "Load older messages"}
            </Button>
          </div>
        {/if}

        {#if visibleMessages.length === 0}
          <!-- Unsaid while a history push is on its way in: the skeleton is
               up instead. -->
          {#if syncing === null}
            <div class="flex flex-1 items-center justify-center py-20">
              <p class="late-in select-none text-sm text-muted-foreground italic">
                No messages yet.
              </p>
            </div>
          {/if}
        {:else}
          <div class="space-y-0.5">
            {#each renderedMessages as msg, i (msg.id)}
              <!-- The first row mounted reads as first, date and name shown,
                   whatever is held above it: rows landing above the window
                   change nothing on screen until the window takes them in,
                   which it does without moving the view (anchored). -->
              {@const prev = renderedMessages[i - 1]}
              {@const showDate = shouldShowDateSep(
                msg.timestamp,
                prev?.timestamp
              )}
              {@const showHeader = shouldShowHeader(msg, prev)}
              {@const isOwn = isSelfSender(msg.senderId)}
              {@const reactions = reactionsByMessage.get(msg.id)}
              <div>
                {#if showDate}
                  <div class="flex items-center gap-3 py-3">
                    <Separator class="flex-1 bg-border" />
                    <span class="text-xs text-muted-foreground"
                      title="Reported message dates; conversation order uses logical sequence, not device clocks."
                      >{formatDate(msg.timestamp)}</span
                    >
                    <Separator class="flex-1 bg-border" />
                  </div>
                {/if}
                {#if blockedFolds.has(msg.id)}
                  {@const fold = blockedFolds.get(msg.id)}
                  {#if fold}
                    <!-- A soft-blocked person's run of messages, folded to one line. -->
                    <div class="ml-9 flex items-center gap-2 px-2 py-1 font-mono text-xs text-muted-foreground">
                      <span>{fold.count === 1 ? "Message" : `${fold.count} messages`} from a blocked person</span>
                      <button
                        type="button"
                        class="cursor-pointer underline-offset-4 hover:text-foreground hover:underline"
                        onclick={() => { for (const id of fold.ids) revealedBlocked.add(id); }}
                      >
                        Show
                      </button>
                    </div>
                  {/if}
                {:else}
                <div
                  id={`msg-${msg.id}`}
                  class="group relative rounded-md px-2 py-0.5 hover:bg-muted/50 cursor-default! {showHeader
                    ? 'mt-3 pt-1'
                    : ''} {messageIsMentioningMe(msg)
                    ? 'bg-primary/5 border-l-2 border-l-primary pl-1.5'
                    : ''} {pinnedSet.has(msg.id) ? 'pr-6' : ''}"
                  role="button"
                  tabindex={0}
                  aria-haspopup="menu"
                  aria-expanded={messageMenu?.msg.id === msg.id}
                  onclick={() => isMobile && handleMessageClick(msg.id)}
                  onmousedown={isMobile ? undefined : blockBlankSelection}
                  ondblclick={isMobile ? undefined : (e) => replyOnDoubleClick(msg, e)}
                  oncontextmenu={(e) => openMessageMenu(msg, e)}
                  onkeydown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                          openMessageMenu(msg, e);
                        } else if (isMobile && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          handleMessageClick(msg.id);
                        }
                      }}
                  ontouchstart={isMobile
                    ? (e) => handleTouchStart(msg.id, e)
                    : undefined}
                  ontouchmove={isMobile
                    ? (e) => handleTouchMove(msg.id, e)
                    : undefined}
                  ontouchend={isMobile
                    ? () => handleTouchEnd(msg.id)
                    : undefined}
                  ontouchcancel={isMobile
                    ? () => handleTouchEnd(msg.id)
                    : undefined}
                  style={isMobile
                    ? `touch-action: pan-y;${swipeMessageId === msg.id ? ` transform: translateX(${dragOffset(swipeDelta)}px); transition: ${isSwiping ? "none" : "transform 0.2s ease-out"}` : ""}`
                    : ""}
                >
                  {#if msg.replyTo}
                    {@const held = messageById.get(msg.replyTo.id)}
                    {@const quoteFrom = quotedName(msg.replyTo, held)}
                    {@const quote = stripMarkdown(quotedText(msg.replyTo, held), resolveMentionDisplayName)}
                    <button
                      type="button"
                      class="ml-9 mb-0.5 max-w-[min(28rem,calc(100%-2.25rem))] text-left inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-xs text-muted-foreground/90 hover:text-foreground cursor-pointer"
                      onclick={() => jumpToMessage(msg.replyTo!.id)}
                    >
                      <Reply
                        size="16"
                        class="shrink-0 text-muted-foreground -ml-5 transform -scale-x-100"
                      />
                      <!-- One line: the name gives way to an ellipsis
                           rather than wrapping beside the quote. -->
                      <span class="shrink-0 whitespace-nowrap max-w-[40%] truncate font-semibold">{quoteFrom}</span>
                      <span class="min-w-0 truncate">{quote}</span>
                    </button>
                  {/if}

                  {#if showHeader}
                    {@const avatar = isOwn ? ownProfile.avatarUrl : senderAvatar(msg.senderId)}
                    {@const avatarColor = isOwn ? ownProfile.color : senderColor(msg.senderId)}
                    <div class="flex items-start gap-2">
                      <div
                        role="button"
                        tabindex="0"
                        onclick={(e) => {
                          e.stopPropagation();
                          openProfileFromMessage(msg);
                        }}
                        oncontextmenu={(e) => {
                          e.preventDefault();
                          openUserMenuFromMessage(msg, e);
                        }}
                        onkeydown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            openProfileFromMessage(msg);
                          }
                        }}
                        class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full overflow-hidden text-xs font-semibold font-mono
                        {isOwn
                          ? 'bg-primary/20 text-primary'
                          : 'bg-secondary text-secondary-foreground'}"
                        style={avatarColor ? `color: ${avatarColor}` : ""}
                      >
                        {#if isOwn && avatar}
                          <GifImage
                            src={avatar}
                            alt="You"
                            class="size-full object-cover"
                          />
                        {:else if !isOwn && avatar}
                          <GifImage
                            src={avatar}
                            alt={displayName(msg)}
                            class="size-full object-cover"
                            animate="hover"
                          />
                        {:else if isOwn}
                          <!-- Our own initial from our nickname, as the
                               sidebar shows it: the message's stored name can
                               be a placeholder ("You"). -->
                          <span class="initial">{(ownProfile.nickname || "You").charAt(0).toUpperCase()}</span>
                        {:else}
                          <span class="initial">{initials(msg)}</span>
                        {/if}
                      </div>
                      <div class="flex min-w-0 items-baseline gap-2">
                        {#if isOwn}
                          {@const own = ownProfile}
                          {@const effectStyle = nameEffectStyle(own.nameEffect, own.color, own.gradient2 ?? undefined, own.gradient3 ?? undefined, own.nameShimmer, own.nameGlow)}
                          <span
                            role="button"
                            tabindex="0"
                            onclick={() => openProfileFromMessage(msg)}
                            oncontextmenu={(e) => {
                              e.preventDefault();
                              openUserMenuFromMessage(msg, e);
                            }}
                            onkeydown={(e) => {
                              if (e.key === "Enter") openProfileFromMessage(msg);
                            }}
                            class="max-w-72 truncate cursor-pointer text-(length:--chat-font-size) font-medium text-primary {displayPrefs.italicOwnName
                              ? 'italic'
                              : ''} {effectStyle.class}"
                            style={effectStyle.style || (own.color ? `color: ${own.color}` : "")}
                          >
                            {own.nickname || "You"}
                          </span>
                          {#if own.tagText}
                            <span
                              class="rounded px-1 py-px font-mono text-[10px] font-semibold uppercase leading-4"
                              style={`background-color: ${own.tagChipColor ?? "#e5e7eb"}; color: ${own.tagTextColor ?? "#000000"}`}
                              >{own.tagText}</span
                            >
                          {/if}
                        {:else}
                          {@const color = senderColor(msg.senderId)}
                          {@const effect = senderEffect(msg.senderId)}
                          {@const grads = senderGradients(msg.senderId)}
                          {@const shimmer = senderShimmer(msg.senderId)}
                          {@const glow = senderGlow(msg.senderId)}
                          {@const effectStyle = nameEffectStyle(effect, color, grads.g2, grads.g3, shimmer, glow)}
                          <span
                            role="button"
                            tabindex="0"
                            onclick={() => openProfileFromMessage(msg)}
                            oncontextmenu={(e) => {
                              e.preventDefault();
                              openUserMenuFromMessage(msg, e);
                            }}
                            onkeydown={(e) => {
                              if (e.key === "Enter") openProfileFromMessage(msg);
                            }}
                            class="max-w-72 truncate cursor-pointer text-(length:--chat-font-size) font-medium text-foreground {effectStyle.class}"
                            style={effectStyle.style || (color ? `color: ${color}` : "")}
                          >
                            {displayName(msg)}
                          </span>
                          {@const tag = senderTag(msg.senderId)}
                          {#if tag}
                            <span
                              class="rounded px-1 py-px font-mono text-[10px] font-semibold uppercase leading-4"
                              style={`background-color: ${tag.chipColor}; color: ${tag.textColor}`}
                              >{tag.text}</span
                            >
                          {/if}
                        {/if}
                        <span class="text-xs text-muted-foreground"
                          >{formatTime(msg.timestamp)}</span
                        >
                      </div>
                    </div>
                  {/if}

                  <MsgRender
                    {msg}
                    {isOwn}
                    editor={editingId === msg.id ? messageEditor : undefined}
                    {fileTransfers}
                    onRequestFileDownload={requestFileDownload}
                    showReceipt={receiptIds.has(msg.id)}
                    callEnd={callCards.endOf.get(msg.id) ?? null}
                    callOpen={callCards.open?.row.id === msg.id}
                  />

                  {#if reactions?.size}
                    <div class="ml-9 mt-1 flex items-center gap-1">
                      {#each [...reactions.entries()] as [emoji, users] (emoji)}
                        {#if users.size > 0}
                          {@const reacted = users.has(selfId()) || users.has(myPeerId())}
                          <LazyTip text={reactorNames(users)}>
                            {#snippet children(props)}
                              <button
                                {...props}
                                type="button"
                                class="inline-flex h-6 items-center gap-1 rounded-lg border px-1.5 text-xs cursor-pointer transition-colors {reacted
                                  ? 'border-primary/60 bg-primary/15 text-primary'
                                  : 'border-border/80 bg-muted/40 text-muted-foreground hover:text-foreground'}"
                                onclick={(e) => {
                                  e.stopPropagation();
                                  toggleReaction?.(msg.id, emoji);
                                  activeMessageId = null;
                                }}
                              >
                                <span class="chip-emoji">{emoji}</span>
                                <span class="initial tabular-nums">{users.size}</span>
                              </button>
                            {/snippet}
                          </LazyTip>
                        {/if}
                      {/each}
                    </div>
                  {/if}

                  {#if isMobile && swipeMessageId === msg.id && swipeDelta < 0}
                    {@const progress = Math.min(1, -swipeDelta / REPLY_THRESHOLD)}
                    <div
                      class="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
                      style={`opacity: ${progress}; transform: translateY(-50%) scale(${0.8 + progress * 0.25});`}
                    >
                      <Reply class="size-5" />
                    </div>
                  {/if}

                  <div
                    class="absolute right-0 sm:right-8 top-0 -translate-y-1/2 opacity-0 group-hover:opacity-100 {activeMessageId ===
                    msg.id
                      ? 'opacity-100'
                      : ''} transition-opacity flex items-center gap-1 pr-1"
                  >
                    <LazyTip text="React">
                      {#snippet children(props)}
                    <button
                      {...props}
                      type="button"
                      class="size-9 sm:size-7 inline-flex items-center justify-center rounded bg-card border border-border/70 text-muted-foreground hover:text-foreground cursor-pointer"
                      aria-label="React"
                      onclick={(e) => {
                        e.stopPropagation();
                        if (reactionPickerFor === msg.id) {
                          reactionPickerFor = null;
                        } else {
                          openReactionPicker(msg.id, e.currentTarget);
                        }
                        activeMessageId = null;
                      }}
                    >
                      <Smile class="size-3.5" />
                    </button>
                      {/snippet}
                    </LazyTip>
                    <LazyTip text="Reply">
                      {#snippet children(props)}
                    <button
                      {...props}
                      type="button"
                      class="size-9 sm:size-7 inline-flex items-center justify-center rounded bg-card border border-border/70 text-muted-foreground hover:text-foreground cursor-pointer"
                      aria-label="Reply"
                      onclick={(e) => {
                        e.stopPropagation();
                        startReply(msg);
                        activeMessageId = null;
                      }}
                    >
                      <Reply class="size-3.5" />
                    </button>
                      {/snippet}
                    </LazyTip>
                    {#if !ephemeral}
                      <LazyTip text={pinnedSet.has(msg.id) ? "Unpin" : "Pin for yourself"}>
                        {#snippet children(props)}
                      <button
                        {...props}
                        type="button"
                        class="size-9 sm:size-7 inline-flex items-center justify-center rounded bg-card border border-border/70 hover:text-foreground cursor-pointer {pinnedSet.has(msg.id)
                          ? 'text-primary'
                          : 'text-muted-foreground'}"
                        aria-label={pinnedSet.has(msg.id) ? "Unpin message" : "Pin message"}
                        aria-pressed={pinnedSet.has(msg.id)}
                        onclick={(e) => {
                          e.stopPropagation();
                          void toggleMessagePin(roomCode, msg.id);
                          activeMessageId = null;
                        }}
                      >
                        {#if pinnedSet.has(msg.id)}
                          <PinOff class="size-3.5" />
                        {:else}
                          <Pin class="size-3.5" />
                        {/if}
                      </button>
                        {/snippet}
                      </LazyTip>
                    {/if}
                  </div>
                  {#if pinnedSet.has(msg.id)}
                    <!-- Marks a pinned message at rest; the toolbar above
                         covers it on hover, where the same pin unpins. -->
                    <Pin
                      class="pointer-events-none absolute right-2 top-1.5 size-3 rotate-45 text-primary/70 transition-opacity group-hover:opacity-0"
                      aria-label="Pinned"
                    />
                  {/if}
                </div>
                {/if}
              </div>
            {/each}

            {#if sendingPreviews.length > 0}
              <!-- The message before it exists, drawn as the message it will
                   be: our own row, in the place it will land, with the picture
                   or file at its real size and dimmed until the real one
                   replaces it. A bubble on the right read as something else
                   entirely in a chat whose messages all sit on the left. -->
              {@const lastShown = renderedMessages[renderedMessages.length - 1]}
              {@const sendingHeader =
                !lastShown ||
                !isSelfSender(lastShown.senderId) ||
                Date.now() - lastShown.timestamp > 2 * 60 * 1000}
              <div
                class="rounded-md px-2 py-0.5 {sendingHeader ? 'mt-3 pt-1' : ''}"
                aria-live="polite"
                aria-label="Sending"
              >
                {#if sendingHeader}
                  {@const own = ownProfile}
                  {@const effectStyle = nameEffectStyle(own.nameEffect, own.color, own.gradient2 ?? undefined, own.gradient3 ?? undefined, own.nameShimmer, own.nameGlow)}
                  <div class="flex items-start gap-2">
                    <div
                      class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full overflow-hidden bg-primary/20 text-xs font-semibold font-mono text-primary"
                      style={own.color ? `color: ${own.color}` : ""}
                    >
                      {#if own.avatarUrl}
                        <GifImage src={own.avatarUrl} alt="You" class="size-full object-cover" />
                      {:else}
                        <span class="initial">{(own.nickname || "You").charAt(0).toUpperCase()}</span>
                      {/if}
                    </div>
                    <div class="flex min-w-0 items-baseline gap-2">
                      <span
                        class="max-w-72 truncate text-(length:--chat-font-size) font-medium text-primary {displayPrefs.italicOwnName
                          ? 'italic'
                          : ''} {effectStyle.class}"
                        style={effectStyle.style || (own.color ? `color: ${own.color}` : "")}
                      >
                        {own.nickname || "You"}
                      </span>
                      <span class="text-xs text-muted-foreground">Sending…</span>
                    </div>
                  </div>
                {/if}
                <div class="ml-9 flex flex-col items-start opacity-50">
                  {#if sendingCaption}
                    <p class="mb-2 whitespace-pre-wrap break-words text-(length:--chat-font-size) leading-normal text-foreground">
                      {stripMarkdown(sendingCaption, resolveMentionDisplayName)}
                    </p>
                  {/if}
                  <!-- The same card the sent message shows, so nothing moves
                       when it replaces this. -->
                  <div class="w-full space-y-2">
                    {#each sendingPreviews as p, i (i)}
                      <div class="rounded-md border border-border/70 bg-muted/30 p-2.5">
                        <p class="truncate text-sm text-foreground">{shownFileName(p.name, p.type)}</p>
                        <p class="text-xs text-muted-foreground">{formatSize(p.size)} • sending…</p>
                        {#if p.url && showsAsImage(p.type)}
                          {@const spoiler = isSpoilerImage(p.name, p.type)}
                          <div class="mt-2 w-fit overflow-hidden rounded-md">
                            <img
                              src={p.url}
                              alt={spoiler ? "Spoiler" : p.name}
                              class="max-h-56 max-w-xs rounded-md object-contain {spoiler ? 'blur-2xl' : ''}"
                            />
                          </div>
                        {:else if p.url && p.type.startsWith("video/")}
                          <!-- svelte-ignore a11y_media_has_caption -->
                          <video
                            src={p.url}
                            class="mt-2 max-h-56 min-h-32 max-w-xs min-w-56 rounded-md bg-black"
                            muted
                            playsinline
                          ></video>
                        {/if}
                      </div>
                    {/each}
                  </div>
                </div>
                {#if !sendingHeader}
                  <span class="ml-9 text-xs text-muted-foreground">Sending…</span>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
        {#each visiblePluginErrors as entry (entry.id)}
          <PluginErrorRow {entry} />
        {/each}
        </div>
      </div>
      <!-- The typing line's strip: 24px under the list, always there, typing
           or not, so the line coming and going never moves a message. Out of
           the scrolled content, so it shows wherever the reader is in the
           history. px-4 lines it up with the list's and the composer's
           inner edge, and the strip itself keeps it clear of the input. -->
      <div class="flex h-6 shrink-0 items-center px-4">
        <TypingIndicator parts={typingPieces} />
      </div>
      {#if settling || (visibleMessages.length === 0 && syncing !== null)}
        <div class="absolute inset-0 z-20 overflow-hidden bg-background" aria-hidden="true">
          <div class="late-in flex h-full flex-col justify-end gap-5 px-6 pb-4">
          {#each [0.55, 0.8, 0.4, 0.7, 0.35, 0.6] as width, i (i)}
            <div class="flex items-start gap-2">
              <div class="size-7 shrink-0 animate-pulse rounded-full bg-muted/60"></div>
              <div class="flex min-w-0 flex-1 flex-col gap-2 pt-1">
                <div class="h-3 w-24 animate-pulse rounded bg-muted/60"></div>
                <div class="h-3 animate-pulse rounded bg-muted/40" style="width: {Math.round(width * 100)}%"></div>
              </div>
            </div>
          {/each}
          </div>
        </div>
      {/if}
    </div>

    {#if !isDmChat}
      <UserListSidebar
        open={showUserList}
        onToggle={toggleUserList}
        {onOpenDm}
      />
    {/if}
  </div>

  <!-- Who is typing, for a screen reader: always mounted, so it is read
       once, politely, and the line's dots (aria-hidden) never. Only when
       typing starts (nextTypingAnnouncement): a busy room is not a running
       commentary. -->
  <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
    {typingSpoken}
  </p>

  {#if !autoScroll && visibleMessages.length > 0}
    <!-- Over the bottom of the list, clear of the typing strip below it:
         -mt-16 and mb-8 add up to the pill's own height, so it takes no
         room, and its foot sits 8px above the strip. -->
    <div class="flex justify-center -mt-16 relative z-10 mb-8">
      <Button
        variant="secondary"
        size="sm"
        class="rounded-full shadow-md font-mono text-xs"
        onclick={toNewest}
      >
        <ArrowDown class="size-3" /> New messages below <ArrowDown
          class="size-3"
        />
      </Button>
    </div>
  {/if}

  {#if messageCopyNotice}
    <p role="status" class="border-t border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground">
      {messageCopyNotice}
    </p>
  {/if}

  {#if dmRequest}
    <!-- Answering accepts too (sendDirectMessage); Delete is the same act as
         deleting any conversation. -->
    <div
      role="status"
      class="flex flex-wrap items-center gap-2 border-t border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
    >
      <UserPlus class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1">
        Message request. They are not a contact and share no room with you.
      </span>
      <Button variant="ghost" size="sm" onclick={() => onLeave()}>Delete</Button>
      <Button variant="secondary" size="sm" onclick={() => onAcceptDmRequest?.()}>
        Accept
      </Button>
    </div>
  {/if}

  {#if dmInboxWarning}
    <!-- Sending still works; this says when it will land. -->
    <p
      role="status"
      class="flex items-center gap-2 border-t border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
    >
      <MailX class="size-3.5 shrink-0" />
      {dmInboxWarning}
    </p>
  {/if}

  {#if replyTarget}
    <div
      class="px-4 p-2 text-muted-foreground bg-muted/50 border-t border-border text-sm"
    >
      <div class="flex items-center justify-between gap-2 leading-tight">
        <Reply
          size="16"
          class="text-muted-foreground transform mb-0.5 -scale-x-100"
        />
        <div class="truncate mt-0.5 flex flex-row items-center gap-1 w-full">
          Replying to
          <span class="font-semibold text-foreground"
            >{displayName(replyTarget)}</span
          >
          <span class="mx-1">•</span>
          <span class="truncate"
            >{stripMarkdown(getQuotableText(replyTarget, QUOTE_SHOWN_CHARS), resolveMentionDisplayName)}</span
          >
        </div>
        <Tip text="Cancel reply (Esc)">
          {#snippet children(props)}
        <button
          {...props}
          type="button"
          class="size-6 shrink-0 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
          onclick={() => (replyTargetId = null)}
          aria-label="Cancel reply"
        >
          <X class="size-4" />
        </button>
          {/snippet}
        </Tip>
      </div>
    </div>
  {/if}

  {#if stagedFiles.length > 0}
    <div class="flex items-start gap-2 border-t border-border bg-muted/30 px-4 py-3">
      <div class="flex min-w-0 flex-1 gap-3 overflow-x-auto">
        {#each stagedFiles as file (fileKey(file))}
          {@const previewUrl = getStagedPreviewURL(file)}
          {@const image = !!previewUrl && showsAsImage(file.type)}
          {@const spoiler = isSpoilerImage(file.name, file.type)}
          {@const name = shownFileName(file.name, file.type)}
          <div class="w-32 shrink-0">
            <div class="relative flex size-32 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted">
              {#if image}
                <img
                  src={previewUrl}
                  alt={name}
                  class="size-full object-cover {spoiler ? 'scale-110 blur-lg' : ''}"
                />
              {:else if previewUrl}
                <!-- svelte-ignore a11y_media_has_caption -->
                <video src={previewUrl} class="size-full object-cover" muted playsinline></video>
              {:else}
                <FileText class="size-8 text-muted-foreground" />
              {/if}
              {#if spoiler}
                <!-- The label the sent message wears (MsgRender). -->
                <span class="absolute rounded-full bg-black/70 px-2.5 py-1 text-xs font-medium text-white">Spoiler</span>
              {/if}
              <!-- Always visible: on touch nothing hovers, and a file staged
                   by mistake needs an obvious way out. -->
              <div class="absolute right-1.5 top-1.5 flex overflow-hidden rounded-md border border-border bg-background">
                {#if image}
                  <Tip text={spoiler ? "Remove spoiler" : "Mark as spoiler"}>
                    {#snippet children(props)}
                      <button
                        {...props}
                        type="button"
                        class="inline-flex size-7 cursor-pointer items-center justify-center hover:bg-muted {spoiler
                          ? 'text-primary'
                          : 'text-muted-foreground hover:text-foreground'}"
                        aria-label="Spoiler"
                        aria-pressed={spoiler}
                        onclick={() => toggleStagedSpoiler(file)}
                      >
                        {#if spoiler}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
                      </button>
                    {/snippet}
                  </Tip>
                {/if}
                <Tip text="Remove">
                  {#snippet children(props)}
                    <button
                      {...props}
                      type="button"
                      class="inline-flex size-7 cursor-pointer items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      aria-label="Remove {name}"
                      onclick={() => removeStagedFile(file)}
                    >
                      <Trash2 class="size-4" />
                    </button>
                  {/snippet}
                </Tip>
              </div>
            </div>
            <p class="mt-1.5 truncate text-xs text-foreground" title={name}>{name}</p>
            <p class="text-[10px] text-muted-foreground">{formatSize(file.size)}</p>
          </div>
        {/each}
      </div>
      <!-- One X clears everything; for a single file its own button does. -->
      {#if stagedFiles.length > 1}
        <Tip text="Remove all (Esc)">
          {#snippet children(props)}
            <button
              {...props}
              type="button"
              class="size-7 shrink-0 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
              onclick={clearStagedFiles}
              aria-label="Remove all attachments"
            >
              <X class="size-4" />
            </button>
          {/snippet}
        </Tip>
      {/if}
    </div>
  {/if}

  <div
    class="relative border-t border-border p-4 pb-[max(1rem,env(safe-area-inset-bottom))] min-h-18.75 bg-background"
  >
    <form
      autocomplete="off"
      onsubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      class="flex items-center gap-2"
    >
      <input
        bind:this={fileInputEl}
        type="file"
        multiple
        class="hidden"
        onchange={(e) => {
          const target = e.currentTarget as HTMLInputElement;
          // Focus goes to the message box once the files are staged: left
          // on the attach button, the Enter meant to send pressed it again
          // and opened the picker a second time. After staging, so an Enter
          // that quick does not find the composer still empty.
          if (target.files?.length) {
            void addFilesToStage(target.files).then(() => textareaEl?.focus());
          }
          target.value = "";
        }}
      />
      <div class="relative flex w-full items-center">
        <Tip text="Chat commands">
          {#snippet children(props)}
            <Button
              {...props}
              type="button"
              variant="ghost"
              size="icon"
              onclick={toggleCommandPalette}
              aria-label="Chat commands"
              class="absolute left-1.5 top-1/2 z-10 size-11 sm:size-8 shrink-0 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <SquareSlash class="size-4" />
            </Button>
          {/snippet}
        </Tip>
        <!-- Keep native undo history and emoji completions in their own chat. -->
        {#key composer}
          <MentionInput
            bind:el={textareaEl}
            bind:value={composer.text}
            segments={draftSegments}
            onkeydown={handleKeydown}
            padLeft
            placeholder={composerPlaceholder(heading, isMobile)}
            oninput={() => {
              autoResize();
              updateMentionState();
              updateCommandState();
              noteDraftTyping();
            }}
          />
        {/key}
        <!-- Above the box, like the command hint: inside this row a line of
             text became a column of its own beside the textarea and pushed
             the buttons over it. Right-aligned, clear of the command hint. -->
        {#if sendError}
          <p role="alert" class="absolute bottom-full right-0 z-10 mb-1 max-w-full rounded border border-destructive/30 bg-popover px-2 py-1 text-xs text-destructive">{sendError}</p>
        {:else if serialize(draft, draftMentionMap, draftOptions).length > MAX_CHAT_CONTENT_LENGTH}
          <p role="status" class="absolute bottom-full right-0 z-10 mb-1 max-w-full rounded border border-border bg-popover px-2 py-1 text-xs text-muted-foreground">This long message will be sent as message.txt</p>
        {/if}
        {#if commandHint}
          <p class="absolute bottom-full left-0 mb-1 rounded bg-popover border border-border px-2 py-1 font-mono text-xs text-muted-foreground">
            {commandHint}
          </p>
        {/if}
        {#if commandPopupOpen && filteredCommands.length > 0}
          <div
            class="absolute bottom-full left-0 z-50 mb-1 min-w-64 overflow-hidden rounded-md border border-border bg-popover shadow-lg"
          >
            <div class="px-3 py-2 text-[10px] font-mono text-muted-foreground">Commands · ↑↓ navigate · Enter select · Esc cancel</div>
            <div class="max-h-48 overflow-y-auto py-1">
              {#each filteredCommands as cmd, index (cmd.name)}
                <button
                  type="button"
                  class="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-sm hover:bg-muted {commandSelectedIndex ===
                  index
                    ? 'bg-muted'
                    : ''}"
                  onclick={() => selectCommand(cmd)}
                >
                  <PluginIcon icon={cmd.icon} class="size-4" />
                  <span class="text-foreground">/{cmd.name}</span>
                  <span class="truncate text-xs text-muted-foreground">{cmd.usage}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
        {#if mentionPopupOpen && filteredMembersForMention.length > 0}
          <div
            class="absolute bottom-full left-0 z-50 mb-1 min-w-48 overflow-hidden rounded-md border border-border bg-popover shadow-lg"
          >
            <div class="px-3 py-2 text-[10px] font-mono text-muted-foreground">Mentions · ↑↓ navigate · Enter select · Esc cancel</div>
            <div class="max-h-48 overflow-y-auto py-1">
              {#each filteredMembersForMention as member, index (member.did)}
                <button
                  type="button"
                  class="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-sm hover:bg-muted {mentionSelectedIndex ===
                  index
                    ? 'bg-muted'
                    : ''}"
                  onclick={() => selectMentionMember(member)}
                >
                  <span class="text-muted-foreground">@</span>
                  <span class="truncate">{member.name}</span>
                  {#if member.all}
                    <span class="ml-auto shrink-0 text-[10px] text-muted-foreground">
                      everyone
                    </span>
                  {:else if !member.online}
                    <!-- Say so rather than hiding them: mentioning an away member
                         is the point, and a silent list looks like a bug. -->
                    <span class="ml-auto shrink-0 text-[10px] text-muted-foreground">
                      away
                    </span>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
        {/if}
        <div
          class="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 sm:gap-1"
        >
          <Tip text="Attach files">
            {#snippet children(props)}
              <Button
                {...props}
                type="button"
                variant="ghost"
                size="icon"
                onclick={() => fileInputEl?.click()}
                aria-label="Attach files"
                class="size-11 sm:size-8 shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Paperclip class="size-4" />
              </Button>
            {/snippet}
          </Tip>
          <Tip text="Insert emoji">
            {#snippet children(props)}
              <Button
                {...props}
                type="button"
                variant="ghost"
                size="icon"
                onclick={(e: MouseEvent) => {
                  composerEmojiAnchor = (
                    e.currentTarget as HTMLElement
                  ).getBoundingClientRect();
                  composerEmojiOpen = !composerEmojiOpen;
                }}
                aria-label="Insert emoji"
                class="size-11 sm:size-8 shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
                onpointerenter={() =>
                  (emojiCycleIdx = (emojiCycleIdx + 1) % emojiCycle.length)}
              >
                {@const CycleIcon = emojiCycle[emojiCycleIdx]}
                <CycleIcon class="size-4" />
              </Button>
            {/snippet}
          </Tip>
          <Tip text="Send a GIF">
            {#snippet children(props)}
              <Button
                {...props}
                type="button"
                variant="ghost"
                size="icon"
                onclick={() => (gifPickerOpen = true)}
                aria-label="Send a GIF"
                class="size-11 sm:size-8 shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <ImagePlay class="size-4" />
              </Button>
            {/snippet}
          </Tip>
        </div>
      </div>
      <Button
        type="submit"
        size="icon"
        disabled={!draft.trim() && stagedFiles.length === 0}
        aria-label="Send message"
        class="size-11 sm:size-10 shrink-0 bg-primary hover:bg-primary/90 text-primary-foreground disabled:opacity-30"
      >
        <Send class="size-4" />
      </Button>
    </form>
  </div>
    </div>
  </div>
</div>

{#if profileCardFor}
  <UserProfileCard
    open={!!profileCardFor}
    onOpenChange={(open) => {
      if (!open) profileCardFor = null;
    }}
    did={profileCardFor.did}
    name={profileCardFor.name}
    avatarUrl={profileCardFor.avatarUrl}
    color={profileCardFor.color}
    roomCode={roomCode.startsWith("rd2_") ? roomCode : null}
    onEdit={() => openSettings("profile", roomCode.startsWith("rd2_") ? roomCode : null)}
    onMessage={dmTargetFor(profileCardFor.did)
      ? () => {
          const target = dmTargetFor(profileCardFor!.did)!;
          profileCardFor = null;
          startDmFromMenu(target);
        }
      : undefined}
    onTogglePhonebook={dmTargetFor(profileCardFor.did)
      ? () => {
          const contact = dmTargetFor(profileCardFor!.did)!;
          if (isInPhonebook(contact)) removeFromMenu(contact);
          else addFromMenu(contact);
        }
      : undefined}
    inPhonebook={dmTargetFor(profileCardFor.did)
      ? isInPhonebook(dmTargetFor(profileCardFor.did)!)
      : false}
  />
{/if}

<GifPicker
  open={gifPickerOpen}
  onOpenChange={(v) => (gifPickerOpen = v)}
  onSelect={handleGifSelect}
  onSelectFile={handleGifFileSelect}
/>

{#snippet messageEditor()}
  <!-- In place of the message's text while I edit it. Keys stop here, so the
       row's own shortcuts and the composer's never see them. -->
  <div class="py-0.5" role="presentation" onclick={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}>
    <textarea
      bind:this={editEl}
      bind:value={editDraft}
      rows="1"
      aria-label="Edit message"
      class="block w-full resize-none rounded-md bg-muted px-2.5 py-1.5 text-(length:--chat-font-size) leading-normal text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
      oninput={sizeEditor}
      onkeydown={handleEditKeydown}
    ></textarea>
    <div class="mt-1 text-xs text-muted-foreground">
      escape to <button type="button" class="cursor-pointer text-primary hover:underline" onclick={stopEdit}>cancel</button>
      · enter to <button type="button" class="cursor-pointer text-primary hover:underline" onclick={() => void saveEdit()}>save</button>
    </div>
  </div>
{/snippet}

{#if messageMenu}
  {@const msg = messageMenu.msg}
  <MessageContextMenu
    x={messageMenu.x}
    y={messageMenu.y}
    onClose={closeMessageMenu}
    actions={[
      ...(getCopyableMessageText(msg) ? [{ label: "Copy", icon: Copy, run: () => { void copyMessage(msg); } }] : []),
      { label: "Reply", icon: Reply, run: () => startReply(msg) },
      ...(!isLegacyArchive(roomCode) && isEditable(msg) && isSelfSender(msg.senderId)
        ? [{ label: "Edit", icon: Pencil, run: () => startEdit(msg) }]
        : []),
      { label: "Add reaction", icon: Smile, run: (trigger: HTMLElement) => {
        const row = messageMenu?.row;
        openReactionPicker(msg.id, trigger);
        reactionReturnFocus = row ?? null;
      } },
      ...(!ephemeral ? [{
        label: pinnedSet.has(msg.id) ? "Unpin message" : "Pin for yourself",
        icon: pinnedSet.has(msg.id) ? PinOff : Pin,
        run: () => {
          const id = msg.id;
          closeMessageMenu();
          void toggleMessagePin(roomCode, id);
        },
      }] : []),
    ]}
  />
{/if}

<EmojiPickerPopup
  open={reactionPickerFor !== null}
  anchor={reactionAnchor}
  onClose={closeReactionPicker}
  onSelect={(emoji) => {
    if (!reactionPickerFor) return;
    toggleReaction?.(reactionPickerFor, emoji);
    reactionPickerFor = null;
    activeMessageId = null;
  }}
/>

<EmojiPickerPopup
  open={composerEmojiOpen}
  anchor={composerEmojiAnchor}
  showKaomoji
  onClose={() => (composerEmojiOpen = false)}
  onSelect={insertEmoji}
/>

{#if userMenu}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    role="menu"
    tabindex="-1"
    class="fixed z-50 min-w-48 {MENU_PANEL}"
    style="top: {userMenu.y}px; left: {userMenu.x}px"
    onkeydown={() => {}}
    onclick={(e) => e.stopPropagation()}
    oncontextmenu={(e) => e.preventDefault()}
  >
    {#if userMenu.own}
      {@const own = userMenu.own}
      {#each SELF_MENU as item (item.action)}
        {@const Icon = item.action === "profile" ? UserRound : item.action === "edit" ? Pencil : Copy}
        <button
          type="button"
          role="menuitem"
          class={MENU_ITEM}
          onclick={() => runSelfAction(item.action, own)}
        >
          <Icon />
          {item.label}
        </button>
      {/each}
    {/if}
    <!-- Offline authors too: their DID opens the DM and keys the contact.
         The items and their order are the member list's and a call tile's. -->
    {#if userMenuContact && !userMenu.own}
      {@const contact = userMenuContact}
      {@const author = userMenu.msg}
      <button
        type="button"
        role="menuitem"
        class={MENU_ITEM}
        onclick={() => startDmFromMenu(contact)}
      >
        <MessageCircle />
        Message
      </button>
      <button
        type="button"
        role="menuitem"
        class={MENU_ITEM}
        onclick={() => {
          closeUserMenu();
          openProfileFromMessage(author);
        }}
      >
        <UserRound />
        View profile
      </button>
      {#if !isInPhonebook(contact)}
        <button
          type="button"
          role="menuitem"
          class={MENU_ITEM}
          onclick={() => addFromMenu(contact)}
        >
          <UserPlus />
          Add to phonebook
        </button>
      {:else}
        <button
          type="button"
          role="menuitem"
          class="{MENU_ITEM} text-destructive"
          onclick={() => removeFromMenu(contact)}
        >
          <UserRoundMinus />
          Remove from phonebook
        </button>
      {/if}
    {/if}
    {#if !userMenu.own}
      <!-- The call tile's toggle, reachable outside a call (voice-withhold-menu). -->
      {@const authorDid = senderDid(userMenu.senderId)}
      {@const withhold = voiceWithholdRow(
        isVoiceWithheld(authorDid),
        canWithholdVoiceFrom(authorDid, selfId())
      )}
      {#if withhold}
        {@const withheld = withhold.action === "send-voice"}
        <Tip side="right" text={voiceWithholdTip(withheld)}>
          {#snippet children(props)}
            <button
              {...props}
              type="button"
              role="menuitem"
              class={MENU_ITEM}
              onclick={() => setVoiceWithheldFromMenu(authorDid, !withheld)}
            >
              {#if withheld}<Mic />{:else}<MicOff />{/if}
              {withhold.label}
            </button>
          {/snippet}
        </Tip>
      {/if}
    {/if}
    {#if !userMenu.own && senderDid(userMenu.senderId).startsWith("did:")}
      {@const blocked = isBlockedDid(senderDid(userMenu.senderId))}
      {@const sender = userMenu.senderId}
      <Tip
        side="right"
        text={blocked
        ? "Let their DMs, messages and voice through again"
        : "Refuse their DMs, fold their messages, mute them in calls and send them none of your voice. Only on this device; they are not told."}
      >
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            role="menuitem"
            class="{MENU_ITEM} {blocked ? '' : 'text-destructive'}"
            onclick={() => toggleBlockFromMenu(sender)}
          >
            <Ban />
            {blocked ? "Unblock" : "Block"}
          </button>
        {/snippet}
      </Tip>
    {/if}
  </div>
{/if}
