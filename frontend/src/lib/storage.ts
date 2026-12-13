import { deleteDB, openDB, type IDBPDatabase } from "idb";
import { validateStoredCapability } from "./room-security/keys";
import { sanitizePeerProfile } from "./profile-sanitize";
import { onIdentityLock } from "./identity/lock-events";
import type { RoomProfileFields, RoomProfileField } from "./room-profile";
import type { PqKeyCertificate } from "./identity/pq-identity";
import type { DmPqState } from "./room-security/pq-dm";

type WriteGuard = () => void;
let writeEpoch = 0;
onIdentityLock(() => { writeEpoch++; });
function captureWriteGuard(): WriteGuard {
  const epoch = writeEpoch;
  return () => {
    if (epoch !== writeEpoch) throw new Error("Identity changed during storage write");
  };
}

/** Abort pending IDB requests on lock; check ownership at the commit boundary. */
async function guardedCommit(
  database: AppDB, store: "messages" | "rooms" | "watermarks" | "attachments" | "roomProfiles",
  guard: WriteGuard, write: (tx: any) => Promise<void>,
): Promise<void> {
  guard();
  const tx = database.transaction(store, "readwrite");
  const done = tx.done;
  // Observe rejection immediately, including when lock aborts during a request.
  void done.catch(() => {});
  const release = onIdentityLock(() => { try { tx.abort(); } catch {} });
  try {
    await write(tx);
    guard();
    await done;
    guard();
  } catch (error) {
    try { tx.abort(); } catch {}
    throw error;
  } finally { release(); }
}

import { dbName } from "./quick/quick-storage";

import {
  sealRow,
  openRow,
  openRows,
  isSealed,
  isCurrentAad,
  inspectRow,
  DeadRowError,
  isStorageLockedError,
  isBlinded,
  rowHasBytes,
  storageCryptoReady,
  blindValue,
  blindPair,
  hashRef,
  setAtRestSweepPending,
  STORE_SPECS,
  type Blinded,
  type EncryptedStoreName,
  type StoreCryptoSpec,
} from "./storage-crypto";
import type {
  Attachment,
  AttachmentStatus,
  ChatMessageType,
  FileEntry,
  Message,
  MessageStatus,
  PendingMessage,
} from "./types/message";
import { MessageType } from "./types/message";
import { parseCallCard } from "./call-card";
import { compareMessages, type MessageCursor } from "./transport/message-order";
import { issueLamport, observeLamport } from "./transport/logical-clock";
import { mergeChannelLists, type Channel, type ChannelMerge } from "./channels";
import type {
  KeypairRecord,
  MnemonicRecord,
  WebAuthnRecord,
} from "./identity/identity";
import { ev } from "./telemetry/event";
import { rec } from "./telemetry/recorder";

export type RoomType = "text" | "dm";

export interface Room {
  roomCode: string;
  /** Local encrypted capability. Never serialize into room rosters or plugin APIs. */
  roomSecret?: string;
  type: RoomType;
  name: string;
  lastSeenLamport: number; // unread count = messages with lamport > this
  /**
   * When the user last read or wrote here, by this device's clock (ms):
   * markRoomSeen sets it. lastSeenLamport is a count kept per conversation
   * and says nothing about when; this does, and only the user moves it,
   * unlike the time of the last message. Absent until the room is next
   * read. Private: never sent.
   */
  seenAt?: number;
  createdAt: number;
  pfpData?: ArrayBuffer; // local upload - blobURL generated at runtime, never stored
  pfpURL?: string; // external URL (tenor, giphy, etc) - stored as-is
  participants: string[]; // DIDs of users in the room (stable identity)
  participantLastSeen?: Record<string, number>; // DID -> timestamp of last seen
  /** Pinned to the top of the sidebar; the timestamp orders the pins. */
  pinnedAt?: number;
  /** Place among the unpinned rooms, from a sidebar drag. Absent = unplaced. */
  position?: number;
  /** Messages this user pinned here, oldest pin first. Private: never sent. */
  pinnedMessages?: string[];
  /**
   * Secure room only: the legacy room whose history this one continues
   * (room-security/legacy-move.ts). Its messages stay under their own code
   * and are shown on top of this room, on this device only.
   */
  archiveOf?: string;
  /** Legacy room only: the secure room it moved to. Hidden from the sidebar. */
  movedTo?: string;
  /**
   * When the name was chosen (ms): the newest name wins between members
   * (room-name.ts). 0 for the placeholder a bare invite link stores.
   */
  nameAt?: number;
  /**
   * The room's channel list (channels.ts), shared by every member and merged
   * entry by entry. Absent until somebody makes a channel; the original chat
   * and call are never entries of it.
   */
  channels?: Channel[];
  /**
   * Read marks of the channels other than the original chat, by channel id:
   * like lastSeenLamport, which stays the original chat's. Private.
   */
  channelSeen?: Record<string, number>;
  /**
   * Pinned messages of the channels other than the original chat, by
   * channel id; pinnedMessages stays the original chat's. Private.
   */
  channelPins?: Record<string, string[]>;
}

const PARTICIPANT_INACTIVE_DAYS = 30;
const PARTICIPANT_INACTIVE_MS = PARTICIPANT_INACTIVE_DAYS * 24 * 60 * 60 * 1000;

export interface DMRoom extends Room {
  type: "dm";
  participantDid: string;
  /**
   * Set once the conversation is post-quantum (room-security/pq-dm.ts): the
   * ML-KEM ciphertext its hybrid key is derived from. From then on the DM
   * joins only under that key. Never removed by a write that lacks it - see
   * putRoom.
   */
  pq?: DmPqState;
  /**
   * A message request: the conversation was started by somebody who is not
   * in the phonebook, shares no room with us and was never messaged by us
   * (an introduction they made, or a mailbox delivery). Held apart, capped
   * (dm.svelte.ts MAX_DM_REQUESTS), not joined at startup and not announced,
   * until the user accepts it. Absent on every DM from before requests
   * existed, which are all accepted.
   */
  request?: boolean;
}

export interface OwnProfile {
  did: string; // PK - the local identity DID
  isMe: true;
  nickname: string;
  pfpData?: ArrayBuffer; // local upload
  pfpURL?: string; // external URL - stored as-is
  /** User-picked nickname color, hex like "#aabbcc". Absent = default. */
  color?: string;
  bannerData?: ArrayBuffer; // local upload
  bannerURL?: string; // external URL
  tagText?: string; // 2-5 chars
  tagTextColor?: string; // hex like "#aabbcc"
  tagChipColor?: string; // hex like "#aabbcc"
  bio?: string; // max 200 chars
  nameEffect?: string; // none | gradient | shimmer | glow | rainbow
  /** Animated sweep overlay on the fill gradient. */
  nameShimmer?: boolean;
  /** Independent text-shadow glow, composes with any fill. */
  nameGlow?: boolean;
  /** Extra gradient stops for the "gradient" name effect. */
  gradient2?: string;
  gradient3?: string;
  updatedAt: number;
}

export interface PeerProfile {
  did: string; // PK
  isMe: false;
  nickname: string;
  pfpData?: ArrayBuffer;
  pfpURL?: string;
  /** User-picked nickname color, hex like "#aabbcc". Absent = default. */
  color?: string;
  bannerData?: ArrayBuffer; // local upload
  bannerURL?: string; // external URL
  tagText?: string; // 2-5 chars
  tagTextColor?: string; // hex like "#aabbcc"
  tagChipColor?: string; // hex like "#aabbcc"
  bio?: string; // max 200 chars
  nameEffect?: string; // none | gradient | shimmer | glow | rainbow
  /** Animated sweep overlay on the fill gradient. */
  nameShimmer?: boolean;
  /** Independent text-shadow glow, composes with any fill. */
  nameGlow?: boolean;
  /** Extra gradient stops for the "gradient" name effect. */
  gradient2?: string;
  gradient3?: string;
  /** Their offline inbox is off (from their profile). Kept so it is known
   *  while they are offline, which is exactly when it matters. */
  inboxOff?: boolean;
  /**
   * Their ML-KEM-768 key certificate, from a profile they sent. Kept so a
   * message sealed for them while they are offline can still be sealed
   * post-quantum; re-verified against the DID on every use.
   */
  pqKey?: PqKeyCertificate;
  updatedAt: number;
}

export interface RoomProfileFieldEdit {
  at: number;
  id: string;
  /** A reset inherits main and must win over older sync data. */
  reset?: boolean;
}

export interface OwnRoomProfileRecord {
  roomCode: string;
  did: string;
  generation: number;
  fields: RoomProfileFields;
  fieldEdits?: Partial<Record<RoomProfileField, RoomProfileFieldEdit>>;
}

export interface RoomDeletionMarker {
  roomCode: string;
  generation: number;
  deletedAt: number;
}

export function roomDeletionCutoff(marker: RoomDeletionMarker): number {
  return Math.max(marker.generation, marker.deletedAt);
}

function deletionMarkerIsNewer(incoming: RoomDeletionMarker, existing?: RoomDeletionMarker): boolean {
  return !existing || roomDeletionCutoff(incoming) > roomDeletionCutoff(existing) ||
    (roomDeletionCutoff(incoming) === roomDeletionCutoff(existing) && incoming.generation > existing.generation);
}

interface RoomProfileRow {
  id: string;
  roomCode: string;
  did: string;
  kind: "own" | "peer" | "deletion";
  generation: number;
  fields?: RoomProfileFields;
  fieldEdits?: OwnRoomProfileRecord["fieldEdits"];
  profile?: PeerProfile;
  pfpData?: ArrayBuffer;
  bannerData?: ArrayBuffer;
  deletedAt?: number;
}

export interface WatermarkRecord {
  id: string; // "roomCode:senderId"
  roomCode: string;
  senderId: string;
  maxLamport: number;
}

export interface YjsDocRecord {
  id: string; // "channel:{roomCode}"
  update: Uint8Array;
}

export interface SavedGif {
  id: string;
  gifId: string;
  title: string;
  url: string;
  previewUrl: string;
  savedAt: number;
  /** Uploaded (webtorrent) gifs have no CDN url; the bytes live here. */
  data?: ArrayBuffer;
  mimeType?: string;
}

/** Someone this device soft-blocked (see blocks.svelte.ts). */
export interface BlockEntry {
  did: string;
  /** Their name when blocked, so the list in Settings can say who. */
  name: string;
  blockedAt: number;
  /**
   * Set when unblocked. The entry is kept so the DMs they wrote between
   * blockedAt and this stay refused: they were turned away while blocked,
   * and unblocking must not let history sync deliver them after all.
   */
  unblockedAt?: number;
  /**
   * The [blockedAt, unblockedAt) windows of blocks lifted before this one,
   * still refused for the same reason.
   */
  earlier?: [number, number][];
}

export interface PhonebookEntry {
  peerId: string;
  did?: string;
  nickname: string;
  addedAt: number;
  favorite?: boolean;
}

type AppDB = IDBPDatabase<{
  messages: {
    key: string;
    value: Message;
    indexes: {
      byRoom: Blinded;
      byRoomLamport: [Blinded, number];
      bySender: Blinded;
      byRoomChannelLamport: [Blinded, number];
    };
  };
  attachments: {
    key: string;
    value: Attachment;
    indexes: {
      byMessage: Blinded;
      byInfoHash: Blinded;
      byStatus: string;
      byRoom: Blinded;
    };
  };
  pending: {
    key: string;
    value: PendingMessage;
    indexes: {
      byRecipient: Blinded;
    };
  };
  identity: {
    key: string;
    value: MnemonicRecord | KeypairRecord | WebAuthnRecord;
  };
  watermarks: {
    key: Blinded;
    value: WatermarkRecord;
    indexes: {
      byRoom: Blinded;
    };
  };
  yjsDocs: {
    key: Blinded;
    value: YjsDocRecord;
  };
  rooms: {
    key: Blinded;
    value: Room | DMRoom;
    indexes: {
      byType: string;
    };
  };
  profiles: {
    key: Blinded;
    value: OwnProfile | PeerProfile;
  };
  roomProfiles: {
    key: Blinded;
    value: RoomProfileRow;
    indexes: { byRoom: Blinded; byKind: RoomProfileRow["kind"] };
  };
  savedGifs: {
    key: string;
    value: SavedGif;
  };
  phonebook: {
    key: Blinded;
    value: PhonebookEntry;
  };
  blocks: {
    key: Blinded;
    value: BlockEntry;
  };
  searchIndex: {
    key: Blinded;
    value: SearchIndexRecord;
  };
  diagnostics: {
    key: string;
    value: DiagChunkRecord;
    indexes: { bySession: string };
  };
}>;

/** Sealed per-room search index: entries serialized as encrypted bytes. */
export interface SearchIndexRecord {
  roomCode: string;
  /** Highest lamport of any message folded into `data`. Clear on disk, where
   *  older builds read it (see STORE_SPECS.searchIndex). */
  lastLamport: number;
  /** JSON bytes of SearchEntry[]; sealed via the `bytes` spec. */
  data: ArrayBuffer;
  /**
   * How many of the room's message rows (of every type) sat below
   * lastLamport when the index was written, all of them folded into `data`
   * as far as they are searchable. Sealed with the row's other fields.
   * Absent on rows older builds wrote, which never read it, and on rows
   * written by a session that could not vouch for every row below - another
   * tab stored some it never saw: such a row is checked the old way. A count
   * that still matches means nothing landed underneath the index since, so
   * only the rows from lastLamport up need reading to bring it current.
   */
  rowsBelow?: number;
}

/**
 * One sealed slice of the diagnostic ring.
 *
 * Chunked, not one growing row: a flush must not rewrite the whole session,
 * and a prune must be able to drop the oldest slices without a decrypt.
 *
 * NEVER synced and NEVER backed up. `backup.ts`, `backup-restore.ts` and
 * `sync.svelte.ts` deliberately do not know this store exists - a diagnostic
 * buffer must not ride an encrypted backup to another device.
 * `wipeLocalDatabase()` uses `deleteDB`, so duress erase already covers it.
 */
export interface DiagChunkRecord {
  /** `${sessionId}:${chunkSeq}` zero-padded, so a key sort is a time sort. */
  id: string;
  sessionId: string;
  /** The session's wall-clock start. Clear, for the prune query. */
  startedAt: number;
  seqFrom: number;
  seqTo: number;
  /** JSON bytes of DiagEvent[]; sealed via the `bytes` spec. */
  data: ArrayBuffer;
}

let db: AppDB | null = null;
/**
 * Single-flight open. Two concurrent getDB() calls used to each open their
 * own connection with only the last one cached - and an uncached open handle
 * is unreachable: nothing can ever close it, so it blocks a wipe's
 * deleteDatabase forever (the blocking() handler below can only close the
 * cached one).
 */
let dbOpening: Promise<AppDB> | null = null;

export async function getDB(): Promise<AppDB> {
  if (db) return db;
  if (dbOpening) return dbOpening;
  dbOpening = openDatabase().finally(() => {
    dbOpening = null;
  });
  return dbOpening;
}

async function openDatabase(): Promise<AppDB> {
  db = (await openDB(dbName(), 11, {
    async upgrade(database, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        // messages
        const msgStore = database.createObjectStore("messages", {
          keyPath: "id",
        });
        msgStore.createIndex("byRoom", "roomCode", { unique: false });
        msgStore.createIndex("byRoomLamport", ["roomCode", "lamport"], {
          unique: false,
        });
        msgStore.createIndex("bySender", "senderId", { unique: false });

        // attachments
        const attStore = database.createObjectStore("attachments", {
          keyPath: "id",
        });
        attStore.createIndex("byMessage", "messageId", { unique: false });
        attStore.createIndex("byInfoHash", "infoHash", { unique: false });
        attStore.createIndex("byStatus", "status", { unique: false });

        // pending DM messages
        const penStore = database.createObjectStore("pending", {
          keyPath: "id",
        });
        penStore.createIndex("byRecipient", "to", { unique: false });

        // identity - keyed by "mnemonic" | "keypair"
        database.createObjectStore("identity", { keyPath: "id" });

        // watermarks - keyed by "roomCode:senderId"
        const wmStore = database.createObjectStore("watermarks", {
          keyPath: "id",
        });
        wmStore.createIndex("byRoom", "roomCode", { unique: false });

        // Yjs snapshots - keyed by "channel:{roomCode}"
        database.createObjectStore("yjsDocs", { keyPath: "id" });

        // rooms - keyed by roomCode
        const roomStore = database.createObjectStore("rooms", {
          keyPath: "roomCode",
        });
        roomStore.createIndex("byType", "type", { unique: false });

        // profiles - keyed by did for both own and peer profiles
        database.createObjectStore("profiles", { keyPath: "did" });
      }

      if (oldVersion < 2) {
        database.createObjectStore("savedGifs", { keyPath: "id" });
      }

      if (oldVersion < 3) {
        // Recreate profiles store with keyPath "did" instead of "id".
        // Peer profile data is dropped (it was broken anyway), but the user's
        // OWN profile (nickname + avatar) must survive - copy it across the
        // recreate instead of silently wiping it.
        let ownProfiles: unknown[] = [];
        if (database.objectStoreNames.contains("profiles")) {
          const all = (await transaction
            .objectStore("profiles")
            .getAll()) as unknown[];
          ownProfiles = all.filter((p) => {
            const rec = p as { isMe?: unknown; did?: unknown };
            return !!p && rec.isMe === true && typeof rec.did === "string";
          });
          database.deleteObjectStore("profiles");
        }
        const store = database.createObjectStore("profiles", {
          keyPath: "did",
        });
        for (const p of ownProfiles) store.put(p as OwnProfile);
      }

      if (oldVersion < 4) {
        database.createObjectStore("phonebook", { keyPath: "peerId" });
      }

      if (oldVersion < 5) {
        // Message-search index, one sealed row per room (see STORE_SPECS).
        database.createObjectStore("searchIndex", { keyPath: "roomCode" });
      }

      if (oldVersion < 6) {
        // Diagnostic event chunks, sealed (see STORE_SPECS). Never synced.
        const s = database.createObjectStore("diagnostics", { keyPath: "id" });
        s.createIndex("bySession", "sessionId", { unique: false });
      }
      if (oldVersion < 8) {
        // v7 only ever existed in pre-release builds of room profiles, which
        // sealed `kind` and had no byKind index; their rows cannot be found
        // by kind, so the store starts over rather than half-working.
        if (database.objectStoreNames.contains("roomProfiles")) {
          database.deleteObjectStore("roomProfiles");
        }
        const store = database.createObjectStore("roomProfiles", { keyPath: "id" });
        store.createIndex("byRoom", "roomCode", { unique: false });
        store.createIndex("byKind", "kind", { unique: false });
      }
      if (oldVersion < 9) {
        // Opening a room picked its files out of the whole store: every row
        // of every room, file bytes and all, read to keep a handful. The
        // index is over the stored roomCode - blinded on sealed rows, the
        // plaintext on rows the blinding sweep has not reached - exactly
        // like messages.byRoom; existing rows are indexed as it is built,
        // and nothing about a row changes.
        transaction
          .objectStore("attachments")
          .createIndex("byRoom", "roomCode", { unique: false });
      }
      if (oldVersion < 10) {
        // Soft blocks, sealed like the phonebook (see STORE_SPECS.blocks).
        database.createObjectStore("blocks", { keyPath: "did" });
      }
      if (oldVersion < 11) {
        // One channel's page without walking the whole room
        // (STORE_SPECS.messages.pairBlind). Only rows in a channel carry
        // roomChannel, so the index starts empty: every row already stored is
        // in the room's original chat, and stays there with nothing rewritten.
        transaction
          .objectStore("messages")
          .createIndex("byRoomChannelLamport", ["roomChannel", "lamport"], { unique: false });
      }
    },
    blocking() {
      // Someone wants to delete (or upgrade) this database and our open
      // handle is what stands in the way. deleteDatabase waits for EXCLUSIVE
      // access - forever, with no error and no timeout - and during a device
      // sync the app is still live: a message write that called getDB() in
      // the gap between wipeLocalDatabase() closing the cached handle and
      // the delete being processed re-opened the database, and that orphan
      // handle blocked the wipe for good. The import never ran, the target
      // froze at 80% and the source at 90%, with nothing to act on. Yielding
      // here lets the delete through; the next getDB() reopens.
      db?.close();
      db = null;
    },
  })) as AppDB;

  return db;
}

export const PAGE_SIZE = 50;

// ── at-rest encryption boundary ──────────────────────────────────────────────
// Rows go into IDB sealed (index fields clear, everything else AES-GCM) but
// keep their compile-time types; these two casts are the only place that lie
// lives. Crypto is async and an IDB transaction auto-commits the moment a
// non-IDB await runs inside it, so every read-modify-write below reads first,
// does its crypto OUTSIDE any transaction, then writes.

