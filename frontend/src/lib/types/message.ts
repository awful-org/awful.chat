import type { WireCallStatus } from "../call-status";
import type { FileSignalEnvelope } from "$lib/transport/types";
import { normalizeWireName, stripWireControls } from "$lib/wire-name";
import type { PqKeyCertificate } from "$lib/identity/pq-identity";
import type { WireMediaPresence } from "$lib/transport/media-e2ee-types";

export enum MessageType {
  // chat - persisted to IDB, sent over wire
  Text = "text",
  Reply = "reply",
  Reaction = "reaction",
  File = "file",
  PluginCard = "plugin_card",
  PluginUpdate = "plugin_update",
  /** A DM call's start or end card (call-card.ts). */
  CallEvent = "call_event",
  /**
   * New text for a message its author wrote earlier (edits.ts). The target
   * rides in `reactionTo`, which every signed canonical already covers, so
   * no new signature version is needed. An older build drops the live copy
   * and never draws one, but a sync batch can still store it there, where it
   * counts as one unread row; an older DM client shows the new text as a
   * message of its own.
   */
  Edit = "edit",
  // presence - wire only, never persisted
  Profile = "profile",
  CallPresence = "call_presence",
  CallState = "call_state",
  WatchPresence = "watch_presence",
  VoiceRedial = "voice_redial",
  VoiceSignal = "voice_signal",
  RoomName = "room_name",
  /** A room's channel list (channels.ts); older builds ignore the type. */
  ChannelList = "channel_list",
  PluginEphemeral = "plugin_ephemeral",
  Typing = "typing",
  // room users - wire only, never persisted
  JoinRoom = "join_room",
  LeaveRoom = "leave_room",
  RoomUsersSync = "room_users_sync",
  // sync - wire only, never persisted
  SyncDigest = "sync_digest",
  SyncBatch = "sync_batch",
  SyncComplete = "sync_complete",
  SyncNone = "sync_none",
  // DM delivery/read receipts do NOT use MessageType - they are tagged
  // binary envelopes over the direct stream (see dm-codec.ts)
}

/** Types that are persisted to IDB and displayed in the chat. */
export type ChatMessageType =
  | MessageType.Text
  | MessageType.Reply
  | MessageType.Reaction
  | MessageType.File
  | MessageType.PluginCard
  | MessageType.PluginUpdate
  | MessageType.CallEvent
  | MessageType.Edit;

export type MessageStatus = "sending" | "sent" | "delivered" | "read";
export type AttachmentStatus =
  | "seeding"
  | "pending"
  | "downloading"
  | "complete"
  | "failed";

// ── Storage shapes ────────────────────────────────────────────────────────────

/** Full message as stored in IDB. */
export interface Message {
  id: string; // UUIDv7
  roomCode: string;
  senderId: string;
  senderName: string;
  senderDid?: string;
  sig?: string; // ed25519 over the canonical form (see messaging.ts)
  sigV?: number; // canonical version: absent = v1, 2 = covers reactions/reply/meta, 3 = type/room, 4 = channel
  timestamp: number; // wall clock; orders the timeline, and is displayed
  lamport: number; // logical clock; tiebreaks the timeline, orders plugin folds
  type: ChatMessageType;
  content: string;
  /**
   * The channel it was written in (channels.ts). Absent for the room's
   * original chat - never the empty string - and always absent in a DM.
   * Signed (sigV 4) whenever present.
   */
  channel?: string;
  meta?: FileMeta;
  attachments: string[]; // Attachment.id refs
  replyTo?: ReplyTo;
  reactionTo?: string;
  reactionEmoji?: string;
  reactionOp?: "add" | "remove";
  status?: MessageStatus; // DMs only
  /**
   * Runtime only, never stored or sent: set on the copy the view shows when
   * the author has edited the message (edits.ts), to the edit's timestamp.
   */
  editedAt?: number;
}

