import { MediasoupVideo } from "./mediasoup";
import { isEditable, MAX_EDIT_LENGTH } from "../edits";
import { MediaE2ee } from "./media-e2ee";
import { MediaE2eeSession, mediaRootFingerprint } from "./media-e2ee-session";
import type { MediaE2eeMode, PeerMediaE2eeState, WireMediaPresence } from "./media-e2ee-types";
import { acceptsRoomScope } from "$lib/room-security/scope";
import { captureDmOwnership, allowsUnsignedDmHistory } from "./dm-ownership";
import { acceptsFileDescriptors } from "$lib/room-security/file-descriptor";
import { profileDeliveryRoom, profileRoomsForPeer } from "$lib/room-security/profile-route";
import {
  cachePluginSenderName,
  immediatePluginSenderName,
} from "./plugin-sender-name";
import { measureMedia } from "$lib/image-size";
import { stripMetadataForSend } from "$lib/strip-metadata";
import { identityStore } from "../identity/identity.svelte";
import { getQuotableText } from "../quote-helper";
import { safeObjectURL } from "../safe-mime";
import {
  _noteRefused,
  _withRefused,
  REFUSED_MAX_SENDERS,
} from "./refused-lamports";
import { RepairBackoff, allowSyncReaction } from "./sync-throttle";
import { planPush, runPush } from "./sync-push";
import { InboundPushes, type BatchOutcome, type HeldRow } from "./sync-inbound";
import {
  PAGE_SIZE,
  commitWatermark,
  heldWatermarks,
  holdWatermarks,
  releaseWatermarks,
  senderMaxLamports,
} from "../storage";
import { setErrorWithAutoClear, type MicProblem } from "./call-error";
import { blindValue } from "../storage-crypto";
import {
  getOwnProfile,
  getOwnRoomProfile,
  putMessage,
  bulkPutMessages,
  messageClearFieldsByIds,
  getMessages,
  getAllMessages,
  getMessagesAboveWatermarks,
  getMessagesOfTypes,
  getWatermarksForRoom,
  setWatermark,
  markRoomSeen,
  markOwnMessagesReadUpTo,
  onMessageStored,
  nextMessageLamport,
  getPeerProfile,
  putPeerProfile,
  getAllPeerProfiles,
  getAllPeerRoomProfiles,
  putPeerRoomProfile,
  deletePeerRoomProfile,
  putAttachment,
  getAttachmentsByInfoHash,
  getAttachmentsByMessage,
  updateMessageStatus,
  getMessage,
  getAllRooms,
  getRoom,
  getRoomParticipants,
  addRoomParticipant,
  removeRoomParticipant,
  updateParticipantLastSeen,
  cleanupInactiveParticipants,
  getDeletedFloor,
  addRoomParticipants,
  mergeRoomChannels,
  MAX_ROOM_PARTICIPANTS,
  type DMRoom,
} from "../storage";
import {
  createChannelEntry,
  deleteChannelEntry,
  isChannelId,
  messageChannel,
  parseChannelList,
  renameChannelEntry,
  reorderChannelEntries,
  type Channel,
  type ChannelKind,
} from "../channels";
import {
  currentChannelOf,
  forgetCurrentChannel,
  openingChannelOf,
  setCurrentChannel,
  setOpeningChannel,
} from "../channel-view.svelte";
import { forgetStillFrames } from "../still-frames";
import { parseCallStatus, type CallStatus } from "../call-status";
import { normalizeWireName } from "../wire-name";
import { hasRoomOverrides, resolveRoomProfile } from "../room-profile";
import {
  MessageType,
  isFileSignalWireMessage,
  boundReactionEmoji,
  boundReplyTo,
  wireToMessage,
  messageToWire,
  type Message,
  type ChatMessageType,
  type AnyWireMessage,
  type WireChatMessage,
  type WirePluginEphemeral,
  type WireProfile,
  type WireRoomName,
  type WireChannelList,
  type WireRoomUsersSync,
  type WireCallState,
  type WireTyping,
  type FileEntry,
  type FileMeta,
  type Attachment,
} from "../types/message";
import {
  noteRoomRead,
  noteUnreadArrivals,
  removeRoom,
  refreshDmRooms,
  renameRoom,
  noteRoomActivity,
  noteRoomChannels,
  roomChannel,
  roomsStore,
  loadRooms,
} from "../rooms.svelte";
import { LEGACY_NAME_AT, isChosenName, judgeRoomName, nameStamp, nextNameStamp } from "../room-name";
import { adoptLegacyPredecessor } from "../room-security/legacy-move";
import { WebTorrentFileTransport } from "./file/webtorrent";
import type { FileDescriptor, FileTransferSnapshot } from "./types";
import { LibP2PTransport } from "./libp2p/transport";
import { refreshTurnCredentials } from "./ice-server-list";
import { LibP2PVoice } from "./libp2p/voice";
import { isCurrentSigVersion, verifyIncoming, type VerifyVerdict } from "./verify-incoming";
import { messageIdAllowedFor, newMessageId } from "../message-id";
import { LiveUpdateAdmission } from "../room-security/live-updates";

const liveUpdateAdmission = new LiveUpdateAdmission();
import { DtlnProcessor } from "../audio/dtln-processor";
import { DfnProcessor } from "../audio/dfn-processor";
import { warmWorkletWhenIdle } from "../audio/worklet-warmup";
import { configSettled } from "../runtime-config";
import { requireSession, onIdentityLock } from "../identity/identity";
import { pqKeyCertificate, type PqKeyCertificate } from "../identity/pq-identity";
import {
  acceptProfilePqKey,
  onIntroductionUpgraded,
  onIntroductionVerified,
  type IntroductionHookDeps,
} from "./dm-pq-hooks";
import { rememberPeerPqKey } from "../identity/pq-peers";
import { captureSessionGuard } from "../identity/session-guard";
import { ensureMessageAttachmentOwnership } from "./attachment-ownership";
import { isLegacyArchive, requireWritableRoom } from "$lib/room-security/legacy-archive";
import { hydrateLegacyAttachments } from "./files.svelte";
import { deviceKeySeed } from "./device-key";
import { signSfuJoin } from "./sfu-auth";
import { prepareOutgoingText } from "./outgoing-text";
import { acquireNodeLock, releaseNodeLock } from "./node-lock";
import { quickSessionSeed } from "$lib/quick/session-key";
import { looksLikeDid, looksLikePeerId } from "../identity/identity-utils";
import { reconcileRoomUsers } from "./room-roster";
import {
  canonicalContentV3,
  canonicalFor,
  signMessage,
  signPeerBinding,
  verifyPeerBinding,
  verifySignature,
} from "../messaging";
import {
  bytesToBase64,
  sniffImageMime,
  encode,
  decode,
  normalizeAvatarUrl,
  normalizeNicknameColor,
} from "../utils";
import { validateProfileMeta } from "../profile-meta";
import {
  validatePluginId,
  validateCardPayload,
  validateUpdatePayload,
  validateEphemeralPayload,
} from "../plugins/validate";
import {
  cardStates,
  clearCardStates,
  evictCardState,
  foldUpdate,
  touchCardStates,
} from "../plugins/state.svelte";
import { clearLocalCards } from "../plugins/local-cards.svelte";
import { clearPluginErrors } from "../plugins/plugin-errors.svelte";
import { clearPluginConfirms } from "../plugins/confirm.svelte";
import { clearSearchCorpus } from "../search/corpus.svelte";
import { announceMessage } from "../announce";
import { ALL_MENTION, mentionsMe } from "../mentions";
import { appendToDmPanel, dmPanelIsShowing, mapDmPanelMessages } from "../dm-panel.svelte";
import { clearBlocksInMemory, dmRefusedAt, loadBlocks } from "../blocks.svelte";
import { encodeCallCard, parseCallCard, type CallCardPayload } from "../call-card";
import { noteCallStartSeen } from "../dm-call-joined";
import { relayCopyCounts } from "../dm-inbox-notice";
import { profileStore } from "../profile.svelte";
import { getPlugin } from "../plugins/registry";
import { _sendCallPresence, _sendCallState, leaveCall, rejoinCallSfu } from "./call.svelte";
import { _sendWatchPresence } from "./transmission.svelte";
import { watchedFromWire } from "$lib/watch-presence";
import { clearTyping, noteTyping, typingPrefs } from "$lib/typing.svelte";
import { typingFrameChannel, typingKey } from "$lib/typing";
import {
  type DmPayload,
  encodeDmAckEnvelope,
  encodeDmReadEnvelope,
  parseDmEnvelope,
} from "./dm-codec";
import {
  acceptIfDmRequest,
  depositDmReceipt,
  dmRequestPending,
  sendDmReadAcks,
  dmConversationCodeAsync,
  dmPeerDid,
  dmPeerDidForRoom,
  dmJoinableForThem,
  dmRoomExists,
  dropDmIfEmpty,
  ensureDmRoomForPeer,
  isDmRequestRoom,
  joinSavedDms,
  knownDmName,
  offerDmUpgrade,
  sendDmFrame,
  flushQueuedDmForConnectedPeers,
  flushQueuedDmForPeer,
  joinPhonebookDmRooms,
  noteMailboxDeposit,
  pruneEmptyDmRequests,
  queueDmMessage,
  resolveDmDisplayName,
  sendDirectMessage,
} from "./dm.svelte";
import {
  _announceStoredFilesTo,
  _hydrateAndSeedAttachments,
  _resetAttachmentHydration,
  INLINE_FILE_MAX_BYTES,
  stripAndAdoptInlineFiles,
  initFiles,
  restoreStoredFile,
  maybePeerIdFromSenderId,
  shouldAutoDownload,
  fileRoomForPeer,
  withFileTransfer,
} from "./files.svelte";
import { appendSorted, compareMessages as MSG_ORDER } from "./message-order";
import type { MessageCursor } from "./message-order";
import { sameFields, sameProfile, withEntry } from "./peer-maps";
import { createSyncViewBuffer } from "./sync-view";
import {
  noteSyncBatch,
  noteSyncComplete,
  syncProgress,
} from "./sync-progress.svelte";
import { issueLamport, observeLamport, observedLamport, remoteLamportAllowed } from "./logical-clock";
import { ProfileEcho, ProfileFrames, frameHash } from "./profile-echo";
import { initVoice } from "./voice.svelte";
import { installTelemetryTaps, stopTelemetryTaps } from "../telemetry/taps";
import { ev } from "../telemetry/event";
import { noteIdentity, rec, recorderSnapshot, refs } from "../telemetry/recorder";
import { apiUrl, isConfigured, relayMultiaddr, sfuUrls } from "../runtime-config";
import { faultStats, faultsActive } from "./faults";
import { initTransmission } from "./transmission.svelte";
import { createPluginFloodCaps } from "../plugins/flood-cap";


/**
 * Flood caps for plugin traffic coming in (plugins/flood-cap.ts). True if
 * the message is within its sender's window, false to drop it.
 */
function _checkEphemeralFloodCap(pluginId: string, senderId: string): boolean {
  return _pluginFlood.ephemeral(pluginId, senderId);
}

/**
 * Live plugin updates one peer may send a second, across every plugin, checked
 * before the signature: a verify is a millisecond of main-thread crypto, and
 * the per-plugin cap below runs only after it, with a key the sender chooses.
 * Well above the send side's own pace (about four a second per plugin).
 */
const EPHEMERAL_PEER_PER_SECOND = 32;
const _ephemeralPeerWindows = new Map<string, { start: number; n: number }>();

function _ephemeralPeerBudget(peerId: string): boolean {
  const now = Date.now();
  const w = _ephemeralPeerWindows.get(peerId);
  if (w && now - w.start < 1000) return ++w.n <= EPHEMERAL_PEER_PER_SECOND;
  if (_ephemeralPeerWindows.size >= 4096) {
    for (const [id, old] of _ephemeralPeerWindows) if (now - old.start >= 1000) _ephemeralPeerWindows.delete(id);
  }
  _ephemeralPeerWindows.set(peerId, { start: now, n: 1 });
  return true;
}

/**
 * The same cap for PERSISTED plugin updates, which had none: only ephemerals
 * were ever rate-limited, so a peer could push PluginUpdate rows at line rate
 * and each one is a signature verify, an IDB write, a watermark write and a
 * reducer fold. Looser than the ephemeral window because these are human
 * actions - a vote, a spin, a card move - not per-frame ticks. Per room and
 * sender: keyed on the pluginId too, a made-up plugin per update was a fresh
 * window per update.
 */
function _checkUpdateFloodCap(roomCode: string, senderId: string, id: string): boolean {
  return _pluginFlood.update(roomCode, senderId, id);
}

/**
 * Cards had no cap at all, and each is stored for good and rendered for
 * everyone in the room - a member could post them by the thousand.
 */
function _checkCardFloodCap(roomCode: string, senderId: string, id: string): boolean {
  return _pluginFlood.card(roomCode, senderId, id);
}

/**
 * The plugin payload caps (validate.ts) were enforced ONLY where we send, so
 * every one of them was advisory: a peer's card, update or ephemeral arrived
 * with an arbitrary pluginId and a payload of any size and was folded and
 * persisted unread. A signature proves authorship, not sanity - the author is
 * exactly who wants to send us a 10 MB "update" nobody will ever display.
 * Same validators, same limits, on the way in.
 *
 * Returns the parsed payload, or null when the message must be dropped.
 */