async function _seal<T extends object>(
  store: EncryptedStoreName,
  record: T
): Promise<T> {
  return (await sealRow(
    record as unknown as Record<string, unknown>,
    STORE_SPECS[store]
  )) as unknown as T;
}

async function _open<T>(
  store: EncryptedStoreName,
  row: T | undefined,
  opts?: { skipBytes?: boolean }
): Promise<T | undefined> {
  if (row === undefined) return undefined;
  try {
    return await openRow<T>(row, STORE_SPECS[store], opts);
  } catch (err) {
    if (isStorageLockedError(err)) throw err; // too-early read: stay loud
    // One undecryptable row (truncated blob, foreign key) degrades to one
    // missing row, never to a thrown query.
    console.warn(`[storage] dropped undecryptable ${store} row:`, err);
    rec(ev("storage.drop", { d: { store, count: 1 } }));
    return undefined;
  }
}

async function _openAll<T>(store: EncryptedStoreName, rows: T[]): Promise<T[]> {
  return openRows<T>(rows, STORE_SPECS[store]);
}

// ── Unreadable rows that repair themselves ────────────────────────────────────
//
// A row that will not decrypt is dropped from the read, which keeps one bad
// row from blanking a query - but for these two stores dropping it was not
// enough, because the row stayed and did damage on every read after:
//
// - watermarks: a sender whose row will not open is simply missing from
//   getWatermarksForRoom, so the digest tells every peer we hold nothing of
//   theirs and they re-send that sender's whole history. setWatermark then
//   refuses to replace the row - its regression guard trusts the CLEAR
//   maxLamport of the dead row, already high - so the loop never ended: a
//   room that had lived through older storage formats re-synced thousands of
//   messages every session, on every digest.
// - attachments: the status and data updates open the row first and gave up
//   when it would not, so a finished download was never stored and the file
//   was fetched again every session.
//
// Both hold nothing that cannot come back - a watermark is rebuilt by the
// sync it restarts, an attachment row by the next copy of its message
// (_ensureAttachmentRows) and its bytes by the swarm - so an unreadable row
// is deleted where a read finds it, and the next write lands clean.

type SelfHealingStore = "watermarks" | "attachments";