export interface Attachment {
  /** Private descriptor; data, when present, contains ciphertext for v2. */
  encryption?: import("../room-security/file-crypto").EncryptedFileDescriptor;
  id: string; // UUIDv7
  roomCode: string;
  messageId: string;
  filename: string;
  mimeType: string;
  size: number;
  infoHash: string; // permanent WebTorrent reference
  data?: ArrayBuffer; // only if size < 5MB
  blobURL?: string; // runtime only, never persisted
  /**
   * Intrinsic pixel size, when the sender could measure it. Optional because
   * an older sender does not send it and because not everything is an image;
   * both cases render the way they always did. Untrusted on arrival - see
   * isSaneDimension.
   */
  width?: number;
  height?: number;
  status: AttachmentStatus;
  createdAt: number;
  /**
   * Held here but not shared from here: the sender chose Stop sharing. This
   * device neither serves it nor tells anyone it has it, and still shows it.
   * Sealed with the rest of the row, so it costs no migration.
   */
  withheld?: boolean;
}

/** DM retry queue. */
export interface PendingMessage {
  id: string; // same id as the WireMessage
  to: string; // recipient did:key
  message: WireChatMessage; // the chat message to deliver
  createdAt: number;
  attempts: number;
}

// ── Shared sub-types ──────────────────────────────────────────────────────────

export interface ReplyTo {
  id: string;
  senderName: string;
  content: string; // snapshot at send time
}

export interface FileMeta {
  files: FileEntry[];
}

export interface FileEntry {
  encryption?: import("../room-security/file-crypto").EncryptedFileDescriptor;
  filename: string;
  mimeType: string;
  size: number;
  infoHash: string;
  /**
   * Wire-only: base64 bytes of a small file, riding in the message so it
   * renders like a CDN gif - instantly, for offline-synced peers, with no
   * seeder needed. Never persisted (stripped on receive and before store)
   * and never signed; the signed infoHash is recomputed from these bytes on
   * receipt, so they cannot be forged.
   */
  inline?: string;
  /**
   * Intrinsic pixel size, when the sender could measure it. Optional because
   * an older sender does not send it and because not everything is an image;
   * both cases render the way they always did. Untrusted on arrival - see
   * isSaneDimension.
   */
  width?: number;
  height?: number;
}

// ── Wire shapes ───────────────────────────────────────────────────────────────

/** Chat message sent over the wire and stored in IDB after receipt. */
export interface WireChatMessage {
  type: ChatMessageType;
  id: string;
  senderId: string;
  senderName: string;
  senderDid?: string;
  sig?: string;
  sigV?: number;
  timestamp: number;
  lamport: number;
  content: string;
  /** See Message.channel. Checked by verifyIncoming before anything else uses it. */
  channel?: string;
  meta?: FileMeta;
  replyTo?: ReplyTo;
  reactionTo?: string;
  reactionEmoji?: string;
  reactionOp?: "add" | "remove";
}

// ── Presence wire messages ────────────────────────────────────────────────────

export interface WireProfile {
  type: MessageType.Profile;
  /** Advertised on main frames by clients that understand room profiles. */
  roomProfilesSupported?: true;
  /** Only an explicit true makes this a room profile; the transport supplies the room. */
  roomScoped?: true;
  /**
   * On a room frame only: the sender has no overrides in this room, so it
   * carries no profile and the receiver drops any room copy it holds.
   */
  roomInherit?: true;
  name: string;
  did: string | null;
  avatarUrl: string | null;
  /** User-picked nickname color, hex like "#aabbcc". Absent = default. */
  color?: string;
  /**
   * Proof that `did` owns the libp2p peerId this arrived from: the sender's
   * peerId, signed by the identity key behind `did`. The peerId can no longer
   * be derived from the DID (devices have their own libp2p keys), so the
   * binding has to be proven instead of computed.
   */
  peerId?: string;
  bindingSig?: string;
  /** Set on a profile sent in answer to one, so replies do not ping-pong. */
  reply?: boolean;
  bannerUrl?: string;
  tagText?: string;
  tagTextColor?: string;
  tagChipColor?: string;
  bio?: string;
  nameEffect?: string;
  /**
   * The composable half of the name effect. nameEffect stays the closest
   * single-effect approximation so a peer on an older build still renders
   * something; these two carry what that approximation cannot express, and
   * an older build simply ignores fields it does not know.
   */
  nameShimmer?: boolean;
  nameGlow?: boolean;
  /**
   * Set only when the sender's offline inbox (relay mailbox) is off: a DM
   * then reaches them only while both sides are online. Absent means on -
   * the default - and is also what an older build sends.
   */
  inboxOff?: true;
  gradient2?: string | null;
  gradient3?: string | null;
  /**
   * The sender's ML-KEM-768 key with their DID's signature over it
   * (identity/pq-identity.ts). Absent from older builds, which is also how a
   * peer without post-quantum support is recognised. Self-certifying, so it
   * is re-verified against the proven DID rather than trusted for arriving
   * on a bound connection.
   */
  pq?: PqKeyCertificate;
}