function _parsePluginPayload(
  type: ChatMessageType | MessageType.PluginEphemeral,
  content: unknown
): { pluginId: string; cardId?: string; data?: unknown } | null {
  if (typeof content !== "string") return null;
  let payload: { pluginId?: unknown; cardId?: unknown; data?: unknown };
  try {
    payload = JSON.parse(content);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  if (!validatePluginId(payload.pluginId).ok) return null;
  // A card IS its message, so its id lives on the message; updates and
  // ephemerals name the card they act on and must do so with a string.
  if (type !== MessageType.PluginCard) {
    if (typeof payload.cardId !== "string" || !payload.cardId) return null;
  }
  const check =
    type === MessageType.PluginCard
      ? validateCardPayload
      : type === MessageType.PluginUpdate
        ? validateUpdatePayload
        : validateEphemeralPayload;
  // These validators do `json = JSON.stringify(data)` inside a try and then
  // read `json.length` outside it - but JSON.stringify RETURNS undefined for
  // undefined (it does not throw), so that read raises a TypeError which
  // escapes the validator entirely. This function runs inside _handleSyncBatch's
  // per-row loop, where one throw aborts the ENTIRE batch, and any peer
  // triggers it with a payload as small as '{"pluginId":"poll"}'. Keep the
  // parse total: an absent payload is zero bytes and cannot breach a size cap,
  // and any other way a validator can throw means the row is malformed anyway.
  if (payload.data !== undefined) {
    let ok = false;
    try {
      ok = check(payload.data).ok;
    } catch {
      ok = false;
    }
    if (!ok) return null;
  }
  return {
    pluginId: payload.pluginId as string,
    cardId: payload.cardId as string | undefined,
    data: payload.data,
  };
}

import { playPeerJoinSound, playPeerLeaveSound } from "../sounds";
import { peerCallChime } from "./call-chime";
import {
  DEFAULT_VOICE_CHANNEL,
  callFromPresence,
  callOfPeer,
  mediaFromPresence,
  peersInCall,
  sameCall,
  type CallTag,
} from "./voice-channel";
import { sanitizePeerProfile } from "../profile-sanitize";
import type { PeerProfile } from "../storage";

export { appendSorted } from "./message-order";
export type { Message };

// ── State shapes ──────────────────────────────────────────────────────────────

interface SendMessageOptions {
  expectedRoom?: string;
  /**
   * The channel to send into (channels.ts). Absent: the one open in the
   * room. Never set in a DM, which has none.
   */
  channel?: string;
  replyTo?: Message["replyTo"];
  type?: ChatMessageType;
  meta?: FileMeta;
  attachments?: string[];
  reactionTo?: string;
  reactionEmoji?: string;
  reactionOp?: "add" | "remove";
}

export interface ParticipantState {
  peerId: string;
  audioTrack: MediaStreamTrack | null;
  videoTrack: MediaStreamTrack | null;
  screenTrack: MediaStreamTrack | null;
  screenAudioTrack: MediaStreamTrack | null;
  /** getStats saw 2 consecutive stalled samples on this consumer; see VideoEvents.trackStalled. */
  videoStalled: boolean;
  screenStalled: boolean;
}

interface TransportState {
  relayConnected: boolean;
  /** Another tab of this browser profile runs the node; this one is queued for it. See node-lock.ts. */
  nodeHeldElsewhere: boolean;
  connected: boolean;
  connecting: boolean;
  /**
   * A call join is in flight. Distinct from `connecting`, which is the RELAY
   * connection: the join buttons were disabled on that flag, which joinCall
   * never sets, so they stayed live and unlabelled for the whole join.
   */
  joiningCall: boolean;
  /**
   * A camera or screen-share request is in flight. Both go through
   * getUserMedia/getDisplayMedia, which can sit for seconds behind a
   * permission prompt, and their buttons had no pending state at all - so a
   * second press during that window interleaved a start and a stop.
   */
  cameraPending: boolean;
  screenSharePending: boolean;
  roomCode: string | null;
  /**
   * The conversation the USER is looking at, set by the view layer. Not the
   * same as roomCode, which is what the transport has open: on the landing
   * screen roomCode keeps its value while nothing is on screen - suppressing
   * message sounds by roomCode muted messages the user could not see.
   */
  uiRoomCode: string | null;
  roomName: string;
  peers: string[];
  roomUsers: string[];
  messages: Message[];
  inCall: boolean;
  muted: boolean;
  deafened: boolean;
  participants: Map<string, ParticipantState>;
  localCameraStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  /** What peers are sent from this mic: after noise suppression, call
   * sounds mixed in. The speaking ring reads it. */
  localVoiceStream: MediaStream | null;
  cameraOff: boolean;
  screenSharing: boolean;
  peerNames: Map<string, string>;
  /** Bumped on every peer->DID mapping change; see peerIdToDid(). */
  peerDidVersion: number;
  peerAvatars: Map<string, string>;
  /** User-picked nickname colors, keyed like peerNames (by DID). */
  peerColors: Map<string, string>;
  /** Room code -> DID -> last authenticated room profile. */
  peerRoomProfiles: Map<string, Map<string, import("../storage").PeerProfile>>;
  /**
   * Did the room's first read fill a page?
   *
   * False means the whole room is already loaded and there is nothing to
   * page back to. Counting the loaded messages cannot answer this: the cap
   * is applied before decryption and undecryptable rows are then dropped,
   * so a full page can arrive short.
   */
  historyCapped: boolean;
  /**
   * The conversation whose stored page transportState.messages holds, once
   * _loadHistory has put it there; null while one is being read. The chat
   * view waits for it before it shows a conversation it is opening.
   */
  historyRoom: string | null;
  /**
   * Peers currently reached through a relay circuit rather than directly.
   *
   * A reactive mirror of the transport's own set. The badge reads this, not
   * the transport, because only a $state read re-renders when a connection
   * upgrades.
   */
  relayedPeers: Set<string>;
  /**
   * Peers whose outbound stream has proof the far side is reading it - a
   * reactive mirror of the transport's confirmedStreams. `peers` alone
   * cannot tell a working link from a connected-but-deaf one; this is the
   * only place that distinction reaches the UI.
   */
  provenPeers: Set<string>;
  /** DIDs whose offline inbox is off, from their profiles (live or stored):
   *  a DM reaches them only while both sides are online. */
  peerInboxOff: Set<string>;
  /** Profile metadata: banners, tags, bios, name effects; keyed by DID. */
  peerProfileMeta: Map<
    string,
    {
      bannerUrl?: string;
      tagText?: string;
      tagTextColor?: string;
      tagChipColor?: string;
      bio?: string;
      nameEffect?: string;
      nameShimmer?: boolean;
      nameGlow?: boolean;
      gradient2?: string;
      gradient3?: string;
    }
  >;
  error: string | null;
  callPeerIds: Set<string>;
  callPeerRooms: Map<string, string>; // peerId -> roomCode they're calling in
  /**
   * peerId -> the voice channel of that room they are in ("" is the room's
   * default call). Kept beside callPeerRooms, entry for entry, rather than
   * folded into it: every reader that only asks "which room" keeps working,
   * and a call is (room, channel) for whoever asks that.
   */
  callPeerVoiceChannels: Map<string, string>;
  transmissionViewers: Map<string, Set<string>>; // sharer peerId -> viewer peerIds
  pendingTransmissions: Map<string, string>;
  /**
   * Shares being watched: sharer peerId -> producerId, oldest first (a
   * re-watch moves to the end). Several at once is real - the SFU layer
   * consumes each separately - and this used to be a single peerId, so the
   * second share started made the first unstoppable.
   */
  watchingTransmissions: Map<string, string>;
  transmissionOutputVolume: number;
  fileTransfers: Map<string, FileTransferSnapshot>;
  /** `status`: what they say they are doing; null from a build that says nothing. */
  callPeerStates: Map<string, { muted: boolean; deafened: boolean; status?: CallStatus | null }>;
  /**
   * Encrypted SFU media (media-e2ee-session.ts): what this client does with
   * it in the call it is in, and, for each peer in that call, the version it
   * announces and the kinds failing to decrypt. Replaced whole on every
   * change, like the call maps above.
   */
  mediaE2ee: { mode: MediaE2eeMode; peers: Map<string, PeerMediaE2eeState> };
  chatMode: "room" | "dm";
  activeDmPeerId: string | null;
  dmVersion: number;
  callRoomCode: string | null;
  /**
   * The voice channel of callRoomCode our call is in; "" is the room's
   * default call, and what this reads whenever we are in no call.
   */
  callVoiceChannel: string;
  /**
   * getUserMedia failed, so this call is listen-only, and why (call-error.ts
   * micProblemOf). Fed by voice.ts's mic-unavailable/mic-available statuses;
   * withdrawn as soon as a later mic start succeeds, so it is safe to render
   * as a persistent badge.
   */
  micProblem: MicProblem | null;
  /**
   * Ids of queued DMs too large for the offline mailbox: they will only ever
   * be delivered peer to peer, so the recipient has to be online at the same
   * time. `Message["status"]` is a closed union owned by types/message.ts, so
   * the fact lives here rather than as a "queued-p2p" status.
   */
  dmQueuedP2POnly: Set<string>;
}

export const transportState = $state<TransportState>({
  relayConnected: false,
  nodeHeldElsewhere: false,
  connected: false,
  connecting: false,
  joiningCall: false,
  cameraPending: false,
  screenSharePending: false,
  roomCode: null,
  uiRoomCode: null,
  roomName: "",
  peers: [],
  roomUsers: [],
  messages: [],
  inCall: false,
  muted: false,
  deafened: false,
  participants: new Map(),
  localCameraStream: null,
  localScreenStream: null,
  localVoiceStream: null,
  cameraOff: true,
  screenSharing: false,
  peerNames: new Map(),
  peerDidVersion: 0,
  peerAvatars: new Map(),
  peerColors: new Map(),
  peerRoomProfiles: new Map(),
  historyCapped: false,
  historyRoom: null,
  relayedPeers: new Set(),
  provenPeers: new Set(),
  peerInboxOff: new Set(),
  peerProfileMeta: new Map(),
  error: null,
  callPeerIds: new Set(),
  callPeerRooms: new Map(),
  callPeerVoiceChannels: new Map(),
  transmissionViewers: new Map(),
  pendingTransmissions: new Map(),
  watchingTransmissions: new Map(),
  transmissionOutputVolume: 1,
  fileTransfers: new Map(),
  callPeerStates: new Map(),
  mediaE2ee: { mode: "off", peers: new Map() },
  chatMode: "room",
  activeDmPeerId: null,
  dmVersion: 0,
  callRoomCode: null,
  callVoiceChannel: DEFAULT_VOICE_CHANNEL,
  micProblem: null,
  dmQueuedP2POnly: new Set(),
});

let _connectPromise: Promise<void> | null = null;

// Plugin flood caps; the limits and why live in plugins/flood-cap.ts.
const _pluginFlood = createPluginFloodCaps();

const BATCH_SIZE = 20;
export const MAX_PERSISTED_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const _peerIdToDid = new Map<string, string>();
const _peerDisconnectListeners = new Set<(peer: { did: string }) => void>();
const _beforeDisconnectListeners = new Set<() => void>();

/** Subscribe to confirmed transport departures. */
export function onPeerDisconnect(
  listener: (peer: { did: string }) => void
): () => void {
  _peerDisconnectListeners.add(listener);
  return () => _peerDisconnectListeners.delete(listener);
}

/** Run synchronous last-chance work before this browser tears down transport. */
export function onBeforeDisconnect(listener: () => void): () => void {
  _beforeDisconnectListeners.add(listener);
  return () => _beforeDisconnectListeners.delete(listener);
}

/** Dev-only counters. Presence bugs are invisible without them: everything
 *  looks connected while a profile is quietly rejected. */
const _stats = {
  profilesOut: 0,
  /** Duplicate profiles a connection burst asked for and did not need. */
  profilesSkipped: 0,
  profilesIn: 0,
  profilesRejected: 0,
  digestsOut: 0,
  digestsIn: 0,
};

if (import.meta.env.DEV && typeof window !== "undefined") {
  // Dev-only handle: presence and profile bugs are only reproducible with two
  // real peers, and there is no other way to see this state from a test.
  (window as unknown as Record<string, unknown>).__awful = {
    state: transportState,
    peerIdToDid: _peerIdToDid,
    stats: _stats,
    syncProgress,
    transportStats: () => _transport.debugStats,
    voice: () => _voice.debugVoice(),
    video: () => ({ connected: _video.isConnected() }),
    relayed: () => _transport.peers().filter((p) => _transport.isRelayed(p)),
    selfId: () => _transport.selfId(),
    node: () => _transport.p2pNode,
    sendReply,
    toggleReaction,
    sendFiles,
    sendMessage,
    _handleCallPresence,
    diag: () => recorderSnapshot(),
  };
}

/**
 * DM frames that arrived before the sender's DID was known, replayed once the
 * binding lands. Bounded: an unbound peer must not be able to make us buffer
 * without limit.
 */
type PendingDm = { payload: DmPayload; room: string };
const _pendingDmByPeer = new Map<string, PendingDm[]>();
const MAX_PENDING_DM_PER_PEER = 32;

function _replayPendingDm(peerId: string, senderDid: string): void {
  const pending = _pendingDmByPeer.get(peerId);
  if (!pending?.length) return;
  _pendingDmByPeer.delete(peerId);
  for (const envelope of pending) _handleDmChat(peerId, senderDid, envelope, envelope.room);
}

/**
 * Display name for a mentioned did, self included. peerNames only holds
 * OTHER people's names - your own lives in the profile store - so the
 * mentioned user's own client resolved their did to nothing and rendered
 * the raw did:key prefix.
 *
 * `@[all]` reads as "@all" whatever any peer map holds under that key.
 */
export function resolveMentionDisplayName(did: string): string {
  if (did === ALL_MENTION) return ALL_MENTION;
  if (did === (identityStore.did ?? "") || did === _transport.selfId()) {
    return profileStore.nickname || "You";
  }
  return (
    transportState.peerNames.get(_peerIdToDid.get(did) ?? did) ??
    transportState.peerNames.get(did) ??
    did.slice(0, 12)
  );
}

/**
 * A moved room's `movedFrom`, held until its sender's DID is known. Adopting
 * it checks the sender was in the old room, which takes the DID - and the
 * room name that carries the claim goes out right behind the profile that
 * binds it, the profile being async: on a first connection the claim arrived
 * first, and was dropped as coming from nobody.
 */
const _pendingMoveClaims = new Map<string, { room: string; movedFrom: string }>();

function _claimLegacyPredecessor(peerId: string, room: string, movedFrom: string): void {
  const did = _peerIdToDid.get(peerId);
  if (!did) {
    if (_pendingMoveClaims.size < 64 || _pendingMoveClaims.has(peerId)) {
      _pendingMoveClaims.set(peerId, { room, movedFrom });
    }
    return;
  }
  adoptLegacyPredecessor(room, movedFrom, did)
    .then((changed) => (changed ? loadRooms() : undefined))
    .catch(() => {});
}

/** Mutate the peer->DID map through here so reactive readers are notified. */
function _setPeerDid(peerId: string, did: string): void {
  if (_peerIdToDid.get(peerId) === did) return;
  _peerIdToDid.set(peerId, did);
  _profileRepair.delete(peerId);
  transportState.peerDidVersion += 1;
  // The announcement is scoped by room membership, so it needs the DID; on a
  // first connection that only lands here, once the profile has arrived.
  _announceStoredFilesTo(peerId).catch(() => {});
  const claim = _pendingMoveClaims.get(peerId);
  if (claim) {
    _pendingMoveClaims.delete(peerId);
    _claimLegacyPredecessor(peerId, claim.room, claim.movedFrom);
  }
}

export const _dtln = new DtlnProcessor();
// The 8 MB worklet is loaded lazily on first voice use (waitUntilReady kicks
// init). An unlocked session warms the service-worker cache for it from
// connect(), so the first call doesn't also pay the download - and only a
// session does: this used to run here, as the module loaded, which put the
// download on the landing page and the setup and unlock screens too.
//
// DeepFilterNet3, the default model with DTLN as its fallback, is lazy too:
// its WASM and model (~12 MB on the wire) download on first use, and nothing
// warms them. Only its two small JS files (~25 KB) are in the precache.
export const _dfn = new DfnProcessor();
export const _transport = new LibP2PTransport();
function currentIdentitySession() {
  try { return requireSession(); } catch { return null; }
}
const _introductionHookDeps: IntroductionHookDeps = {
  boundDid: (peer) => _peerIdToDid.get(peer),
  bind: (peer, did) => _setPeerDid(peer, did),
  // Arrows, not the functions themselves: dm.svelte imports this module, so
  // these bindings are only safe to read once both have finished loading.
  dmExists: (did) => dmRoomExists(did),
  // An introduction alone, maybe a stranger's: a new DM is joined but only
  // stored with its first message. See EnsureDmOptions.provisional.
  ensureDm: (did, state) => ensureDmRoomForPeer(did, state, { provisional: true }),
  replayPending: (peer, did) => _replayPendingDm(peer, did),
  heal: {
    schedule: (run, ms) => { setTimeout(run, ms); },
    connected: (peer) => _transport.peers().includes(peer),
    meetsUnderNewKey: async (peer, did) => {
      const room = await dmConversationCodeAsync(did);
      return !!room && _transport.peersInRoom(room).includes(peer);
    },
    reintroduce: (peer, did) => _transport.introduceDm(peer, did),
    note: (peer) => rec(ev("dm.pq.heal", { peer })),
  },
};
_transport.setDmIntroduction(() => {
  try { return requireSession(); } catch { return null; }
}, (peer, did, _secret, pqPending) =>
  // See dm-pq-hooks.ts for why a pending upgrade holds off creating the DM.
  onIntroductionVerified(_introductionHookDeps, peer, did, pqPending),
(peer, did, state) =>
  _rejoinCallIfRekeyed(() => onIntroductionUpgraded(_introductionHookDeps, peer, did, state)));

/**
 * A DM upgrade moves the conversation onto a new secret in place - same room
 * code, new keys on the wire (LibP2PTransport.joinSecureConversation) - and
 * nothing holds it off while a call in that DM is up: the profile that
 * offers it, the introduction that agrees it and the rebind all run
 * whenever they arrive. The SFU room and the media root come from the
 * room's keys, so both change under a running call. When they did, leave
 * the SFU and join it again (docs/design/video-e2ee.md, "DM secret upgrade
 * during a call"). Compared by a hash: no copy of a key is held across the
 * await.
 */
async function _rejoinCallIfRekeyed(run: () => Promise<void>): Promise<void> {
  const room = transportState.inCall ? transportState.callRoomCode : null;
  const before = room?.startsWith("dm-") ? _callMediaRootFingerprint(room) : null;
  try {
    await run();
  } finally {
    if (room?.startsWith("dm-") && transportState.inCall && transportState.callRoomCode === room) {
      const after = _callMediaRootFingerprint(room);
      if (after && after !== before) void rejoinCallSfu().catch(() => {});
    }
  }
}

function _callMediaRootFingerprint(room: string): string | null {
  try {
    return mediaRootFingerprint(_transport.mediaRoot(room));
  } catch {
    return null;
  }
}
export const _voice = new LibP2PVoice(_transport, _dtln, _dfn);
export const _video = new MediasoupVideo();
_video.setRoomAdmission((room, nonce, peer, voiceChannel) =>
  _transport.sfuAdmission(room, nonce, peer, voiceChannel)
);
_video.setJoinSigner((nonce, room, peer) =>
  signSfuJoin(_ephemeralSession ? quickSessionSeed() : deviceKeySeed(), nonce, room, peer)
);
/**
 * End-to-end encryption of what goes through the SFU (docs/design/video-
 * e2ee.md). One session for the life of the page; each call resets it.
 * Our sender peer id is the one the SFU join uses (call.svelte.ts passes
 * _transport.selfId() to _video.join), which is the peer id the SFU then
 * reports for our producers to everyone else.
 */
export const _mediaE2ee = new MediaE2eeSession({
  createManager: (events) => new MediaE2ee(events),
  call: () => {
    const call = transportState.inCall ? myCall() : null;
    if (!call || !_transport.isSecureRoom(call.roomCode)) return null;
    return { voiceChannel: call.voiceChannel, selfPeerId: _transport.selfId() };
  },
  mediaRoot: () => {
    const room = transportState.callRoomCode;
    if (!room) throw new Error("Not in a call");
    return _transport.mediaRoot(room);
  },
  // Only while in a call: a stream stopped by leaving must not send a
  // second "not in a call" frame into whatever room is on screen.
  sendPresence: () => {
    if (transportState.inCall) _sendCallPresence();
  },
  recheckProducers: () => _video.recheckProducers(),
  republishSources: () => _video.republishSources(),
  rebuildReceiving: () => _video.rebuildReceiving(),
  onState: (state) => {
    transportState.mediaE2ee = state;
  },
});
_video.setMediaE2ee(_mediaE2ee);
export const _fileTransport = new WebTorrentFileTransport(() =>
  _transport.selfId()
);

// Initialize submodules that depend on transport instances
// Order matters: they receive instances from here
initVoice(_voice, _dtln);
initTransmission(_video);
initFiles(_fileTransport);

/** Our own call: the room and the voice channel within it. */
export function myCall(): CallTag | null {
  const roomCode = transportState.callRoomCode;
  return roomCode ? { roomCode, voiceChannel: transportState.callVoiceChannel } : null;
}

/** The call the roster puts this peer in, if any. */
function _callOf(peerId: string): CallTag | null {
  return callOfPeer(transportState.callPeerRooms, transportState.callPeerVoiceChannels, peerId);
}

/** Is this peer in our call - our room AND our voice channel? */
export function isInMyCall(peerId: string): boolean {
  return sameCall(_callOf(peerId), myCall());
}

// Who the SFU is allowed to name as a producer: the same roster the voice
// layer gets. Without it the media server decides which peerId a camera or
// screen share is filed under, and that peerId is what the tile, the name
// and the avatar are drawn from. Each voice channel has its own SFU room, so
// this is a second lock, not the only one: a producer named for somebody in
// another channel of the room is refused here too.
_video.setCallPeerAdmission((peerId) => isInMyCall(peerId));

/** Resolve the SFU host list once per call; each entry may be unparseable. */
function _diagSfuHosts(): string[] {
  const hosts: string[] = [];
  for (const url of sfuUrls()) {
    try {
      hosts.push(new URL(url).host);
    } catch {
      // An unparseable configured URL is dropped, not fatal to the sample.
    }
  }
  return hosts;
}

/** The HOST only, never a URL with a path or query. */
function _diagApiHost(): string {
  const url = apiUrl();
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** The trailing `/p2p/<id>` segment of the relay multiaddr, id only. */
function _diagRelayPeerId(): string {
  const marker = "/p2p/";
  const addr = relayMultiaddr();
  const at = addr.lastIndexOf(marker);
  if (at === -1) return "";
  const rest = addr.slice(at + marker.length);
  const nextSlash = rest.indexOf("/");
  return nextSlash === -1 ? rest : rest.slice(0, nextSlash);
}

installTelemetryTaps({
  selfPeerId: () => _transport.selfId(),
  runtime: () => ({
    apiHost: _diagApiHost(),
    relayPeerId: _diagRelayPeerId(),
    sfuHosts: _diagSfuHosts(),
    configured: isConfigured(),
  }),
  faultsActive,
  counterBags: () => ({ t: _transport.debugStats, a: _stats, f: faultStats }),
  inCall: () => transportState.inCall,
  hidden: () => typeof document !== "undefined" && document.hidden,
  requestSfuDiag: () => _video.requestDiag(),
});

/** DIDs whose profile arrived live this session: storage must not overrule. */
const _inboxHeardLive = new Set<string>();

// Stored peer profile metadata is invisible until the peer re-broadcasts:
// the reactive map only ever filled from live messages, so a reload emptied
// every card and name effect for anyone not currently online. Hydrate from
// storage, but never overwrite what a live message already delivered.
// Called from connect(), NOT at module scope: the module loads with the
// unlock screen, and profile rows are sealed until the key is armed - the
// module-scope version rejected on the first row, swallowed the error, and
// never retried, emptying every offline peer's card again.
function _hydratePeerProfileMeta(): void {
  void getAllPeerProfiles()
  .then((profiles) => {
    const inboxOff = new Set(transportState.peerInboxOff);
    for (const p of profiles) {
      if (p.inboxOff && !_inboxHeardLive.has(p.did)) inboxOff.add(p.did);
    }
    transportState.peerInboxOff = inboxOff;
    const meta = new Map(transportState.peerProfileMeta);
    for (const p of profiles) {
      if (meta.has(p.did)) continue;
      if (!p.bannerURL && !p.tagText && !p.bio && !p.nameEffect) continue;
      meta.set(p.did, {
        bannerUrl: p.bannerURL,
        tagText: p.tagText,
        tagTextColor: p.tagTextColor,
        tagChipColor: p.tagChipColor,
        bio: p.bio,
        nameEffect: p.nameEffect,
        nameShimmer: p.nameShimmer,
        nameGlow: p.nameGlow,
        gradient2: p.gradient2,
        gradient3: p.gradient3,
      });
    }
    transportState.peerProfileMeta = meta;
  })
  .catch(() => {});
}

function _hydratePeerRoomProfiles(): void {
  void getAllRooms().then(async rooms => {
    const entries = await Promise.all(rooms.filter(r => r.type === "text")
      .map(async r => [r.roomCode, await getAllPeerRoomProfiles(r.roomCode)] as const));
    const scoped = new Map(transportState.peerRoomProfiles);
    for (const [roomCode, profiles] of entries) {
      const peers = new Map(profiles.map(p => [p.did, p]));
      for (const [did, live] of scoped.get(roomCode) ?? []) peers.set(did, live);
      scoped.set(roomCode, peers);
    }
    transportState.peerRoomProfiles = scoped;
  }).catch(() => {});
}

const STATUS_RANK = { sending: 0, sent: 1, delivered: 2, read: 3 } as const;

/**
 * Advance a message's delivery status (never regress: a late "delivered"
 * ack must not overwrite "read"). Updates IDB and the in-memory list.
 */
export function applyMessageStatus(
  messageId: string,
  status: keyof typeof STATUS_RANK
): void {
  updateMessageStatus(messageId, status).catch(() => {});
  mapDmPanelMessages((m) =>
    m.id === messageId && !(m.status && STATUS_RANK[m.status] >= STATUS_RANK[status])
      ? { ...m, status }
      : m
  );
  const idx = transportState.messages.findIndex((m) => m.id === messageId);
  if (idx === -1) return;
  const current = transportState.messages[idx].status;
  if (current && STATUS_RANK[current] >= STATUS_RANK[status]) return;
  const next = [...transportState.messages];
  next[idx] = { ...next[idx], status };
  transportState.messages = next;
}

/**
 * Keep only the receipts a peer is entitled to send.
 *
 * The ack and read branches used to apply whatever message id arrived from
 * whatever peer sent it - unlike the chat branch beside them, which refuses to
 * act until the sender's DID is bound. So any connected peer could mark our
 * messages "delivered" or "read" by naming their ids, and a "read" also drags
 * _cascadeReadAcks over everything we sent below that lamport in the room. Ids
 * are UUIDs, but they are not secret: every SyncBatch carries them, so a room
 * member has plenty to replay.
 *
 * A receipt is only meaningful from the other party, so it is accepted only
 * for a message living in the DM room derived from the sender's PROVEN DID -
 * the only room in which they could have received it. The in-memory list is
 * consulted first because sendDirectMessage echoes there before it awaits the
 * storage write, and an ack can beat that write back to us.
 */
async function _acceptableReceipts(
  peerId: string,
  messageIds: string[],
  channelRoom: string,
): Promise<string[]> {
  if (!_peerIdToDid.get(peerId)) return [];
  if (await dmConversationCodeAsync(peerId) !== channelRoom || !_transport.isRoomPeer(channelRoom, peerId)) return [];
  return _receiptsForDmWith(peerId, messageIds);
}

/**
 * The room half of the rule above, without the peerId binding.
 *
 * The mailbox path has no stream to bind: the sender's identity was proven
 * by their signature over the sealed envelope, and `who` is that DID.
 */
async function _receiptsForDmWith(
  who: string,
  messageIds: string[]
): Promise<string[]> {
  const session = currentIdentitySession();
  if (!session) return [];
  const roomCode = await dmConversationCodeAsync(who).catch(() => null);
  if (!roomCode) return [];
  // One transaction, no decryption: roomCode is a clear field. Reading these
  // with getMessage per id cost a transaction plus a full row decrypt each,
  // and openDmConversation acks a whole page (50) at once.
  const ids = messageIds.filter((id) => typeof id === "string" && id);
  const clear = await messageClearFieldsByIds(ids);
  // Two forms of the same room code: the in-memory copy carries it plain,
  // the clear-field read returns the blinded value the row is indexed
  // under. Each must be compared against its own form. One compare against
  // the blinded value for both rejected every receipt for a message the
  // sender currently had on screen, which is exactly when they are watching
  // the ticks.
  const blindedRoomCode = await blindValue(roomCode);
  if (currentIdentitySession() !== session) return [];
  return ids.filter((id) => {
    const local = transportState.messages.find((m) => m.id === id);
    if (local) return local.roomCode === roomCode;
    return clear.get(id)?.roomCode === blindedRoomCode;
  });
}

/**
 * How far each DM's read cascade has reached: every message of ours at or
 * below `upTo` is read, so a receipt walks only from there up. It walked the
 * whole conversation every time - one IndexedDB round trip per row, on every
 * message the other side read, ahead of every write to the store. One of
 * ours stored at or below it later (another device's, a write that lost a
 * race) moves it back down, and a walk that saw one of ours stored while it
 * ran does not move it on. Per session: after a reload each DM walks once.
 */
const _readCascade = new Map<string, { upTo: number; stores: number }>();
let _readCascadeWatching = false;
onIdentityLock(() => _readCascade.clear());

function _watchOwnStores(): void {
  if (_readCascadeWatching) return;
  _readCascadeWatching = true;
  onMessageStored((m) => {
    const cascade = _readCascade.get(m.roomCode);
    if (!cascade || m.status === "read" || !isSelfSender(m.senderId)) return;
    if (!Number.isSafeInteger(m.lamport)) return;
    cascade.upTo = Math.min(cascade.upTo, m.lamport - 1);
    cascade.stores += 1;
  });
}

/**
 * `who` names the other party, so the room is the DM with them: every id
 * here already passed _receiptsForDmWith for that room. The room code has to
 * be derived again rather than read off the rows, because the rows hold it
 * blinded and markOwnMessagesReadUpTo blinds what it is given - passing the
 * stored value blinded it twice and the cascade matched nothing.
 */
async function _cascadeReadAcks(
  who: string,
  messageIds: string[]
): Promise<void> {
  const roomCode = await dmConversationCodeAsync(who).catch(() => null);
  if (!roomCode) return;
  const self = selfId();
  // senderId and lamport are clear fields, so this needs no decryption and
  // one transaction rather than one per id.
  const clear = await messageClearFieldsByIds(messageIds);
  // senderId is stored blinded, so blind the self value before comparing.
  const blindedSelf = await blindValue(self);
  let lamport = 0;
  for (const m of clear.values()) {
    if (m.senderId !== blindedSelf) continue;
    lamport = Math.max(lamport, m.lamport);
  }
  if (!lamport) return;
  _watchOwnStores();
  let cascade = _readCascade.get(roomCode);
  if (!cascade) _readCascade.set(roomCode, (cascade = { upTo: -1, stores: 0 }));
  if (lamport <= cascade.upTo) return;
  const stores = cascade.stores;
  const changed = await markOwnMessagesReadUpTo(roomCode, self, lamport, cascade.upTo);
  if (cascade.stores === stores) cascade.upTo = Math.max(cascade.upTo, lamport);
  if (!changed.length) return;
  const changedSet = new Set(changed);
  const markRead = (m: Message): Message =>
    changedSet.has(m.id) ? { ...m, status: "read" } : m;
  transportState.messages = transportState.messages.map(markRead);
  mapDmPanelMessages(markRead);
}

function lamportSend(roomCode: string): number {
  return issueLamport(roomCode);
}

/** Display timestamp bound only; logical sequence validation is clock-independent. */
const MAX_DM_LAMPORT_SKEW = 86_400_000;

function lamportReceive(roomCode: string, remote: number): void {
  observeLamport(roomCode, remote);
}

if (typeof window !== "undefined") {
  const sayGoodbye = () => {
    for (const transfer of transportState.fileTransfers.values()) {
      if (transfer.blobURL) URL.revokeObjectURL(transfer.blobURL);
    }
    // Say goodbye. Without it the other side keeps a connection that looks
    // alive, holds the stream it belongs to, and quietly writes into nothing
    // when we come back. Best effort: an unloading page gets no async time,
    // but the peers that do hear it recover instantly instead of waiting for
    // the reconcile to notice.
    for (const listener of _beforeDisconnectListeners) {
      try {
        listener();
      } catch {
        /* unloading must continue */
      }
    }
  };
  // beforeunload can be cancelled by an active call (or transfer). Do not
  // tear anything down until the browser actually leaves the page.
  window.addEventListener("pagehide", (event) => {
    sayGoodbye();
    // A PERSISTED pagehide is not an unload: the page goes into the
    // back-forward cache with every socket and timer it had, and a back
    // gesture brings the same JS context back. Tearing the node down here
    // did it anyway, and disconnect() suppresses the relay status event on
    // purpose - so relayConnected stayed true over a dead node, connect()
    // early-returned on the stale flag, and the restored page sat there
    // reading "Connected" with nothing behind it. pageshow repairs it.
    if (!event.persisted) _transport.disconnect();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void _resumeFromFrozen("bfcache");
  });
}
if (typeof document !== "undefined") {
  // Page Lifecycle: a tab Chrome froze thaws through these rather than
  // through pageshow, and it comes back in the same state - flags intact,
  // sockets gone.
  document.addEventListener("freeze", () => {
    rec(ev("session.visibility", { d: { hidden: true, frozen: true } }));
  });
  document.addEventListener("resume", () => void _resumeFromFrozen("resume"));
}

/**
 * A page that came back from the dead: check the relay link rather than the
 * flag that says we have one, and rebuild when it is gone.
 */
async function _resumeFromFrozen(why: string): Promise<void> {
  rec(ev("session.visibility", { d: { hidden: false, restored: why } }));
  if (_transport.p2pNode && _transport.relayLinkLive()) {
    // The node survived. Everything else may still be stale.
    _resyncEverything();
    return;
  }
  transportState.relayConnected = false;
  await connect().catch(() => {});
  _resyncEverything();
}

// ── Senders ───────────────────────────────────────────────────────────────────

/**
 * Announce a room's stored name, with when it was chosen: to the room, or to
 * one peer (a welcome, or the answer to an older name). Only a chosen name -
 * the "Room" placeholder of a bare invite link is nobody's choice, and
 * sending it renamed the room for everyone (room-name.ts).
 */
function _sendRoomName(peerId?: string, roomCode: string | null = transportState.roomCode): void {
  if (!roomCode) return;
  const room = roomsStore.rooms.find((r) => r.roomCode === roomCode);
  if (!room || !isChosenName(room)) return;
  const name = room.name.trim().slice(0, 64);
  if (!name) return;
  // roomCode travels with it: a direct send has no topic to infer it from, so
  // the receiver used to apply the name to whatever room they had open.
  // A moved room says where it came from, so the other members of the old
  // room can put their own copy of its history on top (legacy-move.ts).
  const movedFrom = room.archiveOf;
  const payload = encode({
    type: MessageType.RoomName,
    name,
    roomCode,
    nameAt: nameStamp(room),
    ...(movedFrom && roomCode.startsWith("rd2_") ? { movedFrom } : {}),
  });
  if (peerId) {
    // Same gate as _sendDigestForRoom, and for the same reason: this frame
    // NAMES the room code, and a room code is the room's entire membership
    // secret. The "connect" event fires for ANY peer that dials us - anyone
    // who knows our permanent peerId can - so an ungated welcome handed the
    // join secret for the room on screen to whoever turned up.
    if (!_transport.peersInRoom(roomCode).includes(peerId)) return;
    _transport.sendRoom(peerId, roomCode, payload);
  } else _transport.broadcast(payload, roomCode);
}

/**
 * Announce a room's channel list (channels.ts): to the room, or to one peer -
 * a welcome, or the answer to a member whose list is behind ours. The same
 * gates as _sendRoomName, for the same reason: the frame names the room code.
 * A room nobody made a channel in announces nothing, so it sends exactly
 * what it sent before channels existed.
 */
function _sendChannelList(
  peerId?: string,
  roomCode: string | null = transportState.roomCode,
  answer = false
): void {
  if (!roomCode || roomCode.startsWith("dm-") || isLegacyArchive(roomCode)) return;
  const room = roomsStore.rooms.find((r) => r.roomCode === roomCode);
  const channels = room?.channels ?? [];
  if (!channels.length) return;
  const frame: WireChannelList = {
    type: MessageType.ChannelList,
    roomCode,
    channels,
    ...(answer ? { answer: true as const } : {}),
  };
  const payload = encode(frame);
  if (peerId) {
    if (!_transport.peersInRoom(roomCode).includes(peerId)) return;
    void _transport.sendRoom(peerId, roomCode, payload).catch(() => {});
  } else void _transport.broadcast(payload, roomCode).catch(() => {});
}

/** `missingOnly`, with a peerId: send them only what they were never delivered. */
async function _sendProfile(peerId?: string, isReply = false, missingOnly = false): Promise<void> {
  // A lock landing while this call is under way must not leave the profile it
  // read kept in _profileFrames after the lock cleared it.
  const generation = _profileFrames.generation;
  const profile = await getOwnProfile();
  const did = identityStore.did ?? null;
  // Room capability is learned only from a verified main profile.
  const supportingPeers = _roomProfilePeers;

  // Prove this DID owns our peerId; the receiver cannot derive it any more.
  // Signed once per send, not once per frame: a peer sharing several rooms
  // gets a main frame and a room frame for each.
  let binding: { did: string; bindingSig: string } | null = null;
  try {
    binding = signPeerBinding(_transport.selfId());
  } catch {
    binding = null; // identity locked: the peer just will not bind us yet
  }
  // Our ML-KEM key, so peers can seal for us post-quantum (mailbox, DM
  // upgrade), signed by the same identity the binding proves. Separate from
  // the binding: without it we are merely a peer on an older build, and
  // that must never cost the binding itself. Main frames only: it belongs to
  // the identity, not to a room's presentation of it.
  let pq: PqKeyCertificate | undefined;
  try {
    pq = binding ? pqKeyCertificate(requireSession()) : undefined;
  } catch {
    pq = undefined;
  }
  // Only when off, so a DM to us can warn it needs both of us online.
  // Imported lazily like dm.svelte does: the mailbox imports this module.
  const inboxOff = (await import("./mailbox.svelte")).mailboxPrefs.enabled
    ? undefined
    : true;

  // Encoded once per image for the whole call, however many frames carry it.
  const dataUrls = new Map<ArrayBuffer, string>();
  const dataUrl = (data: ArrayBuffer): string => {
    let url = dataUrls.get(data);
    if (url === undefined) {
      const bytes = new Uint8Array(data);
      url = `data:${sniffImageMime(bytes)};base64,${bytesToBase64(bytes)}`;
      dataUrls.set(data, url);
    }
    return url;
  };

  // Built only when the last of its kind does not match (_profileFrames): a
  // room click or a resume that changed nothing encodes nothing. `room`: a
  // room's own profile, scoped to it.
  const frameFor = (source: typeof profile, room?: string, reply = isReply): { frame: Uint8Array; hash: number } => {
    const roomScoped = room !== undefined;
    // An uploaded image goes where its URL would, and a URL wins over one.
    const avatar = source?.pfpURL ? undefined : source?.pfpData;
    const banner = source?.bannerURL ? undefined : source?.bannerData;
    const fields = {
      type: MessageType.Profile,
      name: source?.nickname?.trim() || "Anonymous",
      did,
      avatarUrl: source?.pfpURL || null,
      color: source?.color ?? null,
      peerId: _transport.selfId(),
      bindingSig: binding?.bindingSig,
      reply: reply || undefined,
      roomProfilesSupported: roomScoped ? undefined : true,
      roomScoped: roomScoped || undefined,
      bannerUrl: source?.bannerURL || undefined,
      gradient2: source?.gradient2 ?? undefined,
      gradient3: source?.gradient3 ?? undefined,
      tagText: source?.tagText ?? undefined,
      tagTextColor: source?.tagTextColor ?? undefined,
      tagChipColor: source?.tagChipColor ?? undefined,
      bio: source?.bio ?? undefined,
      nameEffect: source?.nameEffect ?? undefined,
      nameShimmer: source?.nameShimmer ?? undefined,
      nameGlow: source?.nameGlow ?? undefined,
      inboxOff: roomScoped ? undefined : inboxOff,
      pq: roomScoped ? undefined : pq,
    };
    // Same fields in the same order, so the same bytes on the wire as ever.
    return _profileFrames.get(room ?? "", reply, JSON.stringify(fields), [avatar, banner], () => encode({
      ...fields,
      ...(avatar ? { avatarUrl: dataUrl(avatar) } : {}),
      ...(banner ? { bannerUrl: dataUrl(banner) } : {}),
    }), generation);
  };

  // A room with no overrides needs no copy of the profile: it is the main
  // one, which the peer already has. It gets this instead - a frame with no
  // profile in it, telling a receiver to drop any room copy it kept from
  // before a reset, so stale overrides do not outlive the reset.
  const inheritFrame = (): Uint8Array =>
    encode({
      type: MessageType.Profile,
      name: "",
      did,
      avatarUrl: null,
      peerId: _transport.selfId(),
      bindingSig: binding?.bindingSig,
      roomScoped: true,
      roomInherit: true,
    });

  const { frame: payload, hash } = frameFor(profile);
  // What the peer holds once this lands. A reply carries the same profile as
  // the frame that provoked it, so the reply flag is not part of it.
  const held = isReply ? frameFor(profile, undefined, false).hash : hash;
  const sendTo = (pid: string): boolean => {
    if (!_profileEcho.shouldSend(pid, hash)) {
      _stats.profilesSkipped++;
      return false;
    }
    _stats.profilesOut++;
    return true;
  };

  // A room's own frame is the same for every peer, so it is built once per
  // room for the whole call rather than read from storage per peer.
  const scopedFrames = new Map<string, Promise<{ frame: Uint8Array; hash: number; held: number } | null>>();
  const scopedFrame = (roomCode: string) => {
    let built = scopedFrames.get(roomCode);
    if (!built) {
      built = (async () => {
        const roomRecord = await getRoom(roomCode);
        if (roomRecord?.type !== "text" || !profile || !did) return null;
        const override = await getOwnRoomProfile(roomCode, did);
        const resolved = override && hasRoomOverrides(override.fields)
          ? resolveRoomProfile(profile, override.fields)
          : null;
        const built = resolved ? frameFor(resolved, roomCode) : null;
        const frame = built?.frame ?? inheritFrame();
        const scopedHash = built?.hash ?? frameHash(frame);
        return { frame, hash: scopedHash,
          held: resolved && isReply ? frameFor(resolved, roomCode, false).hash : scopedHash };
      })().catch(() => null);
      scopedFrames.set(roomCode, built);
    }
    return built;
  };

  /** `missingOnly`: skip what the peer already holds - see ProfileEcho. */
  const sendProfileTo = async (pid: string, missingOnly = false): Promise<void> => {
    const room = profileDeliveryRoom(_transport.rooms(), pid, (r) => _transport.peersInRoom(r));
    if (room === null) return;
    if (missingOnly && _profileEcho.holds(pid, held)) {
      _stats.profilesSkipped++;
    } else if (sendTo(pid)) {
      const delivered = await (room === undefined
        ? _transport.send(pid, payload)
        : _transport.sendRoom(pid, room, payload)).catch(() => false);
      if (delivered) _profileEcho.delivered(pid, held);
      else _profileEcho.forget(pid);
    }
    if (!supportingPeers.has(pid) || !profile || !did) return;
    for (const roomCode of profileRoomsForPeer(_transport.rooms(), pid, supportingPeers.has(pid), r => _transport.peersInRoom(r))) {
      const scoped = await scopedFrame(roomCode);
      if (!scoped) continue;
      if (missingOnly && _profileEcho.holds(pid, scoped.held, roomCode)) continue;
      if (!_profileEcho.shouldSend(pid, scoped.hash, Date.now(), roomCode)) continue;
      const delivered = await _transport.sendRoom(pid, roomCode, scoped.frame).catch(() => false);
      if (delivered) _profileEcho.delivered(pid, scoped.held, roomCode);
      else _profileEcho.forget(pid, roomCode);
    }
  };

  if (peerId) {
    await sendProfileTo(peerId, missingOnly);
    return;
  }

  // A room we have left needs none of its own frames kept.
  _profileFrames.retain(["", ..._transport.rooms()]);

  // A session with no protected rooms publishes into each room's gossipsub
  // topic, one frame per room.
  if (!_transport.rooms().some((r) => _transport.isSecureRoom(r))) {
    for (const room of _transport.rooms()) _transport.broadcast(payload, room);
  }
  // And every connected peer gets it once, over a room the two share
  // (sendProfileTo), and only if it lacks this profile. Every protected room
  // used to get a copy too, sealed separately for each member - on every room
  // click, resume and network change, avatar and all, so one click could put
  // hundreds of copies through the main thread in a single task. When one
  // does have to go to many peers - an edit - they start one at a time, with
  // the event loop let in between.
  void (async () => {
    for (const pid of _transport.peers()) {
      const fresh = !_profileEcho.holds(pid, held);
      void sendProfileTo(pid, true);
      if (fresh) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  })();
}

/**
 * Make sure every connected peer holds our current profile. Peers that do are
 * skipped, so a room click or a resume that changed nothing sends nothing,
 * and a change reaches each peer once.
 */
async function _broadcastProfile(): Promise<void> {
  await _sendProfile().catch(() => {});
}

/**
 * Digests are cheap (one number per sender) and idempotent, so the recovery
 * story is "exchange one whenever there is reason to think we drifted" rather
 * than polling. Debounced per peer so a burst of reasons costs one digest.
 */
const SYNC_DEBOUNCE_MS = 10_000;
const _lastDigestAt = new Map<string, number>();

/** What a push of history did, and what its rows may claim. */
const _inboundPushes = new InboundPushes({
  commit: (room, senderId, lamport) => commitWatermark(room, senderId, lamport),
  hold: (room) => holdWatermarks(room),
  release: (room) => releaseWatermarks(room),
});
onIdentityLock(() => _inboundPushes.reset());

function _syncPeer(peerId: string, force = false): void {
  const now = Date.now();
  if (!force && now - (_lastDigestAt.get(peerId) ?? 0) < SYNC_DEBOUNCE_MS) {
    return;
  }
  _lastDigestAt.set(peerId, now);
  _sendDigest(peerId).catch(() => {});
}

/** Reconcile with everyone we are connected to. */
function _syncAllPeers(force = false): void {
  for (const pid of _transport.peers()) _syncPeer(pid, force);
}

/**
 * Per-peer repair tick. Event-driven sync covers everything EXCEPT the case
 * where the last event is the one that got lost: a message that misses its
 * delivery window has no later event to recover it, and a profile reply that
 * vanishes leaves the peer unbound forever. Measured directly in the churn
 * scenario - after three reloads everything settles and the final message
 * just sits on one side.
 *
 * This is not global polling: it only speaks up for a peer in an abnormal
 * state - connected but never identified, or silent at the app level for a
 * while. A healthy, active mesh sends nothing.
 */
const REPAIR_TICK_MS = 15_000;
const APP_SILENCE_MS = 15_000;
const PROFILE_REPAIR_MAX_MS = 5 * 60_000;
/** The tick's digests back off while a pair stays in sync (sync-throttle.ts). */
const _repairBackoff = new RepairBackoff();
const _lastAppInbound = new Map<string, number>();
const _profileRepair = new Map<string, { next: number; delay: number }>();
/** One copy of an unchanged profile per peer per burst - see profile-echo.ts. */
const _profileEcho = new ProfileEcho();
/** Our profile frames as last encoded - see profile-echo.ts. */
const _profileFrames = new ProfileFrames();
const _roomProfilePeers = new Set<string>();

if (typeof window !== "undefined") {
  setInterval(() => {
    // Same rule as the liveness probe: a hidden tab has no UI to keep honest
    // and a phone radio to leave alone - returning to the page runs a full
    // resync anyway.
    if (typeof document !== "undefined" && document.hidden) return;
    for (const pid of _transport.peers()) {
      if (!_peerIdToDid.has(pid)) {
        // Connected but unbound: our profile (or their reply) was lost.
        // Backed off per peer: a peer that can NEVER bind (locked identity,
        // old build) would otherwise receive the full profile - avatar
        // payload included - every 15s for the whole session.
        const repair = _profileRepair.get(pid) ?? { next: 0, delay: 0 };
        if (Date.now() >= repair.next) {
          repair.delay = Math.min(
            Math.max(repair.delay * 2, REPAIR_TICK_MS),
            PROFILE_REPAIR_MAX_MS
          );
          repair.next = Date.now() + repair.delay;
          _profileRepair.set(pid, repair);
          // Catch: getOwnProfile can reject (blocked IDB upgrade,
          // private-mode quota).
          _sendProfile(pid).catch(() => {});
        }
        continue;
      }
      const quietFor = Date.now() - (_lastAppInbound.get(pid) ?? 0);
      const open = transportState.roomCode;
      if (quietFor > APP_SILENCE_MS && open && _repairBackoff.due(pid, open)) {
        // Alive (liveness pings hold the connection) but silent: verify we
        // did not miss anything. One digest, a number per sender.
        _repairBackoff.wait(pid, open);
        _syncPeer(pid, true);
      }
    }

    // The offline DM queue only ever drained on a "connect" event, and a
    // peer who was ALREADY connected when the message was queued fires none.
    // One pass over the whole queue, not one per peer.
    flushQueuedDmForConnectedPeers().catch(() => {});

    // Call-roster ghosts: an entry neither refreshed by presence heartbeats
    // nor backed by a live voice link within the TTL is gone - remove it so
    // the sidebar group and the call status stop counting a phantom.
    if (transportState.callPeerRooms.size > 0) {
      const live = new Set(_voice?.activePeers() ?? []);
      const now = Date.now();
      let purged = false;
      const roomNext = new Map(transportState.callPeerRooms);
      const channelNext = new Map(transportState.callPeerVoiceChannels);
      const idsNext = new Set(transportState.callPeerIds);
      const statesNext = new Map(transportState.callPeerStates);
      // Per entry, and an entry is one peer in one (room, channel): a peer is
      // in one call at a time, so each channel's ghosts age on their own
      // clocks, and somebody who moved channel was moved, not duplicated.
      for (const [pid] of transportState.callPeerRooms) {
        if (live.has(pid)) {
          _callPeerSeen.set(pid, now);
          continue;
        }
        const seen = _callPeerSeen.get(pid) ?? 0;
        if (seen === 0) {
          // Pre-TTL entry (or restored state): start its clock now.
          _callPeerSeen.set(pid, now);
          continue;
        }
        if (now - seen > CALL_PRESENCE_TTL_MS) {
          // For everyone still in the call this IS a disconnect - same
          // chime as a drop, not a silent vanishing.
          _peerCallSound(_callOf(pid), null);
          roomNext.delete(pid);
          channelNext.delete(pid);
          _callPeerMedia.delete(pid);
          // Out of the call is out of its audience, as when they leave it.
          _dropViewer(pid);
          idsNext.delete(pid);
          statesNext.delete(pid);
          _callPeerSeen.delete(pid);
          purged = true;
        }
      }
      if (purged) {
        transportState.callPeerRooms = roomNext;
        transportState.callPeerVoiceChannels = channelNext;
        transportState.callPeerIds = idsNext;
        transportState.callPeerStates = statesNext;
      }
      // Backstop: presence events drive this too, but the whole point of the
      // tick is that the last event is the one that goes missing.
      _syncVoiceRoster();
    }

    // Digests only ever covered the open room, so a room in the background
    // stayed incomplete until the user happened to click into it. Rotate
    // through the other subscribed rooms, one per tick - bounded traffic,
    // and every room heals within a few minutes.
    const backgroundRooms = _transport
      .rooms()
      .filter((r) => r !== transportState.roomCode);
    if (backgroundRooms.length > 0) {
      const room =
        backgroundRooms[_backgroundSyncIndex % backgroundRooms.length];
      _backgroundSyncIndex++;
      // ONLY peers the relay says are in that room. A digest names its
      // roomCode on the wire, and a room code is the room's entire
      // membership secret - it is the gossipsub topic, the rendezvous key
      // and the SFU join key. Fanning this to every connected peer therefore
      // handed anyone who shared ANY room with us the join secret for every
      // other room we were in, background rooms included.
      for (const pid of _transport.peersInRoom(room)) {
        if (!_peerIdToDid.has(pid)) continue;
        if (!_repairBackoff.due(pid, room)) continue;
        _repairBackoff.wait(pid, room);
        _sendDigestForRoom(pid, room).catch(() => {});
      }
    }
  }, REPAIR_TICK_MS);
}

let _backgroundSyncIndex = 0;

/** Away longer than this and the connections are suspect, not just history. */
const AWAY_FULL_RESYNC_MS = 60_000;
let _hiddenSince = 0;

/**
 * Everything a peer needs to know about us, plus a request for everything we
 * need from them. Cheap enough to fire on returning to the app.
 */
function _resyncEverything(): void {
  _transport.reconcileNow();
  _broadcastProfile().catch(() => {});
  if (transportState.roomCode) _broadcastJoinRoom();
  if (transportState.inCall) {
    _sendCallPresence();
    _sendCallState();
    // The SFU session can die silently while voice (p2p) keeps working;
    // rejoining it re-triggers the producer replay so live shares reappear.
    _video.ensureLive();
  }
  _syncAllPeers(true);
  _digestJoinedRooms();
}

/**
 * A digest for every room we are in, not only the one on screen.
 *
 * _syncAllPeers digests transportState.roomCode and nothing else, so coming
 * back from a sleep repaired the open conversation and left every other room
 * to the repair tick's one-room-per-15s rotation - minutes of missing
 * history in rooms the user then scrolls straight into. Membership-gated and
 * throttled by the same window _handleDigest uses, so a burst of resyncs
 * (online, netchange, resume can all fire together) sends one round.
 */
function _digestJoinedRooms(): void {
  for (const room of _transport.rooms()) {
    if (room === transportState.roomCode) continue; // _syncAllPeers has it
    for (const pid of _transport.peersInRoom(room)) {
      if (!_peerIdToDid.has(pid)) continue;
      if (!allowSyncReaction(`resync|${pid}|${room}`)) continue;
      _sendDigestForRoom(pid, room).catch(() => {});
    }
  }
}

if (typeof document !== "undefined") {
  // Coming back from the background is the big one: a phone that slept has
  // missed whatever happened meanwhile, and nothing inside the app will ever
  // tell it so.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      _hiddenSince = Date.now();
      // Mobile browsers can throttle the next heartbeat beyond the roster
      // expiry. Give the call a full heartbeat window before suspension.
      if (transportState.inCall) _sendCallPresence();
      rec(ev("session.visibility", { d: { hidden: true } }));
      return;
    }
    const away = _hiddenSince ? Date.now() - _hiddenSince : 0;
    _hiddenSince = 0;
    rec(ev("session.visibility", { d: { hidden: false, hiddenMs: away } }));
    // A glance away only needs history reconciled. A long absence means the
    // connections themselves may be stale, so re-announce and re-dial too.
    if (transportState.inCall || away > AWAY_FULL_RESYNC_MS) _resyncEverything();
    else _syncAllPeers();
  });
}
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    rec(ev("session.online"));
    // A relay circuit does not close when the radio dies, it just stops
    // carrying frames - so the reconcile below would happily reconcile over
    // a link that no longer exists. Probe it first.
    void _transport.checkRelayLiveness();
    _resyncEverything();
  });
  window.addEventListener("offline", () => {
    rec(ev("session.online", { d: { online: false } }));
    // Nothing is reachable, and saying so beats a status pill that claims
    // otherwise until the next failed dial notices.
    transportState.relayConnected = false;
  });
  // A phone moving between wifi and cellular fires this and nothing else:
  // no offline, no socket close, no error - every connection simply goes
  // quiet while continuing to look open.
  const connection = (navigator as Navigator & { connection?: EventTarget })
    .connection;
  connection?.addEventListener?.("change", () => {
    rec(ev("session.online", { d: { reason: "netchange" } }));
    void _transport.checkRelayLiveness();
    _resyncEverything();
  });
}