/** Which sealed write a row is: its random IV, or "plain" for an unsealed row. */
function _sealFingerprint(row: unknown): string {
  const iv = (row as { _enc?: { iv?: ArrayBuffer | ArrayBufferView } } | null)?._enc?.iv;
  if (!iv) return "plain";
  const bytes =
    iv instanceof ArrayBuffer
      ? new Uint8Array(iv)
      : new Uint8Array(iv.buffer, iv.byteOffset, iv.byteLength);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Delete rows that failed to open - but only if each is still the very row
 * that failed. The read and this delete are separate transactions, and a good
 * row written in between (setWatermark, a finished download) must survive.
 */
async function _purgeUnreadable(
  store: SelfHealingStore,
  rows: Array<{ id: string }>
): Promise<void> {
  if (!rows.length) return;
  try {
    const database = await getDB();
    const tx = database.transaction(store, "readwrite");
    let removed = 0;
    for (const row of rows) {
      const key = row.id as never;
      const current = await tx.store.get(key);
      if (current && _sealFingerprint(current) === _sealFingerprint(row)) {
        await tx.store.delete(key);
        removed += 1;
      }
    }
    await tx.done;
    if (removed) console.warn(`[storage] removed ${removed} unreadable ${store} row(s)`);
  } catch (err) {
    // Best effort: the row is still skipped, it just gets another chance to
    // be removed on the next read.
    console.warn(`[storage] could not remove unreadable ${store} rows:`, err);
  }
}

async function _openHealing<T extends { id: string }>(
  store: SelfHealingStore,
  row: T | undefined,
  opts?: { skipBytes?: boolean }
): Promise<T | undefined> {
  const opened = await _open<T>(store, row, opts);
  if (row !== undefined && opened === undefined) await _purgeUnreadable(store, [row]);
  return opened;
}

async function _openAllHealing<T extends { id: string }>(
  store: SelfHealingStore,
  rows: T[],
  opts?: { skipBytes?: boolean }
): Promise<T[]> {
  const settled = await Promise.allSettled(
    rows.map((r) => openRow<T>(r, STORE_SPECS[store], opts))
  );
  const out: T[] = [];
  const dead: T[] = [];
  settled.forEach((s, i) => {
    if (s.status === "fulfilled") out.push(s.value);
    else if (isStorageLockedError(s.reason)) throw s.reason;
    else dead.push(rows[i]);
  });
  if (dead.length) {
    rec(ev("storage.drop", { d: { store, count: dead.length } }));
    await _purgeUnreadable(store, dead);
  }
  return out;
}

// ── channels ─────────────────────────────────────────────────────────────────
//
// A message in a channel other than the room's original chat carries a
// sealed `channel` and, beside it in the clear, `roomChannel`: the keyed
// hash of the room and the channel together (STORE_SPECS.messages.pairBlind),
// indexed with the lamport. The original chat is every row WITHOUT one,
// which is how the history stored before channels is in it unchanged.
//
// Every read below takes an optional channel: absent means the whole room,
// as it always has - history sync, watermarks and digests stay whole-room -
// "" means the original chat, and an id means that channel.

/** The index key a channel's rows are stored under. */
function _roomChannelKey(roomCode: string, channel: string): Promise<Blinded> {
  return blindPair("roomChannel", roomCode, channel);
}

/**
 * Whether a stored row is in a channel other than the original chat, from
 * what is readable without decrypting it: the index hash on a sealed row, the
 * field itself on a plaintext one the at-rest sweep has not reached.
 */
function _inSomeChannel(row: unknown): boolean {
  const r = row as { roomChannel?: unknown; channel?: unknown };
  return typeof r.roomChannel === "string" || (typeof r.channel === "string" && r.channel !== "");
}

/** Whether a row read for `channel` (see above) belongs in it. */
function _rowInChannel(row: unknown, channel: string | undefined): boolean {
  if (channel === undefined) return true;
  return channel === "" ? !_inSomeChannel(row) : true;
}

/**
 * The index ranges a read for `channel` walks, newest-first cursors over
 * each. A channel has one: its own index. The room and the original chat
 * walk the room index, twice during the migration window (see getMessages).
 */
async function _channelRanges(
  roomCode: string,
  channel: string | undefined,
  from: number,
  to: number
): Promise<Array<{ index: "byRoomLamport" | "byRoomChannelLamport"; range: IDBKeyRange }>> {
  if (channel) {
    const key = await _roomChannelKey(roomCode, channel);
    return [{ index: "byRoomChannelLamport", range: IDBKeyRange.bound([key, from], [key, to]) }];
  }
  const blindRoomCode = await blindValue(roomCode);
  const ranges: Array<{ index: "byRoomLamport"; range: IDBKeyRange }> = [
    { index: "byRoomLamport", range: IDBKeyRange.bound([blindRoomCode, from], [blindRoomCode, to]) },
  ];
  if (!isMigrationComplete()) {
    ranges.push({ index: "byRoomLamport", range: IDBKeyRange.bound([roomCode, from], [roomCode, to]) });
  }
  return ranges;
}

/**
 * Rows opened for a channel, checked against the channel they carry: the
 * index hash says where a row was filed, the sealed field is what it says.
 *
 * The original chat too. Its walk keeps every row without the index field,
 * and a row can carry a channel without one: an older build seals no index
 * field, and one that imported a newer device's backup or device sync
 * stored channel rows that way - which, once that device updates, would
 * otherwise read as messages of the original chat.
 */
function _keepChannel(rows: Message[], channel: string | undefined): Message[] {
  if (channel === undefined) return rows;
  if (channel === "") return rows.filter((m) => !m.channel);
  return rows.filter((m) => m.channel === channel);
}

/**
 * Load a page of messages for a room, sorted by lamport ascending.
 * Pass beforeLamport for cursor-based pagination (scroll up to load older).
 */
export async function getMessages(
  roomCode: string,
  beforeLamport?: number | MessageCursor,
  /**
   * Set to whether this read hit the page cap.
   *
   * Callers cannot infer it from the length they get back: the cap is
   * applied to the SEALED rows, and _openAll then drops any that fail to
   * decrypt, so a full page can arrive as 49 and look like the end of the
   * room when it is not.
   */
  out?: { capped: boolean },
  /** One channel's page (see "channels" above); absent, the whole room's. */
  channel?: string
): Promise<Message[]> {
  const database = await getDB();

  // TWO cursors, walked together newest-first, not two getAll()s merged.
  // getAll over the range materializes the WHOLE room to return one page - on
  // a long-lived room that is tens of thousands of sealed rows built and
  // thrown away every time the chat opens, which is the memory spike this
  // file avoids everywhere else. A cursor per range keeps the early exit: we
  // stop as soon as the page is full, having read about PAGE_SIZE rows.
  //
  // The second cursor exists only for the migration window: until the sweep
  // finishes, a room's history is split between blinded and plaintext rows,
  // and reading just one of them silently drops half the conversation.
  const before = typeof beforeLamport === "object" ? beforeLamport : undefined;
  const top = before?.lamport ?? (typeof beforeLamport === "number" ? beforeLamport : Number.MAX_SAFE_INTEGER);
  const exclusive = typeof beforeLamport === "number";
  const ranges = await _channelRanges(roomCode, channel, 0, top);

  const tx = database.transaction("messages");
  const cursors = await Promise.all(
    ranges.map((r) =>
      tx.store
        .index(r.index)
        .openCursor(IDBKeyRange.bound(r.range.lower, r.range.upper, false, exclusive), "prev")
    )
  );

  const results: Message[] = [];
  if (before) {
    for (let i = 0; i < cursors.length; i++) {
      let c = cursors[i];
      if (c && c.value.lamport === before.lamport && c.value.id > before.id) {
        c = await c.continuePrimaryKey(c.key, before.id);
      }
      if (c && c.value.lamport === before.lamport && c.value.id === before.id) c = await c.continue();
      cursors[i] = c;
    }
  }
  const seen = new Set<string>();
  for (;;) {
    // Whichever cursor is sitting on the newer row goes next, so the merged
    // walk stays in lamport-descending order exactly as one cursor was.
    let pick = -1;
    for (let i = 0; i < cursors.length; i++) {
      const c = cursors[i];
      if (!c) continue;
      if (pick === -1 || compareMessages(c.value, cursors[pick]!.value) > 0) {
        pick = i;
      }
    }
    if (pick === -1) break;
    const cursor = cursors[pick]!;
    const row = cursor.value;
    // Plugin updates are stored as messages but never rendered (card state
    // replays them from storage directly). Letting them fill the page meant
    // one steam-roulette library link (~40 update rows per member) pushed
    // every real message out of the newest page.
    //
    // The original chat's page skips the rows of other channels on the same
    // walk, from their clear index field: no decrypt, and a room nobody made
    // a channel in has nothing to skip.
    if (row.type !== MessageType.PluginUpdate && _rowInChannel(row, channel) && !seen.has(row.id)) {
      seen.add(row.id);
      results.push(row);
      if (results.length >= PAGE_SIZE) break;
    }
    cursors[pick] = await cursor.continue();
  }

  if (out) out.capped = results.length >= PAGE_SIZE;
  // Decrypt AFTER filtering - the filter reads only clear fields.
  return _keepChannel(await _openAll("messages", results.reverse()), channel);
}

/**
 * Just the newest message of a room - for inbox previews, where loading a
 * whole page per room adds up.
 */
export async function getLastMessage(
  roomCode: string,
  /** The newest of one channel (see "channels" above); absent, of the room. */
  channel?: string
): Promise<Message | undefined> {
  if (channel !== undefined) return _lastInChannel(roomCode, channel);
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  const blindedRange = IDBKeyRange.bound(
    [blindRoomCode, 0],
    [blindRoomCode, Number.MAX_SAFE_INTEGER]
  );
  const newest = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .openCursor(blindedRange, "prev");

  // During migration, also check the plaintext range in case the newest
  // message has not been migrated yet
  if (!isMigrationComplete()) {
    const plaintextRange = IDBKeyRange.bound(
      [roomCode, 0],
      [roomCode, Number.MAX_SAFE_INTEGER]
    );
    const plaintextNewest = await database
      .transaction("messages")
      .store.index("byRoomLamport")
      .openCursor(plaintextRange, "prev");
    // Return whichever is newer
    if (plaintextNewest && (!newest || compareMessages(plaintextNewest.value, newest.value) > 0)) {
      return _open("messages", plaintextNewest.value);
    }
  }

  return _open("messages", newest?.value);
}

/** getLastMessage for one channel: the newest row of it that opens. */
async function _lastInChannel(roomCode: string, channel: string): Promise<Message | undefined> {
  const database = await getDB();
  const ranges = await _channelRanges(roomCode, channel, 0, Number.MAX_SAFE_INTEGER);
  const tx = database.transaction("messages");
  const cursors = await Promise.all(
    ranges.map((r) => tx.store.index(r.index).openCursor(r.range, "prev"))
  );
  for (;;) {
    let pick = -1;
    for (let i = 0; i < cursors.length; i++) {
      const c = cursors[i];
      if (!c) continue;
      if (pick === -1 || compareMessages(c.value, cursors[pick]!.value) > 0) pick = i;
    }
    if (pick === -1) return undefined;
    const cursor = cursors[pick]!;
    if (_rowInChannel(cursor.value, channel)) {
      // The newest row only, like getLastMessage: one that will not open
      // reads as none rather than as an older message.
      const opened = await _open<Message>("messages", cursor.value);
      return opened ? _keepChannel([opened], channel)[0] : undefined;
    }
    cursors[pick] = await cursor.continue();
  }
}

/**
 * Whether anything is stored in a room: one key read from the index, nothing
 * opened or decrypted. For the checks that only ask whether a conversation is
 * empty, which getLastMessage answered by decrypting its newest row - once per
 * saved DM at every connect, before any of them was joined.
 */
export async function roomHoldsMessages(roomCode: string): Promise<boolean> {
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  const blinded = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .getKey(
      IDBKeyRange.bound([blindRoomCode, 0], [blindRoomCode, Number.MAX_SAFE_INTEGER])
    );
  if (blinded !== undefined) return true;
  if (isMigrationComplete()) return false;
  // During migration a row may still sit under the plaintext room code.
  const plaintext = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .getKey(IDBKeyRange.bound([roomCode, 0], [roomCode, Number.MAX_SAFE_INTEGER]));
  return plaintext !== undefined;
}

/**
 * Logical allocation for ALL conversations, including legacy epoch-sized DM
 * counters. Stored rows and durable sync watermarks establish a floor even
 * after reload or history pruning. No wall-clock reading participates.
 */
const _messageLamportChain = new Map<string, Promise<number>>();

export function nextMessageLamport(roomCode: string): Promise<number> {
  const prev = _messageLamportChain.get(roomCode) ?? Promise.resolve(0);
  const next = prev.then(async () => {
    const [stored, watermarks, room] = await Promise.all([
      getLastMessage(roomCode), getWatermarksForRoom(roomCode), getRoom(roomCode),
    ]);
    observeLamport(roomCode, stored?.lamport ?? 0);
    observeLamport(roomCode, room?.lastSeenLamport ?? 0);
    for (const value of Object.values(watermarks)) observeLamport(roomCode, value);
    return issueLamport(roomCode);
  });
  _messageLamportChain.set(
    roomCode,
    next.catch(() => 0)
  );
  return next;
}

/** Compatibility for callers using the old API; timestamp is display-only. */
export function nextDmLamport(roomCode: string, _ts?: number): Promise<number> {
  return nextMessageLamport(roomCode);
}

/**
 * Newest message in a room from anyone but the given sender - lets read
 * acks name the peer's latest message even when the loaded page holds
 * only our own.
 */
export async function getLastMessageFrom(
  roomCode: string,
  notSenderId: string
): Promise<Message | undefined> {
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  const blindedNotSenderId = await blindValue(notSenderId);

  // Early exit on first match: walk cursors from newest-first, picking the
  // newer message from whichever cursor has one, and return immediately on
  // the first message not from the excluded sender. This avoids materializing
  // the entire range. During migration, use two cursors and walk together.
  const ranges = [
    IDBKeyRange.bound(
      [blindRoomCode, 0],
      [blindRoomCode, Number.MAX_SAFE_INTEGER]
    ),
  ];
  if (!isMigrationComplete()) {
    ranges.push(
      IDBKeyRange.bound(
        [roomCode, 0],
        [roomCode, Number.MAX_SAFE_INTEGER]
      )
    );
  }

  const tx = database.transaction("messages");
  const index = tx.store.index("byRoomLamport");
  const cursors = await Promise.all(
    ranges.map((r) => index.openCursor(r, "prev"))
  );

  for (;;) {
    // Pick the cursor sitting on the newer message
    let pick = -1;
    for (let i = 0; i < cursors.length; i++) {
      const c = cursors[i];
      if (!c) continue;
      if (pick === -1 || c.value.lamport > cursors[pick]!.value.lamport) {
        pick = i;
      }
    }
    if (pick === -1) break; // No more messages

    const cursor = cursors[pick]!;
    const msg = cursor.value;
    if (msg.senderId !== blindedNotSenderId) {
      // Found a message not from the excluded sender
      return _open("messages", msg);
    }
    cursors[pick] = await cursor.continue();
  }

  return undefined;
}

/**
 * Fetch every message for a room with no page limit.
 * Only used for sync - do not use for display.
 */
export async function getAllMessages(roomCode: string): Promise<Message[]> {
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  const blindedRange = IDBKeyRange.bound(
    [blindRoomCode, 0],
    [blindRoomCode, Number.MAX_SAFE_INTEGER]
  );
  const results = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .getAll(blindedRange);

  // During migration, also query the plaintext range to see unmigrated rows
  if (!isMigrationComplete()) {
    const plaintextRange = IDBKeyRange.bound(
      [roomCode, 0],
      [roomCode, Number.MAX_SAFE_INTEGER]
    );
    const plaintextResults = await database
      .transaction("messages")
      .store.index("byRoomLamport")
      .getAll(plaintextRange);
    // Deduplicate by id
    const byId = new Map<string, Message>();
    for (const m of results) {
      byId.set(m.id, m);
    }
    for (const m of plaintextResults) {
      byId.set(m.id, m);
    }
    return _openAll("messages", Array.from(byId.values()));
  }

  return _openAll("messages", results);
}

/**
 * Only the room's PluginCard messages. type is a CLEAR field, so the cursor
 * walk filters without decrypting and only the few card rows pay for
 * crypto - callers used getAllMessages for this, which decrypts the entire
 * room history and froze the UI for seconds on every rescan.
 */
export async function getPluginCardMessages(
  roomCode: string,
  snapshot?: { version?: number }
): Promise<Message[]> {
  return getMessagesOfTypes(roomCode, [MessageType.PluginCard], snapshot);
}

/**
 * Only the room's messages of the given clear types, decrypted, in lamport
 * order (id breaks ties, as the index does). Answered from the room's typed
 * rows (below), so only the first read pays for the room. `snapshot.version`
 * names the rows this answer came from: the same version is the same rows,
 * which lets a caller keep what it built from them. The array is the
 * caller's; the messages in it are shared - read them, never change them.
 */
export async function getMessagesOfTypes(
  roomCode: string,
  types: ChatMessageType[],
  snapshot?: { version?: number }
): Promise<Message[]> {
  const wanted = new Set<ChatMessageType>(types);
  const held = await _typedRowsFor(roomCode, wanted);
  if (snapshot) snapshot.version = held.version;
  const key = [...wanted].sort().join(",");
  let sorted = held.sorted.get(key);
  if (!sorted) {
    sorted = [...held.rows.values()]
      .filter((m) => wanted.has(m.type))
      .sort(_typedOrder);
    held.sorted.set(key, sorted);
  }
  return sorted.slice();
}

// ── typed rows, kept decrypted ───────────────────────────────────────────────
//
// Plugin cards, plugin updates and reactions, per room, decrypted once and
// kept. Each of these reads was a getAll over EVERY row of the room plus a
// decrypt of the matching ones, and they come in crowds: a room open builds
// every plugin card on screen, a call keeps asking which cards are tiles,
// every reaction click asks for the reaction rows - and one member's pile of
// cards made a room open cost one such read per card, on every member's
// client.
//
// Kept current by the stored-message hook, which every write path fires, and
// checked before each use against the room's row count, which costs the
// database a walk over keys and the page nothing: a change the hook cannot
// see (a deleted room, another tab) moves the count, and a moved count is a
// fresh read, never a stale answer. Locking drops it with everything else
// decrypted.

interface TypedRows {
  /** The handle it was read through: a reopened database is another one. */
  database: AppDB;
  /** Rows of EVERY type in the room that this copy accounts for. */
  count: number;
  /** The types `rows` holds in full. */
  types: Set<ChatMessageType>;
  rows: Map<string, Message>;
  /** Moves whenever `rows` does. */
  version: number;
  /** Sorted answers by type set, until `rows` moves. */
  sorted: Map<string, Message[]>;
  /** Roughly what `rows` weighs, for TYPED_ROWS_BYTES. */
  bytes: number;
}

/** By room, least recently used first. */
const _typedRows = new Map<string, TypedRows>();
const _typedLoads = new Map<string, Promise<TypedRows>>();
/** Rows stored while a room's read is in flight, merged when it lands. */
const _typedPending = new Map<string, Message[]>();
let _typedVersion = 0;
let _typedHooked = false;
/**
 * How many rooms stay decrypted, and roughly how much of them. The bytes are
 * the real bound; the room count is generous because a pinned plugin widget
 * looks at every saved room every few seconds, and a small count would push
 * the open room and the call's out each time. The room just read always
 * stays, whatever its size: a room heavy with rows is exactly the one that
 * must not be read again on every card.
 */
const TYPED_ROWS_ROOMS = 32;
const TYPED_ROWS_BYTES = 24 * 1024 * 1024;

function _typedOrder(a: Message, b: Message): number {
  return a.lamport - b.lamport || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function _typedRowBytes(m: Message): number {
  return 256 + (m.content?.length ?? 0) * 2;
}

function _hookTypedRows(): void {
  if (_typedHooked) return;
  _typedHooked = true;
  onMessageStored(_noteTypedRow);
  onIdentityLock(() => {
    _typedRows.clear();
    _typedPending.clear();
  });
}

function _noteTypedRow(msg: Message): void {
  _typedPending.get(msg.roomCode)?.push(msg);
  const held = _typedRows.get(msg.roomCode);
  if (!held) return;
  if (!held.types.has(msg.type)) {
    // Taken as new. If it was a rewrite of a row we hold no copy of, the
    // count disagrees on the next read and that read starts over.
    held.count += 1;
    return;
  }
  const before = held.rows.get(msg.id);
  if (before) held.bytes -= _typedRowBytes(before);
  else held.count += 1;
  const row = { ...msg };
  held.rows.set(msg.id, row);
  held.bytes += _typedRowBytes(row);
  held.version = ++_typedVersion;
  held.sorted.clear();
}

/** Every row of the room, in both ranges while the blinding sweep runs. */
async function _roomRowCount(database: AppDB, roomCode: string): Promise<number> {
  const blindRoomCode = await blindValue(roomCode);
  const index = database.transaction("messages").store.index("byRoomLamport");
  const blinded = index.count(
    IDBKeyRange.bound([blindRoomCode, 0], [blindRoomCode, Number.MAX_SAFE_INTEGER])
  );
  if (isMigrationComplete()) return blinded;
  const plaintext = index.count(
    IDBKeyRange.bound([roomCode, 0], [roomCode, Number.MAX_SAFE_INTEGER])
  );
  return (await blinded) + (await plaintext);
}

function _coversTypes(held: TypedRows, wanted: Set<ChatMessageType>): boolean {
  for (const t of wanted) if (!held.types.has(t)) return false;
  return true;
}

async function _typedRowsFor(
  roomCode: string,
  wanted: Set<ChatMessageType>
): Promise<TypedRows> {
  _hookTypedRows();
  const database = await getDB();
  const held = _typedRows.get(roomCode);
  if (held && held.database === database && _coversTypes(held, wanted)) {
    const count = await _roomRowCount(database, roomCode);
    if (_typedRows.get(roomCode) === held && count === held.count) {
      _typedRows.delete(roomCode);
      _typedRows.set(roomCode, held);
      return held;
    }
  }
  return _loadTypedRows(roomCode, database, wanted);
}

/** One read per room at a time; everyone asking meanwhile shares it. */
function _loadTypedRows(
  roomCode: string,
  database: AppDB,
  wanted: Set<ChatMessageType>
): Promise<TypedRows> {
  const inflight = _typedLoads.get(roomCode);
  if (inflight) {
    return inflight.then((loaded) =>
      loaded.database === database && _coversTypes(loaded, wanted)
        ? loaded
        : _loadTypedRows(roomCode, database, wanted)
    );
  }
  const load = _readTypedRows(roomCode, database, wanted);
  _typedLoads.set(roomCode, load);
  void load
    .finally(() => {
      if (_typedLoads.get(roomCode) === load) _typedLoads.delete(roomCode);
    })
    .catch(() => {});
  return load;
}

async function _readTypedRows(
  roomCode: string,
  database: AppDB,
  wanted: Set<ChatMessageType>
): Promise<TypedRows> {
  const epoch = writeEpoch;
  const prev = _typedRows.get(roomCode);
  const reuse = prev?.database === database ? prev : undefined;
  const types = new Set<ChatMessageType>([...(reuse?.types ?? []), ...wanted]);
  const pending: Message[] = [];
  _typedPending.set(roomCode, pending);
  try {
    // One bulk read, then filter on clear fields, then decrypt survivors.
    // NOT a cursor: an await per row is an IDB round-trip per message, and
    // walking a big room that way (recurring, per digest) jammed the
    // database enough to delay live attachment writes and sends. Sealed
    // message rows are small; materializing them raw is the cheap part -
    // the decrypt is what must stay scoped.
    const raw = await _rawRoomMessages(roomCode);
    // A row already held decrypted is not decrypted again: a type joining
    // the set, or a count that moved, costs only the rows that are new.
    const rows = new Map<string, Message>();
    const toOpen: Message[] = [];
    for (const r of raw) {
      if (!types.has(r.type)) continue;
      const kept = reuse?.rows.get(r.id);
      if (kept && kept.type === r.type && kept.lamport === r.lamport) {
        rows.set(r.id, kept);
      } else {
        toOpen.push(r);
      }
    }
    for (const m of await _openAll<Message>("messages", toOpen)) rows.set(m.id, m);
    // Rows stored while this read ran are in its snapshot or after it; either
    // way they belong here, and only the ones after it change the count.
    const ids = new Set(raw.map((r) => r.id));
    let count = raw.length;
    for (const m of pending) {
      if (!ids.has(m.id)) {
        ids.add(m.id);
        count += 1;
      }
      if (types.has(m.type)) rows.set(m.id, { ...m });
    }
    let bytes = 0;
    for (const m of rows.values()) bytes += _typedRowBytes(m);
    const loaded: TypedRows = {
      database,
      count,
      types,
      rows,
      version: ++_typedVersion,
      sorted: new Map(),
      bytes,
    };
    // Not past a lock, a closed database or the room's deletion (which drops
    // `pending`): a read that straddled one still answers its caller, but
    // keeps nothing.
    if (epoch === writeEpoch && db === database && _typedPending.get(roomCode) === pending) {
      _typedRows.delete(roomCode);
      _typedRows.set(roomCode, loaded);
      _trimTypedRows(roomCode);
    }
    return loaded;
  } finally {
    if (_typedPending.get(roomCode) === pending) _typedPending.delete(roomCode);
  }
}

/**
 * A deleted room's rows go from memory with it, now rather than whenever the
 * room is read again or pushed out. Whoever asks next reads afresh.
 */
function _dropTypedRows(roomCode: string): void {
  _typedRows.delete(roomCode);
  _typedPending.delete(roomCode);
  _typedLoads.delete(roomCode);
}

function _trimTypedRows(keep: string): void {
  let bytes = 0;
  for (const held of _typedRows.values()) bytes += held.bytes;
  for (const [roomCode, held] of _typedRows) {
    if (_typedRows.size <= TYPED_ROWS_ROOMS && bytes <= TYPED_ROWS_BYTES) break;
    if (roomCode === keep) continue;
    _typedRows.delete(roomCode);
    bytes -= held.bytes;
  }
}

/**
 * Raw (still-sealed) message rows for a room - one bulk index read. `from`
 * is the lowest lamport wanted.
 */
async function _rawRoomMessages(roomCode: string, from = 0): Promise<Message[]> {
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  const blindedRange = IDBKeyRange.bound(
    [blindRoomCode, from],
    [blindRoomCode, Number.MAX_SAFE_INTEGER]
  );
  const results = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .getAll(blindedRange);

  // During migration, also query the plaintext range to see unmigrated rows
  if (!isMigrationComplete()) {
    const plaintextRange = IDBKeyRange.bound(
      [roomCode, from],
      [roomCode, Number.MAX_SAFE_INTEGER]
    );
    const plaintextResults = await database
      .transaction("messages")
      .store.index("byRoomLamport")
      .getAll(plaintextRange);
    // Deduplicate by id
    const byId = new Map<string, Message>();
    for (const m of results) {
      byId.set(m.id, m);
    }
    for (const m of plaintextResults) {
      byId.set(m.id, m);
    }
    return Array.from(byId.values());
  }

  return results;
}

/**
 * Per-sender maximum lamport for a room, from CLEAR fields alone - digest
 * reconciliation needs nothing else, and building this via getAllMessages
 * decrypted the entire room on every background digest exchange.
 *
 * Returns a map keyed by REAL DID (not blinded): watermarks are advertised
 * on the wire keyed by real identities. Rows are grouped by blinded senderId
 * (cheap), then exactly one row per group is decrypted to get the real DID.
 */
export async function getSenderMaxLamports(
  roomCode: string
): Promise<Map<string, number>> {
  const rows = await _rawRoomMessages(roomCode);
  // Group by blinded senderId and track the highest lamport per group.
  const highestByBlinded = new Map<string, { lamport: number; row: Message }>();
  for (const row of rows) {
    const { senderId, lamport } = row;
    const at = highestByBlinded.get(senderId);
    if (at === undefined || lamport > at.lamport) {
      highestByBlinded.set(senderId, { lamport, row });
    }
  }

  // Decrypt exactly one row per distinct blinded sender to get the real DID.
  const result = new Map<string, number>();
  for (const { lamport, row } of highestByBlinded.values()) {
    const decrypted = await _open<Message>("messages", row);
    if (decrypted?.senderId) {
      result.set(decrypted.senderId, lamport);
    }
  }
  return result;
}

/**
 * Messages above a peer's per-sender watermarks - the sync push. The
 * filter runs on CLEAR senderId/lamport, so only the rows actually being
 * pushed are decrypted (previously the whole room, twice per exchange).
 *
 * watermarks parameter is keyed by real DID (from the wire); stored senderId
 * fields are blinded, so we blind each key once up front for the comparison.
 */
export async function getMessagesAboveWatermarks(
  roomCode: string,
  watermarks: Record<string, number>
): Promise<Message[]> {
  // Only rows above the peer's watermark for a sender it is behind on can be
  // missing, so the read starts at the lowest of those instead of at the
  // room's first row: a member back from a short absence lacks the last few
  // rows, not the whole history. Not the lowest over every sender: one who
  // posted once, long ago, kept the peer's mark for them at that old row and
  // dragged nearly every read back to the start of the room. A peer that
  // lacks a sender entirely still reads from the start.
  const held = await senderMaxLamports(roomCode);
  let floor = Infinity;
  for (const [senderId, max] of held) {
    const at = watermarks[senderId];
    const theirs = typeof at === "number" && Number.isSafeInteger(at) ? at : -1;
    if (theirs < max) floor = Math.min(floor, theirs);
  }
  if (floor === Infinity) return [];
  const rows = await _rawRoomMessages(roomCode, Math.max(0, floor + 1));
  // Build maps of watermarks for both blinded and plaintext forms to handle
  // the migration window. A legacy row has plaintext senderId and needs the
  // plaintext watermark value. Blinded rows need the blinded value. Checking
  // both ensures no messages are over-included by missing their watermark.
  const blindedWatermarks = new Map<string, number>();
  const plaintextWatermarks = new Map<string, number>();
  for (const [did, maxLamport] of Object.entries(watermarks)) {
    const blinded = await blindValue(did);
    blindedWatermarks.set(blinded, maxLamport);
    plaintextWatermarks.set(did, maxLamport);
  }
  return _openAll(
    "messages",
    rows.filter((r) => {
      const blinded = blindedWatermarks.get(r.senderId);
      const plaintext = plaintextWatermarks.get(r.senderId);
      const maxLamport = blinded !== undefined ? blinded : plaintext ?? -1;
      return r.lamport > maxLamport;
    })
  );
}

/** Whether `did` wrote anything in the room: clear fields only, no decrypt. */
export async function roomHasMessageFrom(roomCode: string, did: string): Promise<boolean> {
  const database = await getDB();
  const [ranges, blinded] = await Promise.all([
    _roomLamportRanges(roomCode, 0, Number.MAX_SAFE_INTEGER, false),
    blindValue(did),
  ]);
  // A move announcer missing from the roster may have written only once,
  // or never. Probe by sender before copying the entire archive. Bound the
  // probe because this index also covers every OTHER room on the device.
  const store = database.transaction("messages").store;
  const bySender = store.index("bySender");
  const limit = 8;
  const keys = blinded === did ? [blinded] : [blinded, did as Blinded];
  const batches = await Promise.all(keys.map((key) => bySender.getAll(key, limit)));
  for (const rows of batches) {
    if (rows.some((row) =>
      typeof row.lamport === "number" && row.lamport >= 0 &&
      row.lamport <= Number.MAX_SAFE_INTEGER &&
      ranges.some((range) => range.lower[0] === row.roomCode)
    )) return true;
  }
  if (batches.every((rows) => rows.length < limit)) return false;

  // A full batch is inconclusive. Check the room in the same snapshot.
  const byRoom = store.index("byRoomLamport");
  for (const range of ranges) {
    const rows = await byRoom.getAll(range);
    if (rows.some((r) => r.senderId === blinded || r.senderId === did)) return true;
  }
  return false;
}

export async function getMessage(id: string): Promise<Message | undefined> {
  const database = await getDB();
  return _open("messages", await database.get("messages", id));
}

/**
 * Clear fields of a stored message - readable without decrypting it.
 *
 * WARNING: roomCode and senderId are BLINDED values. Callers that compare
 * them against wire-supplied values must blind the wire values first.
 */
export interface MessageClearFields {
  roomCode: string; // blinded
  senderId: string; // blinded
  lamport: number;
}

/**
 * Clear fields for the message ids we hold, in ONE transaction and with no
 * decryption at all: roomCode, senderId and lamport all live outside the
 * sealed blob (see STORE_SPECS). Every caller is a hot path that only needs
 * these - the sync relocation check, and the DM receipt paths, which used to
 * call getMessage per id and so paid a transaction plus a full AES-GCM
 * decrypt and JSON.parse of the whole row to read one string.
 *
 * Returns blinded roomCode and senderId values (see MessageClearFields).
 */
export async function messageClearFieldsByIds(
  ids: string[]
): Promise<Map<string, MessageClearFields>> {
  // Ids arrive straight off the wire on the sync path. IDBObjectStore.get()
  // throws DataError synchronously for undefined or null, which would reject
  // the Promise.all below and abandon the whole batch, so filter first.
  const wanted = ids.filter((id) => typeof id === "string" && id.length > 0);
  if (!wanted.length) return new Map();
  const database = await getDB();
  const out = new Map<string, MessageClearFields>();
  // ONE transaction for the whole batch. A get() per id opens a transaction
  // each, and cursor-per-row awaits jamming IDB is precisely the regression
  // this file's other queries were rewritten to avoid - and these run on the
  // sync and receipt paths, which were profiled as a CPU problem once already.
  const tx = database.transaction("messages", "readonly");
  await Promise.all([
    ...wanted.map(async (id) => {
      const row = (await tx.store.get(id)) as
        | { roomCode?: unknown; senderId?: unknown; lamport?: unknown }
        | undefined;
      if (
        row &&
        typeof row.roomCode === "string" &&
        typeof row.senderId === "string" &&
        typeof row.lamport === "number"
      ) {
        out.set(id, {
          roomCode: row.roomCode,
          senderId: row.senderId,
          lamport: row.lamport,
        });
      }
    }),
    tx.done,
  ]);
  return out;
}

/** Fired after a message row lands in storage. The search corpus and its
 *  sealed index keep themselves current through this instead of hooking
 *  every send/receive/sync call site. */
const _messageStoredListeners = new Set<(msg: Message) => void>();

export function onMessageStored(cb: (msg: Message) => void): () => void {
  _messageStoredListeners.add(cb);
  return () => _messageStoredListeners.delete(cb);
}

function _notifyMessageStored(msg: Message): void {
  for (const cb of _messageStoredListeners) {
    try {
      cb(msg);
    } catch (err) {
      console.warn("[storage] message-stored listener failed:", err);
    }
  }
}

/**
 * getSenderMaxLamports, kept in memory per room for the session.
 *
 * Every digest a peer sent us paid for that read of the room's every row -
 * one per visible member per repair tick in a quiet room, forever, and a
 * burst of them queued writes behind it - to answer a question whose answer
 * only changes when a row is stored. So a room is read once, the first time
 * it is asked about, and from then on each stored row moves its sender's
 * entry. The map handed out is a copy, the caller's to change.
 */
const _senderMax = new Map<string, { map: Map<string, number>; ready: Promise<void> }>();

export async function senderMaxLamports(roomCode: string): Promise<Map<string, number>> {
  let entry = _senderMax.get(roomCode);
  if (!entry) {
    // In place before the read, so a row stored while it runs still counts.
    const map = new Map<string, number>();
    const created = { map, ready: Promise.resolve() };
    created.ready = getSenderMaxLamports(roomCode).then(
      (read) => {
        for (const [senderId, lamport] of read) _raiseSenderMax(map, senderId, lamport);
      },
      (err) => {
        if (_senderMax.get(roomCode) === created) _senderMax.delete(roomCode);
        throw err;
      }
    );
    _senderMax.set(roomCode, created);
    entry = created;
  }
  await entry.ready;
  return new Map(entry.map);
}

function _raiseSenderMax(map: Map<string, number>, senderId: string, lamport: number): void {
  if (typeof senderId !== "string" || !senderId || !Number.isFinite(lamport)) return;
  if ((map.get(senderId) ?? -Infinity) < lamport) map.set(senderId, lamport);
}

onMessageStored((msg) => {
  const entry = _senderMax.get(msg.roomCode);
  if (entry) _raiseSenderMax(entry.map, msg.senderId, msg.lamport);
});
// Rows belong to the identity that stored them.
onIdentityLock(() => _senderMax.clear());

export async function putMessage(message: Message, guard: WriteGuard = captureWriteGuard()): Promise<void> {
  const database = await getDB();
  guard();
  const sealed = await _seal("messages", message);
  await guardedCommit(database, "messages", guard, async tx => { await tx.store.put(sealed); });
  _notifyMessageStored(message);
}

/**
 * The messages a MERGE import brings in: never a row already held. A backup
 * is a file, possibly someone else's, and reusing a real message's id was how
 * one replaced a genuine signed row with forged content under any sender.
 * Resolves the number actually added.
 */
export async function bulkAddNewMessages(messages: Message[], guard: WriteGuard = captureWriteGuard()): Promise<number> {
  const database = await getDB();
  guard();
  const sealed = await Promise.all(messages.map((m) => _seal("messages", m)));
  const added: Message[] = [];
  await guardedCommit(database, "messages", guard, async tx => {
    for (let i = 0; i < sealed.length; i++) {
      if ((await tx.store.getKey(messages[i].id)) !== undefined) continue;
      await tx.store.put(sealed[i]);
      added.push(messages[i]);
    }
  });
  for (const m of added) _notifyMessageStored(m);
  return added.length;
}

/** Which of these message ids this device already holds, by key alone. */
export async function heldMessageIds(ids: string[]): Promise<Set<string>> {
  const database = await getDB();
  const tx = database.transaction("messages", "readonly");
  const keys = await Promise.all(ids.map((id) => tx.store.getKey(id)));
  await tx.done;
  return new Set(ids.filter((_, i) => keys[i] !== undefined));
}

export async function bulkPutMessages(messages: Message[], guard: WriteGuard = captureWriteGuard()): Promise<void> {
  const database = await getDB();
  guard();
  const sealed = await Promise.all(messages.map((m) => _seal("messages", m)));
  await guardedCommit(database, "messages", guard, async tx => { await Promise.all(sealed.map(m => tx.store.put(m))); });
  for (const m of messages) _notifyMessageStored(m);
}

// ── message-search index rows ────────────────────────────────────────────────

export async function getSearchIndex(
  roomCode: string
): Promise<SearchIndexRecord | undefined> {
  const database = await getDB();
  const row = await database.get("searchIndex", await blindValue(roomCode));
  if (!row) return undefined;
  try {
    return await _open<SearchIndexRecord>("searchIndex", row);
  } catch (err) {
    // Locked storage stays loud, same as every other reader in this file.
    if (isStorageLockedError(err)) throw err;
    // Sealed under a previous identity's key (or corrupt): treated as
    // missing, the sweep rebuilds it under the current key.
    return undefined;
  }
}

/**
 * Write a room's sealed search index, unless the room is gone or the row
 * would not be sealed under the key its entries were read with. Returns
 * whether it was written.
 *
 * An index row exists only while the rows its entries were read from are
 * stored. They are checked in one transaction with the write, and
 * deleteMessagesForRoom drops the row in the transaction that drops the
 * messages, so whichever of the two runs second, no index outlives its
 * room. That holds across tabs too: a tab that kept its search corpus after
 * another tab took the node never hears of a deletion there, and its next
 * write would bring back the text of every message in the deleted room -
 * even once the room fills again over there, with as many rows as before,
 * none of them these.
 */
export async function putSearchIndex(
  record: SearchIndexRecord,
  options: {
    /**
     * The row's key as the entries were read: the room code blinded under
     * the storage key of the time (corpus.svelte.ts). A row that seals to
     * another key is not written: the storage key changed since, which a
     * restore does without a lock event, and this session's message text
     * would be sealed into the database that replaces it.
     */
    rowKey?: Blinded;
    /** The room's rows when the entries were checked against them. Fewer
     *  by the time of the write means rows were deleted meanwhile. */
    minRows?: number;
    /** The ids of the messages the entries were read from. Each must still
     *  be one of the room's rows: a count alone is met again by a room
     *  deleted elsewhere and filled again. */
    ids?: readonly string[];
    /** Asked once the row is sealed, and again right before the write: a
     *  room deleted in this tab meanwhile must not get the index back. */
    stillWanted?: () => boolean;
  } = {}
): Promise<boolean> {
  const { rowKey, minRows = 1, ids = [], stillWanted } = options;
  const database = await getDB();
  const sealed = await _seal("searchIndex", record);
  // The index is message text: never on disk unsealed, which an import's
  // plaintext window (no key armed) would otherwise allow.
  if (!isSealed(sealed)) return false;
  if (rowKey !== undefined && sealed.roomCode !== rowKey) return false;
  const ranges = await _roomLamportRanges(record.roomCode, 0, Number.MAX_SAFE_INTEGER, false);
  if (stillWanted && !stillWanted()) return false;
  const tx = database.transaction(["messages", "searchIndex"], "readwrite");
  const index = tx.objectStore("messages").index("byRoomLamport");
  // The room's rows by id: keys only, nothing read, let alone opened.
  const held = new Set(
    (await Promise.all(ranges.map((range) => index.getAllKeys(range)))).flat()
  );
  const write =
    held.size >= Math.max(1, minRows) &&
    ids.every((id) => held.has(id)) &&
    (!stillWanted || stillWanted());
  if (write) await tx.objectStore("searchIndex").put(sealed);
  await tx.done;
  return write;
}

export async function deleteSearchIndex(roomCode: string): Promise<void> {
  const database = await getDB();
  await database.delete("searchIndex", await blindValue(roomCode));
}

// ── diagnostic chunks ────────────────────────────────────────────────────────
// Every helper here is best-effort by design. A diagnostic buffer that throws
// would break the app it exists to explain, so the CALLER decides what a
// failure means; see `telemetry/store.ts`.

export async function putDiagChunk(record: DiagChunkRecord): Promise<void> {
  const database = await getDB();
  await database.put("diagnostics", await _seal("diagnostics", record));
}

/** One session's chunks, oldest first. An undecryptable chunk is dropped. */
export async function getDiagChunks(
  sessionId: string
): Promise<DiagChunkRecord[]> {
  const database = await getDB();
  const rows = await database.getAllFromIndex(
    "diagnostics",
    "bySession",
    sessionId
  );
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return _openAll("diagnostics", rows);
}

export interface DiagSessionSummary {
  sessionId: string;
  startedAt: number;
  chunks: number;
  /** Sealed size on disk, in bytes. */
  bytes: number;
}

/**
 * On-disk size of one chunk, read without a key.
 *
 * A sealed row does NOT carry `data`: `sealRow` moves every `bytes` field into
 * `_encBytes.<field>.ct`. A plaintext row - one written during a locked import,
 * before the at-rest sweep - still has `data`. Both shapes are measured, so a
 * prune is never fooled into thinking the store is empty.
 */
function sealedChunkBytes(row: DiagChunkRecord): number {
  const loose = row as unknown as {
    data?: unknown;
    _encBytes?: Record<string, { ct?: unknown }>;
  };
  const sealed = loose._encBytes?.data?.ct;
  if (sealed instanceof ArrayBuffer) return sealed.byteLength;
  if (loose.data instanceof ArrayBuffer) return loose.data.byteLength;
  if (ArrayBuffer.isView(loose.data)) return loose.data.byteLength;
  return 0;
}

/**
 * Every stored session, newest first. Reads CLEAR fields only, so it works
 * before unlock and costs no decrypt.
 */
export async function listDiagSessions(): Promise<DiagSessionSummary[]> {
  const database = await getDB();
  const byId = new Map<string, DiagSessionSummary>();
  let cursor = await database.transaction("diagnostics").store.openCursor();
  while (cursor) {
    const row = cursor.value;
    const hit = byId.get(row.sessionId);
    const bytes = sealedChunkBytes(row);
    if (hit) {
      hit.chunks++;
      hit.bytes += bytes;
      hit.startedAt = Math.min(hit.startedAt, row.startedAt);
    } else {
      byId.set(row.sessionId, {
        sessionId: row.sessionId,
        startedAt: row.startedAt,
        chunks: 1,
        bytes,
      });
    }
    cursor = await cursor.continue();
  }
  return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Keep the newest `keepSessions` sessions, and keep the total under
 * `maxBytes`. The oldest session goes first, whole, so a surviving session is
 * never a partial history with an unexplained gap.
 *
 * @returns the number of sessions removed
 */
export async function pruneDiagnostics(
  keepSessions: number,
  maxBytes: number,
  keepSessionId?: string
): Promise<number> {
  const sessions = await listDiagSessions();
  const doomed: string[] = [];
  let total = sessions.reduce((n, s) => n + s.bytes, 0);

  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    if (s.sessionId === keepSessionId) continue;
    const overCount = i >= keepSessions;
    const overBytes = total > maxBytes;
    if (!overCount && !overBytes) continue;
    doomed.push(s.sessionId);
    total -= s.bytes;
  }

  for (const sessionId of doomed) await deleteDiagSession(sessionId);
  return doomed.length;
}

export async function deleteDiagSession(sessionId: string): Promise<void> {
  const database = await getDB();
  const keys = await database.getAllKeysFromIndex(
    "diagnostics",
    "bySession",
    sessionId
  );
  const tx = database.transaction("diagnostics", "readwrite");
  await Promise.all([...keys.map((k) => tx.store.delete(k)), tx.done]);
}

export async function deleteDiagnostics(): Promise<void> {
  const database = await getDB();
  await database.clear("diagnostics");
}

/**
 * How many of a room's rows of the given types sit below `below`, read from
 * CLEAR fields only, at no decrypt cost: the coverage check for a search
 * index row written without rowsBelow - by an older build, or by a session
 * that could not vouch for every row (corpus.svelte.ts). The count is what
 * matters: a repair sync backfills OLDER messages, which move no lamport
 * high-water mark at all, so "lastLamport is current" alone would bless an
 * index that silently lost them.
 *
 * Every row of the room is read, so such an index row comes here once, and
 * is written back with its count; countRowsBelow is the check after that.
 * One bulk read, not a cursor: an await per row held the store for the
 * whole walk, and a send issued meanwhile waited the better part of a
 * second.
 */
export async function getSearchableStats(
  roomCode: string,
  types: readonly ChatMessageType[],
  below: number
): Promise<{ countBelow: number }> {
  const wanted = new Set<ChatMessageType>(types);
  let countBelow = 0;
  for (const row of await _rawRoomMessages(roomCode)) {
    if (wanted.has(row.type) && row.lamport < below) countBelow += 1;
  }
  return { countBelow };
}

/** The room's index ranges: the blinded one, and during the migration window
 *  the plaintext one as well. */
async function _roomLamportRanges(
  roomCode: string,
  from: number,
  to: number,
  openTop: boolean
): Promise<IDBKeyRange[]> {
  const codes: Blinded[] = [await blindValue(roomCode)];
  if (!isMigrationComplete()) codes.push(roomCode as Blinded);
  return codes.map((code) => IDBKeyRange.bound([code, from], [code, to], false, openTop));
}

/**
 * How many of the room's rows, of any type, sit below `lamport`. The index
 * counts them in the database itself - no row is read, let alone opened -
 * which is what makes the search index's coverage check cheap enough to run
 * every time a room is first searched.
 */
export async function countRowsBelow(roomCode: string, lamport: number): Promise<number> {
  if (lamport <= 0) return 0;
  const database = await getDB();
  const ranges = await _roomLamportRanges(roomCode, 0, lamport, true);
  const index = database.transaction("messages").store.index("byRoomLamport");
  const counts = await Promise.all(ranges.map((range) => index.count(range)));
  return counts.reduce((sum, n) => sum + n, 0);
}

/**
 * The room's rows of any type, counted by the index like countRowsBelow:
 * how many there are, how many of them sit below `lamport`, and the newest
 * lamport among them. One transaction, so the three agree with each other
 * and with the writes around them: a row stored meanwhile is in all of them
 * or in none.
 */
export async function countRoomRows(
  roomCode: string,
  lamport = 0
): Promise<{ rows: number; below: number; newest: number }> {
  const database = await getDB();
  const all = await _roomLamportRanges(roomCode, 0, Number.MAX_SAFE_INTEGER, false);
  const under =
    lamport > 0
      ? all.map((range) => IDBKeyRange.bound(range.lower, [range.lower[0], lamport], false, true))
      : [];
  const index = database.transaction("messages").store.index("byRoomLamport");
  const [rows, below, tops] = await Promise.all([
    Promise.all(all.map((range) => index.count(range))),
    Promise.all(under.map((range) => index.count(range))),
    Promise.all(all.map((range) => index.openKeyCursor(range, "prev"))),
  ]);
  const sum = (counts: number[]) => counts.reduce((total, n) => total + n, 0);
  return {
    rows: sum(rows),
    below: sum(below),
    newest: Math.max(0, ...tops.map((cursor) => (cursor ? cursor.key[1] : 0))),
  };
}

/**
 * The room's rows of the given types from `lamport` up, decrypted, oldest
 * first: what a search index that ends at `lamport` is missing. type and id
 * are clear fields, so rows of other types, and rows the index already
 * holds (`known`), never pay for a decrypt.
 */
export async function getSearchableSince(
  roomCode: string,
  lamport: number,
  types: readonly ChatMessageType[],
  known?: ReadonlySet<string>
): Promise<Message[]> {
  const database = await getDB();
  const ranges = await _roomLamportRanges(roomCode, lamport, Number.MAX_SAFE_INTEGER, false);
  const index = database.transaction("messages").store.index("byRoomLamport");
  const wanted = new Set<ChatMessageType>(types);
  const byId = new Map<string, Message>();
  for (const rows of await Promise.all(ranges.map((range) => index.getAll(range)))) {
    for (const row of rows) {
      if (wanted.has(row.type) && !known?.has(row.id)) byId.set(row.id, row);
    }
  }
  const opened = await _openAll<Message>("messages", [...byId.values()]);
  return opened.sort(compareMessages);
}

export async function deleteMessagesForRoom(roomCode: string): Promise<void> {
  _watermarkHolds.delete(roomCode);
  _senderMax.delete(roomCode);
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  // The room's search index goes with its messages.
  await database.delete("searchIndex", blindRoomCode);

  // Query both blinded and plaintext ranges to handle messages mid-migration.
  // A legacy row in plaintext would be invisible to getAll(blindRoomCode).
  let messages: Message[] = [];
  let watermarks: WatermarkRecord[] = [];
  let attachmentIds: string[] = [];

  // Read data in transaction
  const readTx = database.transaction(
    ["messages", "watermarks", "attachments"],
    "readonly"
  );
  {
    const messagesIndex = readTx.objectStore("messages").index("byRoom");
    messages = await messagesIndex.getAll(blindRoomCode);
    if (!isMigrationComplete()) {
      // During migration, query plaintext keys too. The cast is safe: we are
      // intentionally querying the index with legacy plaintext values that exist
      // in the database alongside blinded ones.
      const plaintextMessages = await messagesIndex.getAll(
        roomCode as Blinded
      );
      const byId = new Map<string, Message>();
      for (const m of messages) byId.set(m.id, m);
      for (const m of plaintextMessages) byId.set(m.id, m);
      messages = Array.from(byId.values());
    }

    // Get watermarks
    const wmIndex = readTx.objectStore("watermarks").index("byRoom");
    watermarks = await wmIndex.getAll(blindRoomCode);
    if (!isMigrationComplete()) {
      // During migration, also query plaintext roomCode for legacy rows.
      // The cast is safe: we are intentionally querying the index with legacy
      // plaintext values that exist in the database alongside blinded ones.
      const plaintextWatermarks = await wmIndex.getAll(roomCode as Blinded);
      const byId = new Map<string, WatermarkRecord>();
      for (const w of watermarks) byId.set(w.id as string, w);
      for (const w of plaintextWatermarks) byId.set(w.id as string, w);
      watermarks = Array.from(byId.values());
    }
  }
  await readTx.done;

  // Pre-blind all message IDs outside the transaction
  const blindedMessageIds = new Map<string, string>();
  for (const msg of messages) {
    blindedMessageIds.set(msg.id, await blindValue(msg.id));
  }

  // Get attachments in second transaction
  const attTx = database.transaction(["attachments"], "readonly");
  for (const msg of messages) {
    const blindedMsgId = blindedMessageIds.get(msg.id)!;
    const attachmentsIndex = attTx.objectStore("attachments").index("byMessage");
    let attachments = await attachmentsIndex.getAll(blindedMsgId as Blinded);
    if (!isMigrationComplete()) {
      const plaintextAttachments = await attachmentsIndex.getAll(
        msg.id as Blinded
      );
      const byId = new Map<string, Attachment>();
      for (const a of attachments) byId.set(a.id, a);
      for (const a of plaintextAttachments) byId.set(a.id, a);
      attachments = Array.from(byId.values());
    }
    attachmentIds.push(...attachments.map((a) => a.id));
  }
  await attTx.done;

  // Delete in a separate transaction
  const writeTx = database.transaction(
    ["messages", "attachments", "watermarks", "searchIndex"],
    "readwrite"
  );
  // The index row again, with the rows: another tab may have written it
  // since the delete above. putSearchIndex counts the rows in its own
  // transaction, so none is written once they are gone.
  await writeTx.objectStore("searchIndex").delete(blindRoomCode);
  for (const attId of attachmentIds) {
    await writeTx.objectStore("attachments").delete(attId);
    _attachmentEpoch += 1;
  }
  for (const msg of messages) {
    await writeTx.objectStore("messages").delete(msg.id);
  }
  for (const wm of watermarks) {
    // Use wm.id directly - it is already the composite key in the correct
    // form (blinded if the row is migrated, plaintext if legacy). Avoid
    // double-blinding: wm.roomCode and wm.senderId are already blinded in
    // migrated rows, so constructing the composite from them and blinding
    // again would produce a key that never matches. Cast to Blinded because
    // we know the value is either properly blinded or plaintext, both of
    // which are present in the store as-is.
    await writeTx.objectStore("watermarks").delete(wm.id as Blinded);
  }
  await writeTx.done;
  // Its plugin and reaction rows, held decrypted, go with it.
  _dropTypedRows(roomCode);
  // Again, now the rows are gone: a read in the meantime counted them.
  _senderMax.delete(roomCode);
  // The Yjs snapshot lives in its own store; a leftover one would resurrect
  // the shared doc if the same room code is ever joined again. Delete both the
  // blinded key (if migrated) and the plaintext key (if legacy).
  await database.delete("yjsDocs", await blindValue("channel:" + roomCode)).catch(() => {});
  // Cast to Blinded: during migration, legacy plaintext keys exist and must
  // be deleted. This is intentional and safe.
  await database.delete("yjsDocs", ("channel:" + roomCode) as Blinded).catch(() => {});
}

export async function getUnreadCount(
  roomCode: string,
  lastSeenLamport: number,
  excludeSenderId?: string,
  /** Senders whose rows never count: the soft-blocked (blocks.svelte.ts). */
  skipSenders: Iterable<string> = []
): Promise<number> {
  const rows = await _rowsAbove(roomCode, lastSeenLamport);
  return _countUnread(rows, await _skippedSenders(excludeSenderId, skipSenders));
}

/** Read marks of a room's channels: the original chat's and each other's. */
export interface ChannelMarks {
  /** The original chat's: Room.lastSeenLamport. */
  base: number;
  /** Every other channel to count, by id: Room.channelSeen, 0 if unread. */
  channels: Record<string, number>;
}

/**
 * Unread rows per channel: "" for the original chat, and each channel named
 * in `marks.channels`. Each is read above its own mark only - the original
 * chat through the room index, skipping the other channels' rows on the way
 * from their clear index field, and every other channel through its own
 * index - so a channel nobody has opened yet costs a read of that channel,
 * never of the whole room.
 *
 * A row in a channel not named there is in no count: a channel that was
 * deleted, or one whose list has not reached us yet - nothing on screen
 * could show it, so nothing should light a badge for it. The caller counts
 * again when the list changes.
 */
export async function getChannelUnreadCounts(
  roomCode: string,
  marks: ChannelMarks,
  excludeSenderId?: string,
  skipSenders: Iterable<string> = []
): Promise<Map<string, number>> {
  const skipped = await _skippedSenders(excludeSenderId, skipSenders);
  const out = new Map<string, number>();
  const original = (await _rowsAbove(roomCode, marks.base)).filter((r) => !_inSomeChannel(r));
  out.set("", await _countUnread(original, skipped));
  for (const [channel, mark] of Object.entries(marks.channels)) {
    if (!channel) continue;
    const key = await _roomChannelKey(roomCode, channel);
    const rows = await (await getDB())
      .transaction("messages")
      .store.index("byRoomChannelLamport")
      .getAll(IDBKeyRange.bound([key, mark + 1], [key, Number.MAX_SAFE_INTEGER]));
    out.set(channel, await _countUnread(rows, skipped));
  }
  return out;
}

/** Every id a sender may be stored under: blinded, and clear on a row from before the migration. */
async function _skippedSenders(
  excludeSenderId: string | undefined,
  skipSenders: Iterable<string>
): Promise<Set<string>> {
  const skipped = new Set<string>();
  for (const id of [...(excludeSenderId ? [excludeSenderId] : []), ...skipSenders]) {
    skipped.add(await blindValue(id));
    skipped.add(id);
  }
  return skipped;
}

/** A room's raw rows above a lamport, still sealed - both ranges during the migration window. */
async function _rowsAbove(roomCode: string, lastSeenLamport: number): Promise<Message[]> {
  const database = await getDB();
  const blindRoomCode = await blindValue(roomCode);
  const blindedRange = IDBKeyRange.bound(
    [blindRoomCode, lastSeenLamport + 1],
    [blindRoomCode, Number.MAX_SAFE_INTEGER]
  );

  // The range holds only unseen messages, so materializing it stays cheap.
  let messages = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .getAll(blindedRange);

  // During migration, also query the plaintext range to see unmigrated rows
  if (!isMigrationComplete()) {
    const plaintextRange = IDBKeyRange.bound(
      [roomCode, lastSeenLamport + 1],
      [roomCode, Number.MAX_SAFE_INTEGER]
    );
    const plaintextMessages = await database
      .transaction("messages")
      .store.index("byRoomLamport")
      .getAll(plaintextRange);
    // Deduplicate by id
    const byId = new Map<string, Message>();
    for (const m of messages) {
      byId.set(m.id, m);
    }
    for (const m of plaintextMessages) {
      byId.set(m.id, m);
    }
    messages = Array.from(byId.values());
  }
  return messages;
}

/** How many of these unseen raw rows are unread messages. */
async function _countUnread(messages: Message[], skipped: Set<string>): Promise<number> {
  // Reactions and plugin updates are not "new messages": a heart on an old
  // message or a plugin update must not light the unread badge with nothing
  // visible to read.
  const counted = messages.filter(
    (m) =>
      m.type !== MessageType.Reaction &&
      m.type !== MessageType.PluginUpdate &&
      m.type !== MessageType.Edit &&
      !skipped.has(m.senderId)
  );
  // A call's end card folds into its start in the view (call-card.ts): one
  // card, one unread. Its phase is in the sealed content, so only these rows
  // are opened - a handful, against the whole unread range.
  const callRows = counted.filter((m) => m.type === MessageType.CallEvent);
  if (!callRows.length) return counted.length;
  const opened = await openRows<Message>(callRows, STORE_SPECS.messages).catch(() => [] as Message[]);
  const ends = opened.filter((m) => parseCallCard(m.content)?.phase === "end").length;
  return counted.length - ends;
}

const MESSAGE_STATUS_RANK: Record<MessageStatus, number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/**
 * A read receipt for one message implies everything the same sender wrote
 * earlier in that room was read too. Acks only name the page the reader had
 * loaded, so cascade the status down the backlog. Returns the ids that
 * actually changed so callers can update in-memory copies.
 *
 * `after` is how far an earlier cascade in the room already reached: only
 * rows above it are walked. Every receipt used to walk the whole room, one
 * IndexedDB round trip per row, holding up every write to the store behind it.
 */
export async function markOwnMessagesReadUpTo(
  roomCode: string,
  senderId: string,
  lamport: number,
  after = -1
): Promise<string[]> {
  if (lamport <= after) return [];
  const database = await getDB();
  // status lives inside the sealed blob, so this is a three-step cascade:
  // collect candidates by clear senderId, decrypt/filter/re-seal outside any
  // transaction, then write the changed rows back.
  const blindRoomCode = await blindValue(roomCode);
  const blindedSenderId = await blindValue(senderId);
  const blindedRange = IDBKeyRange.bound(
    [blindRoomCode, after + 1],
    [blindRoomCode, lamport]
  );

  // Collect candidates from both blinded and plaintext ranges to see all rows
  const candidates: Message[] = [];
  let cursor = await database
    .transaction("messages")
    .store.index("byRoomLamport")
    .openCursor(blindedRange);
  while (cursor) {
    const v = cursor.value;
    // senderId and status are clear fields: already-read backlog is skipped
    // here without a decrypt, so a cascade costs crypto only for the rows it
    // actually changes. A sealed row without a clear status (pre-status-clear
    // layout) falls through and the post-decrypt check below decides.
    if (
      v.senderId === blindedSenderId &&
      (!v.status || MESSAGE_STATUS_RANK[v.status] < MESSAGE_STATUS_RANK.read)
    ) {
      candidates.push(v);
    }
    cursor = await cursor.continue();
  }

  // During migration, also walk the plaintext range in a separate transaction
  if (!isMigrationComplete()) {
    const plaintextRange = IDBKeyRange.bound(
      [roomCode, after + 1],
      [roomCode, lamport]
    );
    cursor = await database
      .transaction("messages")
      .store.index("byRoomLamport")
      .openCursor(plaintextRange);
    const seenIds = new Set(candidates.map((m) => m.id));
    while (cursor) {
      const v = cursor.value;
      if (!seenIds.has(v.id)) {
        if (
          v.senderId === blindedSenderId &&
          (!v.status || MESSAGE_STATUS_RANK[v.status] < MESSAGE_STATUS_RANK.read)
        ) {
          candidates.push(v);
        }
      }
      cursor = await cursor.continue();
    }
  }

  const changed: Message[] = [];
  for (const row of candidates) {
    const m = (await _open("messages", row))!;
    if (!m.status || MESSAGE_STATUS_RANK[m.status] < MESSAGE_STATUS_RANK.read) {
      changed.push(await _seal("messages", { ...m, status: "read" as const }));
    }
  }
  if (!changed.length) return [];

  const tx = database.transaction("messages", "readwrite");
  const written: string[] = [];
  for (const m of changed) {
    // Skip rows deleted while the crypto ran; "read" is the max rank, so
    // overwriting a surviving row can never regress it.
    const fresh = await tx.store.get(m.id);
    if (!fresh) continue;
    await tx.store.put(m);
    written.push(m.id);
  }
  await tx.done;
  return written;
}

/** Advance a message's delivery status. Never regresses (read stays read). */
export async function updateMessageStatus(
  id: string,
  status: MessageStatus
): Promise<void> {
  const database = await getDB();
  const message = await _open<Message>(
    "messages",
    await database.get("messages", id)
  );
  if (!message) return;
  if (
    message.status &&
    MESSAGE_STATUS_RANK[message.status] >= MESSAGE_STATUS_RANK[status]
  ) {
    return;
  }
  const sealed = await _seal("messages", { ...message, status });
  // The crypto ran outside any transaction; re-check against the freshest
  // row (status is a clear field on sealed rows) so a read-cascade that
  // landed meanwhile is never regressed, and a deleted row never returns.
  const tx = database.transaction("messages", "readwrite");
  const fresh = await tx.store.get(id);
  if (
    fresh &&
    (!fresh.status ||
      MESSAGE_STATUS_RANK[fresh.status] < MESSAGE_STATUS_RANK[status])
  ) {
    await tx.store.put(sealed);
  }
  await tx.done;
}

export async function getAttachment(
  id: string
): Promise<Attachment | undefined> {
  const database = await getDB();
  return _openHealing("attachments", await database.get("attachments", id));
}

export async function getAttachmentsByMessage(
  messageId: string
): Promise<Attachment[]> {
  const database = await getDB();
  const blindedMessageId = await blindValue(messageId);
  let attachments = await database.getAllFromIndex(
    "attachments",
    "byMessage",
    blindedMessageId
  );
  // During migration, also query the plaintext messageId for legacy rows.
  if (!isMigrationComplete()) {
    // Cast to Blinded: we are intentionally querying the index with legacy
    // plaintext values that exist in the database alongside blinded ones.
    const plaintextAttachments = await database.getAllFromIndex(
      "attachments",
      "byMessage",
      messageId as Blinded
    );
    const byId = new Map<string, Attachment>();
    for (const a of attachments) byId.set(a.id, a);
    for (const a of plaintextAttachments) byId.set(a.id, a);
    attachments = Array.from(byId.values());
  }
  return _openAllHealing("attachments", attachments);
}

export async function getAttachmentsByInfoHash(
  infoHash: string,
  /** Metadata only, the file bytes left sealed: for the callers that want
   *  a row's room, status or descriptor and would otherwise decrypt the
   *  whole file to learn it - several of them once per block served.
   *  `withBytes` is filled with the ids of the rows that carry their bytes,
   *  as getAttachmentsWithData does. */
  opts?: { skipBytes?: boolean; withBytes?: Set<string> }
): Promise<Attachment[]> {
  const database = await getDB();
  const blindedInfoHash = await blindValue(infoHash);
  const rows = await database.getAllFromIndex("attachments", "byInfoHash", blindedInfoHash);
  for (const row of rows) {
    if (rowHasBytes(row, "data")) opts?.withBytes?.add(row.id);
  }
  return _openAllHealing("attachments", rows, opts);
}

/**
 * Whether a stored (possibly not-yet-migrated) field matches a real value.
 *
 * The blind migration rewrites rows in the background and can be interrupted
 * by a closed tab, so for a while a store holds BOTH shapes: migrated rows
 * carry the keyed hash, legacy rows still carry the plaintext. Comparing only
 * against the hash makes every unmigrated row invisible - not an error, just
 * silently missing history - which breaks the guarantee that the app stays
 * usable while the sweep runs.
 */
export async function getAttachmentsWithData(
  roomCode: string,
  /** Metadata only: the file bytes stay sealed and are let go as each row
   *  is read, for callers that fetch one row's bytes if they need them.
   *  `withBytes` is filled with the ids of the rows that carry their bytes,
   *  which a row read that way can no longer tell by itself. */
  opts?: { skipBytes?: boolean; withBytes?: Set<string> }
): Promise<Attachment[]> {
  const database = await getDB();
  const blindedRoomCode = await blindValue(roomCode);
  const keys = [blindedRoomCode];
  if (!isMigrationComplete() && roomCode !== blindedRoomCode) {
    keys.push(roomCode as Blinded);
  }
  // Select by the bytes, not the status: rows written before the status
  // rank guards could be stuck at "downloading"/"failed" WITH data present,
  // and filtering on status made those images unrenderable forever.
  // rowHasBytes sees the bytes whether the row is sealed or legacy.
  // The room's own rows only, through byRoom: this used to walk the whole
  // store, every room's multi-MB sealed blobs, on every room's first open -
  // and as one long read transaction that the room's own writes queued
  // behind. A cursor still, so skipBytes can drop each row's blob as it goes.
  const index = database.transaction("attachments").store.index("byRoom");
  const matches: Attachment[] = [];
  const seen = new Set<string>();
  const withBytes = new Set<string>();
  for (const key of keys) {
    let cursor = await index.openCursor(key);
    while (cursor) {
      const row = cursor.value;
      if (!seen.has(row.id)) {
        seen.add(row.id);
        if (rowHasBytes(row, "data")) {
          withBytes.add(row.id);
          opts?.withBytes?.add(row.id);
        }
        if (opts?.skipBytes) {
          const { data: _d, ...meta } = row as Attachment & { _encBytes?: unknown };
          delete (meta as { _encBytes?: unknown })._encBytes;
          matches.push(meta as Attachment);
        } else {
          matches.push(row);
        }
      }
      cursor = await cursor.continue();
    }
  }
  const opened = await _openAllHealing<Attachment>("attachments", matches, opts);
  const { readCiphertext } = await import("./transport/file/ciphertext-store");
  const available: Attachment[] = [];
  for (const a of opened) {
    if (withBytes.has(a.id) || (a.encryption && await readCiphertext(a.infoHash).catch(() => null))) available.push(a);
  }
  return available;
}

/**
 * Bumped whenever the stored attachment set changes, so callers that cache a
 * derived view of it can tell theirs is stale without re-reading the store.
 */
let _attachmentEpoch = 0;
export function attachmentEpoch(): number {
  return _attachmentEpoch;
}

/**
 * Every file we still hold the bytes for, with the room it belongs to.
 *
 * Walked with a cursor rather than getAll(): the records carry the blobs, and
 * materialising all of them at once to read four small fields is how you run a
 * phone out of memory.
 */
export async function getSeedableFiles(): Promise<
  Array<{ roomCode: string; file: FileEntry }>
> {
  const database = await getDB();
  // Two passes: the cursor walk collects one small clone per file using only
  // clear fields and drops the blob references, then the metadata decrypt
  // (skipBytes: filename/mimeType/size live in the JSON blob, the file bytes
  // stay sealed) happens outside the transaction. Deduplication happens after
  // decryption using the plaintext infoHash - during migration, the raw
  // infoHash is blinded for migrated rows and plaintext for legacy rows, so
  // the same file could appear twice without plaintext-based deduplication.
  const rows: Attachment[] = [];
  const rowsWithBytes = new Set<string>();
  let cursor = await database.transaction("attachments").store.openCursor();
  while (cursor) {
    const row = cursor.value;
    if (rowHasBytes(row, "data")) rowsWithBytes.add(row.id);
    {
      const { data: _d, ...meta } = row as Attachment & {
        _encBytes?: unknown;
      };
      delete (meta as { _encBytes?: unknown })._encBytes;
      rows.push(meta as Attachment);
    }
    cursor = await cursor.continue();
  }
  const out: Array<{ roomCode: string; file: FileEntry }> = [];
  const seen = new Set<string>();
  // One unreadable row used to throw here and take the whole inventory with
  // it: _announceStoredFilesTo told peers about none of our files, the good
  // ones included, so nothing this device held could be fetched from it.
  const opened = await _openAllHealing<Attachment>("attachments", rows, {
    skipBytes: true,
  });
  const withheldHashes = new Set(opened.filter((a) => a.withheld).map((a) => a.infoHash));
  for (const a of opened) {
    if (!rowsWithBytes.has(a.id) && !a.encryption) continue;
    // Stop sharing: not announced to anyone, whichever of its rows says so.
    if (withheldHashes.has(a.infoHash)) continue;
    if (a.encryption && !rowsWithBytes.has(a.id)) {
      const { readCiphertext } = await import("./transport/file/ciphertext-store");
      if (!await readCiphertext(a.infoHash).catch(() => null)) continue;
    }
    if (!seen.has(a.infoHash)) {
      seen.add(a.infoHash);
      out.push({
        roomCode: a.roomCode,
        file: {
          infoHash: a.infoHash,
          filename: a.filename,
          mimeType: a.mimeType,
          size: a.size,
          encryption: a.encryption,
        },
      });
    }
  }
  return out;
}

/**
 * The files this device holds but does not share (Attachment.withheld), read
 * once a session: the file transport must know them before it serves or
 * announces anything. One metadata pass, the file bytes left sealed.
 */
export async function getWithheldFileHashes(): Promise<Set<string>> {
  const database = await getDB();
  const rows: Attachment[] = [];
  let cursor = await database.transaction("attachments").store.openCursor();
  while (cursor) {
    const { data: _d, ...meta } = cursor.value as Attachment & { _encBytes?: unknown };
    delete (meta as { _encBytes?: unknown })._encBytes;
    rows.push(meta as Attachment);
    cursor = await cursor.continue();
  }
  const opened = await _openAllHealing<Attachment>("attachments", rows, { skipBytes: true });
  return new Set(opened.filter((a) => a.withheld).map((a) => a.infoHash));
}

function sameBytes(a?: Uint8Array, b?: Uint8Array): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Stop sharing a file from this device, or share it again: every row that
 * names it, since one file can sit in several messages. Open, re-seal, write,
 * as updateAttachmentStatus does: the row is authenticated as a whole.
 */
export async function setAttachmentsWithheld(
  infoHash: string,
  withheld: boolean,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  guard();
  const database = await getDB();
  const raw = await database.getAllFromIndex("attachments", "byInfoHash", await blindValue(infoHash));
  for (const { id } of raw) {
    // A status written while this one sealed (status is a clear field) is
    // read again and kept, never overwritten with the older one.
    for (let tries = 0; tries < 3; tries += 1) {
      const raw = await database.get("attachments", id);
      const attachment = await _openHealing<Attachment>("attachments", raw);
      guard();
      if (!attachment || !!attachment.withheld === withheld) break;
      const { withheld: _w, ...rest } = attachment;
      const sealed = await _seal("attachments", withheld ? { ...rest, withheld: true } : rest);
      let stale = false;
      await guardedCommit(database, "attachments", guard, async tx => {
        const fresh = await tx.store.get(id) as { _enc?: { iv?: Uint8Array } } | undefined;
        // Deleted (room wipe) while sealing: do not bring it back.
        if (!fresh) return;
        // Every write seals afresh, with a fresh IV: a different one means
        // the row changed meanwhile (its status, its bytes), and is read again.
        if (!sameBytes(fresh._enc?.iv, (raw as { _enc?: { iv?: Uint8Array } } | undefined)?._enc?.iv)) {
          stale = true;
          return;
        }
        await tx.store.put(sealed);
      });
      if (!stale) break;
    }
  }
  _attachmentEpoch += 1;
}

export async function putAttachment(attachment: Attachment, guard: WriteGuard = captureWriteGuard()): Promise<void> {
  guard();
  if (attachment.encryption) {
    const { encryptedFileSize } = await import("./room-security/file-descriptor");
    const expected = encryptedFileSize(attachment);
    if (attachment.data && attachment.data.byteLength !== expected) throw new Error("Encrypted attachment data must be ciphertext");
  }
  const database = await getDB();
  guard();
  const { blobURL: _, ...record } = attachment;
  const sealed = await _seal("attachments", record);
  await guardedCommit(database, "attachments", guard, async tx => { await tx.store.put(sealed); });
  _attachmentEpoch += 1;
}

const ATTACHMENT_STATUS_RANK: Record<AttachmentStatus, number> = {
  pending: 0,
  downloading: 1,
  failed: 2,
  complete: 3,
  seeding: 4,
};

/**
 * Advance an attachment's status. Late progress events must not regress it.
 *
 * Open, re-seal, write - never patch the sealed row in place. status is a
 * clear field and the v3 AAD binds every clear field to the ciphertext, so
 * a row whose status was rewritten around the seal stopped decrypting: the
 * next read dropped it as undecryptable, and every image a peer had just
 * downloaded, and every image the sender was seeding, vanished on the next
 * room open and showed its skeleton forever.
 */
export async function updateAttachmentStatus(
  id: string,
  status: AttachmentStatus,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  guard();
  const database = await getDB();
  const stored = await database.get("attachments", id);
  guard();
  // The status is clear on the stored row, so whether this changes anything
  // is known before opening it - and opening it means decrypting the file
  // bytes it carries, which the seeding path used to do for nothing on
  // every block it served.
  if (
    !stored ||
    ATTACHMENT_STATUS_RANK[stored.status] >= ATTACHMENT_STATUS_RANK[status]
  ) {
    return;
  }
  const attachment = await _openHealing<Attachment>("attachments", stored);
  guard();
  if (!attachment) return;
  if (
    ATTACHMENT_STATUS_RANK[attachment.status] >= ATTACHMENT_STATUS_RANK[status]
  ) {
    return;
  }
  const sealed = await _seal("attachments", { ...attachment, status });
  // The seal ran outside any transaction: re-check against the freshest row
  // so a later status is never regressed and a deleted row never returns.
  await guardedCommit(database, "attachments", guard, async tx => {
    const fresh = await tx.store.get(id) as { status: AttachmentStatus } | undefined;
    if (
      !fresh ||
      ATTACHMENT_STATUS_RANK[fresh.status] >= ATTACHMENT_STATUS_RANK[status]
    ) return;
    await tx.store.put(sealed);
  });
  _attachmentEpoch += 1;
}

/**
 * Patch only the downloaded bytes onto an attachment, in one transaction.
 * A whole-record put built before the (long) blob read clobbered whatever
 * status the seeding path wrote in the meantime.
 */
export async function updateAttachmentData(
  id: string,
  data: ArrayBuffer,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  guard();
  const database = await getDB();
  const attachment = await _openHealing<Attachment>(
    "attachments",
    await database.get("attachments", id)
  );
  guard();
  if (!attachment) return;
  const status =
    ATTACHMENT_STATUS_RANK[attachment.status] >=
    ATTACHMENT_STATUS_RANK.complete
      ? attachment.status
      : ("complete" as AttachmentStatus);
  const sealed = await _seal("attachments", { ...attachment, data, status });
  // The seal ran outside any transaction; status is a CLEAR field, so the
  // regression guard re-checks against the freshest row at write time - the
  // seeding path may have advanced it while we were encrypting the blob.
  let retry = false;
  await guardedCommit(database, "attachments", guard, async tx => {
    const fresh = await tx.store.get(id) as { status: AttachmentStatus } | undefined;
    if (!fresh) {
      // Deleted (room wipe) while encrypting: do not resurrect the row.
      return;
    }
    if (ATTACHMENT_STATUS_RANK[fresh.status] > ATTACHMENT_STATUS_RANK[sealed.status]) {
      // Status is authenticated metadata. Re-seal the newer row rather than
      // mutating authenticated fields on an already encrypted record.
      retry = true;
      return;
    }
    await tx.store.put(sealed);
  });
  if (retry) return updateAttachmentData(id, data, guard);
  _attachmentEpoch += 1;
}

export async function getKeypairRecord(): Promise<KeypairRecord | undefined> {
  const database = await getDB();
  return database.get("identity", "keypair") as Promise<
    KeypairRecord | undefined
  >;
}

export async function getMnemonicRecord(): Promise<MnemonicRecord | undefined> {
  const database = await getDB();
  return database.get("identity", "mnemonic") as Promise<
    MnemonicRecord | undefined
  >;
}

export async function putIdentityRecord(
  record: MnemonicRecord | KeypairRecord | WebAuthnRecord
): Promise<void> {
  const database = await getDB();
  await database.put("identity", record);
}

export async function getRoom(
  roomCode: string
): Promise<Room | DMRoom | undefined> {
  const database = await getDB();
  const blindedRoomCode = await blindValue(roomCode);
  let result = await database.get("rooms", blindedRoomCode);
  // During migration, the store holds both blinded and plaintext rows - look
  // up both keys so unmigrated rows are not invisible.
  if (!result && !isMigrationComplete()) {
    // Cast to Blinded: during migration, legacy plaintext keys exist and must
    // be looked up. This is intentional and safe.
    result = await database.get("rooms", roomCode as Blinded);
  }
  return _open("rooms", result);
}

export async function getAllRooms(): Promise<(Room | DMRoom)[]> {
  const database = await getDB();
  return _openAll("rooms", await database.getAll("rooms"));
}

export async function getDMRooms(): Promise<DMRoom[]> {
  const database = await getDB();
  return _openAll(
    "rooms",
    (await database.getAllFromIndex("rooms", "byType", "dm")) as DMRoom[]
  );
}

export async function putRoom(room: Room | DMRoom, guard: WriteGuard = captureWriteGuard()): Promise<void> {
  validateStoredCapability(room);
  // A DM's post-quantum state only ever arrives, it never leaves. Writers
  // that rebuild a record from an older read (a rename, an import of a row
  // from a device that had not upgraded yet) would otherwise drop it, and the
  // next start would join the conversation under the classical key again -
  // a downgrade nobody asked for. Deleting the room is the way to lose it.
  // The carry is read and written on the room's patch queue, so no
  // setDmPqState (or another DM write) can land between the two.
  if (room.roomCode.startsWith("dm-")) {
    return _onRoomQueue(room.roomCode, () => _putRoomNow(room, guard));
  }
  if (room.type === "text") {
    return _onRoomQueue(room.roomCode, async () =>
      _putRoomNow(await _withLiveGeneration(room), guard));
  }
  return _putRoomNow(room, guard);
}

/**
 * A room's createdAt is also its membership generation (room-profile.ts):
 * room profiles are bound to it, and a leave marker refuses every generation
 * at or below its cutoff. So a text room that is being CREATED here - by
 * saveRoom, an invitation, a quick call or an import - must land above any
 * marker, whichever path creates it and whatever clock wrote the marker, or
 * every room-profile write for it would fail from then on. An existing row is
 * left alone: its generation is already the one its profiles carry.
 */
async function _withLiveGeneration<T extends Room>(room: T): Promise<T> {
  if (await getRoom(room.roomCode).catch(() => undefined)) return room;
  const marker = await getRoomDeletionMarker(room.roomCode).catch(() => undefined);
  if (!marker) return room;
  const floor = roomDeletionCutoff(marker) + 1;
  return (room.createdAt ?? 0) >= floor ? room : { ...room, createdAt: floor };
}

async function _putRoomNow(room: Room | DMRoom, guard: WriteGuard): Promise<void> {
  let carriedPq: DmPqState | undefined;
  let carriedRequest: boolean | undefined;
  if (
    room.roomCode.startsWith("dm-") &&
    (!(room as DMRoom).pq || (room as DMRoom).request === undefined)
  ) {
    // An unreadable row has no state left to carry.
    const stored = (await getRoom(room.roomCode).catch(() => undefined)) as DMRoom | undefined;
    if (!(room as DMRoom).pq) carriedPq = stored?.pq;
    // Same carry for a request: a writer rebuilding the row without the flag
    // must not accept the request behind the user's back. Accepting writes
    // `request: false` explicitly (setDmRequest).
    if ((room as DMRoom).request === undefined) carriedRequest = stored?.request;
  }
  const database = await getDB();
  const roomWithParticipants = {
    ...room,
    participants: room.participants ?? [],
    ...(carriedPq ? { pq: carriedPq } : {}),
    ...(carriedRequest !== undefined ? { request: carriedRequest } : {}),
  };
  guard();
  const sealed = await _seal("rooms", roomWithParticipants);
  const blindedRoomCode = await blindValue(room.roomCode);
  // The primary key changed (roomCode is now blinded), so we must delete the
  // old plaintext key if it exists, then put the new blinded one. Otherwise
  // we end up with both versions in the store.
  await guardedCommit(database, "rooms", guard, async tx => {
  // Cast to Blinded: during migration, legacy plaintext keys exist and must
  // be deleted. This is intentional and safe.
  await tx.store.delete(room.roomCode as Blinded);
  guard();
  await tx.store.put(sealed);
  });
}

/** Shared read-decrypt-modify-seal-write cycle for room records. The old
 *  single-transaction versions cannot survive at-rest crypto (an IDB tx
 *  auto-commits on any non-IDB await), so the patch runs between a read and
 *  a write; every patch below is idempotent or monotonic, which keeps the
 *  slightly wider race window harmless.
 *
 *  Not so the sidebar pin, position and pinned messages: a markRoomSeen that
 *  read the record before them and wrote after would silently drop them, and
 *  nothing re-asserts a lost pin. So patches to one room run one at a time -
 *  each reads what the previous one wrote. */
const _roomPatchQueue = new Map<string, Promise<void>>();

function _patchRoom(
  roomCode: string,
  patch: (room: Room | DMRoom) => Room | DMRoom | null,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  return _onRoomQueue(roomCode, () => _patchRoomNow(roomCode, patch, guard));
}

/** Run one write to this room after every earlier queued one settled. */
function _onRoomQueue(roomCode: string, write: () => Promise<void>): Promise<void> {
  const run = (_roomPatchQueue.get(roomCode) ?? Promise.resolve()).then(write);
  const settled = run.catch(() => {});
  _roomPatchQueue.set(roomCode, settled);
  void settled.then(() => {
    if (_roomPatchQueue.get(roomCode) === settled) _roomPatchQueue.delete(roomCode);
  });
  return run;
}

async function _patchRoomNow(
  roomCode: string,
  patch: (room: Room | DMRoom) => Room | DMRoom | null,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const database = await getDB();
  const blindedRoomCode = await blindValue(roomCode);
  let result = await database.get("rooms", blindedRoomCode);
  // During migration, the store holds both blinded and plaintext rows - look
  // up both keys so unmigrated rows are not invisible.
  if (!result && !isMigrationComplete()) {
    // Cast to Blinded: during migration, legacy plaintext keys exist and must
    // be looked up. This is intentional and safe.
    result = await database.get("rooms", roomCode as Blinded);
  }
  const room = await _open<Room | DMRoom>("rooms", result);
  if (!room) return;
  const updated = patch(room);
  if (!updated) return;
  guard();
  const sealed = await _seal("rooms", updated);
  // The primary key is blinded, so delete the old plaintext key before
  // putting the updated version under the blinded key. For new rooms this
  // is a no-op; for migrated ones it cleans up the plaintext record.
  await guardedCommit(database, "rooms", guard, async tx => {
  // Cast to Blinded: we are intentionally deleting the legacy plaintext key.
  await tx.store.delete(roomCode as Blinded);
  guard();
  await tx.store.put(sealed);
  });
}

/**
 * Record that a DM is now post-quantum. Through the per-room patch queue so
 * it cannot interleave with another patch and be written over; replacing an
 * existing state is allowed (a later introduction may repair a bad one), and
 * resolves false when there was nothing to change or no such DM.
 */
export async function setDmPqState(
  roomCode: string,
  state: DmPqState
): Promise<boolean> {
  let changed = false;
  await _patchRoom(roomCode, (room) => {
    if (room.type !== "dm") return null;
    const current = (room as DMRoom).pq;
    if (current?.ct === state.ct && current?.ek === state.ek) return null;
    changed = true;
    return { ...room, pq: state } as DMRoom;
  });
  return changed;
}

/** Mark a DM as a message request, or accept one (false). */
export async function setDmRequest(
  roomCode: string,
  request: boolean
): Promise<boolean> {
  let changed = false;
  await _patchRoom(roomCode, (room) => {
    if (room.type !== "dm") return null;
    if (((room as DMRoom).request === true) === request) return null;
    changed = true;
    return { ...room, request } as DMRoom;
  });
  return changed;
}

/** Pin a room to the top of the sidebar, or unpin it (null). */
export async function setRoomPinned(
  roomCode: string,
  pinnedAt: number | null
): Promise<void> {
  await _patchRoom(roomCode, (room) => {
    if ((room.pinnedAt ?? null) === pinnedAt) return null;
    const { pinnedAt: _old, ...rest } = room;
    return pinnedAt === null ? rest : { ...rest, pinnedAt };
  });
}

/** Pin a message in its room (and channel) for this user, or unpin it. */
export async function setMessagePinned(
  roomCode: string,
  messageId: string,
  pinned: boolean,
  /** The channel the message is in; "" is the original chat. */
  channel = ""
): Promise<void> {
  await _patchRoom(roomCode, (room) => {
    const current = channel ? room.channelPins?.[channel] ?? [] : room.pinnedMessages ?? [];
    if (current.includes(messageId) === pinned) return null;
    const next = pinned
      ? [...current, messageId]
      : current.filter((id) => id !== messageId);
    if (!channel) return { ...room, pinnedMessages: next };
    return { ...room, channelPins: { ...(room.channelPins ?? {}), [channel]: next } };
  });
}

/** Number the given rooms 0..n-1 in the sidebar, skipping unchanged ones. */
export async function setRoomPositions(order: string[]): Promise<void> {
  await Promise.all(
    order.map((roomCode, position) =>
      _patchRoom(roomCode, (room) =>
        room.position === position ? null : { ...room, position }
      )
    )
  );
}

export async function getRoomParticipants(roomCode: string): Promise<string[]> {
  const room = await getRoom(roomCode);
  return room?.participants ?? [];
}

/**
 * Members one room's record holds. Every add rewrites and reseals the whole
 * record, so an uncapped list was a cost a peer could grow at will.
 */
export const MAX_ROOM_PARTICIPANTS = 512;

export async function addRoomParticipant(
  roomCode: string,
  peerId: string
): Promise<void> {
  await addRoomParticipants(roomCode, [[peerId, Date.now()]]);
}

/**
 * Add members, or refresh when they were last seen, in ONE rewrite of the
 * room record. A last-seen time only ever moves forward. New members past
 * MAX_ROOM_PARTICIPANTS are not added.
 */
export async function addRoomParticipants(
  roomCode: string,
  seen: Iterable<readonly [did: string, at: number]>
): Promise<void> {
  // participants are documented as DIDs; a raw peerId written here is never
  // matched by a leave (keyed by DID) and ghosts the member list for 7 days.
  const entries = [...seen].filter(([did]) => did.startsWith("did:"));
  if (!entries.length) return;
  await _patchRoom(roomCode, (room) => {
    const participants = new Set(room.participants ?? []);
    const participantLastSeen = { ...(room.participantLastSeen ?? {}) };
    let changed = false;
    for (const [did, at] of entries) {
      if (!participants.has(did)) {
        if (participants.size >= MAX_ROOM_PARTICIPANTS) continue;
        participants.add(did);
        changed = true;
      }
      if (!((participantLastSeen[did] ?? 0) >= at)) {
        participantLastSeen[did] = at;
        changed = true;
      }
    }
    if (!changed) return null;
    return { ...room, participants: [...participants], participantLastSeen };
  });
}

export async function updateParticipantLastSeen(
  roomCode: string,
  peerId: string
): Promise<void> {
  await _patchRoom(roomCode, (room) => {
    const participantLastSeen = room.participantLastSeen ?? {};
    participantLastSeen[peerId] = Date.now();
    return { ...room, participantLastSeen };
  });
}

export async function removeRoomParticipant(
  roomCode: string,
  peerId: string
): Promise<void> {
  await _patchRoom(roomCode, (room) => {
    const participants = new Set(room.participants ?? []);
    participants.delete(peerId);
    const participantLastSeen = room.participantLastSeen ?? {};
    delete participantLastSeen[peerId];
    return { ...room, participants: [...participants], participantLastSeen };
  });
}

export async function cleanupInactiveParticipants(
  roomCode: string
): Promise<string[]> {
  const removed: string[] = [];
  await _patchRoom(roomCode, (room) => {
    const cutoff = Date.now() - PARTICIPANT_INACTIVE_MS;
    const participantLastSeen = room.participantLastSeen ?? {};
    const participants = new Set(room.participants ?? []);
    const now = Date.now();
    for (const peerId of participants) {
      // A missing timestamp must not mean infinitely stale: nothing recorded
      // one until this feature shipped, so reading it as 0 would delete every
      // existing member on the first pass. It is BACKFILLED rather than merely
      // defaulted, because a default that is never written makes such a member
      // immortal - each pass would re-read undefined, re-default to now, and
      // the 30 day rule could never apply to anyone who left and never came
      // back. Writing it starts their clock here instead.
      let lastSeen = participantLastSeen[peerId];
      if (lastSeen === undefined) {
        lastSeen = now;
        participantLastSeen[peerId] = now;
      }
      if (lastSeen < cutoff) {
        participants.delete(peerId);
        delete participantLastSeen[peerId];
        removed.push(peerId);
      }
    }
    return { ...room, participants: [...participants], participantLastSeen };
  });
  return removed;
}

/**
 * Mark all messages up to the given lamport as seen.
 * Used to derive unread count in the sidebar.
 *
 * Monotonic: concurrent callers race while a conversation is open (the
 * incoming-message handler vs the open-conversation path working from an
 * older snapshot), and a late write with a lower lamport would resurrect
 * already-read messages as unread.
 *
 * Every caller is the user reading the room or writing in it, so this also
 * records when (Room.seenAt).
 */
export async function markRoomSeen(
  roomCode: string,
  lamport: number,
  guard: WriteGuard = captureWriteGuard(),
  /**
   * The channel read (channels.ts). The original chat's mark is
   * lastSeenLamport, as it always was; another channel's is its own, so
   * reading one channel never marks another read.
   */
  channel = "",
): Promise<void> {
  await _patchRoom(roomCode, (room) => {
    if (!channel) {
      return {
        ...room,
        lastSeenLamport: Math.max(room.lastSeenLamport ?? 0, lamport),
        seenAt: Date.now(),
      };
    }
    const seen = room.channelSeen ?? {};
    return {
      ...room,
      channelSeen: { ...seen, [channel]: Math.max(seen[channel] ?? 0, lamport) },
      seenAt: Date.now(),
    };
  }, guard);
}

/**
 * Fold a channel list into the room's (channels.ts mergeChannelLists): an
 * announcement, or this member's own edit. On the room's patch queue, so two
 * at once both land. Resolves the merge, or null for a room we do not hold.
 */
export async function mergeRoomChannels(
  roomCode: string,
  incoming: readonly Channel[],
  now = Date.now(),
  guard: WriteGuard = captureWriteGuard(),
): Promise<ChannelMerge | null> {
  let result: ChannelMerge | null = null;
  await _patchRoom(roomCode, (room) => {
    result = mergeChannelLists(room.channels ?? [], incoming, now);
    if (!result.changed) return null;
    return { ...room, channels: result.merged };
  }, guard);
  return result;
}

export async function deleteRoom(roomCode: string): Promise<void> {
  const database = await getDB();
  const blindedRoomCode = await blindValue(roomCode);
  const tx = database.transaction("rooms", "readwrite");
  // Delete both the old plaintext key (for migrated records) and the new
  // blinded key, in case the record exists under either.
  // Cast to Blinded: during migration, both forms may exist and must be deleted.
  await tx.store.delete(roomCode as Blinded);
  await tx.store.delete(blindedRoomCode);
  await tx.done;
}

function roomProfileId(kind: RoomProfileRow["kind"], roomCode: string, did = ""): string {
  return `${kind}\0${roomCode}\0${did}`;
}

async function getRoomProfileRow(
  kind: RoomProfileRow["kind"], roomCode: string, did = "",
): Promise<RoomProfileRow | undefined> {
  const database = await getDB();
  const row = await database.get("roomProfiles", await blindValue(roomProfileId(kind, roomCode, did)));
  return _open("roomProfiles", row);
}

export async function getRoomDeletionMarker(roomCode: string): Promise<RoomDeletionMarker | undefined> {
  const row = await getRoomProfileRow("deletion", roomCode);
  return row ? { roomCode: row.roomCode, generation: row.generation, deletedAt: row.deletedAt! } : undefined;
}

/** Rows of one kind, opening only those: peers' rows carry avatar bytes. */
async function _roomProfileRowsOfKind(kind: RoomProfileRow["kind"]): Promise<RoomProfileRow[]> {
  const database = await getDB();
  const rows = await database.getAllFromIndex("roomProfiles", "byKind", kind);
  return (await _openAll<RoomProfileRow>("roomProfiles", rows)).filter(row => row.kind === kind);
}

export async function getAllRoomDeletionMarkers(): Promise<RoomDeletionMarker[]> {
  const rows = await _roomProfileRowsOfKind("deletion");
  return rows.map(row => ({
    roomCode: row.roomCode, generation: row.generation, deletedAt: row.deletedAt!,
  }));
}

function ownRoomRecord(row: RoomProfileRow): OwnRoomProfileRecord {
  return {
    roomCode: row.roomCode, did: row.did, generation: row.generation,
    fields: {
      ...row.fields,
      ...(row.pfpData ? { pfpData: row.pfpData } : {}),
      ...(row.bannerData ? { bannerData: row.bannerData } : {}),
    },
    fieldEdits: row.fieldEdits,
  };
}

export async function getOwnRoomProfile(roomCode: string, did: string): Promise<OwnRoomProfileRecord | undefined> {
  const row = await getRoomProfileRow("own", roomCode, did);
  return row?.kind === "own" ? ownRoomRecord(row) : undefined;
}

export async function getAllOwnRoomProfiles(): Promise<OwnRoomProfileRecord[]> {
  return (await _roomProfileRowsOfKind("own")).map(ownRoomRecord);
}

export async function putOwnRoomProfile(
  record: OwnRoomProfileRecord, guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const room = await getRoom(record.roomCode);
  if (room?.type !== "text" || room.createdAt !== record.generation) {
    throw new Error("room generation is not joined");
  }
  const database = await getDB();
  const markerKey = await blindValue(roomProfileId("deletion", record.roomCode));
  const markerBefore = await database.get("roomProfiles", markerKey);
  const marker = await _open("roomProfiles", markerBefore);
  if (marker && record.generation <= roomDeletionCutoff(marker as RoomDeletionMarker)) throw new Error("room generation was deleted");
  const fields = { ...record.fields };
  const pfpData = fields.pfpData instanceof ArrayBuffer ? fields.pfpData : undefined;
  const bannerData = fields.bannerData instanceof ArrayBuffer ? fields.bannerData : undefined;
  if (pfpData) delete fields.pfpData;
  if (bannerData) delete fields.bannerData;
  const sealed = await _seal("roomProfiles", {
    id: roomProfileId("own", record.roomCode, record.did),
    roomCode: record.roomCode, did: record.did, kind: "own" as const,
    generation: record.generation, fields, fieldEdits: record.fieldEdits,
    pfpData, bannerData,
  });
  await guardedCommit(database, "roomProfiles", guard, async tx => {
    const current = await tx.store.get(markerKey);
    if (_sealFingerprint(current) !== _sealFingerprint(markerBefore)) throw new Error("room generation was deleted");
    await tx.store.put(sealed);
  });
}

export async function getPeerRoomProfile(roomCode: string, did: string): Promise<PeerProfile | undefined> {
  const row = await getRoomProfileRow("peer", roomCode, did);
  return row?.kind === "peer" && row.profile
    ? sanitizePeerProfile({ ...row.profile, pfpData: row.pfpData, bannerData: row.bannerData })
    : undefined;
}

export async function getAllPeerRoomProfiles(roomCode: string): Promise<PeerProfile[]> {
  const database = await getDB();
  const keys = await database.transaction("roomProfiles").store.index("byRoom").getAllKeys(await blindValue(roomCode));
  const rows = await Promise.all(keys.map(async key => _open("roomProfiles", await database.get("roomProfiles", key))));
  return rows.filter((row): row is RoomProfileRow => row?.kind === "peer" && !!row.profile)
    .map(row => sanitizePeerProfile({ ...row.profile!, pfpData: row.pfpData, bannerData: row.bannerData }));
}

/** A peer went back to its main profile in this room (WireProfile.roomInherit). */
export async function deletePeerRoomProfile(
  roomCode: string, did: string, guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const database = await getDB();
  const key = await blindValue(roomProfileId("peer", roomCode, did));
  await guardedCommit(database, "roomProfiles", guard, async tx => {
    await tx.store.delete(key);
  });
}

export async function putPeerRoomProfile(
  roomCode: string, generation: number, profile: PeerProfile,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const room = await getRoom(roomCode);
  if (room?.type !== "text" || room.createdAt !== generation) {
    throw new Error("room generation is not joined");
  }
  const database = await getDB();
  const markerKey = await blindValue(roomProfileId("deletion", roomCode));
  const markerBefore = await database.get("roomProfiles", markerKey);
  const marker = await _open("roomProfiles", markerBefore);
  if (marker && generation <= roomDeletionCutoff(marker as RoomDeletionMarker)) throw new Error("room generation was deleted");
  const { pfpData, bannerData, ...display } = profile;
  const sealed = await _seal("roomProfiles", {
    id: roomProfileId("peer", roomCode, profile.did), roomCode,
    did: profile.did, kind: "peer" as const, generation,
    profile: display, pfpData, bannerData,
  });
  await guardedCommit(database, "roomProfiles", guard, async tx => {
    const current = await tx.store.get(markerKey);
    if (_sealFingerprint(current) !== _sealFingerprint(markerBefore)) throw new Error("room generation was deleted");
    await tx.store.put(sealed);
  });
}

/** Remove both profile kinds but keep the non-profile marker for later device sync. */
export async function deleteRoomProfilesForRoom(
  roomCode: string, generation: number, deletedAt = Date.now(),
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const existing = await getRoomDeletionMarker(roomCode);
  const incoming = { roomCode, generation, deletedAt };
  const replaceMarker = deletionMarkerIsNewer(incoming, existing);
  const database = await getDB();
  const marker = replaceMarker ? await _seal("roomProfiles", {
    id: roomProfileId("deletion", roomCode), roomCode, did: "",
    kind: "deletion" as const, generation,
    deletedAt,
  }) : undefined;
  const blindedRoom = await blindValue(roomCode);
  const deletionKey = await blindValue(roomProfileId("deletion", roomCode));
  await guardedCommit(database, "roomProfiles", guard, async tx => {
    const keys = await tx.store.index("byRoom").getAllKeys(blindedRoom);
    for (const key of keys) {
      if (!replaceMarker && key === deletionKey) continue;
      await tx.store.delete(key);
    }
    if (marker) await tx.store.put(marker);
  });
}

/** Preserve a remote leave event even if this device already rejoined later. */
export async function putRoomDeletionMarker(
  marker: RoomDeletionMarker, guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const existing = await getRoomDeletionMarker(marker.roomCode);
  if (!deletionMarkerIsNewer(marker, existing)) return;
  const database = await getDB();
  const sealed = await _seal("roomProfiles", {
    id: roomProfileId("deletion", marker.roomCode), roomCode: marker.roomCode,
    did: "", kind: "deletion" as const, generation: marker.generation,
    deletedAt: marker.deletedAt,
  });
  await guardedCommit(database, "roomProfiles", guard, async tx => {
    await tx.store.put(sealed);
  });
}

/**
 * The key of the row getOwnProfile last found, so the next call reads that one
 * row instead of the whole store: every send asks for the own profile, and the
 * store holds every peer's avatar and banner too. Only a hint - the row is
 * checked to still be ours before it is used - and forgotten with the
 * database.
 */
let _ownProfileKey: Blinded | null = null;

export async function getOwnProfile(
  selfDid?: string,
  opts?: { skipBytes?: boolean }
): Promise<OwnProfile | undefined> {
  const database = await getDB();
  if (_ownProfileKey) {
    const hinted = await database.get("profiles", _ownProfileKey);
    if (hinted?.isMe === true) {
      const ours = !selfDid || hinted.did === selfDid || hinted.did === (await blindValue(selfDid));
      if (ours) return _open("profiles", hinted as OwnProfile, opts);
    }
    _ownProfileKey = null;
  }
  // did and isMe are clear fields, so both lookups run before any decrypt.
  const all = await database.getAll("profiles");
  const own = all.filter((p) => p.isMe === true);
  let mine = own[0];
  // More than one isMe row is what a merge from another account used to
  // leave behind (it wrote that account's own profile as ours), and "the
  // first one" was then whichever sorted first. Ours is the one under our
  // DID, when we know it.
  if (own.length > 1 && selfDid) {
    const blinded = await blindValue(selfDid);
    mine = own.find((p) => p.did === blinded || p.did === selfDid) ?? mine;
  }
  // skipBytes: senders only need the nickname - decrypting the avatar and
  // banner blobs on EVERY message send was a visible chunk of send latency.
  if (mine) {
    // A hint only when it is unambiguous: with several isMe rows and no DID
    // to tell them apart, every call keeps choosing from the full scan.
    if (own.length === 1 || selfDid) _ownProfileKey = mine.did as Blinded;
    return _open("profiles", mine as OwnProfile, opts);
  }
  // Fall back to the row under our own did, and repair the flag. An incoming
  // profile used to be written over that row with isMe:false - our own second
  // device carries the same did - and the flag alone then hid a row that was
  // otherwise intact, so the app looked like it had forgotten who we are.
  if (!selfDid) return undefined;
  // Matches a migrated (blinded) row or a legacy plaintext one - during the
  // sweep the store holds both.
  const selfDidBlinded = await blindValue(selfDid);
  const byDid = all.find(
    (p) => p.did === selfDidBlinded || p.did === selfDid
  );
  if (!byDid) return undefined;
  const repaired = {
    ...(await _open<OwnProfile>("profiles", byDid as OwnProfile))!,
    isMe: true as const,
  };
  try {
    await database.put("profiles", await _seal("profiles", repaired));
  } catch {
    // Reading still works even if the repair write does not.
  }
  return repaired;
}

export async function putOwnProfile(profile: OwnProfile): Promise<void> {
  const database = await getDB();
  const sealed = await _seal("profiles", { ...profile, isMe: true as const });
  const blindedDid = await blindValue(profile.did);
  // The primary key changed (did is now blinded), so we must delete the old
  // plaintext key if it exists, then put the new blinded one.
  const tx = database.transaction("profiles", "readwrite");
  // Cast to Blinded: we are intentionally deleting the legacy plaintext key.
  await tx.store.delete(profile.did as Blinded);
  await tx.store.put(sealed);
  await tx.done;
}

/**
 * Move the own-profile row to a new key. Used to repair rows written before
 * the identity existed, which landed under an empty did.
 */
export async function rekeyOwnProfile(
  from: string,
  to: string
): Promise<void> {
  if (from === to) return;
  const database = await getDB();
  const blindedFrom = await blindValue(from);
  const blindedTo = await blindValue(to);
  const existing = await _open<OwnProfile>(
    "profiles",
    (await database.get("profiles", blindedFrom)) as OwnProfile | undefined
  );
  if (existing) {
    const sealed = await _seal("profiles", {
      ...existing,
      did: to,
      isMe: true as const,
    });
    // Crypto done; delete old keys (plaintext and blinded) and put the new
    // blinded key in ONE transaction so an interruption can never leave two
    // isMe rows behind.
    const tx = database.transaction("profiles", "readwrite");
    // Cast to Blinded: we are intentionally deleting both the legacy plaintext
    // key and the previous blinded key.
    await tx.store.delete(from as Blinded);
    await tx.store.delete(blindedFrom);
    await tx.store.put(sealed);
    await tx.done;
  }
}

/**
 * Patch own profile.
 * pfpData and pfpURL are mutually exclusive - setting one clears the other.
 */
export async function updateOwnProfile(
  patch: Partial<Pick<OwnProfile, "nickname" | "pfpData" | "pfpURL" | "color" | "bannerData" | "bannerURL" | "tagText" | "tagTextColor" | "tagChipColor" | "bio" | "nameEffect" | "nameShimmer" | "nameGlow" | "gradient2" | "gradient3">>
): Promise<void> {
  const database = await getDB();
  const all = await database.getAll("profiles");
  const row = all.find((p) => p.isMe === true);
  if (!row) return;
  const profile = (await _open<OwnProfile>("profiles", row as OwnProfile))!;
  const updated: OwnProfile = { ...profile, ...patch, updatedAt: Date.now() };
  if (patch.pfpData !== undefined) updated.pfpURL = undefined;
  if (patch.pfpURL !== undefined) updated.pfpData = undefined;
  if (patch.bannerData !== undefined) updated.bannerURL = undefined;
  if (patch.bannerURL !== undefined) updated.bannerData = undefined;
  const sealed = await _seal("profiles", updated);
  const blindedDid = await blindValue(updated.did);
  // The primary key is blinded, so delete the old plaintext key before
  // putting the updated version under the blinded key.
  const tx = database.transaction("profiles", "readwrite");
  // Cast to Blinded: we are intentionally deleting the legacy plaintext key.
  await tx.store.delete(profile.did as Blinded);
  await tx.store.put(sealed);
  await tx.done;
}

export async function getPeerProfile(
  did: string
): Promise<PeerProfile | undefined> {
  const database = await getDB();
  const blindedDid = await blindValue(did);
  let record = await database.get("profiles", blindedDid);
  // During migration, the store holds both blinded and plaintext rows - look
  // up both keys so unmigrated rows are not invisible.
  if (!record && !isMigrationComplete()) {
    // Cast to Blinded: during migration, legacy plaintext keys exist and must
    // be looked up. This is intentional and safe.
    record = await database.get("profiles", did as Blinded);
  }
  if (!record || record.isMe) return undefined;
  // Checked on the way out, like a live profile: a stored row may have come
  // from a backup or an older build (profile-sanitize.ts).
  const opened = await _open("profiles", record as PeerProfile);
  return opened && sanitizePeerProfile(opened);
}

export async function putPeerProfile(profile: PeerProfile): Promise<void> {
  const database = await getDB();
  const sealed = await _seal("profiles", { ...profile, isMe: false as const });
  const blindedDid = await blindValue(profile.did);
  // The primary key changed (did is now blinded), so we must delete the old
  // plaintext key if it exists, then put the new blinded one.
  const tx = database.transaction("profiles", "readwrite");
  // Cast to Blinded: we are intentionally deleting the legacy plaintext key.
  await tx.store.delete(profile.did as Blinded);
  await tx.store.put(sealed);
  await tx.done;
  invalidatePeerProfilesCache();
}

/**
 * Decrypted peer profiles, cached for the session. Every call used to
 * AES-decrypt every peer's avatar and banner bytes AND mint a fresh object
 * URL per avatar, and _loadHistory calls this on every room and DM switch,
 * so switching a busy account re-decrypted every contact's images each time
 * and leaked a set of blob URLs on every switch. The cache turns repeat
 * switches into a map lookup; it is dropped whenever a peer profile is
 * written (putPeerProfile) or the database is wiped, so a changed avatar is
 * still picked up on the next read.
 */
let _peerProfilesCache: PeerProfile[] | null = null;

export function invalidatePeerProfilesCache(): void {
  _peerProfilesCache = null;
}

export async function getAllPeerProfiles(): Promise<PeerProfile[]> {
  if (_peerProfilesCache) return _peerProfilesCache;
  const database = await getDB();
  const all = await database.getAll("profiles");
  const opened = (await _openAll(
    "profiles",
    all.filter((p): p is PeerProfile => p.isMe === false)
  )).map(sanitizePeerProfile);
  _peerProfilesCache = opened;
  return opened;
}

/**
 * Generate a runtime blobURL from pfpData.
 * Use when pfpData is set and you need an <img src>.
 * Caller must call URL.revokeObjectURL() when done.
 */
export function pfpBlobURL(
  pfpData: ArrayBuffer,
  mimeType = "image/jpeg"
): string {
  return URL.createObjectURL(new Blob([pfpData], { type: mimeType }));
}

/**
 * Composite watermark key from real roomCode and senderId.
 * sealRow will blind the entire id field, so we don't pre-blind the parts.
 * The format is "roomCode:senderId" which sealRow will convert to a hash.
 */
function watermarkId(roomCode: string, senderId: string): string {
  return `${roomCode}:${senderId}`;
}

/**
 * A deleted DM's floor: the sender's messages up to this lamport were in the
 * conversation when it was deleted. The mailbox signature has no freshness,
 * and a relay that kept blobs we had acked could otherwise hand them back
 * later and rebuild the conversation. Kept in the watermarks store under a
 * room key of its own, which deleting the room's rows does not touch.
 */
const DELETED_FLOOR = "deleted:";

export function setDeletedFloor(
  roomCode: string,
  senderId: string,
  lamport: number
): Promise<void> {
  return setWatermark(DELETED_FLOOR + roomCode, senderId, lamport);
}

export function getDeletedFloor(roomCode: string, senderId: string): Promise<number> {
  return getWatermark(DELETED_FLOOR + roomCode, senderId);
}

/**
 * How far this sender's side of the room reached: the saved watermark, or an
 * advance a held room is still waiting to write, whichever is higher - that
 * row is stored all the same. A deleted DM's floor is read through this, and
 * read from the saved row alone it left out every message that arrived while
 * the conversation was held, which a relay replaying acked blobs could then
 * bring back. Digests advertise getWatermarksForRoom, which leaves those
 * advances out until the hold ends.
 */
export async function getWatermark(
  roomCode: string,
  senderId: string
): Promise<number> {
  // Before the read: a release meanwhile writes this value, never loses it.
  const held = _watermarkHolds.get(roomCode)?.get(senderId) ?? 0;
  const database = await getDB();
  const id = watermarkId(roomCode, senderId);
  const blindedId = await blindValue(id);
  let record = await database.get("watermarks", blindedId);
  // During migration, the store holds both blinded and plaintext rows - look
  // up both keys so unmigrated rows are not invisible.
  if (!record && !isMigrationComplete()) {
    // Cast to Blinded: during migration, legacy plaintext keys exist and must
    // be looked up. This is intentional and safe.
    record = await database.get("watermarks", id as Blinded);
  }
  return Math.max(record?.maxLamport ?? 0, held);
}

/**
 * Rooms with a history push in them that has not completed, and the
 * watermark advances waiting on it.
 *
 * A watermark says "I hold everything this sender wrote up to here", and
 * nobody offers what is below it again. While a push is unfinished, the rows
 * it stored can sit above rows it has not delivered yet - and a live message
 * from the same sender would claim straight over that gap, for good. So
 * while a room is held, setWatermark keeps the advance here, and it is
 * written when a push into the room completes (sync-inbound.ts decides).
 * If the session ends first it is simply lost: the next digest asks for
 * those rows again, and they come back as duplicates a completed push
 * claims.
 */
const _watermarkHolds = new Map<string, Map<string, number>>();
/** Senders kept per held room; past it an advance is dropped, never grown. */
const MAX_HELD_SENDERS = 4096;
// A push belongs to the session that received it.
onIdentityLock(() => _watermarkHolds.clear());

export function holdWatermarks(roomCode: string): void {
  if (!_watermarkHolds.has(roomCode)) _watermarkHolds.set(roomCode, new Map());
}

/**
 * The advances a held room is waiting to write, by sender. Rows we already
 * hold: a digest must not advertise them yet (that is the hold), but nor is
 * a peer that has them ahead of us.
 */
export function heldWatermarks(roomCode: string): ReadonlyMap<string, number> {
  return _watermarkHolds.get(roomCode) ?? new Map();
}

/** Stop holding the room and write what waited. */
export async function releaseWatermarks(
  roomCode: string,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const waiting = _watermarkHolds.get(roomCode);
  if (!waiting) return;
  _watermarkHolds.delete(roomCode);
  for (const [senderId, maxLamport] of waiting) {
    await commitWatermark(roomCode, senderId, maxLamport, guard);
  }
}

/** Advance a watermark - or, while a push into the room is open, wait. */
export async function setWatermark(
  roomCode: string,
  senderId: string,
  maxLamport: number,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const waiting = _watermarkHolds.get(roomCode);
  if (!waiting) return commitWatermark(roomCode, senderId, maxLamport, guard);
  guard();
  if (!Number.isSafeInteger(maxLamport) || maxLamport < 0) return;
  const at = waiting.get(senderId);
  if (at === undefined && waiting.size >= MAX_HELD_SENDERS) return;
  if (at === undefined || at < maxLamport) waiting.set(senderId, maxLamport);
}

/**
 * Write a watermark now, holds or not. For a claim already known to skip
 * nothing: a completed push's rows, or what waited on one.
 */
export async function commitWatermark(
  roomCode: string,
  senderId: string,
  maxLamport: number,
  guard: WriteGuard = captureWriteGuard(),
): Promise<void> {
  const database = await getDB();
  const id = watermarkId(roomCode, senderId);
  const blindedId = await blindValue(id);
  guard();
  // Seal OUTSIDE the transaction to avoid timeout issues with async ops.
  const sealed = await _seal("watermarks", {
    id,
    roomCode,
    senderId,
    maxLamport,
  });
  // Read+write in ONE transaction so concurrent fire-and-forget callers can't
  // interleave and regress the watermark (a late lower value clobbering a
  // higher one written between our get and put).
  await guardedCommit(database, "watermarks", guard, async tx => {
  const existing = await tx.store.get(blindedId);
  guard();
  // Never regress - only advance the watermark
  if (!existing || existing.maxLamport < maxLamport) {
    await tx.store.put(sealed);
    await tx.done;
    _readableWatermarks.add(blindedId);
    return;
  }
  await tx.done;
  // Held back as "not newer" - which is only right if the row we kept can be
  // read. An unreadable one advertised a high maxLamport in the clear while
  // the digest could not use it, so it blocked every repair forever. Checked
  // once per row: this runs for every message a sync delivers.
  if (_readableWatermarks.has(blindedId)) return;
  if (await _openHealing<WatermarkRecord>("watermarks", existing)) {
    _readableWatermarks.add(blindedId);
    return;
  }
  // The dead row is gone (_openHealing); this write is the first readable one.
  guard();
  await guardedCommit(database, "watermarks", guard, async repair => {
    const current = await repair.store.get(blindedId);
    guard();
    if (!current || current.maxLamport < maxLamport) await repair.store.put(sealed);
  });
  _readableWatermarks.add(blindedId);
  });
}

/** Watermark rows known to decrypt, so setWatermark checks each only once. */
const _readableWatermarks = new Set<string>();

export async function getWatermarksForRoom(
  roomCode: string
): Promise<Record<string, number>> {
  const database = await getDB();
  const blindedRoomCode = await blindValue(roomCode);
  let records = await database.getAllFromIndex(
    "watermarks",
    "byRoom",
    blindedRoomCode
  );

  // During migration, also query the plaintext roomCode to see unmigrated rows
  if (!isMigrationComplete()) {
    // Cast to Blinded: we are intentionally querying the index with legacy
    // plaintext values that exist in the database alongside blinded ones.
    const plaintextRecords = await database.getAllFromIndex(
      "watermarks",
      "byRoom",
      roomCode as Blinded
    );
    // Deduplicate by id field
    const byId = new Map<string, WatermarkRecord>();
    for (const r of records) {
      byId.set(r.id, r);
    }
    for (const r of plaintextRecords) {
      byId.set(r.id, r);
    }
    records = Array.from(byId.values());
  }

  // Watermarks are stored with blinded senderId, but we need to return a map
  // keyed by real DID. Group by blinded senderId first (cheap), then decrypt
  // one row per group to get the real DID.
  const byBlinded = new Map<string, WatermarkRecord>();
  for (const record of records) {
    const existing = byBlinded.get(record.senderId);
    // Keep the highest lamport per blinded sender (consistency).
    if (!existing || record.maxLamport > existing.maxLamport) {
      byBlinded.set(record.senderId, record);
    }
  }
  const result: Record<string, number> = {};
  for (const record of byBlinded.values()) {
    const decrypted = await _openHealing<WatermarkRecord>("watermarks", record);
    if (decrypted?.senderId) {
      result[decrypted.senderId] = decrypted.maxLamport;
    }
  }
  return result;
}

export async function getAllSavedGifs(): Promise<SavedGif[]> {
  const database = await getDB();
  return _openAll("savedGifs", await database.getAll("savedGifs"));
}

export async function putSavedGif(gif: SavedGif): Promise<void> {
  const database = await getDB();
  await database.put("savedGifs", await _seal("savedGifs", gif));
}

export async function deleteSavedGif(id: string): Promise<void> {
  const database = await getDB();
  await database.delete("savedGifs", id);
}

export async function isGifSaved(gifId: string): Promise<SavedGif | undefined> {
  const database = await getDB();
  const all = await database.getAll("savedGifs");
  // gifId is blinded in sealed rows: check against both the blinded and
  // plaintext versions during the migration window to handle both forms.
  const blindedGifId = await blindValue(gifId);
  const row = all.find((g) => g.gifId === blindedGifId || g.gifId === gifId);
  return _open("savedGifs", row);
}

/**
 * The key an uploaded favorite is stored under: its picture's hash, blinded
 * like every other identifier at rest, so the database does not say which
 * known GIF someone saved.
 */
export async function savedUploadKey(contentId: string): Promise<string> {
  return blindValue(contentId);
}

/** Whether a saved row's id is already an uploaded favorite's blinded key. */
export function isSavedUploadKey(id: string): boolean {
  return isBlinded(id);
}

/**
 * Every saved GIF's stored keys in one read, nothing decrypted: enough for
 * every message on screen to ask "is this saved" without a read each.
 */
export async function savedGifKeys(): Promise<Set<string>> {
  const database = await getDB();
  const keys = new Set<string>();
  for (const g of await database.getAll("savedGifs")) {
    keys.add(g.id);
    keys.add(g.gifId);
  }
  return keys;
}

/** Whether `gifId` is among `keys`, in either its blinded or plain form. */
export async function hasSavedGifKey(keys: Set<string>, gifId: string): Promise<boolean> {
  return keys.has(gifId) || keys.has(await blindValue(gifId));
}

export async function getWebAuthnRecord(): Promise<WebAuthnRecord | undefined> {
  const database = await getDB();
  return database.get("identity", "webauthn") as Promise<
    WebAuthnRecord | undefined
  >;
}

export async function getPhonebookEntries(): Promise<PhonebookEntry[]> {
  const database = await getDB();
  const entries = await _openAll<PhonebookEntry>(
    "phonebook",
    await database.getAll("phonebook")
  );
  return entries.sort((a, b) => {
    const favDiff = Number(!!b.favorite) - Number(!!a.favorite);
    if (favDiff !== 0) return favDiff;
    return a.addedAt - b.addedAt;
  });
}

/**
 * Merge duplicate phonebook rows referring to one human. The store is keyed
 * by whichever identity form was known at add time, so the same contact can
 * exist once keyed by DID (added offline) and once by peerId (added online).
 * Entries with no DID at all are left alone - a peerId cannot be turned into
 * an identity DID after the fact.
 */
export async function dedupePhonebook(): Promise<void> {
  const database = await getDB();
  const entries = await _openAll<PhonebookEntry>(
    "phonebook",
    await database.getAll("phonebook")
  );
  const byDid = new Map<string, PhonebookEntry[]>();
  for (const e of entries) {
    const did =
      e.did ?? (e.peerId.startsWith("did:") ? e.peerId : undefined);
    if (!did) continue;
    const group = byDid.get(did) ?? [];
    group.push(e);
    byDid.set(did, group);
  }
  for (const [did, group] of byDid) {
    if (group.length < 2) continue;
    // Prefer the row with a real transport peerId; the union keeps the
    // earliest addedAt (sort order) and any favorite flag.
    const keeper =
      group.find((e) => !e.peerId.startsWith("did:")) ?? group[0];
    const merged: PhonebookEntry = {
      ...keeper,
      did,
      nickname: group.find((e) => e.nickname)?.nickname ?? keeper.nickname,
      addedAt: Math.min(...group.map((e) => e.addedAt)),
      favorite: group.some((e) => e.favorite) || undefined,
    };
    // e.peerId came off an OPENED row, so it is the real value - but the
    // store is keyed by the blinded one. Deleting the raw value silently
    // matches nothing and leaves both duplicates behind.
    for (const e of group) {
      await database.delete("phonebook", await blindValue(e.peerId));
    }
    await database.put("phonebook", await _seal("phonebook", merged));
  }
}

export async function getBlockEntries(): Promise<BlockEntry[]> {
  const database = await getDB();
  const rows = await _openAll<BlockEntry>("blocks", await database.getAll("blocks"));
  return rows.sort((a, b) => a.blockedAt - b.blockedAt);
}

export async function putBlockEntry(entry: BlockEntry): Promise<void> {
  const database = await getDB();
  await database.put("blocks", await _seal("blocks", entry));
}

export async function putPhonebookEntry(entry: PhonebookEntry): Promise<void> {
  const database = await getDB();
  await database.put("phonebook", await _seal("phonebook", entry));
}

export async function deletePhonebookEntry(peerId: string): Promise<void> {
  const database = await getDB();
  const blindedPeerId = await blindValue(peerId);
  const tx = database.transaction("phonebook", "readwrite");
  // Delete both the old plaintext key (for legacy records) and the new
  // blinded key, in case the entry exists under either.
  // Cast to Blinded: during migration, legacy plaintext keys exist and must
  // be deleted.
  await tx.store.delete(peerId as Blinded);
  await tx.store.delete(blindedPeerId);
  await tx.done;
}

export async function deleteWebAuthnRecord(): Promise<void> {
  const database = await getDB();
  await database.delete("identity", "webauthn");
}

export async function wipeLocalDatabase(): Promise<void> {
  // deleteDB, not store-by-store clearing, on purpose: deleting the database
  // also closes every connection and kills whatever was in flight on them -
  // notably a background at-rest sweep, which would otherwise keep running
  // over the rows the import writes next. The delete blocking forever is
  // handled where the blocker lives: getDB()'s blocking() handler closes any
  // connection this module re-opened mid-wipe (see below).
  if (db) {
    db.close();
    db = null;
  }
  invalidatePeerProfilesCache();
  _readableWatermarks.clear();
  _watermarkHolds.clear();
  _senderMax.clear();
  await deleteDB(dbName());
  await (await import("./transport/file/ciphertext-store")).wipeCiphertext();
}

/** Close the cached connection without deleting anything - a
 *  deleteDatabase from elsewhere (the duress wipe) blocks forever while
 *  this module holds its handle open. */
export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
  }
  _watermarkHolds.clear();
  _senderMax.clear();
  _ownProfileKey = null;
}