/** An old profile sent through a room is still a main profile. */
export function isRoomScopedProfile(profile: WireProfile): boolean {
  return profile.roomScoped === true;
}

export interface WireCallPresence {
  type: MessageType.CallPresence;
  inCall: boolean;
  roomCode?: string; // the room where they're calling
  /**
   * A call in a voice channel other than the room's default one names its
   * room here instead of in roomCode, with the channel beside it. See
   * callPresenceFields in transport/voice-channel.ts for why.
   */
  voiceRoomCode?: string;
  voiceChannel?: string;
  /**
   * The sender's media-encryption version and the epoch of each stream it
   * sends through the SFU (docs/design/video-e2ee.md). Absent from older
   * builds and on a leave; read by mediaFromPresence in voice-channel.ts.
   */
  media?: WireMediaPresence;
}

export interface WireCallState {
  type: MessageType.CallState;
  muted: boolean;
  deafened: boolean;
  /** What the sender is doing (call-status.ts). Absent from older builds. */
  status?: WireCallStatus;
}

/**
 * "I am in this call with you and I have no working voice link - dial me."
 *
 * Only one side of a pair dials (the higher peerId), so the other side had no
 * way to repair a link that failed: it could tear its dead RTCPeerConnection
 * down and then wait for the dialer to independently notice, which takes an
 * ICE timeout plus a reconcile tick. This is the ask.
 */
export interface WireVoiceRedial {
  type: MessageType.VoiceRedial;
}

/**
 * WebRTC voice signalling (offer/answer/ICE) over the app transport's
 * confirmed direct streams. A dedicated /voice/ protocol stream had no
 * delivery proof: opened on a connection whose far side was gone (what a
 * reload leaves behind), it reported success while every offer vanished.
 */
export interface WireVoiceSignal {
  type: MessageType.VoiceSignal;
  /** Validated by isVoiceSignal() in voice.ts before it touches the pc. */
  signal: unknown;
}

export interface WireWatchPresence {
  type: MessageType.WatchPresence;
  /** The latest share being watched, or null for none. What older clients read. */
  watching: string | null;
  /** Every share being watched, oldest first. Absent from older senders. */
  watchingAll?: string[];
}

/**
 * "I am typing in this conversation" (true), or "I stopped" (false).
 *
 * No name, no room, no signature: it only ever travels over a room's or a
 * DM's authenticated channel, which already says who sent it and where, and
 * the receiver names the typer from its own view of that peer. Senders repeat
 * it while the draft keeps changing; receivers forget a typer that goes quiet
 * (typing.ts has the timings).
 */
export interface WireTyping {
  type: MessageType.Typing;
  typing: boolean;
  /**
   * The room's channel being typed in (channels.ts). Absent for the original
   * chat, so an older build, which only knows that one, reads the frame as
   * it always did.
   */
  channel?: string;
}

export interface WirePluginEphemeral {
  type: MessageType.PluginEphemeral;
  id: string;
  senderId: string;
  senderName: string;
  senderDid?: string;
  sig?: string;
  sigV?: number;
  timestamp: number;
  lamport: number; // Always 0 for ephemeral, but needed for signing
  content: string; // JSON of { pluginId, cardId, data }
}

export interface WireRoomName {
  type: MessageType.RoomName;
  name: string;
  /** Which room this name is for. Required on a direct send, where there is
   *  no pubsub topic to infer it from. */
  roomCode?: string;
  /**
   * The legacy room this secure room continues, when it was moved from one
   * (room-security/legacy-move.ts). Only ever sent inside the secure room's
   * own channel; receivers adopt it under the rules in adoptLegacyPredecessor.
   */
  movedFrom?: string;
  /** When this name was chosen (ms); the newest wins (room-name.ts). */
  nameAt?: number;
}