async function _sendDigest(peerId: string): Promise<void> {
  const roomCode = transportState.roomCode;
  if (!roomCode) return;
  await _sendDigestForRoom(peerId, roomCode);
}

/**
 * The "here is my call" frames a peer gets on connect, or once the relay
 * places them in the call's room.
 *
 * Gated on membership of the CALL's room, same rule as _sendDigestForRoom:
 * CallPresence carries that room's code, which is the room's entire
 * membership secret - the gossipsub topic, the rendezvous key and the SFU
 * join key. These went out on every "connect" (which fires for any peer that
 * dials us) and again from _handleProfile on any profile, so a stranger who
 * knew our peerId collected the join key for whatever room we were calling
 * in. CallState and WatchPresence ride the same gate: they only describe a
 * call whose existence is itself the thing being kept.
 */
function _sendCallFramesTo(peerId: string): void {
  if (!transportState.inCall) return;
  const callRoom = transportState.callRoomCode ?? transportState.roomCode;
  if (!callRoom) return;
  if (!_transport.peersInRoom(callRoom).includes(peerId)) return;
  _sendCallPresence(peerId);
  _sendCallState(peerId);
  _sendWatchPresence(peerId);
}


async function _sendDigestForRoom(
  peerId: string,
  roomCode: string,
  opts: { peerKnowsRoom?: boolean } = {}
): Promise<void> {
  // A digest names its roomCode on the wire, and a room code is the room's
  // ENTIRE membership secret - the gossipsub topic, the rendezvous key and
  // the SFU join key all at once. So a digest may only go to somebody the
  // relay says is already in that room; sending one to every connected peer
  // handed anyone who shared any room with us the keys to all our others.
  //
  // peerKnowsRoom is for the one case where membership is not the question:
  // replying to a peer who just sent US a digest for this room. They named it
  // first, so they already have the code.
  if (!opts.peerKnowsRoom && !_transport.peersInRoom(roomCode).includes(peerId)) {
    return;
  }
  // The digest may bring a push. From the moment it is read until that push
  // starts, a live message must not claim past the rows it is asking for.
  // The peer's answer ends the hold: its push, which holds the room itself
  // until it completes, or a SyncNone echoing this digest's nonce. An older
  // build sends no SyncNone, so for it the hold runs out on its own. Before
  // the first await, so a caller's own message is held by the time this
  // returns.
  const nonce = _inboundPushes.expect(peerId, roomCode);
  // Plus, for an older build whose push stopped short, what that push did
  // deliver: told to that peer alone, or it re-sends the same rows forever.
  const watermarks = _inboundPushes.withClaims(
    peerId,
    roomCode,
    _withRefused(roomCode, await getWatermarksForRoom(roomCode))
  );
  _stats.digestsOut++;
  rec(
    ev("app.digest.out", {
      peer: peerId,
      room: refs().roomRef(roomCode),
      d: { watermarks: Object.keys(watermarks).length },
    })
  );
  const sent = await _transport
    .sendRoom(peerId, roomCode, encode({ type: MessageType.SyncDigest, roomCode, watermarks, nonce }))
    .catch(() => false);
  // A digest that never went out brings no push.
  if (!sent) _inboundPushes.answered(peerId, roomCode, nonce);
}

// ── History ───────────────────────────────────────────────────────────────────

/**
 * The channel whose page the view shows for a room (channels.ts): the one
 * open, or undefined - the whole room - for a DM, which has no channels. A
 * channel that was deleted, or is not in the list, puts the room back in its
 * original chat.
 */
function _viewChannel(roomCode: string): string | undefined {
  if (roomCode.startsWith("dm-")) return undefined;
  const channel = currentChannelOf(roomCode);
  if (channel && !roomChannel(roomCode, channel)) {
    setCurrentChannel(roomCode, "");
    return "";
  }
  return channel;
}

/**
 * Rows of the channel being opened (selectChannel) that land while its page
 * is read: the read may have missed them, and the page on screen, where they
 * would go, is another channel's. Put in with the page.
 */
let _openingRows: { roomCode: string; channel: string; rows: Message[] } | null = null;

function _noteOpeningRows(roomCode: string, rows: readonly Message[]): void {
  const into = _openingRows;
  if (!into || into.roomCode !== roomCode) return;
  into.rows.push(...rows.filter((m) => messageChannel(m) === into.channel));
}

/** The page read, and what landed during the read; none below a full page's floor. */
function _withOpeningRows(msgs: Message[], rows: readonly Message[], capped: boolean): Message[] {
  const page = [...msgs].sort(MSG_ORDER);
  const floor = capped ? page[0] : undefined;
  const byId = new Map(page.map((m) => [m.id, m]));
  for (const m of rows) {
    if (!byId.has(m.id) && (!floor || MSG_ORDER(m, floor) >= 0)) byId.set(m.id, m);
  }
  return [...byId.values()].sort(MSG_ORDER);
}

/** Put a message just stored on the page on screen, if it is of that page. */
function _showInView(msg: Message): boolean {
  if (transportState.roomCode !== msg.roomCode) return false;
  if (!_inViewChannel(msg)) {
    _noteOpeningRows(msg.roomCode, [msg]);
    return false;
  }
  transportState.messages = appendSorted(transportState.messages, msg);
  return true;
}

export async function _loadHistory(
  roomCode: string,
  stillCurrent: () => boolean = () => true,
  /** A channel to open along with its page (selectChannel); else the open one. */
  opening?: string
): Promise<void> {
  const page = { capped: false };
  // Opening one, the page on screen is whole until the new one replaces it.
  if (opening === undefined) transportState.historyRoom = null;
  const channel = opening ?? _viewChannel(roomCode);
  const landing = opening === undefined ? null : { roomCode, channel: opening, rows: [] as Message[] };
  if (landing) _openingRows = landing;
  const [msgs, profiles, roomProfiles] = await Promise.all([
    getMessages(roomCode, undefined, page, channel),
    getAllPeerProfiles(),
    getAllPeerRoomProfiles(roomCode),
  ]).finally(() => {
    if (landing && _openingRows === landing) _openingRows = null;
  });
  // A channel picked while this read ran has a read of its own under way.
  if (!stillCurrent()) return;
  if (opening === undefined) {
    if (_viewChannel(roomCode) !== channel) return;
  } else {
    // Deleted while its page was read: there is nothing to open.
    if (opening && !roomChannel(roomCode, opening)) return;
    setCurrentChannel(roomCode, opening);
  }
  // Storage and the live view share the same logical sequence/ID ordering.
  transportState.messages = _withOpeningRows(msgs, landing?.rows ?? [], page.capped);
  // Whether a first read filled a page is the only honest answer to "is
  // there more?", and it is known here and nowhere else.
  transportState.historyCapped = page.capped;
  transportState.historyRoom = roomCode;
  // Counters are per conversation, including legacy epoch-sized DM counters.
  if (msgs.length > 0) {
    const seen = Math.max(...msgs.map((m) => m.lamport));
    observeLamport(roomCode, seen);
  }
  if (profiles.length > 0) {
    const names = new Map(transportState.peerNames);
    const avatars = new Map(transportState.peerAvatars);
    const colors = new Map(transportState.peerColors);
    for (const p of profiles) {
      names.set(p.did, p.nickname);
      if (p.pfpURL) avatars.set(p.did, p.pfpURL);
      if (p.color) colors.set(p.did, p.color);
    }
    transportState.peerNames = names;
    transportState.peerAvatars = avatars;
    transportState.peerColors = colors;
  }
  // Merged, not replaced: a room frame that landed while storage was being
  // read is newer than what the read returned.
  const scoped = new Map(transportState.peerRoomProfiles);
  const peers = new Map(roomProfiles.map(p => [p.did, p]));
  for (const [did, live] of scoped.get(roomCode) ?? []) peers.set(did, live);
  scoped.set(roomCode, peers);
  transportState.peerRoomProfiles = scoped;

  for (const msg of msgs) {
    if (msg.type !== MessageType.File || !msg.meta?.files?.length) continue;
    for (const file of msg.meta.files) {
      if (transportState.fileTransfers.has(file.infoHash)) continue;
      withFileTransfer({
        ...file,
        status: "pending",
        progress: 0,
        done: false,
        seeding: false,
        peers: 0,
        seeders: 0,
      });
    }
  }
}

// ── Sync ──────────────────────────────────────────────────────────────────────

async function _handleDigest(
  peerId: string,
  roomCode: string,
  theirWatermarks: Record<string, number>,
  /** Peer-chosen; echoed by the SyncNone that answers this digest. */
  nonce?: unknown
): Promise<void> {
  // Only reconcile a room we have actually joined - never a room the sender
  // merely named, and never fall back to whatever room the UI has open.
  _stats.digestsIn++;
  if (!roomCode || !_transport.rooms().includes(roomCode)) return;
  rec(
    ev("app.digest.in", {
      peer: peerId,
      room: refs().roomRef(roomCode),
      d: { watermarks: Object.keys(theirWatermarks).length },
    })
  );
  // Senders in a digest are peer-chosen strings, and every entry costs a
  // blindValue plus map work downstream. A room never accumulates anywhere
  // near this many senders honestly; a digest that does is dropped whole.
  if (Object.keys(theirWatermarks).length > REFUSED_MAX_SENDERS) return;

  // A DM digest may ONLY come from that conversation's counterparty (or one
  // of our own paired devices). _handleSyncBatch has always enforced this on
  // the receive side; the PUSH side did not, and a DM room code is not a
  // secret - it is sha256 over the two participants' public DIDs, which are
  // broadcast in every Profile frame. So any peer able to reach us could
  // compute the code for a conversation they are not in, send an empty
  // digest, and have _pushMissingTo hand back that entire private history,
  // inline attachment bytes included.
  if (roomCode.startsWith("dm-")) {
    const fromDid = dmPeerDid(peerId);
    const isOwnDevice = !!fromDid && fromDid === identityStore.did;
    if (!isOwnDevice) {
      const expected = await dmConversationCodeAsync(peerId).catch(() => null);
      if (expected !== roomCode) {
        console.warn(
          "[sync] refused DM digest from a peer outside that conversation"
        );
        return;
      }
    }
  }

  // A member's watermark for OUR sender id is the first hard evidence a room
  // message actually left: it says they hold everything up to that lamport.
  // Room sends start at "sending" when the mesh had nobody in it, and this
  // is what retires that clock.
  _promoteSentByWatermark(roomCode, theirWatermarks);

  const mine = await getWatermarksForRoom(roomCode);

  // Senders we hold messages from, not senders we happen to have a
  // watermark row for. A partial watermark map (one row lost, or written
  // before a sender was known) silently excluded that sender from every
  // push we ever made. From memory (senderMaxLamports): this read every row
  // of the room for every digest that came in - one per visible member per
  // repair tick in a quiet room, forever, with writes queued behind it.
  //
  // No watermarks are rebuilt from stored rows here any more. That claimed
  // each sender's highest stored row, and a push now stores rows it has not
  // yet proved contiguous: a room with history but no watermark rows simply
  // advertises none, takes one push of what it holds back as duplicates, and
  // the completed push claims them.
  const highest = await senderMaxLamports(roomCode);
  for (const [sid, lamport] of Object.entries(mine)) {
    const at = highest.get(sid);
    if (at === undefined || lamport > at) highest.set(sid, lamport);
  }
  const theyAreMissing = [...highest.keys()].filter(
    (sid) => (theirWatermarks[sid] ?? -1) < highest.get(sid)!
  );

  // Throttled before the push, which is what costs: it reads and decrypts
  // whatever they lack and uploads it, so a member looping digests that
  // claim to lack everything still gets one push per window. Deciding there
  // is nothing to push no longer reads the room, so a digest that needs none
  // no longer uses the window up. Not awaited: a paced push of a long
  // backlog runs for a while, and the reply below must not wait behind it.
  if (theyAreMissing.length > 0 && allowSyncReaction(`push|${peerId}|${roomCode}`)) {
    void _pushMissingTo(peerId, roomCode, theirWatermarks, nonce).catch(() => {});
  } else if (!_pushesOut.has(`${peerId}|${roomCode}`)) {
    // No push answers this digest, so say so. A push already running to
    // them answers it instead: it holds their room itself.
    _sendSyncNone(peerId, roomCode, nonce);
  }

  // A digest only tells the SENDER what they lack, so one exchange heals one
  // direction. If their watermarks show they hold something we do not, send
  // ours back so they push it to us. Without this, whichever side happened to
  // have a reason to sync was the only side that ever caught up. It cannot
  // loop: the reply only goes out when we are genuinely behind.
  // Measured against what our next digest would ADVERTISE, refused claims
  // included: being "behind" on history we have already refused for good is
  // not a reason to ask for a push we would only refuse again - and asking
  // would bounce a digest back and forth every exchange. Same for what an
  // older build's short push already gave us: that peer is told we hold it.
  // And for an advance a held room is still waiting to write (storage.ts):
  // that row is stored. A room is held from every digest we send until it
  // is answered, and a live message landing meanwhile used to read as one
  // we lacked - we asked for it, and the peer pushed it back.
  // What that gives up: a held row can sit above rows of its sender we never
  // got, and a peer showing it no longer makes us ask, so once the hold ends
  // and the row is claimed, those are not offered again. Before rooms were
  // held, every live message claimed over such a gap the moment it landed,
  // so nothing is lost that was kept then. Asking instead pushed the held
  // rows back on nearly every exchange in a room with an older build, whose
  // silence holds the room 15s per digest, and each push that completed fanned
  // out digests that held it again.
  const advertised = _inboundPushes.withClaims(
    peerId,
    roomCode,
    _withRefused(roomCode, { ...mine })
  );
  for (const [sid, lamport] of heldWatermarks(roomCode)) {
    if ((advertised[sid] ?? -1) < lamport) advertised[sid] = lamport;
  }
  const weAreBehind = Object.keys(theirWatermarks).some(
    (sid) => (theirWatermarks[sid] ?? -1) > (advertised[sid] ?? -1)
  );
  // An exchange that found nothing missing either way is what the repair
  // tick backs off on; one that found anything starts it over.
  if (theyAreMissing.length || weAreBehind) _repairBackoff.reset(peerId, roomCode);
  else _repairBackoff.wait(peerId, roomCode);
  // Reply for the SAME room: routing through _syncPeer digested whatever
  // room the UI had open, so a background room only ever healed one way.
  // Throttled: this reply bypasses the _syncPeer debounce by design, and a
  // peer forging an absurd watermark could bounce a reply out of us per
  // frame, forever.
  if (weAreBehind && allowSyncReaction(`reply|${peerId}|${roomCode}`))
    _sendDigestForRoom(peerId, roomCode, { peerKnowsRoom: true }).catch(
      () => {}
    );
}

/**
 * Advance our own still-"sending" messages in this room, for messages the
 * peer's digest proves they already hold. Scoped to the on-screen list: it
 * is the only place the clock is drawn, and applyMessageStatus writes the
 * stored row by id anyway.
 */
function _promoteSentByWatermark(
  roomCode: string,
  theirWatermarks: Record<string, number>
): void {
  const self = identityStore.did ?? _transport.selfId();
  const at = theirWatermarks[self];
  if (typeof at !== "number") return;
  for (const m of transportState.messages) {
    if (m.roomCode !== roomCode || m.senderId !== self) continue;
    if (m.status !== "sending" || m.lamport > at) continue;
    applyMessageStatus(m.id, "sent");
  }
}

/** Pushes in flight, by "peer|room": one at a time to each peer per room. */
const _pushesOut = new Set<string>();

/**
 * Tell a peer its digest brings no push from us. It holds the room from the
 * moment it sent the digest until it hears (sync-inbound.ts), and with no
 * answer it waited out the whole EXPECT_PUSH_MS after every digest - in a
 * busy room, nearly all the time. Older builds ignore the frame. The
 * digest's nonce goes back with it: the peer may have sent another digest
 * since, and this answer must not end the wait that one set.
 */
function _sendSyncNone(peerId: string, roomCode: string, nonce: unknown): void {
  const frame =
    typeof nonce === "number" && Number.isSafeInteger(nonce)
      ? { type: MessageType.SyncNone, roomCode, nonce }
      : { type: MessageType.SyncNone, roomCode };
  _transport.sendRoom(peerId, roomCode, encode(frame)).catch(() => {});
}

async function _pushMissingTo(
  peerId: string,
  roomCode: string,
  theirWatermarks: Record<string, number>,
  /** The digest's, for a SyncNone if there turns out to be nothing to push. */
  nonce?: unknown
): Promise<void> {
  if (!roomCode) return;
  // One push at a time to a peer per room. A paced push of a big backlog
  // outlasts the reaction window, and a second one beside it would only send
  // the same rows again, interleaved with the first.
  const key = `${peerId}|${roomCode}`;
  if (_pushesOut.has(key)) return;
  _pushesOut.add(key);
  try {
    await _pushRows(peerId, roomCode, theirWatermarks, nonce);
  } finally {
    _pushesOut.delete(key);
  }
}

async function _pushRows(
  peerId: string,
  roomCode: string,
  theirWatermarks: Record<string, number>,
  nonce: unknown
): Promise<void> {
  const guard = captureDmOwnership();
  // Filter on clear senderId/lamport BEFORE decrypting: only the rows
  // actually going onto the wire pay for crypto, instead of the whole room.
  const missing = await getMessagesAboveWatermarks(roomCode, theirWatermarks);
  guard();

  if (!missing.length) {
    _sendSyncNone(peerId, roomCode, nonce);
    return;
  }

  // Re-attach inline bytes for small files we still hold: this is what lets
  // a peer who was offline at send time get the image at all - attachment
  // bytes have no other path through history sync.
  const enriched: WireChatMessage[] = await Promise.all(
    missing.map(async (m) => {
      if (m.type !== MessageType.File || !m.meta?.files?.length) return m;
      const files = await Promise.all(
        m.meta.files.map(async (f) => {
          if (f.encryption || roomCode.startsWith("rd2_") || roomCode.startsWith("dm-") || f.size > INLINE_FILE_MAX_BYTES) return f;
          const stored = (await getAttachmentsByInfoHash(f.infoHash)).find(
            (a) => a.data
          );
          return stored?.data
            ? { ...f, inline: bytesToBase64(new Uint8Array(stored.data)) }
            : f;
        })
      );
      return { ...m, meta: { files } };
    })
  );

  // The newest page first, so the screen it lands on fills at once, then
  // everything older OLDEST first, so whatever part of the push arrives
  // leaves no gap below it (sync-push.ts). Size-aware: BATCH_SIZE messages
  // that each carry inline bytes would blow the 4MB frame cap, so a batch
  // closes early on bytes too.
  const MAX_BATCH_BYTES = 1_500_000;
  const batches = planPush(enriched, {
    batchSize: BATCH_SIZE,
    pageSize: PAGE_SIZE,
    maxBatchBytes: MAX_BATCH_BYTES,
    sizeOf: (m: WireChatMessage) =>
      (m.content?.length ?? 0) +
      (m.meta?.files?.reduce((n, f) => n + (f.inline?.length ?? 0), 0) ?? 0) +
      512,
  });

  // Every frame waits for the channel to take the one before it. The loop
  // used to fire them all at once and never look at the answer: past the
  // channel's 32-frame window every batch, and the SyncComplete behind them,
  // was refused and dropped. SyncComplete now goes out only once every batch
  // was accepted - it is what tells the receiver the whole push arrived.
  const frame = (i: number) =>
    i < batches.length
      ? encode({
          type: MessageType.SyncBatch,
          roomCode,
          messages: batches[i].rows,
          batchIndex: i,
          totalBatches: batches.length,
          order: batches[i].order,
        })
      : encode({ type: MessageType.SyncComplete, roomCode });
  await runPush(
    batches.length + 1,
    (i) => _transport.sendRoom(peerId, roomCode, frame(i)),
    {
      alive: () => {
        try {
          guard();
        } catch {
          return false;
        }
        return _transport.rooms().includes(roomCode);
      },
    }
  );
}

async function _handleSyncBatch(
  roomCode: string,
  messages: WireChatMessage[],
  fromPeerId?: string,
  /**
   * The sender marked this as the direct copy of a live send, not history
   * repair. Only a live batch may announce: a repair would beep once per
   * recovered message.
   */
  live = false,
  /**
   * Where this frame sits in its push: for the syncing pill, and for what
   * its rows may claim (sync-inbound.ts).
   */
  progress?: { batchIndex: number; totalBatches: number; order?: unknown },
  viaMailbox = false
): Promise<void> {
  if (fromPeerId) _repairBackoff.reset(fromPeerId, roomCode);
  // A repair frame is one batch of a push. A push's frames are handled one at
  // a time, in order, and what their rows claim is decided across the push.
  if (!live && progress && fromPeerId) {
    await _inboundPushes.batch(fromPeerId, roomCode, progress, () =>
      _storeSyncBatch(roomCode, messages, fromPeerId, live, progress, false)
    );
    return;
  }
  await _storeSyncBatch(roomCode, messages, fromPeerId, live, progress, true, viaMailbox);
}

/**
 * Verify and store one batch, and say which of its rows we now hold - null
 * when the frame is refused whole. `claimRows`: a live copy or a mailbox
 * batch claims its new rows here, as any live message does; a push's rows
 * claim through sync-inbound.ts.
 */
async function _storeSyncBatch(
  roomCode: string,
  messages: WireChatMessage[],
  fromPeerId: string | undefined,
  live: boolean,
  progress: { batchIndex: number; totalBatches: number } | undefined,
  claimRows: boolean,
  viaMailbox = false
): Promise<BatchOutcome | null> {
  const guard = captureDmOwnership();
  // Bind incoming history to the room named in the (signed-message-bearing)
  // batch, and only if we actually joined it - a peer cannot inject history
  // into whatever room the receiver currently has open.
  if (!messages.length || !roomCode || !_transport.rooms().includes(roomCode))
    return null;
  // Nothing bounded the row count. A single 4 MB frame (MAX_DIRECT_FRAME_BYTES)
  // holds ~10,500 rows, and the verification loop below is synchronous - ed25519
  // verify is pure JS with no yield - so one frame froze the tab for ~19s, and
  // repeated frames froze it for good. Every sender emits at most BATCH_SIZE
  // (_pushMissingTo), so 4x that is generous for anything honest.
  if (messages.length > BATCH_SIZE * 4) return null;
  // DM conversations: only the counterparty - or another of OUR OWN paired
  // devices (same DID, which the counterparty-derived code can never match) -
  // may relay this history. The room code is derived from the two DIDs, so
  // it is checkable against the AUTHENTICATED sender.
  //
  // The unsigned exemption used to be a single flag for the WHOLE batch: once
  // the pusher was recognised as the counterparty, every row in the batch was
  // accepted without a signature, whatever senderId it named. So your DM
  // partner could push unsigned rows attributed to YOU - fabricated words in
  // your own name, in your own copy of the conversation, and (via the
  // watermark writes below) claiming lamport space you would then never be
  // offered again. The exemption is now per row and bound to an identity:
  //   null  - no unsigned row is acceptable
  //   "*"   - our own paired device, mirroring both halves of a conversation
  //           it legitimately holds in full
  //   <did> - the counterparty, for THEIR OWN messages only
  // Anything claiming to be from someone else must be signed and verify.
  //
  // Known cost: restoring your OWN sent DMs from the counterparty's mirror no
  // longer works, because those rows exist only unsigned on their device. A
  // reinstall recovers your half from your other paired device (still "*") or
  // from messages sent after signing; the counterparty's half is unaffected.
  let unsignedFrom: string | null = null;
  if (roomCode.startsWith("dm-")) {
    if (!fromPeerId) return null;
    const fromDid = dmPeerDid(fromPeerId);
    const isOwnDevice = !!fromDid && fromDid === identityStore.did;
    if (isOwnDevice) {
      unsignedFrom = "*";
    } else {
      const expected = await dmConversationCodeAsync(fromPeerId).catch(
        () => null
      );
      guard();
      if (expected !== roomCode) return null;
      // expected === roomCode already proves fromDid resolved; be explicit.
      unsignedFrom = fromDid;
    }
    // History sync must not deliver what a soft block refused live: a
    // conversation joined again on unblock pulled in every DM they wrote
    // while blocked. By each row's author as well as the pusher: our own
    // other device, which keeps no block list, mirrors their rows too.
    messages = messages.filter(
      (w) =>
        !dmRefusedAt(w.senderId, w.timestamp) &&
        (isOwnDevice || !dmRefusedAt(fromDid, w.timestamp))
    );
    if (!messages.length) return null;
  }
  const allowUnsignedFor = (m: WireChatMessage) =>
    allowsUnsignedDmHistory(m, unsignedFrom, live);
  // Past the membership checks, so a frame we would refuse whole draws
  // nothing; before verification, because the pill is about the push being
  // in flight, and a frame this size takes real time to verify.
  if (!live && progress && fromPeerId) {
    noteSyncBatch(
      roomCode,
      fromPeerId,
      progress.batchIndex,
      progress.totalBatches,
      messages.length
    );
  }
  // Rows we already hold are settled BEFORE anything is verified. A verify
  // is a synchronous pure-JS ed25519 check on the main thread, and a resync
  // hands us the same backlog once per connected member - so verifying first
  // and deduplicating after paid for every copy of every row: seconds of
  // back-to-back long tasks on a phone coming back to a busy room. A held row
  // needs no verdict, because it is never stored or shown again (below).
  // Clear fields only: nothing is decrypted for this.
  const known = await messageClearFieldsByIds(messages.map((w) => w.id));
  guard();
  // messageClearFieldsByIds returns blinded roomCode and senderId, so we need
  // to blind the wire values before comparing.
  const blindedRoomCode = known.size ? await blindValue(roomCode) : "";
  guard();
  const blindedSenderIds = new Map<string, Promise<string>>();
  for (const w of messages) {
    if (!known.has(w.id) || typeof w.senderId !== "string") continue;
    if (!blindedSenderIds.has(w.senderId)) {
      blindedSenderIds.set(w.senderId, blindValue(w.senderId));
    }
  }
  const resolved = new Map<string, string>();
  for (const [did, promise] of blindedSenderIds) {
    resolved.set(did, await promise);
    guard();
  }
  // bulkPutMessages puts BY id, so an incoming row whose id we already hold
  // REPLACES that row rather than adding one. A message id is therefore a
  // capability over an existing message, and ids travel in the clear on the
  // wire, so two things have to be refused:
  //
  //  - a different ROOM: the row we hold would be moved into the sender's
  //    room, destroying it where it belongs. A valid signature does not
  //    prevent this for sigV2, whose canonical binds no room.
  //  - a different SENDER: any room member could take the id off one of your
  //    messages, sign a row of their own under it (their own DID, so the
  //    signature verifies honestly) and overwrite yours on every peer that
  //    accepts the batch. Not impersonation - destruction.
  //
  // Beyond that: an id we ALREADY hold is never overwritten, even when the
  // room and sender match. The v3 canonical covers the id, sender, lamport,
  // content, reaction, replyTo.id, type and room - but NOT the timestamp,
  // NOT the sender name, NOT a reply snapshot's text and NOT a file's
  // dimensions. So a room member could take a row it holds (yours included),
  // rewrite those, re-push it under the ORIGINAL signature, and have
  // bulkPutMessages replace your copy on every peer that accepted the batch,
  // altering reported dates and attribution. Signed content cannot
  // legitimately change, so the row we hold is authoritative and re-delivery
  // is a no-op - which is also why it needs no verdict.
  const held: WireChatMessage[] = [];
  const hijacks: WireChatMessage[] = [];
  const fresh: WireChatMessage[] = [];
  for (const w of messages) {
    const row = known.get(w.id);
    if (!row) fresh.push(w);
    else if (row.roomCode === blindedRoomCode && row.senderId === resolved.get(w.senderId)) held.push(w);
    else hijacks.push(w);
  }
  if (hijacks.length) {
    console.warn(
      `[sync] refused ${hijacks.length} message(s) reusing the id of one we already hold`
    );
    rec(
      ev("app.sync.drop", {
        peer: fromPeerId ?? null,
        room: refs().roomRef(roomCode),
        d: { count: hijacks.length, reason: "id-reuse" },
      })
    );
  }
  // One thing a re-push CAN legitimately add to a row we already hold: the
  // attachment rows, which storage drops when they will not decrypt. The
  // repair reads the descriptor from the HELD row, never from this copy -
  // and only a file has any.
  for (const w of held) {
    if (w.type !== MessageType.File) continue;
    await ensureMessageAttachmentOwnership(w.id, guard);
    guard();
  }
  // What this batch leaves us holding, for the push it belongs to: a row we
  // held already counts as much as one stored now. Its lamport is the one we
  // stored, never this unverified copy's.
  const heldRows: HeldRow[] = held.map((w) => ({
    senderId: w.senderId,
    lamport: known.get(w.id)!.lamport,
  }));
  if (!fresh.length) return { held: heldRows, floors: new Map() };

  const verdicts = await Promise.all(
    fresh.map((m) =>
      _verifyIncoming(m, { room: roomCode, allowUnsigned: allowUnsignedFor(m) })
        // One malformed row is one refused row, not a lost batch.
        .catch((): VerifyVerdict => ({ ok: false, reason: "bad-signature" }))
    )
  );
  const verified = fresh.filter((_, i) => verdicts[i].ok);
  guard();
  if (verified.length < fresh.length) {
    const reasons: Record<string, number> = {};
    for (const v of verdicts) {
      if (!v.ok) reasons[v.reason] = (reasons[v.reason] ?? 0) + 1;
    }
    console.warn(
      `[sync] dropped ${fresh.length - verified.length} message(s) with invalid signatures`,
      reasons
    );
    rec(
      ev("app.sync.drop", {
        peer: fromPeerId ?? null,
        room: refs().roomRef(roomCode),
        d: { count: fresh.length - verified.length, reason: "bad-signature" },
      })
    );
  }
  // Two kinds of rejection. A SIGNED (v2/v3) message that failed verify is
  // suspicious - maybe corruption, maybe a better copy exists - so its
  // lamport is a floor watermarks may not pass (claiming it would mean no
  // peer ever offers it again). But an unsigned row in a signed room, or
  // the retired v1 canonical, is rejected DETERMINISTICALLY, FOREVER: not
  // claiming those made every peer re-advertise the same gap and every
  // pusher re-decrypt and re-send the entire legacy backlog on each repair
  // tick - a permanent sync storm that pinned CPU on both ends (profiled:
  // getMessagesAboveWatermarks + _openAll at 40%+ of an idle tab). There
  // is no repair to protect; claim them.
  //
  // A rejected row's senderId and lamport are BOTH attacker-chosen - the row
  // failed verification, so nothing about it is attested. Writing its lamport
  // straight into the watermark store let any peer name a victim and a huge
  // lamport and have setWatermark (which never regresses) blackhole that
  // sender's real history in this room forever: every future digest we send
  // would claim we already hold it, so nobody would ever offer it again.
  // Hence: reject junk types outright, and cap the PERMANENT claim at the
  // highest lamport we ALREADY hold from that sender in this room, which can
  // hide nothing the protocol did not already treat as held. Capping alone
  // was not enough, though - it skips the peer that needs the claim most.
  // Someone joining a legacy room, or a reinstall pulling pre-signing DM
  // history, holds nothing from that sender, so the cap was zero and the
  // storm came straight back for exactly the common legitimate case. The
  // uncapped remainder is therefore claimed in memory for this session (see
  // _noteRefused), which stops the re-pushes without handing anyone a
  // permanent blackhole.
  const rejectedFloor = new Map<string, number>();
  const permanentMax = new Map<string, number>();
  fresh.forEach((m, i) => {
    if (verdicts[i].ok) return;
    if (typeof m.senderId !== "string" || !m.senderId) return;
    if (!Number.isSafeInteger(m.lamport) || m.lamport < 0) return;
    // v2 joined v1 as a DETERMINISTIC reject at the 2026-08-28 sunset. This
    // classification is what stops the sync storm: a row we will never accept
    // has to be recorded as refused, or every peer holding it re-offers it on
    // every repair tick forever. Leaving v2 in the "signed, might be repaired
    // by a better copy" bucket below would have done exactly that to the
    // whole pre-v3 backlog.
    //
    // A row whose channel tag is malformed, or does not match its signature
    // version, is refused the same way on every retry, so it joins them.
    const verdict = verdicts[i];
    if (!m.sig || !isCurrentSigVersion(m.sigV) || (!verdict.ok && verdict.reason === "channel")) {
      const at = permanentMax.get(m.senderId);
      if (at === undefined || m.lamport > at) {
        permanentMax.set(m.senderId, m.lamport);
      }
      return;
    }
    const at = rejectedFloor.get(m.senderId);
    if (at === undefined || m.lamport < at) {
      rejectedFloor.set(m.senderId, m.lamport);
    }
  });
  for (const [sid, lamport] of permanentMax) {
    // Deterministic rejects (no signature, or a retired sigV) are recorded
    // IN MEMORY only, and _withRefused folds them into the watermarks we
    // advertise. That is the whole anti-storm mechanism: peers stop
    // re-offering rows we will never accept, so the repair tick stops
    // re-decrypting and re-pushing the legacy backlog every 15 seconds.
    //
    // Deliberately NOT persisted. senderId on an unsigned row is just a
    // string the sender chose, so writing it to the watermarks store let a
    // peer name a VICTIM and permanently blackhole that victim's real
    // history - setWatermark never regresses and it survives reloads. The
    // ceiling that was tried instead (claim only up to a lamport we already
    // hold from that sender) needed a full-room scan per batch, and batches
    // arrive concurrently in twenties, so a legacy backfill turned into
    // dozens of simultaneous whole-room reads on the main thread.
    //
    // Being in memory bounds the damage but does not make it small: until
    // REFUSED_TTL_MS expires the claim, a forged one is a history blackhole
    // for the sender it names, chosen by the attacker - not "one re-offer".
    // What keeps that tolerable is that it needs the room code (the
    // membership secret) or a DM relationship, it never propagates to another
    // peer's store, it cannot touch live messages, and it expires.
    //
    // Never past a signed-but-unverifiable row from the same sender: that one
    // may still be repaired by a better copy.
    // Never about ourselves. Our own rows come back UNSIGNED from a DM
    // counterparty (the DM envelope carries no signature and the receiver
    // rebuilds the row by hand), so they land in this bucket naming OUR did -
    // and the claim then suppresses our own half of the conversation in every
    // digest we send, including to our own paired devices. That is exactly the
    // reinstall/second-device recovery this code promises, silently broken.
    if (sid === identityStore.did) continue;
    const floor = rejectedFloor.get(sid);
    if (floor === undefined || lamport < floor) {
      _noteRefused(roomCode, sid, lamport);
    }
  }
  if (!verified.length) return { held: heldRows, floors: rejectedFloor };
  // Plugin rows get the same caps coming in as going out: a valid signature
  // proves who wrote the row, not that its payload is within the limits every
  // send path enforces (see _parsePluginPayload). Backfill is a persist path
  // too, so an unusable row is dropped here rather than stored and folded.
  const usable: WireChatMessage[] = [];
  for (const w of verified) {
    const isPlugin =
      w.type === MessageType.PluginCard || w.type === MessageType.PluginUpdate;
    const pluginPayload = isPlugin
      ? _parsePluginPayload(w.type, w.content)
      : null;
    // A LIVE batch is the direct copy of a single live send, so it rides the
    // same per-sender caps as the gossip copy (a message counts once, by id)
    // - otherwise wrapping updates or cards in live batches routes straight
    // around them. A repair batch is exempt: a legitimate backfill hands over
    // a room's whole plugin history at once, and dropping rows there would
    // lose history rather than delay it. So a member who marks live rows as
    // repair is not capped here either; what keeps a pile of cards from
    // stalling a room is that its rows are read once, not this cap.
    if (
      live &&
      pluginPayload &&
      ((w.type === MessageType.PluginUpdate &&
        !_checkUpdateFloodCap(roomCode, w.senderId, w.id)) ||
        (w.type === MessageType.PluginCard &&
          !_checkCardFloodCap(roomCode, w.senderId, w.id)))
    ) {
      continue;
    }
    // A call card belongs to a DM and must parse (callCardAllowed): refused
    // for good like a plugin row that fails its caps.
    if ((isPlugin && !pluginPayload) || !callCardAllowed(w, roomCode)) {
      // Refused for good, so record it - otherwise every peer holding it
      // re-offers it on every repair tick forever. Recorded the same way as
      // the other deterministic rejects above: in memory, via _noteRefused,
      // so it costs no write on the sync path and cannot leapfrog a
      // rejectedFloor for the same sender (a signed-but-unverifiable row from
      // them may still be repaired by a better copy).
      if (
        typeof w.senderId === "string" &&
        w.senderId &&
        Number.isSafeInteger(w.lamport) &&
        w.lamport >= 0
      ) {
        const floor = rejectedFloor.get(w.senderId);
        if (floor === undefined || w.lamport < floor) {
          _noteRefused(roomCode, w.senderId, w.lamport);
        }
      }
      continue;
    }
    usable.push(w);
  }
  if (!usable.length) return { held: heldRows, floors: rejectedFloor };

  const fullMessages = usable.map((w) => wireToMessage(w, roomCode));

  // Same rule as the live path: inline bytes never reach storage. Adoption
  // also gives synced file messages their attachment records, which the sync
  // path otherwise never creates.
  for (const m of fullMessages) stripAndAdoptInlineFiles(m);

  // Newness has to be read BEFORE the write below, which would otherwise
  // satisfy the lookup.
  //
  // A live batch checks every message. A repair batch checks only the ones that
  // mention me. "Repair never announces" is the right rule for bulk history --
  // syncing a busy room must not fire a hundred notifications -- but a mention
  // you were away for is the one thing you MUST still be told about, and that
  // is exactly the case that used to be silent. Scoping the check to mentions
  // keeps the round trips proportional to mentions, not to the backfill size:
  // the `&&` short-circuits before `getMessage` for everything else.
  const selfIds = _selfIds();
  const unannounced = await Promise.all(
    fullMessages.map(
      async (m) =>
        // By name only: an old @all is for whoever was there then, and a
        // device joining or catching up would be pinged by every one.
        (live || mentionsMe(m.content ?? "", selfIds, false)) &&
        !transportState.messages.some((x) => x.id === m.id) &&
        !(await getMessage(m.id))
    )
  );

  guard();
  await bulkPutMessages(fullMessages, guard);
  guard();
  // A DM filled from history is listed now, not on the next live message:
  // that message then arrives already held and refreshes nothing, so a
  // conversation synced in first stayed missing from the list. Only one the
  // list lacks - re-reading it for every batch of a listed one is the cost
  // dm-list-mailbox.test.ts keeps out - and only once it has a record: one
  // joined without being stored (an introduction's) has nothing to list.
  if (roomCode.startsWith("dm-") && !roomsStore.dmRooms.some((r) => r.roomCode === roomCode)) {
    const stored = await getRoom(roomCode);
    guard();
    if (stored) {
      await refreshDmRooms();
      guard();
    }
  }
  // Every row here verified under sigV3, which binds the room: its author
  // wrote in this room, as of when they wrote it. That is how a member we
  // have never been connected to gets listed, now that rosters from other
  // members are not believed.
  if (_protectedRoster(roomCode)) {
    const authors = new Map<string, number>();
    for (const m of fullMessages) {
      if (m.senderId === identityStore.did) continue;
      if (!Number.isFinite(m.timestamp)) continue;
      authors.set(m.senderId, Math.max(authors.get(m.senderId) ?? 0, m.timestamp));
    }
    _noteAttestedMembers(roomCode, authors);
  }
  for (const message of fullMessages) {
    await ensureMessageAttachmentOwnership(message.id, guard);
    guard();
  }

  // Backfilled plugin updates cannot be folded onto a cached state (the fold
  // order is global, they may sort BEFORE updates already applied) - evict
  // the affected cards so the next render rebuilds from storage.
  {
    const touched = new Set<string>();
    for (const m of fullMessages) {
      if (m.type !== MessageType.PluginUpdate) continue;
      try {
        const cardId = (JSON.parse(m.content) as { cardId?: string }).cardId;
        if (cardId) touched.add(cardId);
      } catch {
        // Malformed content was already survived by validation elsewhere.
      }
    }
    if (touched.size > 0) {
      // cardStates is keyed by cardId alone and holds cards from every room at
      // once (that is why CardStateEntry carries roomCode, and why foldUpdate
      // checks it). Evicting on a cardId parsed out of a peer's payload was a
      // cross-room primitive: any room member could name a card living in a
      // room they are not in and drop its cached state - repeatedly, forcing a
      // full rebuild from storage of a pinned widget or call tile elsewhere.
      // Only an entry built FOR this room may be evicted; where there is no
      // such entry the delete was a no-op anyway.
      for (const cardId of touched) {
        if (cardStates.get(cardId)?.roomCode === roomCode) {
          evictCardState(cardId);
        }
      }
      touchCardStates();
    }
  }

  for (const m of fullMessages) {
    // Observe only this conversation's counter.
    lamportReceive(m.roomCode, m.lamport);
    heldRows.push({ senderId: m.senderId, lamport: m.lamport });
    // A push's rows claim through sync-inbound.ts, which knows whether
    // anything below them is still missing.
    if (!claimRows) continue;
    // A watermark of NaN (or a lamport that arrived as a string) sticks:
    // setWatermark advances on `existing.maxLamport < maxLamport`, and every
    // comparison against NaN is false, so the row can never move again and
    // that sender's history in that room stops being requested for good.
    if (!Number.isSafeInteger(m.lamport) || m.lamport < 0) continue;
    const floor = rejectedFloor.get(m.senderId);
    if (floor === undefined || m.lamport < floor) {
      await setWatermark(m.roomCode, m.senderId, m.lamport, guard);
      guard();
    }
  }
  const outcome: BatchOutcome = { held: heldRows, floors: rejectedFloor };

  // Only rows stored just now: a recount of the whole unread backlog per
  // batch made catching up on a neglected room quadratic.
  noteUnreadArrivals(roomCode, fullMessages);
  for (const m of fullMessages) noteRoomActivity(m.roomCode, m.timestamp);

  // No `live` gate here: `unannounced` already encodes the policy, and it is
  // false for every non-mention in a repair batch.
  fullMessages.forEach((m, i) => {
    if (unannounced[i]) _announceMessage(m, { live, viaMailbox });
  });

  // Storage got everything; the view only takes messages for the room that is
  // actually open (the user may have switched while the batch was in flight).
  // A live batch - one send's direct copy - takes them now. Repair rows wait
  // in the sync view buffer and land in ONE flush per burst: taking every
  // frame as it arrived replaced the array, re-ran the derived chain and
  // autoscrolled tens of times a second while a backlog poured in, which is
  // the flicker that survived keeping row identity across re-reads.
  if (transportState.roomCode !== roomCode) return outcome;
  if (live) {
    await _mergeSyncedIntoView(roomCode, fullMessages);
    return outcome;
  }
  _syncView.add(roomCode, fullMessages);
  return outcome;
}