// ── at-rest migration ────────────────────────────────────────────────────────

// Scoped to the IDENTITY, not the device. "This device has been swept" was
// the wrong question: the sweep seals rows with the signed-in identity's key,
// so a device that finished sweeping for one account would skip the sweep
// entirely for the next one, leaving whatever was still plaintext readable -
// and unsealed rows are readable by ANY identity (openRow returns them before
// it asks for a key).
// v3: the v2 sweep sealed already-sealed rows a second time (see inspectRow),
// so every device has to run one more pass, and a new flag key is what makes
// the old "done" marker stop counting.
const ATREST_FLAG_PREFIX = "awful:atrest:v3";
const ATREST_FLAG_FAMILY = "awful:atrest:";
let _atRestOwner: string | null = null;
let _migrationRunning = false;

function atRestFlagKey(): string {
  return _atRestOwner
    ? `${ATREST_FLAG_PREFIX}:${_atRestOwner}`
    : ATREST_FLAG_PREFIX;
}

/**
 * Check if the blind migration is complete. While the migration runs in
 * the background, reads must see both blinded and plaintext rows; once
 * the flag is set, the extra lookups are unnecessary.
 */
function isMigrationComplete(): boolean {
  try {
    return localStorage.getItem(atRestFlagKey()) !== null;
  } catch {
    // Without localStorage (tests), assume NOT complete so dual reads happen.
    return false;
  }
}