/**
 * A room's channel list (channels.ts), announced the way a room name is: on
 * join, on a change, and in answer to a member whose list is behind ours.
 * Every field is untrusted; the receiver keeps only entries that parse.
 */
export interface WireChannelList {
  type: MessageType.ChannelList;
  /** Which room; required on a direct send, see WireRoomName.roomCode. */
  roomCode?: string;
  channels: unknown[];
  /** Set on an answer, which is never answered in turn. */
  answer?: true;
}

export interface WireJoinRoom {
  type: MessageType.JoinRoom;
  peerId: string;
}

export interface WireLeaveRoom {
  type: MessageType.LeaveRoom;
  peerId: string;
}

export interface WireRoomUsersSync {
  type: MessageType.RoomUsersSync;
  participants: string[];
  /** Which room this list belongs to; see WireRoomName.roomCode. */
  roomCode?: string;
}

// ── Sync wire messages ────────────────────────────────────────────────────────

export interface WireSyncDigest {
  type: MessageType.SyncDigest;
  roomCode: string; // the room this digest is for - receiver must have joined it
  watermarks: Record<string, number>; // senderId → maxLamport
  /**
   * Names this digest, for the SyncNone that answers it (sync-inbound.ts).
   * Absent from older senders; older receivers ignore it.
   */
  nonce?: number;
}

export interface WireSyncBatch {
  type: MessageType.SyncBatch;
  roomCode: string; // the room these messages belong to
  messages: WireChatMessage[];
  batchIndex: number;
  totalBatches: number;
  /**
   * This batch is the direct copy of a live send, not history repair. The
   * receiver announces a live batch (sound, notification) and stays quiet for
   * repair, which would otherwise beep once per recovered message. Absent from
   * older senders, which is why quiet is the default.
   */
  live?: boolean;
  /**
   * Where this batch sits in a paced push (sync-push.ts). "head": the newest
   * page, sent first so the receiver's screen fills at once. "asc": the rest,
   * oldest first, so whatever prefix arrives leaves no gap below it and can
   * be claimed as it lands. Absent from older senders and from live batches;
   * such a push is claimed only once it completes (sync-inbound.ts).
   */
  order?: "head" | "asc";
}

export interface WireSyncComplete {
  type: MessageType.SyncComplete;
  roomCode: string;
}

/**
 * The answer to a digest that brings no push: nothing to send, or a push
 * not allowed yet. The asker holds the room from its digest until the push
 * starts (sync-inbound.ts), and this lets it stop at once. Older builds
 * never send it, so the asker's wait for them still runs out on its own,
 * and they ignore it as a type they do not know.
 */
export interface WireSyncNone {
  type: MessageType.SyncNone;
  roomCode: string;
  /**
   * The nonce of the digest this answers: only an answer to the latest
   * digest ends the asker's wait. Absent when that digest carried none.
   */
  nonce?: number;
}

// File wire
export interface FileSignalWireMessage {
  type: "__file_signal";
  payload: FileSignalEnvelope;
}

/**
 * Lives with the wire type rather than in files.svelte.ts: /qs routes the same
 * envelope with none of the app around it, and importing that module for a
 * six-line shape check would pull the whole attachment store in with it.
 */
export function isFileSignalWireMessage(
  value: unknown
): value is FileSignalWireMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "__file_signal" &&
    typeof (value as { payload?: unknown }).payload === "object" &&
    (value as { payload?: unknown }).payload !== null
  );
}

// ── Union ─────────────────────────────────────────────────────────────────────

export type AnyWireMessage =
  | WireChatMessage
  | WireProfile
  | WireVoiceRedial
  | WireVoiceSignal
  | WireCallPresence
  | WireWatchPresence
  | WireCallState
  | WirePluginEphemeral
  | WireTyping
  | WireRoomName
  | WireChannelList
  | WireJoinRoom
  | WireLeaveRoom
  | WireRoomUsersSync
  | WireSyncDigest
  | WireSyncBatch
  | WireSyncComplete
  | WireSyncNone;

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * The reply snapshot is unsigned and unbounded on the wire, so a sender can
 * attach an arbitrarily long "quote" to an otherwise ordinary message and have
 * every recipient store it. Nothing renders more than a truncated line of it.
 */
const MAX_REPLY_SNAPSHOT = 2048;