const _syncView = createSyncViewBuffer((roomCode, rows) =>
  _mergeSyncedIntoView(roomCode, rows).catch(() => {})
);

/**
 * Put synced rows on screen - the ones that belong there.
 *
 * Rows at or above the loaded window's floor are simply appended: they are
 * newer than something already showing, so leaving them out would open a
 * gap the load-older cursor (which walks DOWN from messages[0]) could never
 * reach. Anything below the floor is backfill - history that arrived late
 * and belongs BEFORE what is on screen. Splicing it in would make it
 * messages[0] and break that cursor, but dropping it (what used to happen)
 * left it stored and invisible until a reload: the "history does not sync
 * until I ctrl+shift+R" report. So the newest page is re-read instead, and
 * whatever the page does not cover stays in storage behind "load older".
 *
 * An empty view is the same case with no floor: a joiner takes the newest
 * page and pages back for the rest, rather than watching the whole backlog
 * stack up on screen (the pusher sends newest first for exactly this).
 */
async function _mergeSyncedIntoView(
  roomCode: string,
  rows: Message[]
): Promise<void> {
  if (transportState.roomCode !== roomCode) return;
  // The page on screen is one channel's: rows of the room's other channels
  // are stored, counted and announced, and wait there until it is opened.
  const channel = _viewChannel(roomCode);
  _noteOpeningRows(roomCode, rows);
  if (channel !== undefined) rows = rows.filter((m) => messageChannel(m) === channel);
  const onScreen = transportState.messages;
  const windowFloor = onScreen[0];
  const existingIds = new Set(onScreen.map((m) => m.id));
  const fresh = rows.filter((m) => !existingIds.has(m.id));
  if (!fresh.length) return;
  const above = windowFloor
    ? fresh.filter((m) => MSG_ORDER(m, windowFloor) >= 0)
    : [];
  if (windowFloor && above.length === fresh.length) {
    transportState.messages = [...onScreen, ...fresh].sort(MSG_ORDER);
    return;
  }

  const page = { capped: false };
  const newest = await getMessages(roomCode, undefined, page, channel);
  if (transportState.roomCode !== roomCode || _viewChannel(roomCode) !== channel) return;
  // Identity-preserving: a row already on screen keeps its OBJECT, not
  // just its key. A re-read that built brand-new objects for every id made
  // every mounted row see all its props change and re-render. Message rows
  // are immutable once stored (re-delivery writes an identical row), so
  // reuse by id is safe. Read again after the await: a live append may
  // have landed meanwhile.
  const held = new Map(transportState.messages.map((m) => [m.id, m]));
  const merged = newest.map((m) => held.get(m.id) ?? m);
  const seen = new Set(newest.map((m) => m.id));
  // Keep anything already on screen that the newest page does not cover
  // (the user may have paged back), so a refill never loses scrollback -
  // and every fresh row above the old floor, so the view stays gap-free
  // from its floor up even when the burst outran a page.
  const kept = transportState.messages.filter(
    (m) => m.roomCode === roomCode && !seen.has(m.id)
  );
  const extra = above.filter((m) => !seen.has(m.id) && !held.has(m.id));
  transportState.messages = [...kept, ...merged, ...extra].sort(MSG_ORDER);
  // A full page below the view is more to page back to. Only ever raised
  // here: the first read's answer stands otherwise, and a room cannot shrink.
  if (page.capped) transportState.historyCapped = true;
}

function _handleSyncComplete(peerId: string, roomCode?: string): void {
  // The room the batch was for, not whatever is on screen. Re-sorting another
  // room's list is pointless, and fanning out a digest for the open room meant
  // a background room that had just synced never told anybody else about it -
  // it healed only via the slow one-room-per-tick rotation.
  const room = roomCode ?? transportState.roomCode;
  // Behind the push's own batches, which are still handled one at a time:
  // only once every one of them is stored may the push claim its rows, and
  // only then is it really done for the view, the pill and the room.
  const done = room ? _inboundPushes.complete(peerId, room) : Promise.resolve();
  void done.then(() => _settleSyncComplete(peerId, room)).catch(() => {});
}

function _settleSyncComplete(peerId: string, room: string | null): void {
  if (room) {
    // Whatever this push parked for the view goes on screen now. The pill
    // comes down with it, not before: an empty room said "No messages yet"
    // in the moment between the two.
    void _syncView.settle(room).then(() => noteSyncComplete(room, peerId));
  }
  if (room?.startsWith("dm-")) {
    // The DM list rebuilds on DM events, and a history repair's batches are
    // none: its preview and unread count stayed stale until the next DM.
    // Once per push, and only a conversation a row was stored into is read
    // again (dm-inbox-reads.ts).
    transportState.dmVersion += 1;
  }
  if (room && transportState.roomCode === room) {
    // Only when actually out of order: the unconditional sort replaced the
    // array identity on EVERY inbound SyncComplete, re-running the view's
    // derived chain and its autoscroll for nothing.
    const msgs = transportState.messages;
    let sorted = true;
    for (let i = 1; i < msgs.length; i++) {
      if (MSG_ORDER(msgs[i - 1], msgs[i]) > 0) {
        sorted = false;
        break;
      }
    }
    if (!sorted) transportState.messages = [...msgs].sort(MSG_ORDER);
  }
  // Same rule as the repair tick: only members of THAT room may be told it
  // exists. Gossiping a completed sync to every peer leaked the room code to
  // everyone we happened to be connected to.
  // Throttled per room: this fan-out fires on EVERY inbound SyncComplete,
  // including a bare gratuitous one, and each costs one digest per room
  // member - a one-frame-in, N-frames-out amplifier without the window.
  if (!allowSyncReaction(`fanout|${room ?? "*"}`)) return;
  const gossipTo = room
    ? _transport.peersInRoom(room)
    : _transport.peers();
  for (const pid of gossipTo) {
    if (pid === peerId) continue;
    if (room) _sendDigestForRoom(pid, room).catch(() => {});
    else _sendDigest(pid).catch(() => {});
  }
}

// ── Message handlers ──────────────────────────────────────────────────────────

// The strip-and-cap rule for a wire display name now lives in wire-name.ts:
// every incoming chat row needs exactly the same treatment (wireToMessage),
// and that path must not import this module - it boots libp2p on import.

/**
 * A peer's profile for one protected room (room-profile.ts). Kept only when
 * it came over that room's own verified channel from a verified member, and
 * put through the same checks as any stored profile.
 */
async function _handleScopedProfile(
  peerId: string,
  did: string,
  msg: WireProfile,
  room: string | null
): Promise<void> {
  if (!room?.startsWith("rd2_") || !_transport.rooms().includes(room) ||
      !_transport.isRoomPeer(room, peerId)) return;
  if (did === (identityStore.did ?? "")) return;
  const joinedRoom = await getRoom(room);
  if (joinedRoom?.type !== "text") return;
  _noteAttestedMembers(room, new Map([[did, Date.now()]]));
  if (msg.roomInherit === true) {
    // They show their main profile here now: forget the room copy.
    await deletePeerRoomProfile(room, did).catch(() => {});
    if (transportState.peerRoomProfiles.get(room)?.has(did)) {
      const scoped = new Map(transportState.peerRoomProfiles);
      const peers = new Map(scoped.get(room));
      peers.delete(did);
      scoped.set(room, peers);
      transportState.peerRoomProfiles = scoped;
    }
    return;
  }
  const peerProfile = sanitizePeerProfile({
    did, isMe: false, nickname: msg.name, pfpURL: msg.avatarUrl ?? undefined,
    color: msg.color ?? undefined, updatedAt: Date.now(),
    bannerURL: msg.bannerUrl ?? undefined, gradient2: msg.gradient2 ?? undefined,
    gradient3: msg.gradient3 ?? undefined, tagText: msg.tagText ?? undefined,
    tagTextColor: msg.tagTextColor ?? undefined, tagChipColor: msg.tagChipColor ?? undefined,
    bio: msg.bio ?? undefined, nameEffect: msg.nameEffect ?? undefined,
    nameShimmer: msg.nameShimmer ?? undefined, nameGlow: msg.nameGlow ?? undefined,
  } as PeerProfile);
  try {
    await putPeerRoomProfile(room, joinedRoom.createdAt, peerProfile);
  } catch {
    return;
  }
  const currentRoom = await getRoom(room);
  if (currentRoom?.type !== "text" || currentRoom.createdAt !== joinedRoom.createdAt ||
      !_transport.rooms().includes(room) || !_transport.isRoomPeer(room, peerId)) return;
  // A frame that repeats what is known replaces no map, as in _handleProfile
  // (peer-maps.ts): the room's names and avatars on screen all read this one.
  const known = transportState.peerRoomProfiles.get(room)?.get(did);
  if (known && sameProfile(known, peerProfile)) return;
  const scoped = new Map(transportState.peerRoomProfiles);
  const peers = new Map(scoped.get(room));
  peers.set(did, peerProfile);
  scoped.set(room, peers);
  transportState.peerRoomProfiles = scoped;
}

async function _handleProfile(
  peerId: string,
  msg: WireProfile,
  /** The verified channel it came over; null for a direct frame. */
  channelRoom: string | null
): Promise<void> {
  // Bind the DID to the peerId only on a signature over THIS connection's
  // peerId. The `did` field on its own is spoofable, and any peer could
  // otherwise claim someone else's identity and hijack their DM conversation
  // or poison their cached profile.
  _stats.profilesIn++;
  const claimed = msg.did;
  const proven =
    claimed &&
    msg.peerId === peerId &&
    msg.bindingSig &&
    (await verifyPeerBinding(claimed, peerId, msg.bindingSig));
  if (!proven) {
    _stats.profilesRejected++;
    rec(ev("app.profile.reject", { peer: peerId, d: { reason: "binding" } }));
    return;
  }
  const did = claimed as string;
  rec(ev("app.profile.in", { peer: peerId }));
  // A proven peerId->DID binding is the only thing allowed to group two
  // peerIds under one identity ordinal - see the recorder's own warning.
  noteIdentity(peerId, did);
  const isNewMapping = _peerIdToDid.get(peerId) !== did;
  _setPeerDid(peerId, did);
  _reconcileRoomUserBinding(peerId, did);

  // Queued DMs are keyed by DID, and the "connect" event fires before we
  // know the peer's DID - so the real flush happens here, once the profile
  // (and with it the DID) has arrived.
  if (isNewMapping) {
    flushQueuedDmForPeer(peerId).catch(() => {});
    _replayPendingDm(peerId, did);
  }

  // A room-scoped frame travels on its own room's stream and can land before
  // the main one, so it gets the binding bookkeeping above - and nothing
  // else: no reply, no sync, no post-quantum key, no main-profile state.
  if (msg.roomScoped === true) {
    await _handleScopedProfile(peerId, did, msg, channelRoom);
    return;
  }
  const newRoomProfileSupport = msg.roomProfilesSupported === true && !_roomProfilePeers.has(peerId);
  if (newRoomProfileSupport) _roomProfilePeers.add(peerId);

  // Answer with everything about our current state, on EVERY profile we did
  // not ourselves provoke - not only when the mapping is new.
  //
  // Device keys are stable, so a peer that reloads comes back with the same
  // peerId and the mapping looks unchanged to us. Keying the reply on novelty
  // meant the reloaded side never heard back: connected, but with no idea who
  // anyone is, no names, no presence and no history.
  if (!msg.reply) {
    _sendProfile(peerId, true);
    _sendCallFramesTo(peerId);
  } else if (newRoomProfileSupport) {
    // The initial main frame was already sent before capability was known.
    _sendProfile(peerId, true);
  }
  // Reconcile history with them either way; debounced, so a burst is one.
  _syncPeer(peerId);

  // Their profile is kept - in memory and in storage - only when we share
  // something with them: it came over a verified room or DM channel, or they
  // are verified in one of ours right now. A direct frame passes the scope
  // check, and any peer that can dial us could otherwise have us store a
  // profile (up to ~1.4 MB of avatar and banner) per identity it mints. The
  // same rule decides where OUR profile goes (profileDeliveryRoom), so every
  // peer that sends us theirs legitimately does it over a shared channel.
  // A legacy-only session (no protected rooms at all) has no such channel.
  if (
    channelRoom === null &&
    profileDeliveryRoom(_transport.rooms(), peerId, (r) => _transport.peersInRoom(r)) === null
  ) {
    rec(ev("app.profile.reject", { peer: peerId, d: { reason: "scope" } }));
    return;
  }
  // The frame that proved the binding came over this room's channel, so this
  // is the first moment the room can vouch for them by DID.
  if (channelRoom && _protectedRoster(channelRoom)) {
    _noteAttestedMembers(channelRoom, new Map([[did, Date.now()]]));
  }

  const avatarUrl = normalizeAvatarUrl(msg.avatarUrl);
  // `color` absent = older build, which has no such field - keep any cached
  // color. Explicit null (or junk that fails sanitizing) = "no color".
  const hasColorField = msg.color !== undefined;
  const color = hasColorField ? normalizeNicknameColor(msg.color) : undefined;
  const name = normalizeWireName(msg.name);

  // A frame that repeats what is known replaces none of these maps: every
  // peer sends one on each connect and room switch, and each new map re-ran
  // every name, avatar and tag on screen (see peer-maps.ts).
  transportState.peerNames = withEntry(transportState.peerNames, did, name);
  transportState.peerAvatars = withEntry(transportState.peerAvatars, did, avatarUrl || undefined);

  if (hasColorField) {
    transportState.peerColors = withEntry(transportState.peerColors, did, color || undefined);
  }

  // Their post-quantum key, verified against the DID just proved, and the
  // DM upgrade it makes possible (dm-pq-hooks.ts).
  const pqKey = acceptProfilePqKey(
    { remember: rememberPeerPqKey, offerUpgrade: offerDmUpgrade },
    peerId,
    did,
    identityStore.did ?? "",
    msg.pq
  );

  // Absent = on: the default, and what a build predating the field sends.
  const inboxOff = msg.inboxOff === true;
  _inboxHeardLive.add(did);
  if (transportState.peerInboxOff.has(did) !== inboxOff) {
    const next = new Set(transportState.peerInboxOff);
    if (inboxOff) next.add(did);
    else next.delete(did);
    transportState.peerInboxOff = next;
  }

  // Validate and store profile metadata
  const validated = validateProfileMeta({
    bannerUrl: msg.bannerUrl,
    gradient2: msg.gradient2 ?? undefined,
    gradient3: msg.gradient3 ?? undefined,
    tagText: msg.tagText,
    tagTextColor: msg.tagTextColor,
    tagChipColor: msg.tagChipColor,
    bio: msg.bio,
    nameEffect: msg.nameEffect,
    nameShimmer: msg.nameShimmer,
    nameGlow: msg.nameGlow,
  });

  transportState.peerProfileMeta = withEntry(
    transportState.peerProfileMeta,
    did,
    Object.keys(validated).length > 0 ? validated : undefined,
    sameFields
  );

  // NEVER write over our own row. Profiles are keyed by did and getOwnProfile
  // finds the one flagged isMe, so a peer profile stored under our own did
  // replaces it with isMe:false and their name and avatar - and our identity
  // silently disappears on the next reload.
  //
  // The peer that legitimately carries our did is our OWN other device: the
  // restore key gives it the same identity, its device key gives it a
  // different peerId, and it can sign a perfectly valid binding for it. So
  // this is not an attack to be rejected, it is a normal thing to ignore.
  if (did === (identityStore.did ?? "")) return;

  getPeerProfile(did)
    .then((existing) =>
      putPeerProfile({
        did,
        isMe: false,
        nickname: name,
        pfpURL: avatarUrl,
        updatedAt: Date.now(),
        color: hasColorField ? (color ?? undefined) : existing?.color,
        bannerURL: validated.bannerUrl,
        gradient2: validated.gradient2,
        gradient3: validated.gradient3,
        tagText: validated.tagText,
        tagTextColor: validated.tagTextColor,
        tagChipColor: validated.tagChipColor,
        bio: validated.bio,
        nameEffect: validated.nameEffect,
        nameShimmer: validated.nameShimmer,
        nameGlow: validated.nameGlow,
        ...(inboxOff ? { inboxOff: true } : {}),
        ...(existing?.pfpData ? { pfpData: existing.pfpData } : {}),
        ...(pqKey ?? existing?.pqKey ? { pqKey: pqKey ?? existing?.pqKey } : {}),
      }).catch(() => {})
    )
    .catch(() => {});
}

/** Chime when somebody else joins or leaves the call we are sitting in. */
function _peerCallSound(before: CallTag | null, after: CallTag | null): void {
  const chime = peerCallChime({
    imInCall: transportState.inCall,
    myCall: myCall(),
    before,
    after,
  });
  if (chime === "join") playPeerJoinSound();
  else if (chime === "leave") playPeerLeaveSound();
}

/** Drop one share from what we are watching, if it is there. */
export function _forgetWatched(peerId: string): void {
  if (!transportState.watchingTransmissions.has(peerId)) return;
  const next = new Map(transportState.watchingTransmissions);
  next.delete(peerId);
  transportState.watchingTransmissions = next;
}

/** A viewer's announcement replaces everything it said it watched before. */
export function _handleWatchPresence(
  viewerPeerId: string,
  watching: readonly string[]
): void {
  const next = new Map<string, Set<string>>();
  for (const [sharer, viewers] of transportState.transmissionViewers) {
    const copy = new Set(viewers);
    copy.delete(viewerPeerId);
    if (copy.size > 0) next.set(sharer, copy);
  }
  // REMOVING always runs - the disconnect handler clears a departing peer
  // through here. ADDING does not: this frame was applied for any peer that
  // could reach us, naming any string as the peer being watched, so a
  // stranger could plant themselves in someone's viewer chip and grow this
  // map with junk keys. A viewer has to be somebody call presence already
  // places in a room the relay agrees they are in, and the value it names
  // has to look like a peerId rather than arbitrary text.
  //
  // And that room has to be OUR call's, with every share named in that same
  // call: any vouched room was enough, and a DM is one - so a DM's peer, a
  // stranger's request included, could list itself watching a share in a
  // private room's call it had no part in.
  //
  // Our call is a room AND a voice channel: somebody in another channel of
  // the same room watches nothing of ours, since each channel's shares live
  // in that channel's own SFU room.
  const theirCall = _callOf(viewerPeerId);
  const admitted =
    !!theirCall &&
    sameCall(theirCall, myCall()) &&
    _transport.isRoomPeer(theirCall.roomCode, viewerPeerId);
  if (admitted) {
    const self = _transport.selfId();
    for (const sharer of watching) {
      if (!looksLikePeerId(sharer)) continue;
      if (sharer !== self && !sameCall(_callOf(sharer), theirCall)) continue;
      const set = new Set(next.get(sharer) ?? []);
      set.add(viewerPeerId);
      next.set(sharer, set);
    }
  }
  transportState.transmissionViewers = next;
}

/** Take a peer off every share's audience, if it is on one. */
function _dropViewer(peerId: string): void {
  for (const viewers of transportState.transmissionViewers.values()) {
    if (viewers.has(peerId)) {
      _handleWatchPresence(peerId, []);
      return;
    }
  }
}

/**
 * When a call-roster entry was last confirmed alive: presence or call-state
 * heard, or the peer's voice link actually up. Entries older than the TTL
 * are ghosts (wedged app, backgrounded PWA whose leave never arrived) and
 * get swept by the repair tick.
 */
const _callPeerSeen = new Map<string, number>();
const CALL_PRESENCE_TTL_MS = 60_000;
/**
 * What each roster peer last announced about its encrypted media, entry for
 * entry beside callPeerRooms (null: nothing). Kept for peers in other calls
 * too, so joining theirs can key their streams at once rather than wait out
 * a heartbeat. _syncVoiceRoster hands our call's share to _mediaE2ee.
 */
const _callPeerMedia = new Map<string, WireMediaPresence | null>();

/**
 * A peer's call presence, as callFromPresence read it off the wire: the call
 * (room and voice channel) it says it is in, or null for none.
 */
function _handleCallPresence(
  peerId: string,
  call: CallTag | null,
  media: WireMediaPresence | null = null
): void {
  const next = new Set(transportState.callPeerIds);
  const roomNext = new Map(transportState.callPeerRooms);
  const channelNext = new Map(transportState.callPeerVoiceChannels);
  const before = _callOf(peerId);
  const wasInMyCall = isInMyCall(peerId);

  if (
    call &&
    _transport.rooms().includes(call.roomCode) &&
    // ...and the SENDER has to be in that room too. Only OUR membership was
    // ever checked, so any peer that could reach us could claim to be in a
    // call in a room they are not in, land in callPeerRooms, and be handed
    // straight to _voice.setCallPeers - whose whole admission rule is that
    // roster. That is an outsider's offer accepted and our microphone
    // attached to it. Relay-attested membership, deliberately NOT
    // intersected with the connection list: a presence frame legitimately
    // reaches us through the gossip mesh from a member we have not dialled,
    // which is exactly the case the dialNow below exists for.
    //
    // The voice channel needs no check of its own beyond being well formed
    // (callFromPresence): a member may join any channel of its room, so
    // naming one is no claim we could verify further. What keeps a channel
    // from reaching our microphone is that _syncVoiceRoster admits only the
    // channel WE joined, and nothing on the wire can change which that is.
    _transport.isRoomPeer(call.roomCode, peerId)
  ) {
    // Membership-gated like the handlers above: "in a call" for a room we
    // never joined is unverifiable noise - at best meaningless, at worst a
    // fake ring sound from any connected peer.
    //
    // Moved to another call - another room's, or another voice channel of
    // this one: they left the one they were in, for everything that was
    // theirs in it. Shares and what they watched live in a channel's own SFU
    // room, and a voice tile belongs to the call it was in.
    if (before && !sameCall(before, call)) _leftCallCleanup(peerId);
    next.add(peerId);
    roomNext.set(peerId, call.roomCode);
    channelNext.set(peerId, call.voiceChannel);
    // Admitted on the same rule as the call itself, and nowhere else.
    _callPeerMedia.set(peerId, media);
    _callPeerSeen.set(peerId, Date.now());
    _peerCallSound(before, call);
  } else {
    _callPeerSeen.delete(peerId);
    _callPeerMedia.delete(peerId);
    next.delete(peerId);
    roomNext.delete(peerId);
    channelNext.delete(peerId);
    _peerCallSound(before, null);

    _leftCallCleanup(peerId);

    const callStateNext = new Map(transportState.callPeerStates);
    callStateNext.delete(peerId);
    transportState.callPeerStates = callStateNext;
  }

  transportState.callPeerIds = next;
  transportState.callPeerRooms = roomNext;
  transportState.callPeerVoiceChannels = channelNext;
  // Somebody in OUR call that we have no peer connection to is the one case
  // worth jumping the dial backoff for: no connection means no voice link, and
  // the presence frame we just handled may have come the long way round via
  // gossipsub rather than from them directly.
  if (
    call &&
    transportState.inCall &&
    sameCall(call, myCall()) &&
    !_transport.peers().includes(peerId)
  ) {
    _transport.dialNow(peerId);
  }
  _syncVoiceRoster();
  // Back in our call: _leftCallCleanup dropped their camera and share here,
  // while the SFU session, which has its own connection, may hold them still.
  if (!wasInMyCall && transportState.inCall && isInMyCall(peerId)) _video.reofferPeer(peerId);
}

/**
 * What a peer leaves behind when it leaves a call: its tile, its share on
 * offer, the share of theirs we watched, its place in a share's audience.
 * Its mute/deafen badge is not here: that follows the person, not the call,
 * and goes only when they are in no call at all.
 */