// openRow passes an UNSEALED row through while the sweep still has plaintext
// rows to convert, and refuses it once the sweep is done. The flag lives here,
// so storage-crypto (which storage.ts imports, not the other way round) is
// handed the question rather than asked to answer it.
setAtRestSweepPending(() => !isMigrationComplete());

/** Names the identity whose data the sweep is responsible for. */
export function setAtRestOwner(did: string | null): void {
  // The HASH of the DID, not the DID. The flag has to be checkable with the
  // identity locked, so it lives in localStorage - where the scoped key
  // "awful:atrest:v2:did:key:z6Mk..." named the account on the device to
  // anyone who opened the Application tab. A hash keys it just as well.
  _atRestOwner = did ? hashRef(did) : null;
  dropLegacyAtRestFlags();
}

/** Flags written under the old plaintext-DID key shape. They are only a
 *  "sweep done" marker, so dropping one costs a single extra scan. */
function dropLegacyAtRestFlags(): void {
  removeAtRestFlags(
    (key) =>
      key.startsWith(ATREST_FLAG_FAMILY) &&
      key !== ATREST_FLAG_PREFIX &&
      !key.startsWith(`${ATREST_FLAG_PREFIX}:`)
  );
}

/**
 * Drop EVERY identity's sweep flag.
 *
 * Exported for the identity-switch wipe: the flags are per-identity
 * localStorage the previous account left behind, and they are keyed by a hash
 * now, so a literal entry in identity.ts's IDENTITY_SCOPED_KEYS cannot name
 * them.
 */