export function boundReplyTo(r: ReplyTo | undefined): ReplyTo | undefined {
  if (!r) return r;
  // The quoted AUTHOR is unsigned too, and it renders straight above the
  // quote - so it gets the same strip-and-cap as any other wire name, or a
  // reply can carry a bidi-reordered name nobody in the room has.
  const senderName = normalizeWireName(r.senderName);
  const content =
    typeof r.content === "string" ? r.content.slice(0, MAX_REPLY_SNAPSHOT) : "";
  if (senderName === r.senderName && content === r.content) return r;
  return { ...r, senderName, content };
}

/**
 * A reaction emoji IS covered by the v3 canonical, so this is not about
 * forgery - it is the same lesson as the plugin payload caps: a signature
 * proves who wrote a field, never that it is a sane size to store, key a Map
 * by and render as a chip. Nothing honest is longer than a couple of
 * codepoints plus a variation selector.
 */
const MAX_REACTION_EMOJI = 32;

export function boundReactionEmoji(e: unknown): string | undefined {
  if (typeof e !== "string") return undefined;
  const clean = stripWireControls(e).slice(0, MAX_REACTION_EMOJI);
  return clean || undefined;
}

/**
 * How far ahead of us a wire timestamp may claim to be.
 *
 * `timestamp` is NOT in the v3 canonical (see canonicalContentV3), so any
 * peer relaying a message can rewrite it and the signature still verifies -
 * so bound misleading display dates even though timestamps cannot change
 * logical conversation order.
 * A few minutes covers honest clock skew; anything past that is a claim, not
 * a clock.
 */
const MAX_TIMESTAMP_SKEW_MS = 5 * 60_000;

function boundTimestamp(ts: unknown): number {
  const now = Date.now();
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return now;
  return Math.min(ts, now + MAX_TIMESTAMP_SKEW_MS);
}

/** Reconstruct a full Message from a WireChatMessage on the receiving end. */
export function wireToMessage(
  wire: WireChatMessage,
  roomCode: string
): Message {
  return {
    id: wire.id,
    roomCode,
    senderId: wire.senderId,
    // Unsigned, like the timestamp below: senderName is outside the v3
    // canonical, so it is whatever the last peer to relay this row decided
    // it should be - and it renders as a display name.
    senderName: normalizeWireName(wire.senderName),
    senderDid: wire.senderDid,
    sig: wire.sig,
    sigV: wire.sigV,
    timestamp: boundTimestamp(wire.timestamp),
    lamport: wire.lamport,
    type: wire.type,
    content: wire.content,
    // verifyIncoming has already refused a malformed one; absent stays absent.
    ...(typeof wire.channel === "string" && wire.channel ? { channel: wire.channel } : {}),
    meta: wire.meta,
    attachments: [],
    replyTo: boundReplyTo(wire.replyTo),
    reactionTo: wire.reactionTo,
    reactionEmoji: boundReactionEmoji(wire.reactionEmoji),
    reactionOp: wire.reactionOp,
  };
}

/** Strip storage-only fields to produce a WireChatMessage. */
export function messageToWire(msg: Message): WireChatMessage {
  return {
    type: msg.type,
    id: msg.id,
    senderId: msg.senderId,
    senderName: msg.senderName,
    senderDid: msg.senderDid,
    sig: msg.sig,
    sigV: msg.sigV,
    timestamp: msg.timestamp,
    lamport: msg.lamport,
    content: msg.content,
    ...(msg.channel ? { channel: msg.channel } : {}),
    meta: msg.meta,
    replyTo: msg.replyTo,
    reactionTo: msg.reactionTo,
    reactionEmoji: msg.reactionEmoji,
    reactionOp: msg.reactionOp,
  };
}

/** Type guard - is this a chat message that should be persisted? */
export function isChatMessage(msg: AnyWireMessage): msg is WireChatMessage {
  return (
    msg.type === MessageType.Text ||
    msg.type === MessageType.Reply ||
    msg.type === MessageType.Reaction ||
    msg.type === MessageType.File ||
    msg.type === MessageType.PluginCard ||
    msg.type === MessageType.PluginUpdate ||
    msg.type === MessageType.CallEvent ||
    msg.type === MessageType.Edit
  );
}