function _leftCallCleanup(peerId: string): void {
  if (transportState.participants.has(peerId)) {
    const parts = new Map(transportState.participants);
    parts.delete(peerId);
    transportState.participants = parts;
  }

  if (transportState.pendingTransmissions.has(peerId)) {
    const txNext = new Map(transportState.pendingTransmissions);
    txNext.delete(peerId);
    transportState.pendingTransmissions = txNext;
  }

  _forgetWatched(peerId);
  // Out of the call is out of its audience: the entry used to outlive the
  // presence that admitted it, until a disconnect or their next frame.
  _dropViewer(peerId);
}

/**
 * Tell the voice layer who it should have a link with: everyone whose call
 * presence puts them in OUR call - our room and our voice channel. The voice
 * layer cannot work this out itself - it only sees libp2p connections, which
 * say nothing about who is in a call - and without it, a link was only ever
 * created on a connect event, so joining a call over an already-open
 * connection silently got no audio.
 *
 * This roster is the voice layer's whole admission rule: an offer from
 * anybody outside it is never answered, so a member sitting in another
 * channel of the same room never gets a link, and never our microphone.
 */
export function _syncVoiceRoster(): void {
  const call = myCall();
  if (!transportState.inCall || !call) {
    _voice.setCallPeers([]);
    _mediaE2ee.updatePeers(new Map());
    return;
  }
  const peers = peersInCall(transportState.callPeerRooms, transportState.callPeerVoiceChannels, call);
  _voice.setCallPeers(peers);
  // Same roster for the media keys: a peer's streams are keyed while it is
  // in our call, and its keys go when it leaves it.
  _mediaE2ee.updatePeers(new Map(peers.map((pid) => [pid, _callPeerMedia.get(pid) ?? null])));
  // Same roster, same moment: the SFU's producer announcements are gated on
  // it too, and presence routinely lands after the announcement it admits.
  _video.retryDeferredProducers();
}

/**
 * Someone started or stopped typing. Only over a room's or a DM's channel:
 * that is what says who sent it and where, since the frame carries neither.
 * Rooms never forward a frame, so the channel peer IS the typer. Our own
 * other devices are not "someone".
 */
function _handleTyping(
  peerId: string,
  msg: WireTyping,
  room: string | null,
  guard: () => void
): void {
  if (!room || !_transport.isSecureRoom(room) || typeof msg.typing !== "boolean") return;
  const did = _peerIdToDid.get(peerId);
  if (!did || did === identityStore.did) return;
  if (!room.startsWith("dm-")) {
    // Per channel: dots in one channel are not shown in another.
    const channel = typingFrameChannel(msg.channel, isChannelId);
    if (channel === null) return;
    // Only a channel the room's list holds. Each channel is a typer list of
    // its own, capped per list, so any id a member cared to name would be
    // one more list - and nothing could show the dots of one not listed.
    if (channel && !roomChannel(room, channel)) return;
    noteTyping(typingKey(room, channel), did, msg.typing);
    return;
  }
  // Same binding a DM message gets: the conversation must be the one
  // between us and this sender, not merely one they hold a channel for.
  if (!_transport.isRoomPeer(room, peerId)) return;
  void dmConversationCodeAsync(did)
    .then((expected) => {
      guard();
      if (expected === room) noteTyping(room, did, msg.typing);
    })
    .catch(() => {});
}

function _handleCallState(peerId: string, msg: WireCallState): void {
  // Same membership rule as _handleCallPresence, which is what fills
  // callPeerRooms in the first place: a mute/deafen badge belongs to somebody
  // already known to be in a call in a room the relay places them in.
  // Applying it to any peerId that sent one let a stranger paint badges and
  // grow this map, and refreshed the TTL that sweeps roster ghosts.
  const theirRoom = transportState.callPeerRooms.get(peerId);
  if (!theirRoom || !_transport.isRoomPeer(theirRoom, peerId)) return;
  _callPeerSeen.set(peerId, Date.now());
  const next = new Map(transportState.callPeerStates);
  next.set(peerId, {
    muted: !!msg.muted,
    deafened: !!msg.deafened,
    status: parseCallStatus(msg.status),
  });
  transportState.callPeerStates = next;
}

/**
 * The newest name wins; one older than ours is answered with ours, so a
 * member who missed a rename catches up (room-name.ts).
 */
async function _applyRoomName(peerId: string, target: string, name: string, nameAt: number | undefined): Promise<void> {
  // The stored record when the sidebar's mirror does not have the room yet:
  // a welcome lands while a room joined from a link is still being opened,
  // and dropping it left the member with "Room" until somebody renamed it.
  const stored = roomsStore.rooms.find((r) => r.roomCode === target) ?? (await getRoom(target));
  if (!stored) return;
  const verdict = judgeRoomName(stored, name, nameAt);
  if (verdict === "take") {
    await renameRoom(target, name, nameAt ?? LEGACY_NAME_AT);
    if (target === transportState.roomCode) transportState.roomName = name;
  } else if (verdict === "answer") {
    _sendRoomName(peerId, target);
  }
}

function _handleRoomName(msg: WireRoomName, room: string | null, peerId: string): void {
  // The AUTHENTICATED pubsub topic wins over anything in the message body.
  // A direct send (legit: _sendRoomName welcomes a fresh joiner) may only
  // name a room we have actually joined - same rule as _handleDigest, or a
  // peer we merely DM with could rename any room by naming its code.
  const target = room ?? msg.roomCode;
  if (!target) return;
  if (room === null && !_transport.rooms().includes(target)) return;
  const trimmed = msg.name.trim().slice(0, 64);
  if (!trimmed) return;
  // A peer that joined from a bare invite link has no name yet and sends the
  // room code as a placeholder. Accepting it would overwrite the real name for
  // everyone in the room.
  if (trimmed === target) return;
  _applyRoomName(peerId, target, trimmed, typeof msg.nameAt === "number" ? msg.nameAt : undefined)
    .catch(() => {});
  // Only over the secure room's own channel (room !== null) and only for a
  // secure room: the claim is about THIS room, from one of its members.
  if (msg.movedFrom !== undefined && room !== null && target.startsWith("rd2_")) {
    _claimLegacyPredecessor(peerId, target, msg.movedFrom);
  }
}

/**
 * A member's channel list (channels.ts): folded into ours entry by entry,
 * and answered with ours when they are behind - the way room names catch a
 * member up. Trust as for a room name: the authenticated topic names the
 * room, and a direct send may only speak of a room we have joined. Any
 * member may change the list; rooms have no roles.
 */
function _handleChannelList(msg: WireChannelList, room: string | null, peerId: string): void {
  const target = room ?? msg.roomCode;
  if (typeof target !== "string" || !target) return;
  if (target.startsWith("dm-") || isLegacyArchive(target)) return;
  if (room === null && !_transport.rooms().includes(target)) return;
  const incoming = parseChannelList(msg.channels);
  _applyChannelList(peerId, target, incoming, msg.answer === true).catch(() => {});
}

async function _applyChannelList(
  peerId: string,
  target: string,
  incoming: Channel[],
  isAnswer: boolean
): Promise<void> {
  const result = await mergeRoomChannels(target, incoming);
  if (!result) return;
  if (result.changed) _noteChannels(target, result.merged);
  // An answer is never answered: one exchange leaves both sides holding
  // every entry either would take, so a second could only repeat it.
  if (result.behind && !isAnswer) _sendChannelList(peerId, target, true);
}

/**
 * A room's list changed (an announcement, or our own edit): mirror it, and
 * if the channel open in the room is gone, go back to the original chat.
 */
function _noteChannels(roomCode: string, channels: Channel[]): void {
  noteRoomChannels(roomCode, channels);
  const open = currentChannelOf(roomCode);
  if (!open || roomChannel(roomCode, open)) return;
  // At once, not once the next page is read (selectChannel): a channel that
  // is gone is neither kept on screen nor marked read. One already being
  // opened instead stays the user's pick.
  setCurrentChannel(roomCode, "");
  if (transportState.roomCode !== roomCode) return;
  transportState.messages = [];
  transportState.historyRoom = null;
  const opening = openingChannelOf(roomCode);
  if (opening === null || (opening && !roomChannel(roomCode, opening))) {
    void selectChannel(roomCode, "").catch(() => {});
  }
}

/**
 * A peer may only announce ITSELF. `claimedDid` arrives in the message body,
 * which anybody in the room can write, so it is checked against the DID bound
 * to the authenticated connection it came in on. Without that check a peer
 * could evict anyone from everyone else's member list (see _handleLeaveRoom),
 * which is why REMOVAL demands it and addition does not.
 */
function _isSelfAnnouncement(fromPeerId: string, claimedDid: string): boolean {
  if (!claimedDid) return false;
  const senderDid = _peerIdToDid.get(fromPeerId);
  return !!senderDid && senderDid === claimedDid;
}

/**
 * Call once a peerId->DID binding is proven, so a raw-peerId placeholder
 * this peer's own earlier join may have left in the roster (see
 * reconcileRoomUsers) becomes the real thing.
 */
function _reconcileRoomUserBinding(peerId: string, did: string): void {
  const next = reconcileRoomUsers(transportState.roomUsers, peerId, did);
  if (next === transportState.roomUsers) return;
  transportState.roomUsers = next;
  // The placeholder was never actually persisted (addRoomParticipant drops
  // anything that isn't a DID), so this is the first real write for them.
  if (transportState.roomCode) {
    addRoomParticipant(transportState.roomCode, did).catch(() => {});
  }
}

/**
 * A protected room's member list is not gossip: only an identity the room
 * itself vouches for is listed - one heard over the room's verified channel
 * under a proven binding, or one whose signed messages (sigV3 binds the room)
 * we accepted. A member's say-so about somebody ELSE is not enough: it let
 * any member list real people in a room they are not in (under their real
 * names, where we hold their profile) or flood the list with junk.
 */
function _protectedRoster(room: string): boolean {
  return room.startsWith("rd2_");
}

/** `did` is attested in `room` as of `at`: listed, and last seen then. */
function _noteAttestedMembers(room: string, seen: Map<string, number>): void {
  const now = Date.now();
  const entries = [...seen]
    .filter(([did]) => looksLikeDid(did))
    .map(([did, at]) => [did, Math.min(at, now)] as const);
  if (!entries.length) return;
  addRoomParticipants(room, entries).catch(() => {});
  if (room !== transportState.roomCode) return;
  const users = new Set(transportState.roomUsers);
  const before = users.size;
  for (const [did] of entries) {
    if (users.size >= MAX_ROOM_PARTICIPANTS) break;
    users.add(did);
  }
  if (users.size !== before) transportState.roomUsers = [...users];
}

function _admitRoomMember(room: string, did: string): void {
  if (room !== transportState.roomCode) {
    // Another room we are subscribed to: record it, but do not touch the
    // member list on screen.
    addRoomParticipant(room, did).catch(() => {});
    return;
  }
  const uniqueUsers = [...new Set(transportState.roomUsers)];
  if (!uniqueUsers.includes(did)) {
    uniqueUsers.push(did);
    transportState.roomUsers = uniqueUsers;
    addRoomParticipant(room, did).catch(() => {});
  }
}

function _handleJoinRoom(
  fromPeerId: string,
  claimedDid: string,
  room: string | null
): void {
  if (!room) return;
  if (!claimedDid) return;
  // A DM has no roster to join: its members are its two parties. A join
  // over one put whatever DID it named on the DM's member list, and was
  // answered with the roster on screen.
  if (room.startsWith("dm-")) return;
  // A shape check, deliberately NOT a self-announcement check.
  //
  // Demanding one (holding an unbound sender's join until their Profile
  // landed) closed nothing, because _handleRoomUsersSync accepts a whole
  // ARRAY of foreign DIDs from any connected peer for any room we have
  // joined, persists them, and merges them into the on-screen roster. The
  // same entry is one message away either way, and there is nothing to close
  // it with: presence here is peer-gossiped, and a third party's membership
  // carries no proof we could verify. What it did cost was visible - a join
  // usually arrives before the sender's Profile has bound their DID, and
  // _handleLeaveRoom drops that binding outright, so a peer switching rooms
  // and coming back sat invisible until the next profile exchange, which the
  // repair tick only forces every 15s. Presence latency for no security.
  //
  // The roster is still not free-for-all: LeaveRoom (which REMOVES people)
  // demands a self-announcement, entries have to look like an identity, and
  // _broadcastChatWire hands a peer a direct copy only when the connection
  // they are on is bound to a DID that is in the roster - so a fabricated
  // entry reaches nobody until that identity actually connects.
  if (!looksLikeDid(claimedDid) && !looksLikePeerId(claimedDid)) return;
  // A protected room lists only whom it attests (_protectedRoster). An
  // unbound join is not lost: the sender's profile follows over this same
  // channel and lists them then (_handleProfile).
  if (!_protectedRoster(room) || _isSelfAnnouncement(fromPeerId, claimedDid)) {
    _admitRoomMember(room, claimedDid);
  }
  // The roster only went out on connect, so a peer switching into this room
  // over connections that were already up saw nobody but themselves until
  // the next connect. Answer the join with who is here.
  _sendRoomUsers(fromPeerId, room).catch(() => {});
}

/**
 * Explicit leave: drop the user from the member list and from storage. This is
 * the only thing that removes somebody - going offline must not, or a peer that
 * closed their laptop would vanish instead of showing as offline.
 */
function _handleLeaveRoom(
  fromPeerId: string,
  claimedDid: string,
  room: string | null
): void {
  if (!room) return;
  if (!_isSelfAnnouncement(fromPeerId, claimedDid)) return;
  removeRoomParticipant(room, claimedDid).catch(() => {});
  if (room === transportState.roomCode) {
    const currentUsers = new Set(transportState.roomUsers);
    if (currentUsers.has(claimedDid)) {
      currentUsers.delete(claimedDid);
      transportState.roomUsers = [...currentUsers];
    }
  }
  // Keyed by the libp2p peerId, not the DID: deleting claimedDid here was a
  // no-op and left the mapping behind.
  _peerIdToDid.delete(fromPeerId);
  transportState.peerDidVersion += 1;
}

// A room's participant list is presence metadata, not a security boundary,
// but a peer must not be able to grow it without bound or stuff it with junk.
const MAX_ROOM_USERS = 512;

function _handleRoomUsersSync(
  fromPeerId: string,
  msg: WireRoomUsersSync,
  room: string | null
): void {
  // Same trust rule as _handleRoomName: the topic is authenticated, the
  // body is not, and a direct send may only describe a room we joined -
  // otherwise any connected peer could stuff fabricated members into an
  // arbitrary room's list (and its persisted participants).
  const roomCode = room ?? msg.roomCode;
  if (!roomCode) return;
  if (room === null && !_transport.rooms().includes(roomCode)) return;
  // Same as a join: a DM's peer has no roster to give, and one that tries
  // is handing over somebody else's room (an older build answers a DM's
  // join with whatever roster it had on screen).
  if (roomCode.startsWith("dm-")) return;
  const participants = msg.participants;
  if (!Array.isArray(participants)) return;
  const selfDid = identityStore.did ?? _transport.selfId();
  const senderDid = _peerIdToDid.get(fromPeerId);
  const valid = participants.filter(
    (p) =>
      typeof p === "string" &&
      (looksLikeDid(p) || looksLikePeerId(p)) &&
      // In a protected room a roster vouches for its sender alone.
      (!_protectedRoster(roomCode) || (room !== null && p === senderDid))
  );
  rec(
    ev("app.roomusers", {
      room: refs().roomRef(roomCode),
      d: { count: valid.length },
    })
  );
  if (roomCode !== transportState.roomCode) {
    // A list for a room we are subscribed to but not looking at. Persist it,
    // but leave the on-screen member list alone - merging it in was how one
    // room's members ended up listed in another.
    for (const did of valid.slice(0, MAX_ROOM_USERS)) {
      addRoomParticipant(roomCode, did).catch(() => {});
    }
    return;
  }
  const known = new Set(transportState.roomUsers);
  const merged = new Set([...known, ...valid]);
  if (selfDid) merged.add(selfDid);
  const next = [...merged].slice(0, MAX_ROOM_USERS);
  transportState.roomUsers = next;

  // Persist whoever is new to us. Only a JoinRoom announcement used to be
  // written down, and you only receive that if you were already in the room
  // when they joined - so everybody who was there before you lived in memory
  // alone and disappeared from the member list on your next reload. Existing
  // entries are left untouched so this does not keep resetting their
  // inactivity window.
  for (const did of next) {
    if (!known.has(did)) addRoomParticipant(roomCode, did).catch(() => {});
  }
}

function _broadcastJoinRoom(): void {
  const selfDid = identityStore.did ?? _transport.selfId();
  const roomCode = transportState.roomCode;
  if (!selfDid || !roomCode) return;
  // A DM has no roster to join (see _handleJoinRoom), and coming back to the
  // app with one open still sent this over it: an older build answers a join
  // with whatever roster it has on screen.
  if (roomCode.startsWith("dm-")) return;
  _transport.broadcast(
    encode({ type: MessageType.JoinRoom, peerId: selfDid }),
    roomCode
  );
  rec(ev("app.join", { room: refs().roomRef(roomCode) }));
}

function _broadcastLeaveRoom(): Promise<void> {
  const selfDid = identityStore.did ?? _transport.selfId();
  const roomCode = transportState.roomCode;
  if (!selfDid || !roomCode) return Promise.resolve();
  rec(ev("app.leave", { room: refs().roomRef(roomCode) }));
  return _transport.broadcast(
    encode({ type: MessageType.LeaveRoom, peerId: selfDid }),
    roomCode
  );
}

/**
 * Authenticate an incoming chat message. Signatures are MANDATORY: an
 * unsigned message let any connected peer claim any senderId. The one
 * exemption is `allowUnsigned`, which sync passes for a DM conversation
 * relayed by its authenticated counterparty - mirrored DM rows are
 * legitimately unsigned (their authenticity came from the encrypted
 * envelope when they first arrived). Pre-signing room history no longer
 * relays; local copies are untouched, and the rejectedFloor machinery in
 * _handleSyncBatch keeps watermarks honest about what was refused.
 */
const _verifyIncoming: typeof verifyIncoming = async (wire, opts = {}) => {
  if (wire.type === MessageType.File && !acceptsFileDescriptors(opts.room, wire.meta?.files)) {
    return { ok: false, reason: "bad-signature" };
  }
  return verifyIncoming(wire, opts);
};

/** Every id that means "me". Shared so the announce and mention checks agree. */
function _selfIds(): string[] {
  return [identityStore.did ?? "", _transport.selfId()];
}

/**
 * A DM call's start card arriving live: when this device saw the call
 * begin, on its own clock, so a length it later measures is one clock's
 * (call.svelte.ts). Not for cards from the mailbox or history: those are late.
 */
function _noteLiveCallStart(row: { type: string; content: string }): void {
  if (row.type !== MessageType.CallEvent) return;
  const card = parseCallCard(row.content);
  if (card?.phase === "start") noteCallStartSeen(card.callId, Date.now());
}

/**
 * Bind an incoming message to this client's identity and view, then let
 * announce.ts decide whether to make a sound about it. The caller has already
 * established that the message is genuinely new.
 */
function _announceMessage(
  msg: Message,
  opts: { viaMailbox?: boolean; live?: boolean } = {}
): void {
  if (!msg.roomCode.startsWith("dm-")) {
    _announce(msg, opts);
    return;
  }
  // A message request makes no sound: a stranger minting identities would
  // otherwise get a notification per identity. The stored record decides,
  // not just the sidebar's copy of it, which missed a request stored a
  // moment earlier: a stranger's bare message over the DM's channel, or a
  // live batch, rang the phone with a text of their choosing. A DM with no
  // record is no conversation we hold, and is as quiet.
  if (isDmRequestRoom(msg.roomCode)) return;
  let guard: () => void;
  try { guard = captureDmOwnership(); } catch { return; }
  void getRoom(msg.roomCode)
    .then((room) => {
      guard();
      if (room?.type !== "dm" || (room as DMRoom).request === true) return;
      // Titled as the conversation is: by the name their proven profile
      // gave, never the frame's senderName, which is unsigned and theirs to
      // pick per message. With no name known, a generic title as for an
      // unnamed room: the stand-in was "did:key:z6Mk" for everybody.
      _announce({ ...msg, senderName: knownDmName(msg.senderId) ?? "New message" }, opts);
    })
    .catch(() => {});
}

/** Whether a message of the open room belongs on the page on screen. */
function _inViewChannel(msg: Message): boolean {
  const channel = _viewChannel(msg.roomCode);
  return channel === undefined || messageChannel(msg) === channel;
}

function _announce(msg: Message, opts: { viaMailbox?: boolean; live?: boolean }): void {
  announceMessage(
    msg,
    {
      selfIds: _selfIds(),
      uiRoomCode: transportState.uiRoomCode,
      uiChannel: currentChannelOf(transportState.uiRoomCode),
      resolveName: resolveMentionDisplayName,
    },
    opts
  );
}

async function _handleChatMessage(
  wire: WireChatMessage,
  roomCodeOverride?: string,
  receivedFromPeerId?: string
): Promise<void> {
  const guard = captureDmOwnership();
  // Never guess the room from what is on screen: an echoed or replayed
  // frame arriving without attribution would be filed - and PERSISTED -
  // into whichever room the user happens to be viewing.
  const roomCode = roomCodeOverride;
  if (!roomCode) return;
  if ((roomCode.startsWith("rd2_") || roomCode.startsWith("dm-")) &&
      wire.type === MessageType.File &&
      (!wire.meta?.files?.length || wire.meta.files.some(file => !file.encryption))) return;
  if (!callCardAllowed(wire, roomCode)) return;

  // DM rooms now start with "dm-" (hash-based)
  // We don't need to ensure room here - it should already exist from sender context

  // Plugin caps apply on the way IN, not only where we send. This path
  // persists the row (putMessage, below) and hands its payload to a reducer,
  // and until now it did both after nothing more than a truthiness check: a
  // signature proves who wrote the row, never that its pluginId is one the
  // registry knows or that its payload is anywhere near the 16 KB / 4 KB
  // limits every send path enforces. See _parsePluginPayload.
  const isPluginRow =
    wire.type === MessageType.PluginCard ||
    wire.type === MessageType.PluginUpdate;
  const pluginPayload = isPluginRow
    ? _parsePluginPayload(wire.type, wire.content)
    : null;
  if (isPluginRow && !pluginPayload) {
    console.warn(
      "[plugins] dropped an incoming plugin message that failed validation from",
      wire.senderId
    );
    return;
  }
  // The flood cap covered ephemerals only, so persisted updates - which cost
  // strictly more (a store, a watermark, a fold) - were unlimited, and cards,
  // stored for good and rendered for everyone, still were. Dropped rather
  // than stored, and nothing here claims a watermark for it - but watermarks
  // only move forward, so once a later row from the same sender is stored
  // this one is behind it: it comes back only if the gap that row shows sets
  // off a sync that wins the race to its watermark, or when the room is
  // synced from nothing. Hence the sending side keeps to the same caps, with
  // slack for arrivals that bunch up (plugins/host.ts).
  if (
    pluginPayload &&
    ((wire.type === MessageType.PluginUpdate &&
      !_checkUpdateFloodCap(roomCode, wire.senderId, wire.id)) ||
      (wire.type === MessageType.PluginCard &&
        !_checkCardFloodCap(roomCode, wire.senderId, wire.id)))
  ) {
    return;
  }

  // Read before this message moves it: what the room had shown us so far.
  const clock = observedLamport(roomCode);
  // Per room, so a DM's wall-clock lamport can no longer be absorbed into a
  // chat room's counter - which it was, unguarded, on this path.
  lamportReceive(roomCode, wire.lamport);

  const msg = wireToMessage(wire, roomCode);

  // A message more than one past the room's clock was written after
  // something we have not seen, so we probably missed it. It is a hint, not
  // proof, but a digest is small and erring towards syncing is the cheap
  // side. Measured against the ROOM's clock, not the sender's last lamport:
  // in a conversation a sender's lamport jumps every time somebody else
  // spoke, so nearly every message used to fire a digest at its sender, each
  // costing them a read of the room. What that gives up: a row missed from
  // one sender while others kept the room's clock moving is no gap here. A
  // reconnect's digests still find it; a frame lost on a channel that stayed
  // up is found only by a digest exchanged before that sender's next message
  // arrives.
  if (receivedFromPeerId) {
    _repairBackoff.reset(receivedFromPeerId, roomCode);
    if (clock > 0 && msg.lamport > clock + 1) {
      // The digest holds the room before this call returns, so this very
      // message cannot claim a watermark over the rows it is asking for - and
      // only when a digest goes out: a peer not known to be in the room gets
      // none, and nothing would answer a hold. For the message's own room,
      // not the one on screen, and past the debounce: a detected gap is the
      // strongest signal we get, and a routine exchange must not swallow it.
      _sendDigestForRoom(receivedFromPeerId, roomCode).catch(() => {});
    }
  }

  // Inline bytes are wire-only: out before the message is stored or shown,
  // adopted (verify/persist/seed) in the background.
  stripAndAdoptInlineFiles(msg);

  // The in-memory list holds only the open room's newest page; a replayed
  // message from a background room would always look "new" and re-notify.
  // Decided BEFORE the put below, which would otherwise satisfy the lookup.
  const held =
    transportState.messages.find((m) => m.id === msg.id) ??
    (await getMessage(msg.id));
  guard();
  const isNewMessage = !held;
  // Only a start not held yet is a live sighting: a replay of one we hold
  // (after a reload emptied the in-memory map) would date the call to now.
  if (isNewMessage) _noteLiveCallStart(wire);
  // A row we hold under this id that is NOT this sender's message in this
  // room means this one is not stored and never will be. It must not claim a
  // watermark: that told every later digest we had the message, so no peer
  // would ever offer it again - one squatted id silently erased it here for
  // good. Nor does it get to fold into a card or seed files under that id.
  if (held && (held.roomCode !== msg.roomCode || held.senderId !== msg.senderId)) {
    console.warn("[chat] refused a message reusing the id of one we already hold");
    return;
  }
  // A DM is stored with its first message, by the batch copy every bare one
  // is followed by (_handleDmBatch, which admits it - a stranger's becomes
  // a request). Until then there is no conversation to file this in.
  if (isNewMessage && roomCode.startsWith("dm-") && (await getRoom(roomCode))?.type !== "dm") return;
  guard();

  // Only a genuinely new message is written: re-putting a replayed one
  // would overwrite the stored row with this handler's view of it.
  // Await the write before claiming it. Fire-and-forget put plus an
  // unconditional watermark meant a failed write (quota, blocked upgrade) lost
  // the message AND told every future digest we already had it, so nobody
  // would ever send it again.
  if (isNewMessage) {
    try {
      await putMessage(msg, guard);
    } catch (err) {
      console.warn("[chat] store failed, not claiming the message:", err);
      return;
    }
  }

  // Incoming persisted plugin updates fold into card state HERE - the only
  // folds used to be ephemerals and our own sends, so other people's votes
  // and spins sat in storage until a refresh rebuilt the card.
  if (isNewMessage && msg.type === MessageType.PluginUpdate) {
    try {
      // Already parsed and validated above; re-parsing here would have meant
      // the fold ran against a shape the gate never saw.
      const payload = pluginPayload;
      if (payload?.pluginId && payload.cardId) {
        const { getPlugin } = await import("../plugins/registry");
        guard();
        const plugin = await getPlugin(payload.pluginId);
        guard();
        if (plugin) {
          foldUpdate(payload.cardId, plugin, {
            id: msg.id,
            senderId: msg.senderId,
            senderDid: msg.senderDid,
            senderName: msg.senderName,
            lamport: msg.lamport,
            data: payload.data,
            // msg.roomCode is topic-derived (wireToMessage), never payload.
            roomCode: msg.roomCode,
          });
        }
        touchCardStates();
      }
    } catch (err) {
      console.warn("[plugins] failed to fold incoming update:", err);
    }
  }
  // Same rule as the sync path: a NaN watermark can never be advanced past
  // (every comparison against it is false), so it would silently retire that
  // sender's history in this room.
  guard();
  if (Number.isSafeInteger(msg.lamport) && msg.lamport >= 0) {
    setWatermark(msg.roomCode, msg.senderId, msg.lamport, guard).catch(() => {});
  }
  // A new message is one more unread, never a recount of the room's whole
  // backlog; a copy of one already held is none.
  if (isNewMessage) noteUnreadArrivals(msg.roomCode, [msg]);
  if (msg.type !== MessageType.Edit) noteRoomActivity(msg.roomCode, msg.timestamp);

  // DM rooms now start with "dm-" (hash-based format)
  if (isNewMessage && msg.roomCode.startsWith("dm-")) {
    transportState.dmVersion += 1;
  }

  if (isNewMessage) _announceMessage(msg, { live: true });

  // Match on the open room, not the mode: DM file messages arrive through
  // this path too, and the mode check kept them invisible until reopen. And
  // on the open channel: the page is that channel's alone.
  if (isNewMessage) _showInView(msg);

  if (msg.type !== MessageType.File || !msg.meta?.files?.length) return;

  const seederPeerId =
    receivedFromPeerId ?? maybePeerIdFromSenderId(msg.senderId) ?? null;

  // Not only for a new message: a message we already hold can have lost its
  // attachment rows - storage deletes a row it cannot decrypt (storage.ts,
  // _purgeUnreadable) - and the next copy of the message, a sync re-send
  // included, is the one chance to put them back. Without a row a finished
  // download has nowhere to be stored and is fetched again every session.
  // The in-flight guard stands in for the isNewMessage gate this used to
  // have: the same message arriving from two peers at once must not get two
  // sets of rows.
  if (!_ensuringAttachmentRows.has(msg.id)) {
    _ensuringAttachmentRows.add(msg.id);
    ensureMessageAttachmentOwnership(msg.id, guard)
      .catch(() => {})
      .finally(() => _ensuringAttachmentRows.delete(msg.id));
  }

  for (const file of msg.meta.files) {
    if (seederPeerId) {
      _fileTransport.registerSeeder(file, seederPeerId);
    }
    // Size passed too: auto-download is on by default, so this is a fetch
    // nobody asked for and it needs a ceiling (see AUTO_DOWNLOAD_MAX_BYTES).
    if (shouldAutoDownload(file.mimeType, file.size)) {
      _fileTransport.ensureDownload(file);
    } else {
      withFileTransfer({
        ...file,
        status: "pending",
        progress: 0,
        done: false,
        seeding: false,
        peers: 0,
        seeders: 1,
      });
    }
  }
}

// ── Transport events ──────────────────────────────────────────────────────────

_transport.on("status", (status) => {
  switch (status.type) {
    case "relay-connected":
      transportState.relayConnected = true;
      // A reconnect is a second chance at everything the mailbox holds: the
      // collector's own timer is five minutes, and the DM that was waiting
      // is the reason the relay came back at all.
      void import("./mailbox.svelte")
        .then((m) => m.collectMailbox())
        .catch(() => {});
      break;
    case "relay-disconnected":
    case "relay-dial-failed":
    case "relay-reconnecting":
    case "relay-reconnect-failed":
      transportState.relayConnected = false;
      break;
    case "relay-reservation-failed":
      // Dialled, but with no circuit nobody can reach us - and libp2p's
      // relay filter stays poisoned for the life of this node, so only a
      // fresh node recovers. connect() builds one.
      transportState.relayConnected = false;
      connect().catch(() => {});
      break;
    case "mic-unavailable":
      // The bar in the call says it (AppNotices), with what to do: no toast
      // on top repeating the browser's own wording.
      transportState.micProblem = status.problem;
      // The others see this side as muted while it lasts (_sendCallState).
      if (transportState.inCall) _sendCallState();
      break;
    case "mic-available":
      transportState.micProblem = null;
      if (transportState.inCall) _sendCallState();
      break;
  }
});

// Membership just became known for a room, so history can be reconciled with
// the peers in it. Digests are gated on membership (a room code is the room's
// only secret), and a peer we were already connected to fires no connect
// event, so this is the only prompt for the common "join a room while the
// connections are already up" case.
_transport.on("roomPeers", (room, peerIds) => {
  if (!_transport.rooms().includes(room)) return;
  for (const pid of peerIds) {
    // Only what they lack: the relay re-lists every member after each
    // rendezvous reconnect. A peer that really lost ours reloaded, and gets
    // it regardless - from the connect handler, or as the reply to its own.
    _sendProfile(pid, false, true);
    flushQueuedDmForPeer(pid).catch(() => {});
    // The other half of the connect handler's gate. Everything there that
    // names a room code is refused for a peer the relay had not yet placed
    // in the room, and "connect" never fires again for a peer we are already
    // connected to - so without this a peer who arrived before the relay's
    // PEERS reply never learned the room's name, never saw its roster, and
    // never heard about a call in it. All three handlers are idempotent, so
    // repeating them when the relay re-lists a peer costs a few small frames.
    _sendRoomName(pid, room);
    _sendChannelList(pid, room);
    _sendCallFramesTo(pid);
    _sendRoomUsers(pid, room).catch(() => {});
    if (!_peerIdToDid.has(pid)) continue;
    const did = _peerIdToDid.get(pid);
    if (!did) continue;
    // Record that this participant is seen now. addRoomParticipant handles both
    // new additions and updating the timestamp for existing participants.
    addRoomParticipant(room, did).catch(() => {});
    _sendDigestForRoom(pid, room).catch(() => {});
  }
});

_transport.on("relayChanged", (peerId, relayed) => {
  // A new Set, not a mutation: $state does not deep-proxy a Set, so .add on
  // the existing one updates the data and notifies nothing.
  const next = new Set(transportState.relayedPeers);
  if (relayed) next.add(peerId);
  else next.delete(peerId);
  transportState.relayedPeers = next;
});

// A peer's own connection can report "open" while nothing it carries ever
// arrives - streamProven/streamLost are the only signal that a frame
// actually got through. transportState.peers keeps meaning "libp2p holds a
// connection"; provenPeers is the separate, narrower claim.
_transport.on("streamProven", (peerId) => {
  const next = new Set(transportState.provenPeers);
  next.add(peerId);
  transportState.provenPeers = next;
});

_transport.on("streamLost", (peerId) => {
  const next = new Set(transportState.provenPeers);
  next.delete(peerId);
  transportState.provenPeers = next;
});