export function clearAtRestFlags(): void {
  removeAtRestFlags((key) => key.startsWith(ATREST_FLAG_FAMILY));
}

// Enumerated with length/key(i), the spec'd API, rather than
// Object.keys(localStorage), which relies on the exotic own-property behaviour
// real Storage objects happen to have. Keys are collected first because
// removing during the walk shifts the indices under it.
function removeAtRestFlags(match: (key: string) => boolean): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && match(key)) stale.push(key);
    }
    for (const key of stale) localStorage.removeItem(key);
  } catch {
    // Without localStorage the sweep always runs anyway.
  }
}

/**
 * Drop the sweep flag belonging to the identity that is active right now.
 *
 * For the quick pages: their database goes with the tab, so the localStorage
 * marker saying it was swept must go too, or every ephemeral identity leaves
 * one behind forever. Deliberately scoped to the current owner - the whole-
 * family clear would take the real account's flag with it and cost the user a
 * full re-sweep on their next unlock.
 */
export function clearAtRestFlagForCurrentOwner(): void {
  const key = atRestFlagKey();
  removeAtRestFlags((candidate) => candidate === key);
}

/** Call after any write that may have landed plaintext (a locked import):
 *  the next unlock's sweep re-scans and seals it.
 *
 *  `did` names the identity the written rows belong to, when the caller
 *  knows it: a merge into this device's own account. Then only that
 *  identity's flag goes (and the unscoped one a locked session checks), not
 *  every account's - wiping the others cost each of them a full re-sweep for
 *  rows nobody had touched. */