_transport.on("connect", (peerId) => {
  _roomProfilePeers.delete(peerId);
  transportState.peers = _transport.peers();
  // The DID cannot be derived from the peerId any more (devices carry their
  // own libp2p keys); it arrives with the signed binding in the Profile.
  flushQueuedDmForPeer(peerId).catch(() => {});
  _fileTransport.onPeerConnect(peerId);
  // Covers a reconnect, where the DID mapping already exists and _setPeerDid
  // short-circuits.
  _announceStoredFilesTo(peerId).catch(() => {});
  _sendProfile(peerId);
  // Everything below is membership-gated inside the sender (a room code is
  // the room's only join secret and this event fires for any peer that dials
  // us). A peer that connects BEFORE the relay lists them in the room gets
  // nothing here; the "roomPeers" handler is what catches them up.
  // Every room we share, not just the one on screen: a rename made while this
  // peer was away otherwise reached them only if they happened to open it.
  for (const room of _transport.rooms()) {
    _sendRoomName(peerId, room);
    _sendChannelList(peerId, room);
  }
  _sendCallFramesTo(peerId);
  _sendDigest(peerId);
  if (transportState.roomCode) {
    _sendRoomUsers(peerId, transportState.roomCode).catch(() => {});
  }
});

/**
 * Hand a peer one room's roster: the on-screen list for the room on screen,
 * the persisted list for any other room we are subscribed to.
 */
async function _sendRoomUsers(
  peerId: string,
  roomCode: string
): Promise<void> {
  // The roster frame carries its roomCode, so it is gated exactly like a
  // digest: only somebody the relay already places in that room may be told
  // the room exists. This went out on every "connect", which fires for any
  // peer that dials us - so it handed out the join secret AND the member
  // list to strangers.
  if (!_transport.peersInRoom(roomCode).includes(peerId)) return;
  // A DM's members are its two parties, and the peer asking is one of them:
  // there is nothing to tell. Answering one handed the DM's peer - a
  // stranger's request included - whatever roster was on screen.
  if (roomCode.startsWith("dm-")) return;
  const selfDid = identityStore.did ?? _transport.selfId();
  // The on-screen list only while it is this room's: during a switch it
  // is still filling, or belongs to another conversation.
  const known =
    roomCode === transportState.roomCode && transportState.chatMode === "room"
      ? transportState.roomUsers
      : await getRoomParticipants(roomCode);
  const participants = [...new Set([...known, selfDid])];
  _transport.sendRoom(
    peerId, roomCode,
    encode({ type: MessageType.RoomUsersSync, participants, roomCode })
  );
}

_transport.on("disconnect", (peerId) => {
  // The transport drops its own entry on disconnect without announcing it,
  // so prune the mirror here or a peer who left while relayed comes back
  // wearing the badge before the first connection:open re-decides.
  if (transportState.relayedPeers.has(peerId)) {
    const next = new Set(transportState.relayedPeers);
    next.delete(peerId);
    transportState.relayedPeers = next;
  }
  const did = peerIdToDid(peerId);
  _lastAppInbound.delete(peerId);
  _profileRepair.delete(peerId);
  _profileEcho.forget(peerId);
  _roomProfilePeers.delete(peerId);
  // Same lifetime as the two above, and it was not being pruned. Deliberately
  // NOT _pendingDmByPeer: those are DMs already delivered to us and held only
  // until the sender's DID binds, so dropping them on a disconnect would throw
  // away messages that a reconnect would otherwise replay.
  _lastDigestAt.delete(peerId);
  _repairBackoff.forgetPeer(peerId);
  transportState.peers = _transport.peers();
  for (const listener of _peerDisconnectListeners) listener({ did });
  _fileTransport.onPeerDisconnect(peerId);

  // Note: We intentionally do NOT delete the peerId->DID mapping here.
  // The mapping is kept so we can still identify which DID a peerId
  // belonged to for offline user tracking. The mapping is only removed
  // when we receive an explicit LeaveRoom message.

  const parts = new Map(transportState.participants);
  parts.delete(peerId);
  transportState.participants = parts;

  // Gone peers neither watch nor share.
  _handleWatchPresence(peerId, []);
  if (transportState.transmissionViewers.has(peerId)) {
    const viewers = new Map(transportState.transmissionViewers);
    viewers.delete(peerId);
    transportState.transmissionViewers = viewers;
  }

  // A peer that drops out never sends a leave, so the chime belongs here too.
  const calls = new Set(transportState.callPeerIds);
  _peerCallSound(_callOf(peerId), null);
  calls.delete(peerId);
  transportState.callPeerIds = calls;

  // The roster too: every other call map is cleaned here, and a stale entry
  // kept the status stuck at "Connecting x/y" after someone dropped out.
  const callRoomsNext = new Map(transportState.callPeerRooms);
  callRoomsNext.delete(peerId);
  transportState.callPeerRooms = callRoomsNext;
  const callChannelsNext = new Map(transportState.callPeerVoiceChannels);
  callChannelsNext.delete(peerId);
  transportState.callPeerVoiceChannels = callChannelsNext;
  _callPeerMedia.delete(peerId);
  _syncVoiceRoster();

  const callStates = new Map(transportState.callPeerStates);
  callStates.delete(peerId);
  transportState.callPeerStates = callStates;

  const txNext = new Map(transportState.pendingTransmissions);
  txNext.delete(peerId);
  transportState.pendingTransmissions = txNext;

  _forgetWatched(peerId);
});

/**
 * An incoming DM, once we know who sent it.
 *
 * Split out of the message handler so a frame that arrived before the sender's
 * DID was bound can be replayed through exactly the same path.
 */
/**
 * Deliver a DM that arrived via the relay MAILBOX instead of a live stream.
 * The sender is offline, so there is no peerId - the did stands in for it,
 * which every downstream helper already tolerates (room codes hash DIDs,
 * display names resolve DIDs). Authenticity was verified by the mailbox
 * crypto (sender signature over the envelope, bound to us); the stream
 * path's transport-level binding plays no part here.
 */
export async function deliverMailboxDm(
  senderDid: string,
  payload: DmPayload
): Promise<void> {
  // A blob from before the user deleted this conversation is a replay: the
  // relay has it only because it kept what we acked. Resolving (not throwing)
  // lets the collector ack it again.
  if ((payload.lamport ?? payload.ts) <= (await _deletedFloorFor(senderDid))) return;
  // AWAITABLE on purpose: the mailbox collector must not ack (= delete the
  // relay's only copy) until the local write actually settled - a locked
  // identity mid-drain throws here instead of vanishing the message.
  return _handleDmChatAsync(senderDid, senderDid, { payload }, true);
}

/** How far this sender's side of a deleted conversation went (storage.ts). */
async function _deletedFloorFor(senderDid: string): Promise<number> {
  const roomCode = await dmConversationCodeAsync(senderDid).catch(() => null);
  if (!roomCode) return 0;
  return getDeletedFloor(roomCode, senderDid).catch(() => 0);
}

/**
 * A DM SyncBatch that came out of the mailbox: files, plugin cards and
 * plugin updates, which ride the room topic rather than the DM envelope.
 *
 * The room is derived from BOTH DIDs and compared against what the batch
 * claims, so a blob sealed by one peer cannot file history into another
 * conversation. Everything past that is _handleSyncBatch's usual contract:
 * sigV3 verification per row, refusal of rooms we have not joined, dedup
 * against storage.
 */
export async function deliverMailboxBatch(
  senderDid: string,
  data: Uint8Array
): Promise<void> {
  const guard = captureDmOwnership();
  const decoded = decode(data) as {
    type?: string;
    roomCode?: string;
    messages?: WireChatMessage[];
    live?: boolean;
  };
  if (decoded?.type !== MessageType.SyncBatch) return;
  if (!Array.isArray(decoded.messages)) return;
  const roomCode = await dmConversationCodeAsync(senderDid).catch(() => null);
  guard();
  if (!roomCode || roomCode !== decoded.roomCode) return;
  const readable = _readableRows(decoded.messages, roomCode);
  if (!readable) return;
  // Same replay rule as deliverMailboxDm, per row.
  const floor = await _deletedFloorFor(senderDid);
  guard();
  const messages = readable.filter(
    (m) => !(m.senderId === senderDid && typeof m.lamport === "number" && m.lamport <= floor)
  );
  if (!messages.length) return;
  const live = decoded.live === true;
  const existed = await dmRoomExists(senderDid);
  guard();
  if (!existed && !(await _anyRowTakable(roomCode, messages, senderDid, live))) return;
  // The batch handler takes nothing for a conversation we have not joined,
  // and one past what others can keep joined (dm.svelte.ts,
  // MAX_DMS_JOINED_FOR_THEM) is not joined for a batch: the blob waits in
  // the mailbox until it can be. Asked before anything is made or re-read
  // for it, as such a blob comes back on every collect.
  if (!dmJoinableForThem(roomCode)) throw new Error("Conversation not joined");
  // A conversation whose first contact arrives through the mailbox has
  // never been joined. No room means a new conversation that did not fit:
  // like a text, it stays in the mailbox for a later collect.
  if (!(await _ensureDmForBatch(senderDid, guard, existed))) {
    throw new Error("No room for a new conversation");
  }
  try {
    // Not joined after all: the bound filled up meanwhile.
    if (!_transport.rooms().includes(roomCode)) throw new Error("Conversation not joined");
    await _handleSyncBatch(roomCode, messages, senderDid, live, undefined, true);
  } finally {
    // One made for this batch that kept nothing is undone, however the
    // handler came out of it, and costs nothing (MAX_UNSOLICITED_DMS).
    if (!existed) await dropDmIfEmpty(roomCode);
  }
  // The DM list rebuilds on DM events, and the only one here - the refresh
  // _ensureDmForBatch makes for a new conversation - came before the row was
  // stored: the list read the conversation too early and was never told
  // again. A stale preview and unread count,
  // and a first contact whose only message is a file or a card was not
  // listed at all. The rooms that refresh read are still current: storing a
  // row changes none of them.
  guard();
  // Except a conversation the list's mirror never had: a DM record can be
  // stored without being listed (a phonebook contact's DM made again at
  // connect while the list loaded), and bumping the version re-reads only
  // what the mirror holds.
  if (!roomsStore.dmRooms.some((r) => r.roomCode === roomCode)) {
    await refreshDmRooms();
    guard();
  }
  transportState.dmVersion += 1;
}

/**
 * A DM batch over the conversation's own channel: files, plugin cards and
 * plugin updates, the direct copy of each live send. When it is the FIRST
 * thing someone sends - a poll, an app - the conversation does not exist on
 * this side yet: the channel is up, so the rows stored, but no DM record
 * meant nothing listed it and it was never seen. Text creates the record as
 * it lands (_handleDmChatAsync); this does the same for a batch, with
 * deliverMailboxBatch's check that the room is the one derived from the
 * sender's bound DID.
 */
async function _handleDmBatch(
  peerId: string,
  room: string,
  msg: { messages: WireChatMessage[]; live?: boolean; batchIndex: number; totalBatches: number; order?: unknown },
): Promise<void> {
  const guard = captureDmOwnership();
  const senderDid = _peerIdToDid.get(peerId);
  const live = msg.live === true;
  // A frame refused whole goes on as no rows, which the batch handler
  // refuses whole too, so a push still sees the frame arrive.
  const rows = _readableRows(msg.messages, room) ?? [];
  let created = false;
  // Another of OUR OWN devices mirrors conversations it already holds: there
  // is no DM "with" ourselves to create, and the code derived from our own
  // DID never matches, so this check would drop every mirrored batch.
  if (senderDid && senderDid !== identityStore.did && !(await dmRoomExists(senderDid))) {
    guard();
    if ((await dmConversationCodeAsync(senderDid).catch(() => null)) !== room) return;
    guard();
    if (!(await _anyRowTakable(room, rows, senderDid, live))) return;
    if (!(await _ensureDmForBatch(senderDid, guard))) return;
    created = true;
  }
  try {
    await _handleSyncBatch(room, rows, peerId, live, {
      batchIndex: msg.batchIndex,
      totalBatches: msg.totalBatches,
      order: msg.order,
    });
  } finally {
    if (created) await dropDmIfEmpty(room);
  }
  // The DM list orders and shows conversations by their last row, and only
  // the text path refreshed it: a card into a DM that was not on screen
  // left the list unaware of it. Live sends only: a history repair arrives
  // as many batches, and re-reading every DM record per batch is wasted.
  if (!live && !created) return;
  guard();
  await refreshDmRooms();
  guard();
  transportState.dmVersion += 1;
}

/**
 * A DM conversation's sync frames from one peer, handled in the order they
 * arrived. A batch looks the conversation up before it reaches the push
 * tracker (dmRoomExists: a hash, an IndexedDB read and a decrypt), and those
 * lookups do not take equal time, so a batch could overtake the one sent
 * before it. The tracker places each batch of a push by its index, so it took
 * the push for broken: the overtaking rows were stored but never claimed, and
 * the conversation stayed held until some later push completed. A room batch
 * reaches the tracker synchronously and needs none of this. The SyncComplete
 * behind a DM push waits in the same line, behind its batches.
 */
const _dmSyncQueue = new Map<string, Promise<void>>();

function _inDmSyncOrder(
  peerId: string,
  room: string,
  guard: () => void,
  run: () => unknown
): void {
  const key = `${peerId}|${room}`;
  const next = (_dmSyncQueue.get(key) ?? Promise.resolve())
    .then(async () => {
      // A frame that arrived before the identity changed is not handled
      // under the next one.
      guard();
      await run();
    })
    .catch(() => {});
  _dmSyncQueue.set(key, next);
  void next.then(() => {
    if (_dmSyncQueue.get(key) === next) _dmSyncQueue.delete(key);
  });
}

/**
 * The rows of a DM batch the batch handler can look at, or null for a frame
 * refused whole.
 *
 * Held to the batch handler's own row cap, and checked before anything else:
 * a stranger's 4 MB frame of one signed row repeated ten thousand times was
 * verified row by row, one synchronous task, and froze the tab for seconds
 * at a time - as often as they sent it, since a refused batch makes no
 * conversation and leaves the channel open. The cap counts the frame as it
 * came, so a huge one is refused without reading a row of it.
 *
 * A row the handler cannot even look at - not an object, or one whose
 * signed form cannot be built - is dropped, as nothing honest sends one:
 * the handler throws on it, after a first contact's conversation was made,
 * and a mailbox batch it throws on is kept and comes back on every collect.
 * Refusing the whole batch for it instead threw away every good row beside
 * it.
 */
function _readableRows(rows: unknown, roomCode: string): WireChatMessage[] | null {
  if (!Array.isArray(rows) || rows.length > BATCH_SIZE * 4) return null;
  return rows.filter((m) => _rowReadable(m, roomCode));
}

/**
 * Whether a first-contact batch has a row the batch handler could take. A
 * conversation is made for one, and for nothing less: junk is refused
 * before it costs a request slot, and answered like junk (acked away)
 * rather than kept in the mailbox for a slot to free up. A row that passes
 * here and is refused later still leaves nothing: see dropDmIfEmpty.
 *
 * `rows` are _readableRows', so already within the cap. One row that passes
 * is enough, so the check stops there.
 */
async function _anyRowTakable(
  roomCode: string,
  rows: WireChatMessage[],
  senderDid: string,
  live: boolean
): Promise<boolean> {
  for (const m of rows) {
    try {
      const allowUnsigned = allowsUnsignedDmHistory(m, senderDid, live);
      if ((await _verifyIncoming(m, { room: roomCode, allowUnsigned })).ok) return true;
    } catch {
      // A row that cannot even be checked is not one to take.
    }
  }
  return false;
}

/** Whether the batch handler can check this row without throwing. */
function _rowReadable(row: unknown, roomCode: string): boolean {
  if (row === null || typeof row !== "object") return false;
  try {
    canonicalContentV3({ ...(row as WireChatMessage), roomCode });
    return true;
  } catch {
    return false;
  }
}

/**
 * Join the conversation a DM batch is for, creating it - a request, from a
 * stranger - when the batch is its first contact. False when there is no
 * room for a new one (a new conversation that did not fit). The DM list is
 * re-read only for one just made: that decrypts every DM record, and a
 * mailbox batch for a DM we already have can come back on every collect.
 */
async function _ensureDmForBatch(
  senderDid: string,
  guard: () => void,
  existed = false
): Promise<boolean> {
  if (!(await ensureDmRoomForPeer(senderDid, undefined, { unsolicited: true }))) return false;
  guard();
  if (existed) return true;
  // A request this just created must be known as one before anything in the
  // batch is announced (_announceMessage reads roomsStore).
  await refreshDmRooms();
  guard();
  return true;
}

/**
 * A delivery or read receipt collected from the mailbox.
 *
 * The mailbox crypto already proved WHO sent it; the room check below is the
 * same rule the live path applies - a receipt is only meaningful for a
 * message living in the DM room derived from that sender's DID.
 */
export async function deliverMailboxReceipt(
  senderDid: string,
  envelope:
    | { type: "ack"; messageId: string }
    | { type: "read"; messageIds: string[] }
): Promise<void> {
  const ids =
    envelope.type === "ack" ? [envelope.messageId] : envelope.messageIds;
  const acceptable = await _receiptsForDmWith(senderDid, ids);
  if (!acceptable.length) return;
  for (const id of acceptable) {
    applyMessageStatus(id, envelope.type === "ack" ? "delivered" : "read");
  }
  if (envelope.type === "read") await _cascadeReadAcks(senderDid, acceptable);
}

/** Deposit a receipt for a peer who is not on a stream - the mailbox path,
 *  where there is no peerId to reply on at all. */
function _depositDmReceipt(senderDid: string, envelope: Uint8Array): void {
  depositDmReceipt(senderDid, envelope).catch(() => {});
}

function _handleDmChat(
  peerId: string,
  senderDid: string,
  envelope: { payload: DmPayload },
  channelRoom: string,
): void {
  const guard = captureDmOwnership();
  void dmConversationCodeAsync(senderDid).then((expected) => {
    guard();
    if (expected !== channelRoom || !_transport.isRoomPeer(channelRoom, peerId)) return;
    if (!envelope.payload.reaction) clearTyping(channelRoom, senderDid);
    return _handleDmChatAsync(peerId, senderDid, envelope);
  }).catch(console.error);
}

function _handleDmChatAsync(
  peerId: string,
  senderDid: string,
  envelope: { payload: DmPayload },
  /**
   * This arrived from the relay mailbox, so `peerId` is the sender's DID
   * standing in for a stream that does not exist. Passed explicitly rather than
   * inferred from `peerId === senderDid`: that coincidence is not a contract,
   * and getting it wrong emits a user-visible error.
   */
  viaMailbox = false
): Promise<void> {
  const guard = captureDmOwnership();
  return (async () => {
    // Soft-blocked, or written while they were: refused, and from the
    // mailbox acked away rather than kept for later - not stored, not
    // answered with a receipt. The list is read first: the mailbox collector
    // starts beside connect(), and a DM it drained before the list was read
    // was let in and acked away.
    if (!_ephemeralSession) {
      await loadBlocks().catch(() => {});
      guard();
    }
    if (dmRefusedAt(senderDid, envelope.payload.ts)) return;
    // Same binding verifyIncoming applies to room rows: a DM peer cannot file
    // a row under an id someone else's message was bound to.
    if (!messageIdAllowedFor(envelope.payload.id, senderDid)) return;
    const wireTs = envelope.payload.ts;
    const wireLamport = envelope.payload.lamport;
    // Preserve assigned logical values on every device, irrespective of its
    // clock. Legacy envelopes without a counter use their original timestamp
    // deterministically, never this receiver's arrival time.
    const lamport = wireLamport ?? wireTs;
    // Everything that can refuse this message is checked before the
    // conversation is made. A new one (a stranger's request above all) used
    // to be stored first, so a refused message - a lamport past what the
    // clock takes, an id we already hold - left an empty request behind.
    const expected = await dmConversationCodeAsync(senderDid);
    guard();
    if (!expected || !remoteLamportAllowed(expected, lamport)) return;
    // A message we already hold has nothing new to store: it is answered in
    // a conversation we have, never one made for it.
    const held = (await messageClearFieldsByIds([envelope.payload.id])).size > 0;
    const existed = await dmRoomExists(senderDid);
    guard();
    if (held && !existed) return;
    const roomCode = await ensureDmRoomForPeer(peerId, undefined, { unsolicited: true });
    guard();
    if (!roomCode) {
      // No room for a new conversation now: the requests, or this session's
      // new conversations, are full. The mailbox copy stays there for a
      // later collect, instead of being acked away as if it had arrived.
      if (viaMailbox) throw new Error("No room for a new conversation");
      return;
    }

    const reaction = envelope.payload.reaction;
    const edit = envelope.payload.edit;
    // Timestamp sanitization affects display only, never the sequence stored
    // in sync/read watermarks. Old envelopes may carry epoch-sized counters.
    const ts =
      Number.isSafeInteger(wireTs) &&
      wireTs > 0 &&
      wireTs <= Date.now() + MAX_DM_LAMPORT_SKEW
        ? wireTs
        : Date.now();
    const msg: Message = {
      id: envelope.payload.id,
      roomCode,
      senderId: senderDid,
      senderName: resolveDmDisplayName(peerId),
      timestamp: ts,
      // The sender's assigned lamport keeps both sides' copies (and their
      // sync watermarks) identical; older clients omit it.
      lamport,
      type: reaction
        ? MessageType.Reaction
        : edit
          ? MessageType.Edit
          : envelope.payload.replyTo
            ? MessageType.Reply
            : MessageType.Text,
      // A reaction's text is only the compatibility shim for old clients.
      content: reaction ? "" : envelope.payload.text,
      // Same cap as every other receive path. This one builds the Message by
    // hand instead of going through wireToMessage, so it has to apply the
    // bound itself or a DM peer can persist a multi-megabyte "quote" per
    // message in the recipient's store.
    replyTo: edit ? undefined : boundReplyTo(envelope.payload.replyTo),
      reactionTo: reaction?.to ?? edit?.to,
      // Same reasoning as the bound beside it: this path builds the Message
      // by hand rather than through wireToMessage, so it applies the emoji
      // cap itself or a DM peer can store a megabyte "emoji" per reaction.
      reactionEmoji: boundReactionEmoji(reaction?.emoji),
      reactionOp: reaction?.op,
      attachments: [],
      status: "delivered",
    };

    observeLamport(roomCode, lamport);
    // A message request is told nothing back until it is accepted: no
    // delivered tick and no read receipt (sendDmReadAcks holds the rest).
    // The ack gave a stranger who knew only our DID the times this device
    // was running, and answered every replay of the same message again.
    const request = await dmRequestPending(roomCode);
    guard();
    // No stream to reply on when the DM came out of the mailbox. Calling
    // send() with a DID makes peerIdFromString throw inside libp2p, and
    // that surfaces as a `stream-open-failed` toast the user reads as a
    // real error - up to two per collected DM. So the receipt goes back
    // through the mailbox instead of being dropped: waiting for the two
    // of you to be online together is exactly what the mailbox exists to
    // avoid, and the ticks stayed at "sent" forever meanwhile.
    const answer = (receipt: Uint8Array) => {
      if (request) return;
      if (viaMailbox) _depositDmReceipt(senderDid, receipt);
      else _transport.sendRoom(peerId, roomCode, receipt).catch(() => {});
    };
    // Against storage, not the on-screen list: that list holds whichever
    // conversation is open, so a redelivered message was only recognised
    // as a duplicate when you happened to be looking at that DM.
    let readSent = false;
    if (!(await getMessage(msg.id))) {
      guard();
      await putMessage(msg, guard);
      // Without a watermark row a DM digest carries an empty map on both
      // sides and _handleDigest concludes nothing is missing - DM history
      // had no sync-repair at all.
      await setWatermark(msg.roomCode, msg.senderId, msg.lamport, guard);
      await refreshDmRooms();
      guard();
      transportState.dmVersion += 1;
      const activeDid = peerIdToDid(transportState.activeDmPeerId ?? "");
      const isViewingThisDm =
        transportState.chatMode === "dm" &&
        (activeDid === senderDid || activeDid === peerId);
      // Reactions are filtered inside the funnel, same rule as rooms.
      if (!viaMailbox) _noteLiveCallStart(msg);
      // A mailbox batch collapses into one notification instead of one per DM.
      _announceMessage(msg, { viaMailbox, live: !viaMailbox });
      // The floating panel is a second place this conversation can be on
      // screen, and it can be showing it while the pane behind shows another
      // room entirely. Keyed on the room code, so this is a no-op otherwise.
      appendToDmPanel(msg);
      // The pane's array belongs to the conversation the pane is on. Appending
      // to it because the PANEL is showing this DM is how a message ends up
      // filed under the wrong conversation.
      if (isViewingThisDm) {
        transportState.messages = appendSorted(transportState.messages, msg);
      }
      // The floating panel is the one surface the pane's markSeen() never
      // covers, so a message it is showing gets its read receipt here. The
      // pane's own conversation is left to markSeen(), which runs when the
      // list changes and again when the page comes back, and which is the
      // only place that knows the page is actually on screen: a DM that
      // landed while the tab was hidden or the phone was in a pocket used
      // to go straight to "read".
      const onScreen =
        typeof document === "undefined" ||
        document.visibilityState === "visible";
      if (onScreen && !isViewingThisDm && dmPanelIsShowing(roomCode)) {
        readSent = true;
        await markRoomSeen(roomCode, msg.lamport, guard);
        guard();
        const roomIndex = roomsStore.dmRooms.findIndex(
          (r) => r.roomCode === roomCode
        );
        if (roomIndex !== -1) {
          roomsStore.dmRooms[roomIndex] = {
            ...roomsStore.dmRooms[roomIndex],
            lastSeenLamport: Math.max(
              roomsStore.dmRooms[roomIndex].lastSeenLamport ?? 0,
              msg.lamport
            ),
          };
        }
        await refreshDmRooms();
        guard();
        transportState.dmVersion += 1;
        answer(encodeDmReadEnvelope([envelope.payload.id]));
      }
    } else if (!existed) {
      // Held after all: another conversation's copy of the same id was
      // stored while this one was being made (texts carrying one legacy id
      // at once, from as many minted identities). The conversation made
      // for this copy keeps nothing, so it is undone and costs this session
      // nothing (MAX_UNSOLICITED_DMS). Left, it was an empty request that
      // nothing listed, still charged.
      await dropDmIfEmpty(roomCode);
      guard();
    }

    // A read outranks an ack on the sender's side, so when one just went
    // out the ack would only cost a second mailbox deposit.
    guard();
    if (readSent) return;
    answer(encodeDmAckEnvelope(envelope.payload.id));
  })();
}

/**
 * Do we have any reason to talk about this infoHash? A live transfer, or an
 * attachment row from a message we hold. Used to refuse file signals for
 * hashes we never asked about.
 */
/** Messages whose attachment rows are being checked or written right now. */
const _ensuringAttachmentRows = new Set<string>();

/** The tail of each peer's file-signal chain; see the __file_signal branch. */
const _fileSignalQueue = new Map<string, Promise<void>>();

async function _haveFileFor(infoHash: string): Promise<boolean> {
  if (transportState.fileTransfers.has(infoHash)) return true;
  const rows = await getAttachmentsByInfoHash(infoHash).catch(() => []);
  return rows.length > 0;
}

/**
 * Whether a connected peer is a member of any room we have joined, DIDs
 * checked against the room's stored participant list. DM rooms are joined
 * through the same _transport.joinRoom() path as shared rooms (see
 * joinPhonebookDmRooms), so an open DM's counterparty passes this too -
 * there is no separate DM case to special-case.
 */
async function _peerSharesRoomWithUs(peerId: string): Promise<boolean> {
  // Live membership first, and it is the symmetric one: the relay attests who
  // is in each room (roomPeers), true the moment a peer joins and before they
  // have posted anything, which is what the other inbound gates in this file
  // already key off. The persisted participant list only fills in once a peer
  // sends a signed message, so a peer who joined a room purely to receive a
  // large image is not in it yet - gating a file signal on that list alone
  // dropped their WebRTC handshake and stalled the transfer at zero peers (the
  // over-512 KB path; inline attachments ride inside the message and were
  // never affected).
  for (const roomCode of _transport.rooms()) {
    if (_transport.isRoomPeer(roomCode, peerId)) return true;
  }
  // Fallback by DID: a member we know from history even if the live room
  // subscription has not surfaced them yet (a reopened DM, a just-restored
  // room).
  const did = _peerIdToDid.get(peerId);
  if (!did) return false;
  for (const roomCode of _transport.rooms()) {
    const participants = await getRoomParticipants(roomCode);
    if (participants.includes(did)) return true;
  }
  return false;
}

_transport.on("message", (peerId, data, room) => {
  let guard: () => void;
  try { guard = captureDmOwnership(); } catch { return; }
  // Before ANY branch: the DM and file-signal paths return early, and a peer
  // we only ever DM with would otherwise read as permanently app-silent -
  // making the repair tick send it a digest every 15s for the lifetime of the
  // connection, the exact busywork the tick promises not to do.
  _lastAppInbound.set(peerId, Date.now());
  if (room?.startsWith("dm-") && _transport.isRoomPeer(room, peerId)) {
    const envelope = parseDmEnvelope(data);
    if (envelope) {
      if (envelope.type === "ack") {
        void _acceptableReceipts(peerId, [envelope.messageId], room)
          .then((ids) => {
            guard();
            for (const id of ids) applyMessageStatus(id, "delivered");
          })
          .catch(() => {});
        return;
      }

      if (envelope.type === "read") {
        void _acceptableReceipts(peerId, envelope.messageIds, room)
          .then((ids) => {
            guard();
            if (!ids.length) return;
            for (const id of ids) applyMessageStatus(id, "read");
            // The reader only acks the page they had loaded; a read at lamport
            // L implies everything we sent before L in that room was read too.
            _cascadeReadAcks(peerId, ids).catch(() => {});
          })
          .catch(() => {});
        return;
      }

      // Handle incoming DM chat message.
      // Until the sender's profile has bound their peerId to a DID we cannot
      // tell which conversation this belongs to: the room code is a hash of
      // the two DIDs. Hold it and replay once the binding lands, rather than
      // filing it in a peerId-derived thread the sender never reads.
      const senderDid = _peerIdToDid.get(peerId);
      if (!senderDid) {
        const pending = _pendingDmByPeer.get(peerId) ?? [];
        if (pending.length < MAX_PENDING_DM_PER_PEER) {
          pending.push({ ...envelope, room });
          _pendingDmByPeer.set(peerId, pending);
        }
        return;
      }
      _handleDmChat(peerId, senderDid, envelope, room);
      return;
    }
  }

  try {
    const decoded = decode(data);
    if (!acceptsRoomScope(decoded, room)) return;
    if (isFileSignalWireMessage(decoded)) {
      if (decoded.payload.kind === "file-seeder") {
        // Unsolicited: a file-seeder is a direct send, not tied to a room or
        // a signed message, so ANY connected peer could otherwise plant an
        // infoHash/mime claim for us to fetch. Only a peer that actually
        // shares a room with us (a DM room counts - see _peerSharesRoomWithUs)
        // gets remembered as a seeder, and it is bounded per peer in
        // webtorrent.ts. Fetching is stricter still: auto-download only a
        // file we already hold a message for. The seeder is still recorded
        // for unknown hashes because peers announce their inventory on
        // connect, before we have opened the room the file belongs to.
        const file = decoded.payload.file;
        fileRoomForPeer(peerId, file.infoHash, room)
          .then(async (shared) => {
            if (!shared) return;
            const stored = (await getAttachmentsByInfoHash(file.infoHash, { skipBytes: true })).find(a => a.roomCode === shared);
            if (!stored || !acceptsFileDescriptors(shared, [stored])) return;
            // The signed stored message owns the descriptor, not a seeder's
            // unsigned inventory announcement (which may substitute its key).
            _fileTransport.registerSeeder(stored, peerId);
            if (
              shouldAutoDownload(stored.mimeType, stored.size) &&
              transportState.fileTransfers.has(file.infoHash)
            ) {
              _fileTransport.ensureDownload(stored);
            }
          })
          .catch(() => {});
      } else {
        // The sibling branch above is membership-gated; this one had no gate
        // at all, so any peer that could dial us could open a WebRTC link
        // against us for any infoHash it liked - a full RTCPeerConnection
        // each, out of a global table of 32, from a peer with no business in
        // any of our rooms. Same membership rule, plus: a file signal is only
        // meaningful for a transfer or an attachment we actually hold, so an
        // infoHash we have never heard of buys nothing.
        const signal = decoded.payload;
        // In arrival order, per peer. Each signal awaits its own gate, and
        // the gates do not take equal time (a transfer we track answers from
        // memory, an attachment from IndexedDB) - so an offer could reach
        // the link after the candidates, or after the next attempt's.
        const next = (_fileSignalQueue.get(peerId) ?? Promise.resolve())
          .then(async () => {
            if (!(await fileRoomForPeer(peerId, signal.infoHash, room ?? null))) return;
            _fileTransport.handleSignal(peerId, signal);
          })
          .catch(() => {});
        _fileSignalQueue.set(peerId, next);
        void next.then(() => {
          if (_fileSignalQueue.get(peerId) === next) _fileSignalQueue.delete(peerId);
        });
      }
      return;
    }

    // Before the last-seen write below: that is a read-modify-write of the
    // room record, and typing repeats every few seconds per typer.
    if ((decoded as AnyWireMessage).type === MessageType.Typing) {
      _handleTyping(peerId, decoded as WireTyping, room, guard);
      return;
    }

    // Update last seen for this peer
    const did = _peerIdToDid.get(peerId);
    if (did && room) {
      // Over a protected room's channel, a bound sender IS a member: list
      // them (one rewrite, same as the last-seen update it replaces).
      if (_protectedRoster(room)) _noteAttestedMembers(room, new Map([[did, Date.now()]]));
      else updateParticipantLastSeen(room, did).catch(() => {});
    }

    const msg = decoded as AnyWireMessage;

    switch (msg.type) {
      case MessageType.Profile:
        _handleProfile(peerId, msg, room ?? null);
        break;
      case MessageType.CallPresence: {
        const call = callFromPresence(msg);
        // Epochs only from the call room's own encrypted channel, where we
        // send ours: that is what makes them the sender's own word.
        _handleCallPresence(peerId, call, call && room === call.roomCode ? mediaFromPresence(msg) : null);
        break;
      }
      case MessageType.CallState:
        _handleCallState(peerId, msg);
        break;
      case MessageType.VoiceRedial:
        if (transportState.callRoomCode && _transport.isSecureRoom(transportState.callRoomCode) && room !== transportState.callRoomCode) break;
        _voice.handleRedialRequest(peerId);
        break;
      case MessageType.VoiceSignal:
        if (transportState.callRoomCode && _transport.isSecureRoom(transportState.callRoomCode) && room !== transportState.callRoomCode) break;
        _voice.handleWireSignal(peerId, msg.signal);
        break;
      case MessageType.WatchPresence:
        _handleWatchPresence(peerId, watchedFromWire(msg));
        break;
      case MessageType.RoomName:
        _handleRoomName(msg, room, peerId);
        break;
      case MessageType.ChannelList:
        _handleChannelList(msg, room, peerId);
        break;
      case MessageType.PluginEphemeral: {
        // Wire-only ephemeral messages: verify, fold to card state, but never persist.
        // No watermark, lamport, or storage side effects.
        const ephemeralMsg = msg as WirePluginEphemeral;
        if (room === null || !_ephemeralPeerBudget(peerId)) break;
        _verifyIncoming(ephemeralMsg as unknown as WireChatMessage, { room })
          .then((v) => {
            guard();
            if (!v.ok) {
              console.warn(
                "[app] dropped ephemeral plugin message with invalid signature from",
                ephemeralMsg.senderId
              );
              rec(
                ev("app.msg.reject", {
                  peer: peerId,
                  d: { reason: v.reason, wire: "plugin_ephemeral" },
                })
              );
              return;
            }
            // Fold ephemeral into card state. Static imports, not require():
            // require does not exist in the browser bundle and blew up the
            // first time an ephemeral arrived. The flood cap guards RECEIVE
            // too - the sender-side cap is no protection against a peer that
            // means us harm or a buggy build ticking every frame.
            try {
              // Ephemerals are room-scoped by design: one arriving outside
              // a room topic has no authenticated room to bind to, and an
              // unbound fold is exactly the cross-room forgery hole.
              if (room === null) return;
              // Validate BEFORE the flood cap: its key is
              // `${pluginId}|${peerId}` and pluginId came straight off the
              // wire, so a peer varying it got a fresh window per message -
              // the 4-per-second cap constrained nothing except how fast the
              // tracking map grew. Validation bounds the key space to
              // ^[a-z0-9-]{2,32}$, and with it the payload to the 4 KB cap
              // that until now only the SEND side honoured.
              const payload = _parsePluginPayload(
                MessageType.PluginEphemeral,
                ephemeralMsg.content
              );
              const cardId = payload?.cardId;
              if (!payload || !cardId) return;
              // The sender's own window first: a flood must not spend the
              // shared replay set before its cap drops it.
              if (!_checkEphemeralFloodCap(payload.pluginId, peerId)) return;
              if (!liveUpdateAdmission.accept(room, ephemeralMsg.senderDid ?? "",
                peerIdToDid(peerId), ephemeralMsg.id, ephemeralMsg.timestamp)) return;
              void getPlugin(payload.pluginId).then((plugin) => {
                guard();
                if (!plugin) return;
                foldUpdate(cardId, plugin, {
                  id: ephemeralMsg.id,
                  senderId: ephemeralMsg.senderId,
                  senderDid: ephemeralMsg.senderDid,
                  senderName: ephemeralMsg.senderName,
                  lamport: ephemeralMsg.lamport,
                  data: payload.data,
                  ephemeral: true,
                  roomCode: room,
                });
              }).catch(() => {});
            } catch (err) {
              console.warn("[app] failed to fold ephemeral update:", err);
            }
          })
          .catch(() => {});
        break;
      }
      case MessageType.JoinRoom:
        _handleJoinRoom(peerId, msg.peerId, room);
        break;
      case MessageType.LeaveRoom:
        _handleLeaveRoom(peerId, msg.peerId, room);
        break;
      case MessageType.RoomUsersSync:
        _handleRoomUsersSync(peerId, msg, room);
        break;
      case MessageType.SyncDigest:
        _handleDigest(peerId, msg.roomCode, msg.watermarks, msg.nonce).catch(() => {});
        break;
      case MessageType.SyncBatch:
        if (room?.startsWith("dm-") && msg.roomCode === room) {
          _inDmSyncOrder(peerId, room, guard, () => _handleDmBatch(peerId, msg.roomCode, msg));
          break;
        }
        // The order travels with the frame, as it does for a DM: without it
        // a current build's push reads as an older build's, so it claims
        // nothing until it is whole and is answered with claims that hide
        // whatever it did not deliver (sync-inbound.ts).
        _handleSyncBatch(
          msg.roomCode,
          msg.messages,
          peerId,
          msg.live === true,
          { batchIndex: msg.batchIndex, totalBatches: msg.totalBatches, order: msg.order }
        ).catch(() => {});
        break;
      case MessageType.SyncComplete:
        if (room?.startsWith("dm-") && msg.roomCode === room) {
          _inDmSyncOrder(peerId, room, guard, () => _handleSyncComplete(peerId, msg.roomCode));
          break;
        }
        _handleSyncComplete(peerId, msg.roomCode);
        break;
      case MessageType.SyncNone: {
        // The peer's answer to a digest of ours: no push is coming, so the
        // room need not wait for one. Only ever ends what we asked that peer,
        // and only as the answer to the latest digest we sent it: the nonce
        // that digest carried, echoed. Every build that sends SyncNone does.
        const nonce = msg.nonce;
        if (typeof msg.roomCode !== "string" || typeof nonce !== "number") break;
        if (room?.startsWith("dm-") && msg.roomCode === room) {
          _inDmSyncOrder(peerId, room, guard, () => _inboundPushes.answered(peerId, msg.roomCode, nonce));
          break;
        }
        _inboundPushes.answered(peerId, msg.roomCode, nonce);
        break;
      }
      case MessageType.Text:
      case MessageType.Reply:
      case MessageType.Reaction:
      case MessageType.File:
      case MessageType.PluginCard:
      case MessageType.PluginUpdate:
      case MessageType.CallEvent:
      case MessageType.Edit:
        // A bare chat message is only legitimate over a room's pubsub topic
        // (room !== null). The same message type arriving over a direct
        // stream (room === null) would otherwise be stamped with whatever
        // room the receiver has open - letting any connected peer inject
        // forged history into a room they never joined. Drop it.
        if (room === null) {
          console.warn(
            "[app] dropped direct-stream chat message from",
            msg.senderId
          );
          break;
        }
        // The message replaces its author's dots. Not a reaction or a plugin
        // update: neither is what they were typing. On arrival, not after the
        // async verify, which could otherwise wipe a burst they started
        // since. The channel peer is the author (rooms never forward), and
        // clearing their own dots is nothing a "stopped" frame could not do.
        if (
          msg.type !== MessageType.Reaction &&
          msg.type !== MessageType.PluginUpdate &&
          msg.type !== MessageType.Edit
        ) {
          const author = _peerIdToDid.get(peerId);
          // In the channel it says it was written in; a malformed tag is
          // refused by the verify below, and clearing dots harms nothing.
          const written = typeof msg.channel === "string" ? msg.channel : "";
          if (author) clearTyping(typingKey(room, written), author);
        }
        _verifyIncoming(msg, { room })
          .then((v) => {
            guard();
            if (v.ok) {
              _handleChatMessage(msg, room, peerId).catch(() => {});
              return;
            }
            console.warn(
              "[app] dropped message with invalid signature from",
              msg.senderId
            );
            rec(
              ev("app.msg.reject", {
                peer: peerId,
                d: { reason: v.reason, wire: msg.type },
              })
            );
          })
          .catch(() => {});
        break;
    }
  } catch (e) {
    console.warn("[app] message decode failed", e, data);
  }
});

// ── Public API ────────────────────────────────────────────────────────────────

const CONNECT_RETRY_BASE_MS = 3_000;
const CONNECT_RETRY_MAX_MS = 30_000;
let _connectRetryDelay = CONNECT_RETRY_BASE_MS;
let _connectRetryTimer: ReturnType<typeof setTimeout> | null = null;

function _scheduleConnectRetry(): void {
  if (_connectRetryTimer) return;
  _connectRetryTimer = setTimeout(() => {
    _connectRetryTimer = null;
    // Stop retrying if the identity got locked in the meantime
    try {
      requireSession();
    } catch {
      return;
    }
    connect().catch(() => {});
  }, _connectRetryDelay);
  _connectRetryDelay = Math.min(_connectRetryDelay * 2, CONNECT_RETRY_MAX_MS);
}

const _nodeLockEvents = {
  onWaiting: (waiting: boolean) => {
    transportState.nodeHeldElsewhere = waiting;
    rec(ev("session.node", { d: { state: waiting ? "waiting" : "held" } }));
  },
  onRelease: () => _stepDown(),
};

/**
 * Another tab of this profile asked for the node: tear ours down and queue
 * behind it, so the seat comes back here when that tab goes. The room on
 * screen stays as it is; connect() rejoins every saved room on the way back.
 */
function _stepDown(): void {
  rec(ev("session.node", { d: { state: "stepdown" } }));
  leaveCall();
  _transport.disconnect();
  transportState.relayConnected = false;
  transportState.connected = false;
  connect().catch(() => {});
}

/**
 * A quick page (/qc) runs this whole stack beside a tab that may already be
 * running it for the user's real account. It must therefore NOT take the one
 * node seat, and must not connect under the device key - see session-key.ts.
 * Set before the first connect(); there is no way back within a page.
 */
let _ephemeralSession = false;

export function useEphemeralSession(): void {
  _ephemeralSession = true;
}

export async function connect() {
  // The flag is not proof. A page restored from the back-forward cache, or a
  // tab the browser froze, keeps relayConnected === true over a node that is
  // gone - and this early return then made "Reconnect" (and every joinRoom)
  // a no-op for the rest of the session. Ask the transport, not the mirror.
  if (transportState.relayConnected && _transport.p2pNode) return;
  // Post-unlock, so sealed profile rows are readable now.
  _hydratePeerProfileMeta();
  _hydratePeerRoomProfiles();
  // Fetch fresh short-lived TURN credentials for this session (best-effort;
  // falls back to bundled ICE servers if the relay doesn't issue them).
  refreshTurnCredentials().catch(() => {});
  // And the noise-suppression worklet for its first call, in idle time. A
  // page restored from the back-forward cache reconnects while locked too.
  if (identityStore.isUnlocked) warmWorkletWhenIdle();
  if (_connectPromise) {
    await _connectPromise;
    return;
  }

  _connectPromise = (async () => {
    try {
      // One node per browser profile: a second tab of the same profile would
      // share this peerId and the two would starve each other (node-lock.ts).
      // Waits here, for as long as it takes, when another tab has the seat.
      // An ephemeral session has a peerId of its own, so it neither needs the
      // seat nor may take it from the tab running the user's account.
      // False when the tab stopped wanting the seat while it waited (it
      // locked): no node, and nothing to retry until the next connect().
      if (!_ephemeralSession && (await acquireNodeLock(_nodeLockEvents)) === false) return;
      // A launch from the saved configuration may still be reading the
      // served one, and the node keeps the relay it starts with: give that
      // read a second, or a moved relay is dialled where it used to be.
      await configSettled(1000);
      // The block list before the first frame: a blocked person's DM that
      // arrived ahead of it would otherwise be let in. An ephemeral session
      // has no store of its own to read one from.
      if (!_ephemeralSession) await loadBlocks().catch(() => {});
      // This device's own libp2p key, NOT the identity key: two devices on the
      // same account would otherwise share a peerId and never connect.
      await _transport.connect(
        _ephemeralSession ? quickSessionSeed() : deviceKeySeed()
      );
      transportState.relayConnected = true;
      transportState.error = null;
      _connectRetryDelay = CONNECT_RETRY_BASE_MS;
      joinPhonebookDmRooms().catch(() => {});
      _joinSavedRooms().catch(() => {});
    } catch (err) {
      transportState.error = err instanceof Error ? err.message : String(err);
      transportState.relayConnected = false;
      _scheduleConnectRetry();
    } finally {
      _connectPromise = null;
    }
  })();

  await _connectPromise;
}

/**
 * Subscribe every room we have saved, not just the one that gets opened.
 *
 * Only DM rooms were re-subscribed on connect, so a chat room stayed unjoined
 * until the user clicked into it - and until then _handleDigest and
 * _handleSyncBatch both early-return for it (they refuse a room we have not
 * joined) and pubsub does not deliver it at all. Whether your history caught
 * up therefore depended on the OTHER side happening to have that room open.
 * The background reconcile in the repair tick already rotates over
 * _transport.rooms(), so this is what it was always meant to iterate.
 */
async function _joinSavedRooms(): Promise<void> {
  const rooms = await getAllRooms();
  // Subscribe FIRST. The participant sweep below is a sequential IDB pass
  // over every saved room, and running it ahead of the joins meant the whole
  // pass happened unsubscribed: gossip for those rooms was not delivered,
  // the relay had not been told we were in them, and no peer in them could
  // be dialled. Nothing about the sweep needs to precede a subscription.
  for (const room of rooms) {
    // DMs are handled by joinPhonebookDmRooms, which derives the room code
    // from the DID rather than trusting a stored one.
    if (isLegacyArchive(room.roomCode)) continue;
    // A message request is joined when its sender turns up again (their
    // introduction) or the user opens it - never just for starting up.
    if ((room as DMRoom).request === true) continue;
    // Other DMs below, and not every one of them: see joinSavedDms.
    if (room.type === "dm") continue;
    try {
      joinStoredRoom(_transport, room.roomCode, room);
    } catch {
      // One damaged invitation must not prevent other rooms reconnecting.
      // Never include the record or secret in diagnostics.
      console.warn("[room] skipped a saved room with an invalid invitation");
    }
  }
  await joinSavedDms(rooms).catch(() => {});
  // Not awaited in the join order any more: housekeeping, once per session.
  // Empty requests first: the sweep rewrites every room record, and a
  // rewrite racing a delete puts the record back.
  void pruneEmptyDmRequests(rooms)
    .catch(() => {})
    .then(() => _sweepInactiveParticipants(rooms));
}

/**
 * Members not seen in 30 days are removed, so the participant list does not
 * grow unbounded. Runs in the background after the joins.
 */
async function _sweepInactiveParticipants(
  rooms: { roomCode: string }[]
): Promise<void> {
  for (const room of rooms) {
    if (isLegacyArchive(room.roomCode)) continue;
    const removed = await cleanupInactiveParticipants(room.roomCode).catch(
      () => []
    );
    // Count only. This logged the room code and the participant DIDs, and a
    // room code is the room's entire membership secret - a console line is
    // exactly the sort of place it leaks out of (screenshots, bug reports,
    // an extension reading console output).
    if (removed.length > 0) {
      console.log("[room] removed", removed.length, "inactive participant(s)");
    }
  }
}

/**
 * Two rapid conversation switches race their awaits; only the LAST requested
 * open may touch view state. Each open claims a token and checks it after
 * every await - the loser bails without writing (and without acking).
 */
let _openRun = 0;
export function beginConversationOpen(): () => boolean {
  const run = ++_openRun;
  return () => run === _openRun;
}

export async function joinRoom(roomCode: string): Promise<boolean> {
  if (roomCode.startsWith("r2_")) {
    throw new Error("Import the invitation before opening the room.");
  }
  const stillCurrent = beginConversationOpen();
  if (isLegacyArchive(roomCode)) {
    const saved = await getRoom(roomCode);
    if (!stillCurrent()) return false;
    if (!saved || saved.roomSecret) throw new Error("Legacy archive unavailable");
    if (transportState.roomCode) _syncView.drop(transportState.roomCode);
    transportState.roomCode = roomCode;
    transportState.roomName = saved.name;
    transportState.messages = [];
    transportState.roomUsers = [];
    transportState.connected = false;
    transportState.connecting = false;
    transportState.error = null;
    transportState.chatMode = "room";
    transportState.activeDmPeerId = null;
    await _loadHistory(roomCode, stillCurrent);
    if (!stillCurrent()) return false;
    await hydrateLegacyAttachments(roomCode, stillCurrent);
    return stillCurrent();
  }
  // Before the relay wait too: the chat view's overlay reads this, and a
  // room opened while the relay was still dialling showed no sign of it.
  transportState.connecting = true;
  if (!transportState.relayConnected) {
    await connect();
  }

  if (!stillCurrent()) return false;
  if (!transportState.relayConnected) {
    transportState.error = "Transport not connected to relay";
    transportState.connecting = false;
    return false;
  }

  transportState.error = null;
  try {
    // Claim the room before the awaits, not after. Everything that routes an
    // incoming message compares against transportState.roomCode, so during the
    // gap a message for the room being opened was dropped from the view, and -
    // worse - a message for the room being LEFT still matched and was appended
    // into the freshly loaded list. Clear the outgoing room's messages with it
    // so nothing from the old conversation is on screen under the new name.
    if (transportState.roomCode) _syncView.drop(transportState.roomCode);
    transportState.roomCode = roomCode;
    transportState.messages = [];
    // The roster too: the union below keeps whoever announces themselves
    // for THIS room during the awaits, but without this reset it also kept
    // the room just left, so switching rooms never changed the member list.
    transportState.roomUsers = [];
    // The room's card states are NOT cleared here: every fold keeps them
    // current, and rebuilding each card on screen per entry is what let one
    // member's pile of cards stall everyone's room open. Removing the room
    // (removeRoomCompletely) drops them.
    await _loadHistory(roomCode, stillCurrent);
    // Background, one decrypt pass for blob URLs AND re-seeding: awaiting
    // this froze every room open for as long as its images take to decrypt
    // and re-hash - the messages are on screen, pictures pop in after.
    void _hydrateAndSeedAttachments(roomCode).catch((err) =>
      console.warn("[room] attachment hydrate/seed failed:", err)
    );
    if (!stillCurrent()) return false;
    const savedRoom = await getRoom(roomCode);
    if (!stillCurrent()) return false;
    joinStoredRoom(_transport, roomCode, savedRoom);
    transportState.connected = true;
    transportState.chatMode = "room";
    transportState.activeDmPeerId = null;
    transportState.connecting = false;
    transportState.roomCode = roomCode;
    transportState.roomName = "";
    transportState.peers = _transport.peers();
    const selfDid = identityStore.did ?? _transport.selfId();
    const savedParticipants = await getRoomParticipants(roomCode);
    const participants = new Set(savedParticipants);
    participants.add(selfDid);
    if (!stillCurrent()) return false;
    transportState.roomUsers = [
      ...new Set([...transportState.roomUsers, ...participants]),
    ];
    await addRoomParticipant(roomCode, selfDid);
    // Seeding already runs in the background via _hydrateAndSeedAttachments
    // above - a second awaited decrypt-everything pass here was half the
    // reason opening a picture-heavy room hung the app.
    await _broadcastProfile();
    _broadcastJoinRoom();
    // Ask the peers we are ALREADY connected to for this room's history. The
    // digest only went out when a NEW peer connected, so joining a room while
    // the connections were already up pulled nothing and the room looked empty
    // until a reload rebuilt every connection.
    for (const pid of _transport.peers()) {
      _sendDigest(pid).catch(() => {});
    }
    return true;
  } catch (err) {
    // Roll back the partial join: _transport.joinRoom() already subscribed the
    // gossipsub topic and we flipped transportState to "in this room" before
    // the awaits that threw. Leaving that half-state makes the room look
    // joined-but-errored. Undo it.
    _transport.leaveRoom(roomCode);
    transportState.connected = false;
    transportState.roomCode = null;
    transportState.roomName = "";
    transportState.error = err instanceof Error ? err.message : String(err);
    transportState.connecting = false;
    throw err;
  }
}

export function getRoomUsers(): string[] {
  return transportState.roomUsers;
}

/**
 * Remove a room COMPLETELY: say goodbye, stop listening, hang up if the call
 * lives there, and delete the history. Works whether or not the room is on
 * screen - removing a background room used to leave the transport subscribed,
 * so incoming traffic quietly re-stored messages for a room that no longer
 * existed, and a call held in it just kept going.
 */
export async function removeRoomCompletely(roomCode: string): Promise<void> {
  if (!roomCode) return;
  // As in _leaveCurrentRoom, and it matters more here: an in-flight join
  // resolving after the delete would resurrect the room as a live
  // subscription that quietly stores messages again.
  beginConversationOpen();
  const selfDid = identityStore.did ?? _transport.selfId();
  if (selfDid && _transport.rooms().includes(roomCode)) {
    // Before unsubscribing, or the broadcast no-ops and nobody sees us leave.
    await _transport
      .broadcast(
        encode({ type: MessageType.LeaveRoom, peerId: selfDid }),
        roomCode
      )
      .catch(() => {});
  }
  _transport.leaveRoom(roomCode);
  if (transportState.callRoomCode === roomCode) leaveCall();
  if (transportState.roomCode === roomCode) {
    transportState.roomCode = null;
    transportState.roomName = "";
    transportState.roomUsers = [];
    transportState.messages = [];
    transportState.connected = false;
  }
  await removeRoom(roomCode);
  // Its cards' states go with it: joined again, it starts from what is stored.
  clearCardStates(roomCode);
  const scoped = new Map(transportState.peerRoomProfiles);
  scoped.delete(roomCode);
  transportState.peerRoomProfiles = scoped;
}

export function leaveRoom(): void {
  void _leaveCurrentRoom();
}

/**
 * Leave the room on screen and nothing else.
 *
 * This used to stop the libp2p node outright and wipe every peer, name, avatar
 * and file transfer: leaving one room of several took down the rooms you were
 * staying in, the call you were on and any transfer in flight, and the app
 * only looked right again after a reload.
 */
async function _leaveCurrentRoom(): Promise<void> {
  // Claim the conversation token. Only joinRoom and openDmConversation did,
  // so a join still awaiting _loadHistory would finish AFTER this and put the
  // room back: re-set roomCode, re-subscribe the topic, re-add the
  // participant. Leaving is a conversation change like any other.
  beginConversationOpen();
  const roomCode = transportState.roomCode;
  if (!roomCode) return;
  if (isLegacyArchive(roomCode)) {
    transportState.roomCode = null;
    transportState.roomName = "";
    transportState.messages = [];
    transportState.roomUsers = [];
    transportState.connected = false;
    return;
  }
  const selfDid = identityStore.did ?? _transport.selfId();
  if (selfDid) {
    // Await the publish: unsubscribing right after would drop the message and
    // nobody would ever see you leave.
    await _broadcastLeaveRoom().catch(() => {});
    removeRoomParticipant(roomCode, selfDid).catch(() => {});
  }
  _transport.leaveRoom(roomCode);
  // Only hang up if the call is in the room being left.
  if (transportState.callRoomCode === roomCode) leaveCall();

  transportState.roomCode = null;
  transportState.roomName = "";
  transportState.roomUsers = [];
  transportState.messages = [];
  transportState.connected = false;
  transportState.chatMode = "room";
  transportState.activeDmPeerId = null;
}

/** Full teardown: everything goes, including the libp2p node. */
export function disconnectTransport(): void {
  _disconnectWithoutBroadcasting();
}

function _disconnectWithoutBroadcasting(): void {
  beginConversationOpen();
  _syncView.clear();
  rec(ev("session.end"));
  for (const transfer of transportState.fileTransfers.values()) {
    if (transfer.blobURL) URL.revokeObjectURL(transfer.blobURL);
  }
  // Clear the file transport's internal maps too - it's a session-long
  // singleton, so without this its stale (revoked) blobURLs get replayed on
  // rejoin and revoke freshly-hydrated ones. Keeps the client alive for reuse.
  _fileTransport.resetTransfers();
  leaveCall();
  _transport.disconnect();
  releaseNodeLock();
  stopTelemetryTaps();
  _peerIdToDid.clear();
  _roomProfilePeers.clear();
  // Our decrypted avatar and banner live on in the encoded frames, and who
  // was delivered them belongs to the session that just ended.
  _profileFrames.clear();
  _profileEcho.clear();
  _pendingMoveClaims.clear();
  clearCardStates();
  // The search corpus is decrypted message text; it dies with the session
  // for the same reason card states do.
  clearSearchCorpus();
  // Session-only plugin surfaces die with the session - a signout to another
  // identity must not inherit the previous identity's private cards.
  clearLocalCards();
  clearPluginErrors();
  // Pending plugin questions die as declines with it.
  clearPluginConfirms();
  transportState.peerDidVersion += 1;
  // disconnect() fully stops and nulls the libp2p node, so the relay
  // connection is gone too. Without clearing this flag, connect()/joinRoom()
  // short-circuit on the stale `relayConnected === true` and never rebuild
  // the node - reconnect stays broken until a full page reload.
  transportState.relayConnected = false;
  transportState.connected = false;
  transportState.roomCode = null;
  transportState.roomName = "";
  transportState.peers = [];
  transportState.provenPeers = new Set();
  transportState.messages = [];
  transportState.participants = new Map();
  transportState.peerNames = new Map();
  transportState.peerAvatars = new Map();
  transportState.peerColors = new Map();
  transportState.peerRoomProfiles = new Map();
  transportState.peerInboxOff = new Set();
  _inboxHeardLive.clear();
  transportState.error = null;
  transportState.callPeerIds = new Set();
  // Who sits in which call and channel was learned over this session's
  // connections: the next session (maybe another identity) starts from none.
  transportState.callPeerRooms = new Map();
  transportState.callPeerVoiceChannels = new Map();
  _callPeerSeen.clear();
  _callPeerMedia.clear();
  // So do the avatars drawn for it.
  forgetStillFrames();
  // Which channel each room was left on is keyed by room code, the room's
  // membership secret: it goes with the session, like the roster above.
  forgetCurrentChannel();
  transportState.pendingTransmissions = new Map();
  transportState.watchingTransmissions = new Map();
  transportState.fileTransfers = new Map();
  // The per-session "already hydrated this room" guard rides on the transfer
  // map staying populated across switches; when the map is wiped, the guard
  // must be too, so the next open rebuilds the blob URLs and seeding.
  _resetAttachmentHydration();
  transportState.callPeerStates = new Map();
  transportState.chatMode = "room";
  transportState.activeDmPeerId = null;
  transportState.micProblem = null;
  // Both belong to the session that just ended: a new identity must not
  // inherit the previous one's undelivered-message notes.
  transportState.dmQueuedP2POnly = new Set();
  // Whose they were is the unlocked session's to know, not the next one's.
  clearBlocksInMemory();
}

onIdentityLock(_disconnectWithoutBroadcasting);

/** Restore ciphertext locally before asking peers, through the same restore
 * as attachment hydration - one decrypt per file however many ask at once. */
export async function restoreFileAttachment(attachment: Attachment): Promise<boolean> {
  const guard = captureSessionGuard();
  const restored = await restoreStoredFile(attachment);
  guard();
  return restored;
}

/** A call card is a DM's, and well-formed; any other row passes. */
function callCardAllowed(wire: WireChatMessage, roomCode: string): boolean {
  return wire.type !== MessageType.CallEvent ||
    (roomCode.startsWith("dm-") && parseCallCard(wire.content) !== null);
}

/**
 * Chat used to ride gossipsub alone, and a publish into a dead or still-forming
 * mesh is silently dropped (allowPublishToZeroTopicPeers) - only the slow
 * digest rotation repaired it, which read as "messages take forever unless I
 * refresh" while profiles stayed instant, because _sendProfile already sends
 * belt-and-braces: the broadcast plus a direct copy per peer. Give chat the
 * same insurance: after the publish, hand each connected peer that is KNOWN to
 * be in the room a one-message SyncBatch. The batch receive path verifies
 * signatures, refuses rooms it has not joined, dedups against storage and the
 * view, and evicts plugin card state.
 *
 * In a protected room the "broadcast" is no publish at all: it is one send
 * per member over that member's verified room channel, the same ordered
 * channel the direct copy would take. So a member it reached got the message
 * twice and verified it twice, for nothing. The copy now goes only to
 * members the broadcast did not reach - a roster member whose channel is not
 * verified yet, which sendRoom opens.
 *
 * Membership-gated on purpose: the roomCode is the room's join secret, and
 * roomUsers holds the DIDs that already possess it. A connected-but-unbound
 * peer gets no copy - gossip and sync still cover them.
 */
function _broadcastChatWire(wire: WireChatMessage, roomCode: string): boolean {
  const payload = encode(wire);
  _transport.broadcast(payload, roomCode);
  // The broadcast picks its members synchronously, as it starts, so this is
  // exactly the set it is sending to.
  const reached = new Set(
    roomCode.startsWith("rd2_") ? _transport.peersInRoom(roomCode) : []
  );
  rec(
    ev("app.msg.out", {
      room: refs().roomRef(roomCode),
      d: { bytes: payload.byteLength },
    })
  );
  const batchOf = (w: WireChatMessage) =>
    encode({
      type: MessageType.SyncBatch,
      roomCode,
      messages: [w],
      batchIndex: 0,
      totalBatches: 1,
      // Not history repair: whichever copy of this message lands first is the
      // one that has to announce it, because the publish above is dropped
      // outright when the mesh has no topic peers for the room.
      live: true,
    });
  // DM rooms have no roomUsers roster - the direct copy goes to the one peer
  // the conversation is with (plugin cards and files ride this path too).
  if (roomCode.startsWith("dm-")) {
    void _sendDmBatch(roomCode, wire, batchOf).catch(() => {});
    return false;
  }
  const batch = batchOf(wire);
  const members = new Set(transportState.roomUsers);
  for (const pid of _transport.peers()) {
    if (reached.has(pid)) continue;
    const did = _peerIdToDid.get(pid);
    if (!did || !members.has(did)) continue;
    _transport.sendRoom(pid, roomCode, batch).catch(() => {});
  }
  // "Handed to the network", not "delivered": a node with at least one peer
  // the relay places in this room. With neither, the publish went into a
  // mesh with nobody in it and the message is waiting on the digest - which
  // is what the room path's "sending" clock now says out loud.
  return !!_transport.p2pNode && _transport.peersInRoom(roomCode).length > 0;
}

/** Wire copy with the inline file bytes removed. They are the reason a DM
 *  with a picture blows past the mailbox's largest padding bucket, and the
 *  receiver fetches the file over the torrent either way. */
function _stripInlineFiles(wire: WireChatMessage): WireChatMessage {
  const files = wire.meta?.files;
  if (!files?.some((f) => f.inline)) return wire;
  return {
    ...wire,
    meta: {
      ...wire.meta,
      files: files.map(({ inline: _inline, ...rest }) => rest),
    },
  };
}

/**
 * The DM copy of a chat wire: files, plugin cards and plugin updates.
 *
 * This was a fire-and-forget send to `activeDmPeerId` - the conversation ON
 * SCREEN, which is not necessarily the conversation the message belongs to
 * (a pinned widget's update, or anything sent from the floating panel while
 * the pane shows another room), and nothing at all when the peer was
 * offline. It now gets exactly what a DM text envelope gets: the persisted
 * offline queue, and a sealed copy in the relay mailbox.
 */
async function _sendDmBatch(
  roomCode: string,
  wire: WireChatMessage,
  batchOf: (w: WireChatMessage) => Uint8Array
): Promise<"sent" | "sending"> {
  const guard = captureSessionGuard();
  const peerDid = await dmPeerDidForRoom(roomCode);
  guard();
  if (!peerDid) throw new Error("Cannot send yet: still verifying who this peer is.");
  const batch = batchOf(wire);
  const peerId = didToPeerId(peerDid);
  if (peerId && (await sendDmFrame(peerId, batch, peerDid))) {
    guard();
    applyMessageStatus(wire.id, "sent");
    return "sent";
  }
  // Queued, so the clock stays on the bubble until the flush (or the peer's
  // own digest) says otherwise.
  guard();
  await queueDmMessage(peerDid, batch, wire.id);
  guard();
  // The mailbox copy drops the inline bytes: they exist to save a round trip
  // for a peer who is online, and they are what pushes an ordinary photo
  // past the largest bucket the mailbox will hold.
  const { depositDmToMailbox } = await import("./mailbox.svelte");
  guard();
  const result = await depositDmToMailbox(
    peerDid,
    batchOf(_stripInlineFiles(wire)),
    "batch"
  );
  guard();
  noteMailboxDeposit(wire.id, result);
  // Applied here, not only returned: the broadcast path drops the return
  // value, and sendFile's row was already stored on the clock.
  if (!relayCopyCounts(result, transportState.peerInboxOff.has(peerDid))) return "sending";
  applyMessageStatus(wire.id, "sent");
  return "sent";
}

// A pane can still show A while the transport is loading B's history.
// Refuse the submission before resolving recipients or processing files.
export function requireComposerRoom(expectedRoom: string): void {
  if (
    !expectedRoom ||
    expectedRoom !== transportState.roomCode ||
    expectedRoom.startsWith("dm-") !== (transportState.chatMode === "dm")
  ) {
    throw new Error("Conversation changed. Try again when it finishes opening.");
  }
}