export function markAtRestSweepNeeded(did?: string | null): void {
  if (did) {
    const scoped = `${ATREST_FLAG_PREFIX}:${hashRef(did)}`;
    removeAtRestFlags((key) => key === scoped || key === ATREST_FLAG_PREFIX);
    return;
  }
  // EVERY identity's flag, not just the current one. The caller that needs
  // this most is a backup restore from the signup screen, where no identity
  // is active yet - so _atRestOwner is null and the scoped key we would clear
  // is not the key the sweep checks after unlock. On a device that had already
  // migrated this identity, that left "done" standing over freshly imported
  // plaintext rows: migrateAtRest early-returned, the rows kept their
  // plaintext roomCode, and isMigrationComplete() suppressed the dual read
  // that would have found them. Rooms still listed (a plain getAll), but every
  // message was invisible.
  clearAtRestFlags();
}

/**
 * Check if a row needs re-sealing. A row does if: (1) it is not sealed at all
 * (legacy plaintext), (2) it is sealed but contains unblinded values in the
 * blind fields, or (3) its blobs carry an older AAD binding than the one
 * sealRow writes today - those still open, but only re-sealing binds the clear
 * fields beside them.
 */
function needsBlindingMigration(
  row: unknown,
  spec: StoreCryptoSpec
): boolean {
  if (!isSealed(row)) return true; // Legacy plaintext - needs sealing
  if (!isCurrentAad(row)) return true; // Sealed under an older AAD binding
  const r = row as Record<string, unknown>;
  // Check if any blind field contains an unblinded value (not prefixed with b1:)
  for (const field of spec.blind ?? []) {
    const value = r[field];
    if (typeof value === "string" && !isBlinded(value)) {
      return true; // Sealed but unblinded - needs re-sealing
    }
  }
  return false; // Already sealed, blinded and bound
}