export async function sendMessage(
  text: string,
  options: SendMessageOptions = {}
): Promise<void> {
  if (options.expectedRoom !== undefined) requireComposerRoom(options.expectedRoom);
  requireWritableRoom(transportState.roomCode);
  const assertCurrent = captureSessionGuard();
  if (transportState.chatMode === "dm") {
    await sendDirectMessage(text, { replyTo: options.replyTo, expectedRoom: options.expectedRoom });
    return;
  }
  const roomCode = transportState.roomCode;
  if (!roomCode) throw new Error("Open a conversation before sending");
  // Into the channel open in the room, unless the caller names one (a
  // reaction goes where the message it reacts to is).
  const channel = _sendChannel(roomCode, options.channel);
  // An edit is new text for a message that stays what it was: it never
  // turns into a file.
  const prepared =
    options.type === MessageType.Edit ? { text, files: [] } : prepareOutgoingText(text);
  if (prepared.files.length) {
    await sendFiles(prepared.files, prepared.text, { roomCode, replyTo: options.replyTo, channel });
    return;
  }

  const profile = await getOwnProfile(undefined, { skipBytes: true });
  assertCurrent();
  const senderName = profile?.nickname?.trim() || "Anonymous";
  const myId = identityStore.did ?? _transport.selfId();
  const lamport = await nextMessageLamport(roomCode);
  assertCurrent();

  let msg: Message = {
    id: newMessageId(myId),
    roomCode,
    senderId: myId,
    senderName,
    timestamp: Date.now(),
    lamport,
    type: options.type ?? MessageType.Text,
    content: text,
    ...(channel ? { channel } : {}),
    meta: options.meta,
    attachments: options.attachments ?? [],
    replyTo: options.replyTo,
    reactionTo: options.reactionTo,
    reactionEmoji: options.reactionEmoji,
    reactionOp: options.reactionOp,
  };

  // Sign the message before sending
  msg = signMessage(msg);

  // Same clock a DM gets. A room message sent with no relay - no node, or a
  // room the relay has placed nobody in - went out looking identical to one
  // that landed, and only the digest rotation ever carried it. "sending"
  // says so; _handleDigest promotes it to "sent" once a member's watermark
  // proves they hold it. Set AFTER signing: status is not in the canonical
  // and never rides the wire.
  // Persist before publishing: a storage failure must leave a retryable draft,
  // not a sent message that the composer reports as failed.
  msg.status = "sending";
  await putMessage(msg, assertCurrent);
  await setWatermark(msg.roomCode, msg.senderId, msg.lamport, assertCurrent);
  assertCurrent();
  msg.status = _broadcastChatWire(messageToWire(msg), roomCode)
    ? "sent"
    : "sending";

  // Echo BEFORE the storage writes: seal + two IDB round-trips gated the
  // local echo, which read as send lag - the network send already left.
  _showInView(msg);
  applyMessageStatus(msg.id, msg.status);

  markRoomSeen(msg.roomCode, msg.lamport, undefined, channel).catch(() => {});
  // Fixing a typo in an old message is not news: the room stays where it is.
  if (msg.type !== MessageType.Edit) noteRoomActivity(msg.roomCode, msg.timestamp);
}

/**
 * The channel a message sent now goes into: the one named, else the one
 * open in the room. Never one in a DM. A channel that is not in the room's
 * live list is refused rather than sent into: nobody could see the message.
 */
function _sendChannel(roomCode: string, named?: string): string {
  if (roomCode.startsWith("dm-")) return "";
  const channel = named ?? currentChannelOf(roomCode);
  if (channel && !roomChannel(roomCode, channel)) throw new Error("That channel no longer exists");
  return channel;
}

/**
 * Tell a room we are typing, or that we stopped. Best effort and never
 * queued: a "typing" that arrives late is wrong, not late. DMs go through
 * sendDmTyping, which knows the peer.
 */
export function sendRoomTyping(roomCode: string, typing: boolean, channel = ""): void {
  if (typing && !typingPrefs.sendTyping) return;
  if (roomCode.startsWith("dm-") || !_transport.isSecureRoom(roomCode)) return;
  const frame: WireTyping = { type: MessageType.Typing, typing, ...(channel ? { channel } : {}) };
  void _transport.broadcast(encode(frame), roomCode).catch(() => {});
}

export async function sendReply(text: string, target: Message, expectedRoom = target.roomCode): Promise<void> {
  if (target.roomCode !== expectedRoom) throw new Error("Conversation changed");
  // The same helper the composer preview and the render path use. Building the
  // snapshot by hand here left an image-only target quoting an EMPTY string,
  // which is the bug this fixes - and this is the ordinary text-reply path, so
  // it is the one that matters most. A peer holding the original still renders
  // it correctly (quoted() prefers the held message), but anyone receiving it
  // by backfill, or on a fresh device, has only this snapshot to go on.
  const snapshot = getQuotableText(target);
  await sendMessage(text, {
    expectedRoom: target.roomCode,
    channel: messageChannel(target),
    type: MessageType.Reply,
    replyTo: {
      id: target.id,
      senderName: target.senderName,
      content: snapshot,
    },
  });
}

export async function sendFiles(
  files: File[],
  text = "",
  options: Pick<SendMessageOptions, "replyTo" | "channel" | "expectedRoom"> & { roomCode?: string } = {}
): Promise<void> {
  if (options.expectedRoom !== undefined) requireComposerRoom(options.expectedRoom);
  const roomCode = options.roomCode ?? transportState.roomCode;
  if (options.expectedRoom !== undefined && roomCode !== options.expectedRoom) {
    throw new Error("Conversation changed");
  }
  requireWritableRoom(roomCode);
  if (!roomCode) throw new Error("Open a conversation before sending");
  const channel = _sendChannel(roomCode, options.channel);
  const session = requireSession();
  const assertCurrent = () => {
    if (requireSession() !== session) throw new Error("Identity changed");
  };
  if (roomCode.startsWith("dm-")) {
    const expectedDid = options.expectedRoom === undefined
      ? undefined : dmPeerDid(transportState.activeDmPeerId ?? "");
    const did = await dmPeerDidForRoom(roomCode);
    assertCurrent();
    if (options.expectedRoom !== undefined && (!expectedDid || did !== expectedDid)) {
      throw new Error("DM recipient changed");
    }
    if (!did || await ensureDmRoomForPeer(did) !== roomCode) throw new Error("DM identity unavailable");
    assertCurrent();
    // Answering a message request accepts it, files included.
    await acceptIfDmRequest(roomCode, did);
  }
  if (!_transport.rooms().includes(roomCode)) throw new Error("Not in a room");
  assertCurrent();
  const prepared = prepareOutgoingText(text, files);
  files = prepared.files;
  text = prepared.text;
  if (!files.length) throw new Error("Choose a file to send");
  // Location, camera and dates out of photos and videos before they are
  // encrypted: every file below, its preview and its stored copy, is the
  // stripped one.
  files = await stripMetadataForSend(files);
  assertCurrent();

  const seeded: FileDescriptor[] = [];
  const sourceByInfoHash = new Map<string, File>();
  for (const file of files) {
    assertCurrent();
    const [newSeed] = await _fileTransport.seedEncryptedFiles([file]);
    assertCurrent();
    seeded.push(newSeed);
    sourceByInfoHash.set(newSeed.infoHash, file);
  }

  const messageId = newMessageId(identityStore.did ?? _transport.selfId());
  const attachmentIds: string[] = [];
  const createdAt = Date.now();
  // Measured here and carried with the announce so a receiver can reserve
  // the space before the bytes arrive. The sender is the only party who has
  // the file early enough for this to be worth anything.
  const dimsByHash = new Map<string, { width: number; height: number }>();

  for (let i = 0; i < seeded.length; i += 1) {
    const seededFile = seeded[i];
    const source = sourceByInfoHash.get(seededFile.infoHash);
    if (!source) continue;
    const dims = await measureMedia(source);
    if (dims) dimsByHash.set(seededFile.infoHash, dims);
    const data = await _fileTransport.persistableCiphertext(seededFile.infoHash, MAX_PERSISTED_ATTACHMENT_BYTES);
    assertCurrent();
    const attachment: Attachment = {
      id: crypto.randomUUID(),
      roomCode,
      messageId,
      filename: seededFile.filename,
      mimeType: seededFile.mimeType,
      size: seededFile.size,
      infoHash: seededFile.infoHash,
      status: "seeding",
      createdAt,
      width: dims?.width,
      height: dims?.height,
      encryption: seededFile.encryption,
      data: data ?? undefined,
    };
    attachmentIds.push(attachment.id);
    await putAttachment(attachment, assertCurrent);
    assertCurrent();

    withFileTransfer({
      ...seededFile,
      status: "seeding",
      progress: 1,
      done: true,
      seeding: true,
      peers: 0,
      seeders: 1,
      blobURL: safeObjectURL(source),
    });
  }

  const profile = await getOwnProfile(undefined, { skipBytes: true });
  assertCurrent();
  const senderName = profile?.nickname?.trim() || "Anonymous";
  const myId = identityStore.did ?? _transport.selfId();
  // Files share the conversation's logical counter with text and cards.
  const lamport = await nextMessageLamport(roomCode);
  assertCurrent();

  let msg: Message = {
    id: messageId,
    roomCode,
    senderId: myId,
    senderName,
    timestamp: createdAt,
    lamport,
    type: MessageType.File,
    content: text.trim(),
    ...(channel ? { channel } : {}),
    meta: {
      files: seeded.map((f) => ({ ...f, ...dimsByHash.get(f.infoHash) })),
    },
    attachments: attachmentIds,
    replyTo: options.replyTo,
  };

  msg = signMessage(msg);

  const wire = messageToWire(msg);
  assertCurrent();
  // Same clock as a text send; see sendMessage.
  msg.status = "sending";
  await putMessage(msg, assertCurrent);
  await setWatermark(msg.roomCode, msg.senderId, msg.lamport, assertCurrent);
  assertCurrent();
  if (roomCode.startsWith("dm-")) {
    msg.status = await _sendDmBatch(roomCode, wire, (w) => encode({
      type: MessageType.SyncBatch, roomCode, messages: [w],
      batchIndex: 0, totalBatches: 1, live: true,
    }));
    const { appendToDmPanel } = await import("$lib/dm-panel.svelte");
    assertCurrent();
    appendToDmPanel(msg);
  } else {
    msg.status = _broadcastChatWire(wire, roomCode) ? "sent" : "sending";
    applyMessageStatus(msg.id, msg.status);
  }
  _showInView(msg);

  markRoomSeen(msg.roomCode, msg.lamport, undefined, channel).catch(() => {});
  noteRoomActivity(msg.roomCode, msg.timestamp);
}

// ponytail: _postSignedRow duplicates sendMessage's send pipeline (signing,
// lamport, putMessage, setWatermark, appendSorted, markRoomSeen,
// noteRoomActivity) without sharing it. This is debt: generalize to one
// _sendChatMessage(type, ...) path.
/** Sign, store and send one chat row of ours into a joined room. */
async function _postSignedRow(
  roomCode: string,
  type: ChatMessageType,
  content: string,
  assertCurrent: () => void,
  /** See _sendChannel; "" for a DM's call card. */
  channel = "",
): Promise<Message> {
  const profile = await getOwnProfile(undefined, { skipBytes: true });
  assertCurrent();
  const myId = identityStore.did ?? _transport.selfId();
  const ts = Date.now();
  const lamport = await nextMessageLamport(roomCode);
  assertCurrent();
  const msg = signMessage({
    id: newMessageId(myId),
    roomCode,
    senderId: myId,
    senderName: profile?.nickname?.trim() || "Anonymous",
    timestamp: ts,
    lamport,
    type,
    content,
    ...(channel ? { channel } : {}),
    attachments: [],
  });
  await putMessage(msg, assertCurrent);
  await setWatermark(msg.roomCode, msg.senderId, msg.lamport, assertCurrent);
  assertCurrent();
  _broadcastChatWire(messageToWire(msg), roomCode);
  if (_showInView(msg)) {
    markRoomSeen(msg.roomCode, msg.lamport, undefined, channel).catch(() => {});
  }
  noteRoomActivity(msg.roomCode, msg.timestamp);
  return msg;
}

/**
 * Post a DM call's start or end card (call-card.ts) into that DM. A signed
 * chat row like any other, sent the way a DM's plugin cards are: directly to
 * the other side when they are online, else queued and left in their mailbox.
 */
export async function sendCallCard(roomCode: string, card: CallCardPayload): Promise<void> {
  if (!roomCode.startsWith("dm-")) return;
  const assertCurrent = captureSessionGuard();
  if (!_transport.rooms().includes(roomCode)) return;
  appendToDmPanel(
    await _postSignedRow(roomCode, MessageType.CallEvent, encodeCallCard(card), assertCurrent)
  );
}

export async function sendCard(
  pluginId: string,
  payload: unknown,
  targetRoom?: string,
): Promise<string> {
  const assertCurrent = captureSessionGuard();
  const roomCode = targetRoom ?? transportState.roomCode;
  requireWritableRoom(roomCode);
  if (!roomCode || !_transport.rooms().includes(roomCode)) {
    throw new Error("Not in a room");
  }

  // Validate plugin ID and payload
  const idValidation = validatePluginId(pluginId);
  if (!idValidation.ok) {
    throw new Error(`Invalid plugin ID: ${idValidation.reason}`);
  }

  const payloadValidation = validateCardPayload(payload);
  if (!payloadValidation.ok) {
    throw new Error(`Card payload error: ${payloadValidation.reason}`);
  }

  const content = JSON.stringify({ pluginId, data: payload });
  // A card is a message like any other: posted into the channel open in
  // its room. Its updates are not (see sendUpdate).
  const channel = _sendChannel(roomCode);
  return (await _postSignedRow(roomCode, MessageType.PluginCard, content, assertCurrent, channel)).id;
}

let cachedPluginSenderName = "";

export async function sendUpdate(
  pluginId: string,
  cardId: string,
  payload: unknown,
  opts: { ephemeral?: boolean } = {},
  // A pinned sidebar widget acts on its card's room, not whatever room is
  // open - the host API binds this to the card's room at construction.
  targetRoom?: string
): Promise<void> {
  const roomCode = targetRoom ?? transportState.roomCode;
  const assertCurrent = captureSessionGuard();
  requireWritableRoom(roomCode);
  if (!roomCode) {
    throw new Error("Not in a room");
  }

  // Validate plugin ID and payload
  const idValidation = validatePluginId(pluginId);
  if (!idValidation.ok) {
    throw new Error(`Invalid plugin ID: ${idValidation.reason}`);
  }

  const payloadValidation = validateUpdatePayload(payload);
  if (!payloadValidation.ok) {
    throw new Error(`Update payload error: ${payloadValidation.reason}`);
  }

  const profile = await getOwnProfile(undefined, { skipBytes: true });
  assertCurrent();
  const senderName = profile?.nickname?.trim() || "Anonymous";
  cachedPluginSenderName = cachePluginSenderName(
    cachedPluginSenderName,
    profile?.nickname
  );
  assertCurrent();
  const myId = identityStore.did ?? _transport.selfId();

  // Ephemeral messages: check flood cap, wire-only (lamport:0), PluginEphemeral type
  if (opts.ephemeral) {
    if (!_checkEphemeralFloodCap(pluginId, myId)) {
      // Rate-limited, drop this message
      return;
    }

    const content = JSON.stringify({ pluginId, cardId, data: payload });
    let wire: WirePluginEphemeral = {
      type: MessageType.PluginEphemeral,
      id: newMessageId(myId),
      senderId: myId,
      senderName,
      timestamp: Date.now(),
      lamport: 0, // Ephemeral messages don't use lamport but need it for signing
      content,
    };

    // Sign the ephemeral message (cast to Message-compatible shape). The
    // wire itself carries no roomCode, but the v3 canonical covers it -
    // the receiver reconstructs it from the topic - so it must be present
    // AT SIGNING or every ephemeral fails verification.
    const signed = signMessage({ ...wire, roomCode } as unknown as Message);
    wire = signed as any as WirePluginEphemeral;
    _transport.broadcast(encode(wire), roomCode);
    // Wire-only: no storage, no watermark, no visibleMessages, no noteRoomActivity
    return;
  }

  // Persisted updates
  const updateTs = Date.now();
  // Updates share the conversation's logical counter.
  const lamport = await nextMessageLamport(roomCode);
  assertCurrent();
  const content = JSON.stringify({ pluginId, cardId, data: payload });

  let msg: Message = {
    id: newMessageId(myId),
    roomCode,
    senderId: myId,
    senderName,
    timestamp: updateTs,
    lamport,
    type: MessageType.PluginUpdate,
    content,
    attachments: [],
  };

  // Sign the message
  msg = signMessage(msg);

  // Persist non-ephemeral updates
  await putMessage(msg, assertCurrent);
  await setWatermark(msg.roomCode, msg.senderId, msg.lamport, assertCurrent);
  assertCurrent();
  _broadcastChatWire(messageToWire(msg), roomCode);
  // View and seen-watermark belong to the OPEN room only: a widget update
  // for a background room must not paint here or mark that room read.
  //
  // An update carries no channel (channels.ts): it is state for a card,
  // which is found by its id across the whole room, never a row a page
  // shows. The mark it moves is the open channel's - the one being read.
  if (transportState.roomCode === msg.roomCode) {
    transportState.messages = appendSorted(transportState.messages, msg);
    markRoomSeen(msg.roomCode, msg.lamport, undefined, currentChannelOf(msg.roomCode)).catch(() => {});
  }

  // Fold our OWN update into the card state - the dispatcher only folds
  // INCOMING messages, so the sender's card never saw their own vote or spin
  // until a reload rebuilt it from storage.
  try {
    const { getPlugin } = await import("../plugins/registry");
    const plugin = await getPlugin(pluginId);
    if (plugin) {
      assertCurrent();
      foldUpdate(cardId, plugin, {
        id: msg.id,
        senderId: msg.senderId,
        senderDid: msg.senderDid,
        senderName: msg.senderName,
        lamport: msg.lamport,
        data: payload,
        roomCode: msg.roomCode,
      });
    }
    touchCardStates();
  } catch (err) {
    console.warn("[plugins] failed to fold own update:", err);
  }

  assertCurrent();
  noteRoomActivity(msg.roomCode, msg.timestamp);
}

/**
 * Broadcast a signed plugin update without asynchronous work. This is only
 * for page teardown, when awaiting a profile lookup would lose the message.
 */
export function sendUpdateImmediately(
  pluginId: string,
  cardId: string,
  payload: unknown,
  targetRoom?: string
): void {
  // Bound to the host's room like sendUpdate: a teardown beacon fired while
  // the user reads ANOTHER room (or a DM) must still land in the card's own
  // room - hardcoding the open room misrouted or dropped it.
  const roomCode = targetRoom ?? transportState.roomCode;
  if (isLegacyArchive(roomCode)) return;
  if (!roomCode || (!targetRoom && transportState.chatMode === "dm")) return;
  if (!validatePluginId(pluginId).ok || !validateUpdatePayload(payload).ok)
    return;
  const guard = captureSessionGuard();
  const msg = signMessage({
    id: newMessageId(identityStore.did ?? _transport.selfId()),
    roomCode,
    senderId: identityStore.did ?? _transport.selfId(),
    senderName: immediatePluginSenderName(
      cachedPluginSenderName,
      identityStore.did,
      _transport.selfId()
    ),
    timestamp: Date.now(),
    lamport: lamportSend(roomCode),
    type: MessageType.PluginUpdate,
    content: JSON.stringify({ pluginId, cardId, data: payload }),
    attachments: [],
  });
  _broadcastChatWire(messageToWire(msg), roomCode);
  // The broadcast gets the departure to connected peers immediately. Keep a
  // best-effort local copy too: after a refresh the sender must rebuild the
  // same closed/left state without waiting for another peer's next digest.
  void putMessage(msg, guard)
    .then(() => { guard(); return setWatermark(roomCode, msg.senderId, msg.lamport, guard); })
    .then(() => { guard(); return markRoomSeen(roomCode, msg.lamport, guard, currentChannelOf(roomCode)); })
    .catch(() => {});
}

export function requestFileDownload(
  file: FileEntry,
  senderId?: string | null
): void {
  if (isLegacyArchive(transportState.roomCode)) return;
  const peerId = senderId ? maybePeerIdFromSenderId(senderId) : null;
  if (peerId) {
    _fileTransport.registerSeeder(file, peerId);
  }
  _fileTransport.ensureDownload(file, { retry: true });
}

export async function toggleReaction(
  messageId: string,
  emoji: string
): Promise<void> {
  const roomCode = transportState.roomCode;
  requireWritableRoom(roomCode);
  if (!roomCode) return;
  // The loaded page cannot see reactions on older messages, which made
  // un-reacting there impossible: the prior comes from storage. Reaction
  // rows only - every emoji click used to decrypt the entire room.
  const all = await getMessagesOfTypes(roomCode, [MessageType.Reaction]);
  const existing = all
    .filter(
      (m) =>
        m.reactionTo === messageId &&
        m.reactionEmoji === emoji &&
        isSelfSender(m.senderId)
    )
    .sort((a, b) => b.lamport - a.lamport)[0];
  const reactionOp: "add" | "remove" =
    existing?.reactionOp === "add" ? "remove" : "add";

  if (transportState.chatMode === "dm") {
    await sendDirectMessage("", {
      expectedRoom: roomCode,
      reaction: { to: messageId, emoji, op: reactionOp },
    });
    return;
  }

  // In the channel of the message reacted to: the page that shows the
  // message is the only one that folds its reactions (channels.ts). The
  // message is on screen to be reacted to; storage is the fallback.
  const target =
    transportState.messages.find((m) => m.id === messageId) ?? (await getMessage(messageId));
  await sendMessage("", {
    type: MessageType.Reaction,
    reactionTo: messageId,
    reactionEmoji: emoji,
    reactionOp,
    channel: target?.roomCode === roomCode ? messageChannel(target) : undefined,
  });
}

/**
 * Give one of my messages new text (edits.ts). Sent as a signed message of
 * its own naming the target, so it syncs, backs up and reaches offline peers
 * the way any message does; every view shows the target with its latest
 * edit. Same text, or none, sends nothing.
 */
export async function editMessage(target: Message, text: string): Promise<void> {
  const roomCode = transportState.roomCode;
  requireWritableRoom(roomCode);
  if (!roomCode || target.roomCode !== roomCode) return;
  if (!isEditable(target) || !isSelfSender(target.senderId)) return;
  const body = text.trim();
  if (!body || body === target.content.trim() || body.length > MAX_EDIT_LENGTH) return;
  if (transportState.chatMode === "dm") {
    await sendDirectMessage(body, { expectedRoom: target.roomCode, edit: { to: target.id } });
    return;
  }
  await sendMessage(body, {
    type: MessageType.Edit,
    reactionTo: target.id,
    // Into the target's channel: that page is the one that folds its edits.
    channel: messageChannel(target),
  });
}

export async function loadMoreMessages(
  beforeLamport: number | MessageCursor,
  /**
   * Keep reading pages until one reaches this message, `pages` at most, and
   * put them all in the view in ONE update. A jump to a search hit or a
   * pinned message far back took one update per page, each of them
   * rebuilding everything derived from the whole view.
   */
  reach?: { to: MessageCursor; pages: number }
): Promise<boolean> {
  const roomCode = transportState.roomCode;
  if (!roomCode) return false;
  const channel = _viewChannel(roomCode);
  const older: Message[] = [];
  let cursor = beforeLamport;
  let capped = false;
  for (let i = 0; i < (reach ? reach.pages : 1); i++) {
    const page = { capped: false };
    const rows = await getMessages(roomCode, cursor, page, channel);
    // The user can switch rooms while the page loads; prepending the old
    // room's backlog into the new room's view crosses histories. Channels
    // the same.
    if (transportState.roomCode !== roomCode || _viewChannel(roomCode) !== channel) return false;
    older.push(...rows);
    capped = page.capped;
    if (!rows.length || !page.capped) break;
    if (!reach || MSG_ORDER(rows[0], reach.to) <= 0) break;
    cursor = rows[0];
  }
  if (!older.length) return false;
  // The pages join the view where its oldest row was when the read began.
  // If the view was cut above that meanwhile (ChatView drops held rows it
  // no longer shows, a rejoin reloads the newest page), they would sit
  // under a gap: they stay in storage. They are still there to load, which
  // is the answer: "no more" here hid the button for the rest of the visit.
  const floor = transportState.messages[0];
  if (
    floor &&
    (typeof beforeLamport === "number"
      ? floor.lamport > beforeLamport
      : MSG_ORDER(floor, beforeLamport) > 0)
  ) {
    return true;
  }
  const existingIds = new Set(transportState.messages.map((m) => m.id));
  const newOnes = older.filter((m) => !existingIds.has(m.id));
  transportState.messages = [...newOnes, ...transportState.messages].sort(
    MSG_ORDER
  );
  // "more exists" comes from the raw page size: dedup can shrink newOnes on
  // a full page, which used to hide the load-older button early.
  return capped;
}

/**
 * Drop the open conversation's rows older than `keepFrom` from the view.
 *
 * The view only ever grew: every live message, load-older page and catch-up
 * stayed in it as long as the room was open. ChatView calls this while it
 * follows the newest messages, when none of what goes is on screen. All of
 * it is in storage, behind load-older.
 */
export function trimMessageView(roomCode: string, keepFrom: MessageCursor): void {
  if (transportState.roomCode !== roomCode) return;
  const kept = transportState.messages.filter((m) => MSG_ORDER(m, keepFrom) >= 0);
  if (kept.length === transportState.messages.length) return;
  transportState.messages = kept;
  transportState.historyCapped = true;
}

/**
 * Mark everything loaded in the open conversation as read.
 *
 * Only while the page is actually visible. A backgrounded tab parked on a room
 * kept marking arriving messages read, so that room accrued no unread count and
 * the tab title and app icon under-counted by exactly its traffic - the whole
 * point of a counter is to survive not looking. Callers re-run this when the
 * page comes back.
 */
export async function markSeen(): Promise<void> {
  if (isLegacyArchive(transportState.roomCode)) return;
  if (typeof document !== "undefined" && document.visibilityState !== "visible")
    return;
  const roomCode = transportState.roomCode;
  if (!roomCode) return;
  // Only this room's messages: a sync batch for another room can share the
  // array briefly, and its lamports must not become this room's watermark.
  // And only the open channel's: it is that channel that was read.
  const open = _viewChannel(roomCode);
  const channel = open ?? "";
  let maxLamport = 0;
  for (const m of transportState.messages) {
    if (m.roomCode !== roomCode || m.lamport <= maxLamport) continue;
    if (open === undefined || messageChannel(m) === open) maxLamport = m.lamport;
  }
  if (maxLamport === 0) return;
  await markRoomSeen(roomCode, maxLamport, undefined, channel);
  if (roomCode.startsWith("dm-")) {
    // DM rooms live in their own mirror, and the DM badge recomputes on
    // dmVersion - the rooms maps below never carried them.
    const idx = roomsStore.dmRooms.findIndex((r) => r.roomCode === roomCode);
    const prevSeen =
      idx !== -1 ? (roomsStore.dmRooms[idx].lastSeenLamport ?? 0) : 0;
    if (idx !== -1) {
      roomsStore.dmRooms[idx] = {
        ...roomsStore.dmRooms[idx],
        lastSeenLamport: Math.max(prevSeen, maxLamport),
      };
    }
    transportState.dmVersion += 1;
    // Their messages seen for the first time get one read receipt, all ids
    // in a single envelope. This is the only place that knows the page is
    // on screen, so it is where "read" is decided; the arrival path only
    // ever says "delivered" for the conversation in the pane.
    const self = identityStore.did ?? selfId();
    const theirs = transportState.messages
      .filter(
        (m) =>
          m.roomCode === roomCode &&
          m.senderId !== self &&
          m.lamport > prevSeen
      )
      .map((m) => m.id);
    const peer = transportState.activeDmPeerId;
    if (theirs.length && peer) sendDmReadAcks(peer, theirs);
    return;
  }
  const idx = roomsStore.rooms.findIndex((r) => r.roomCode === roomCode);
  if (idx !== -1) {
    const room = roomsStore.rooms[idx];
    // Only a mark that moves: the rooms are what the whole sidebar renders,
    // and a write that changes nothing still renders it again.
    if (channel) {
      if ((room.channelSeen?.[channel] ?? 0) < maxLamport) {
        roomsStore.rooms[idx] = {
          ...room,
          channelSeen: { ...(room.channelSeen ?? {}), [channel]: maxLamport },
        };
      }
    } else if ((room.lastSeenLamport ?? 0) < maxLamport) {
      roomsStore.rooms[idx] = { ...room, lastSeenLamport: maxLamport };
    }
  }
  noteRoomRead(roomCode, channel);
}

export function broadcastProfile(): void {
  _broadcastProfile().catch(() => {});
}

// ── Channels (channels.ts) ───────────────────────────────────────────────────

/** The channel open in a room: "" for its original chat. */
export function currentChannel(roomCode: string | null = transportState.roomCode): string {
  return currentChannelOf(roomCode);
}

/**
 * Open a channel of a room ("" for the original chat). For the room on
 * screen the page is swapped for the channel's newest one; for another room
 * the choice is kept for when it is opened. Resolves false for a DM or a
 * channel that is not live in the room's list.
 */
export async function selectChannel(roomCode: string, channel: string): Promise<boolean> {
  if (roomCode.startsWith("dm-")) return false;
  if (channel && !roomChannel(roomCode, channel)) return false;
  // Any other channel still being opened is not the one wanted any more.
  setOpeningChannel(roomCode, null);
  if (transportState.roomCode !== roomCode) {
    setCurrentChannel(roomCode, channel);
    return true;
  }
  // Its page is up, unless a delete emptied it (_noteChannels).
  if (currentChannelOf(roomCode) === channel && transportState.historyRoom === roomCode) return true;
  // The channel on screen stays there until the page of the next one is
  // read, and the two change places at once. Emptied first, every picture in
  // the list was taken down and put back up: a blink on each change.
  setOpeningChannel(roomCode, channel);
  const opening = () => openingChannelOf(roomCode) === channel;
  try {
    await _loadHistory(roomCode, () => opening() && transportState.roomCode === roomCode, channel);
    // Another room was opened meanwhile: the choice is kept for this one.
    if (opening() && transportState.roomCode !== roomCode) setCurrentChannel(roomCode, channel);
  } finally {
    if (opening()) setOpeningChannel(roomCode, null);
  }
  return currentChannelOf(roomCode) === channel;
}

/** Store our own edit to a room's list, and tell the room. */
async function _commitChannelEdit(roomCode: string, entries: Channel[]): Promise<void> {
  requireWritableRoom(roomCode);
  if (roomCode.startsWith("dm-")) throw new Error("Direct messages have no channels");
  const result = await mergeRoomChannels(roomCode, entries);
  if (!result) throw new Error("No such room");
  if (result.changed) _noteChannels(roomCode, result.merged);
  _sendChannelList(undefined, roomCode);
}

async function _channelsOf(roomCode: string): Promise<Channel[]> {
  const room =
    roomsStore.rooms.find((r) => r.roomCode === roomCode) ?? (await getRoom(roomCode));
  if (!room) throw new Error("No such room");
  return room.channels ?? [];
}

/** Make a channel in a room; any member may. Resolves the new channel. */
export async function createChannel(
  roomCode: string,
  name: string,
  kind: ChannelKind = "text"
): Promise<Channel> {
  const entry = createChannelEntry(await _channelsOf(roomCode), kind, name);
  await _commitChannelEdit(roomCode, [entry]);
  return entry;
}

/** Rename a channel; the empty id renames the room's original one. */
export async function renameChannel(
  roomCode: string,
  id: string,
  name: string,
  kind: ChannelKind = "text"
): Promise<void> {
  await _commitChannelEdit(roomCode, [renameChannelEntry(await _channelsOf(roomCode), kind, id, name)]);
}

/**
 * Delete a channel. Its messages stay stored but are shown nowhere; a member
 * who has it open is put back in the original chat.
 */
export async function deleteChannel(
  roomCode: string,
  id: string,
  kind: ChannelKind = "text"
): Promise<void> {
  await _commitChannelEdit(roomCode, [deleteChannelEntry(await _channelsOf(roomCode), kind, id)]);
}

/** Put a kind's channels in this order, the original ("") among them. */
export async function reorderChannels(
  roomCode: string,
  order: string[],
  kind: ChannelKind = "text"
): Promise<void> {
  const entries = reorderChannelEntries(await _channelsOf(roomCode), kind, order);
  if (entries.length) await _commitChannelEdit(roomCode, entries);
}

/** Tell the room its name as this device has it; see _sendRoomName. */
export function announceRoomName(roomCode: string): void {
  _sendRoomName(undefined, roomCode);
}

/** Rename a room for everyone: stamped now, so it wins (room-name.ts). */
export async function renameRoomEverywhere(roomCode: string, name: string): Promise<void> {
  const trimmed = name.trim().slice(0, 64);
  if (!trimmed) return;
  const room = roomsStore.rooms.find((r) => r.roomCode === roomCode);
  await renameRoom(roomCode, trimmed, nextNameStamp(room));
  if (roomCode === transportState.roomCode) transportState.roomName = trimmed;
  _sendRoomName(undefined, roomCode);
}

export function selfId(): string {
  return identityStore.did ?? _transport.selfId();
}

/**
 * Whether a stored senderId refers to this user. Messages written while the
 * identity was locked carry the raw peerId instead of the DID, so a single-
 * form comparison misclassifies our own history as someone else's.
 */
export function isSelfSender(senderId: string): boolean {
  return senderId === selfId() || senderId === _transport.selfId();
}

export function peerId(): string {
  return _transport.selfId();
}

export function peerIdToDid(peerId: string): string {
  // Reading the version makes callers inside $derived recompute when the map
  // changes: the map itself is a plain Map, so a mapping learned after the
  // "connect" event used to leave presence and profile lookups stale forever.
  void transportState.peerDidVersion;
  return _peerIdToDid.get(peerId) ?? peerId;
}

export function didToPeerId(did: string): string | null {
  void transportState.peerDidVersion;
  for (const [peerId, mappedDid] of _peerIdToDid) {
    if (mappedDid === did) return peerId;
  }
  return null;
}

/**
 * Round-trip time to a peer by DID, in milliseconds, or null for no answer.
 *
 * Takes a DID because that is the identity every surface above the
 * transport uses; the peerId is an implementation detail of this layer.
 */
export async function measureRtt(
  did: string,
  timeoutMs?: number
): Promise<number | null> {
  const peerId = didToPeerId(did) ?? did;
  return _transport.measureRtt(peerId, timeoutMs);
}

/** One NTP-style clock sample against a peer, by DID - see measureClock. */
export async function measureClockSample(
  did: string,
  timeoutMs?: number
): Promise<{ t0: number; t1: number; t2: number; t3: number } | null> {
  const peerId = didToPeerId(did) ?? did;
  return _transport.measureClock(peerId, timeoutMs);
}

export function isRelayed(peerId: string): boolean {
  return transportState.relayedPeers.has(peerId);
}
import { joinStoredRoom } from "$lib/room-security/room-lifecycle";