/**
 * One-time background sweep re-encrypting rows written before at-rest
 * encryption existed AND re-blinding sealed rows that lack blinding.
 * The blinding migration changes PRIMARY KEYS for rooms, profiles, watermarks,
 * and yjsDocs, so those stores delete the old key and insert the new one.
 * Reads pass legacy plaintext rows through, so the app is fully usable while
 * this runs; each pass converts a chunk and loops until a full scan finds
 * nothing needing migration. Chunked so no transaction spans the (async,
 * tx-killing) crypto, and so a mid-sweep close just resumes next unlock.
 */
/** The row we pre-read is still what is on disk: same blob (the IV is fresh
 *  per write, so equal IVs mean an untouched row), or both still plaintext. */
function sameOnDisk(fresh: unknown, before: unknown): boolean {
  if (isSealed(fresh) !== isSealed(before)) return false;
  if (!isSealed(fresh) || !isSealed(before)) return true;
  const a = new Uint8Array(fresh._enc.iv);
  const b = new Uint8Array(before._enc.iv);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export async function migrateAtRest(): Promise<void> {
  if (_migrationRunning) return;
  try {
    if (localStorage.getItem(atRestFlagKey())) return;
  } catch {
    // No localStorage (tests): scan anyway, it is cheap when all is blinded.
  }
  if (!storageCryptoReady()) return;
  _migrationRunning = true;
  try {
    const database = await getDB();
    let migratedCount = 0;
    let deadCount = 0;
    // Stores whose primary key changed due to blinding: must delete old and
    // insert new to avoid duplicates.
    // Stores whose PRIMARY KEY is a blinded field. Their rows cannot be
    // rewritten in place: the put lands under the new hashed key and the old
    // plaintext-keyed row stays behind, so the store ends up holding both -
    // and the leftover is re-migrated on every future sweep, never
    // disappearing. Derived from STORE_SPECS rather than hand-listed, because
    // hand-listing it silently omitted phonebook (keyPath "peerId", blinded).
    const keyPathChangedStores = new Set<EncryptedStoreName>(
      (Object.keys(STORE_SPECS) as EncryptedStoreName[]).filter((name) => {
        const keyPath = database.transaction(name).store.keyPath;
        return (
          typeof keyPath === "string" &&
          ((STORE_SPECS[name] as StoreCryptoSpec).blind ?? []).includes(keyPath)
        );
      })
    );

    for (const store of Object.keys(STORE_SPECS) as EncryptedStoreName[]) {
      const spec = STORE_SPECS[store];
      // Byte-carrying stores hold multi-MB blobs per row: a 100-row chunk
      // of attachments would materialize hundreds of MB at once.
      const CHUNK = (STORE_SPECS[store] as { bytes?: string[] }).bytes?.length
        ? 8
        : 100;
      // Resume each chunk AFTER the last processed key: restarting the
      // cursor at the store head made every chunk re-skip all previously
      // migrated rows - O(n²) over a big legacy history, minutes of IDB
      // churn on the very unlock that migrates it.
      let lastKey: IDBValidKey | null = null;
      for (;;) {
        // Collect one chunk of rows needing migration (no crypto inside tx)...
        const toMigrate: Array<{
          key: IDBValidKey;
          row: Record<string, unknown>;
        }> = [];
        let cursor = await database
          .transaction(store)
          .store.openCursor(
            lastKey === null ? null : IDBKeyRange.lowerBound(lastKey, true)
          );
        while (cursor && toMigrate.length < CHUNK) {
          lastKey = cursor.primaryKey;
          // Every row is a candidate. Whether a SEALED row needs rewriting is
          // only fully known once it is open (inspectRow's nested case), and
          // this sweep runs once per flag version, so opening each row once
          // is the whole cost.
          toMigrate.push({
            key: cursor.primaryKey,
            row: cursor.value as unknown as Record<string, unknown>,
          });
          cursor = await cursor.continue();
        }
        if (toMigrate.length === 0) break;
        // ...OPEN it outside the transaction, re-seal what needs it, write it
        // back conditionally. Opening is the step the previous sweep skipped:
        // it handed the sealed row itself to sealRow, which wrapped the old
        // blob inside a new one and left every row opening to its own
        // ciphertext. Every app write seals, so a row that changed while our
        // crypto ran is current by now - re-checking inside the (atomic)
        // write transaction means the sweep never clobbers a live update
        // with its stale pre-read.
        const sealed = await Promise.all(
          toMigrate.map(async (m) => {
            let opened: Record<string, unknown> = m.row;
            if (isSealed(m.row)) {
              try {
                opened = (await inspectRow<Record<string, unknown>>(m.row, spec)).value;
              } catch (err) {
                // A twice-sealed row is dead and blocks repair; delete it.
                // Anything else undecryptable (another identity's row, a
                // truncated blob) is not ours to rewrite; reads drop it.
                if (err instanceof DeadRowError) {
                  return { key: m.key, before: m.row, row: null };
                }
                return null;
              }
            }
            if (!needsBlindingMigration(m.row, spec)) return null;
            return { key: m.key, before: m.row, row: await sealRow(opened, spec) };
          })
        );
        const tx = database.transaction(store, "readwrite");
        for (const s of sealed) {
          if (!s) continue;
          const fresh = await tx.store.get(s.key as string);
          if (!fresh || !sameOnDisk(fresh, s.before)) continue;
          if (s.row === null) {
            await tx.store.delete(s.key as string);
            deadCount += 1;
            continue;
          }
          // For stores whose key path changed, delete the old key before
          // putting the new one (the sealed row's key is now blinded).
          if (keyPathChangedStores.has(store)) {
            await tx.store.delete(s.key as string);
          }
          await tx.store.put(s.row as never);
          migratedCount += 1;
        }
        await tx.done;
        if (toMigrate.length < CHUNK) break;
      }
    }
    if (migratedCount > 0) {
      console.log(`[storage] at-rest migration migrated ${migratedCount} rows`);
    }
    if (deadCount > 0) {
      console.warn(`[storage] deleted ${deadCount} rows the 2026-09-02 sweep sealed twice; their content was unrecoverable`);
      // storage.ts cannot reach the transport (import order), so the app is
      // told the way any window listener would be; AppView announces it.
      try {
        window.dispatchEvent(
          new CustomEvent("awful:storage-notice", { detail: { dead: deadCount } })
        );
      } catch {
        /* no window (tests) */
      }
    }
    try {
      localStorage.setItem(atRestFlagKey(), String(Date.now()));
    } catch {
      // Flag is an optimization; the scan re-runs next unlock without it.
    }
  } finally {
    _migrationRunning = false;
  }
}

/**
 * Ask the browser to keep this origin's data out of automatic eviction.
 *
 * This app has no server copy: everything you own lives in IndexedDB here, so
 * eviction under storage pressure means losing your identity and history. Safe
 * to call repeatedly. Chrome grants it silently based on engagement/install,
 * Firefox may prompt, and unsupported browsers just report false.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function isStoragePersisted(): Promise<boolean> {
  try {
    return (await navigator.storage?.persisted?.()) ?? false;
  } catch {
    return false;
  }
}

export interface StorageMetrics {
  /** True when the browser promised not to evict this origin's data. */
  persisted: boolean;
  /** Bytes the browser is willing to give this origin, when it reports one. */
  quota: number | null;
  totalMessages: number;
  totalRooms: number;
  totalDMs: number;
  totalProfiles: number;
  seedingAttachments: number;
  totalAttachments: number;
  storedDataSize: number;
  rooms: import("./storage-metrics").ConversationMetric[];
  dms: import("./storage-metrics").ConversationMetric[];
}

export async function getStorageMetrics(): Promise<StorageMetrics> {
  const database = await getDB();

  const rooms = await _openAll<Room | DMRoom>(
    "rooms",
    await database.getAll("rooms")
  );
  const totalProfiles = await database.count("profiles");

  // A cursor, never getAll: materializing every attachment's bytes at once
  // just to sum their lengths stalled phones long enough that the Data tab
  // sat on "Loading metrics" forever - keeping the eviction warning and the
  // persist button unreachable on exactly the platform that needs them.
  // Ciphertext length ~= plaintext length for AES-GCM, so sealed rows report
  // their size without decrypting a single blob.
  let seedingCount = 0;
  let storedSize = 0;
  let totalAttachments = 0;
  let cursor = await database.transaction("attachments").store.openCursor();
  while (cursor) {
    const a = cursor.value as Attachment & {
      _encBytes?: { data?: { ct: ArrayBuffer } };
    };
    totalAttachments += 1;
    if (a.status === "seeding") seedingCount += 1;
    if (a.data) storedSize += a.data.byteLength;
    else if (a._encBytes?.data) storedSize += a._encBytes.data.ct.byteLength;
    cursor = await cursor.continue();
  }

  const totalMessages = await database.count("messages");
  const roomCounts = new Map<string, number>();
  for (const room of rooms) {
    const blindedRoomCode = await blindValue(room.roomCode);
    const count = await database.countFromIndex(
      "messages",
      "byRoomLamport",
      IDBKeyRange.bound(
        [blindedRoomCode, 0],
        [blindedRoomCode, Number.MAX_SAFE_INTEGER]
      )
    );
    roomCounts.set(room.roomCode, count);
  }

  const { conversationMetrics } = await import("./storage-metrics");

  let quota: number | null = null;
  try {
    quota = (await navigator.storage?.estimate?.())?.quota ?? null;
  } catch {
    quota = null;
  }

  return {
    persisted: await isStoragePersisted(),
    quota,
    totalMessages,
    ...conversationMetrics(rooms, roomCounts),
    totalProfiles,
    seedingAttachments: seedingCount,
    totalAttachments,
    storedDataSize: storedSize,
  };
}
