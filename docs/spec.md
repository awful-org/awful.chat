# Technical Specsheet

## Data Layer Split

```txt
message log (append-only)  → lamport + watermark sync + IndexedDB
identity                   → BIP39 + ed25519, encrypted at rest in IndexedDB

FUTURE (designed, not wired): Yjs per-channel CRDT for edits/deletes/pins.
Reactions currently ship as ordinary persisted messages (type "reaction"
with reactionTo/reactionEmoji/reactionOp), resolved at render time.
```

---

## IndexedDB Schema (idb)

```typescript
// Current schema is v11 - v2 added savedGifs, v3 re-keyed profiles by did,
// v4 added phonebook, v5 and v6 added the searchIndex and diagnostics stores
// and the blinded indexes below, v8 rebuilt roomProfiles, v9 added
// attachments.byRoom (the blinded roomCode, so a room's files are read
// without walking every room's), v10 added the blocks store (soft block),
// and v11 added messages.byRoomChannelLamport (one channel's page without
// walking the whole room). This listing is the v1 shape for
// orientation; storage.ts is the authoritative upgrade path.
export async function getDB(): Promise<AppDB> {
  // singleton - one connection for app lifetime
  // NOTE: rows in messages/attachments/profiles/rooms are SEALED at rest -
  // see "At-Rest Encryption" below. The keyPath and indexed fields shown
  // here stay in clear; everything else lives inside an AES-GCM blob.
  return openDB("awful-chat", 6, {
    upgrade(db) {
      // messages
      const msg = db.createObjectStore("messages", { keyPath: "id" })
      msg.createIndex("byRoom",        "roomCode")
      msg.createIndex("byRoomLamport", ["roomCode", "lamport"])
      msg.createIndex("bySender",      "senderId")

      // attachments
      const att = db.createObjectStore("attachments", { keyPath: "id" })
      att.createIndex("byMessage",  "messageId")
      att.createIndex("byInfoHash", "infoHash")
      att.createIndex("byStatus",   "status")

      // pending DM messages
      const pen = db.createObjectStore("pending", { keyPath: "id" })
      pen.createIndex("byRecipient", "to")

      // identity - keyed by "mnemonic" | "keypair"
      db.createObjectStore("identity", { keyPath: "id" })

      // watermarks - keyed by "roomCode:senderId"
      const wm = db.createObjectStore("watermarks", { keyPath: "id" })
      wm.createIndex("byRoom", "roomCode")

      // Yjs snapshots - keyed by "channel:{roomCode}"
      db.createObjectStore("yjsDocs", { keyPath: "id" })

      // rooms - keyed by roomCode
      const room = db.createObjectStore("rooms", { keyPath: "roomCode" })
      room.createIndex("byType", "type")

      // profiles - "own" + peer did:keys
      db.createObjectStore("profiles", { keyPath: "id" })
    }
  })
}
```

---

## At-Rest Encryption

```txt
Why: IndexedDB deletion is not erasure (LevelDB keeps old values until a
compaction the page cannot trigger), so the disk only ever holds AES-GCM
ciphertext - crypto-shredding by never yielding the key.

Key:    HKDF from the identity's ed25519 private key with a purpose label.
        Exists only while unlocked, never stored; every device of the same
        identity derives the same key (device sync round-trips).
Layout: per row, keyPath + indexed/query fields stay in clear ("clear
        fields"); everything else is one AES-GCM blob (_enc, fresh IV per
        write); ArrayBuffer fields (file bytes, avatars) sealed as raw
        buffers beside it (_encBytes). Each blob is bound to its row with
        AAD: v: 3 blobs bind "<store> <primaryKey> [field]" plus every
        clear field of the row (type, status, lamport), so a blob moved to
        another row or store, or a row whose clear fields were edited on
        disk, fails to open. v: 2 blobs (store and key only) and unmarked
        blobs still open until the unlock sweep rewrites them as v: 3. A
        row with no blob at all in a sealed store is refused unless a
        sweep is pending, so plaintext cannot be planted and laundered.
Clear fields: messages(id, lamport, type, status). roomCode, senderId,
        messageId, infoHash, did and peerId are not clear but BLINDED: an
        HMAC under a separate HKDF index key replaces the value in the
        row and its indexes, so queries still hit without the disk ever
        holding a room code or an identity (per identity, so two accounts
        on one device cannot be correlated). profiles/rooms keep byte
        fields sealed (pfpData/bannerData).
Query doctrine: bulk index getAll of raw sealed rows, filter on clear
        fields in memory, decrypt only survivors. Cursors only for stores
        with multi-MB byte rows (attachments); openRow supports skipBytes
        to leave large buffers sealed when the caller only needs metadata.
        (see frontend/src/lib/storage-crypto.ts)
Files:  outside IndexedDB, OPFS holds file ciphertext only (see File
        Transfer); a decrypted attachment exists only in memory, as a Blob,
        so no lock or wipe has to chase it. A browser short of memory may
        page a large Blob to its own temporary storage (Chromium does, and
        its in-memory share is small on a phone), cleared only when it next
        starts - one more reason a stored file is decrypted only when its
        message is loaded or someone asks for it.
```

---

## Types

### Message

```typescript
interface Message {
  id: string             // UUIDv7
  roomCode: string
  senderId: string
  senderName: string
  senderDid?: string
  sig?: string           // ed25519 over the canonical form (see below)
  sigV?: number          // 3, or 4 for a message in a channel: the only versions accepted on the wire
  timestamp: number      // wall clock, display only
  lamport: number        // ordering source of truth
  type: ChatMessageType  // only chat types stored in IDB
  content: string
  channel?: string       // the room channel it was written in; absent = the original chat, and in DMs
  meta?: FileMeta
  attachments: string[]  // Attachment.id refs
  replyTo?: ReplyTo
  status?: MessageStatus // DMs only
}

enum MessageType {
  // chat - persisted to IDB, sent over wire
  Text            = "text",
  Reply           = "reply",
  Reaction        = "reaction",
  File            = "file",
  PluginCard      = "plugin_card",      // plugin surface, see docs/plugin-surface.md
  PluginUpdate    = "plugin_update",
  CallEvent       = "call_event",       // a DM call's start or end card (call-card.ts)
  // presence - wire only, never persisted
  Profile         = "profile",
  CallPresence    = "call_presence",
  CallState       = "call_state",
  WatchPresence   = "watch_presence",
  VoiceRedial     = "voice_redial",
  VoiceSignal     = "voice_signal",     // WebRTC voice offer/answer/ICE
  RoomName        = "room_name",
  ChannelList     = "channel_list",     // a room's text and voice channels (channels.ts)
  PluginEphemeral = "plugin_ephemeral",
  Typing          = "typing",           // { typing: boolean }, see below
  JoinRoom        = "join_room",
  LeaveRoom       = "leave_room",
  RoomUsersSync   = "room_users_sync",
  // sync - wire only, never persisted
  SyncDigest      = "sync_digest",
  SyncBatch       = "sync_batch",
  SyncComplete    = "sync_complete",
  SyncNone        = "sync_none",        // a digest's answer when no push follows
}

// NOTE: DM delivery/read receipts are implemented, but NOT via these wire
// types - DMs use tagged binary envelopes over the DM's protected room channel:
//   0x01 chat  { id, text, ts }
//   0x02 ack   → recipient got it        → status "delivered"
//   0x03 read  string[] of messageIds    → conversation on screen → "read"
// (see frontend/src/lib/transport/dm-codec.ts)
// Status ladder: sending (queued on this device only) → sent (handed to the
// peer's stream, or a sealed copy accepted by the relay mailbox: one tick)
// → delivered (their device acked: two ticks) → read (opened: green ticks).
// Statuses never regress; queued DMs retry when the peer's profile arrives.
// Only DMs show a status; room messages carry one internally and show none.

// Typing indicators ride the Typing wire type in rooms AND DMs (a DM sends it
// as a plain frame over its pairwise channel, not as a tagged envelope, so a
// client that predates it drops it silently). The frame is { typing } and
// nothing else: the authenticated channel names the sender and the room, and
// the receiver names the typer from its own view of that peer. The composer
// sends "typing" on the first keystroke and at most every 3s while the draft
// changes, and "stopped" when the draft empties, the message goes out or the
// view moves away. A receiver drops a typer 6s after their last frame, or
// the moment their message lands. Never queued, never the mailbox, never
// persisted. "Show when I'm typing" (on by default, per device) stops
// sending; it does not hide anyone else's.

// only chat types are persisted to IDB
type ChatMessageType = MessageType.Text | MessageType.Reply | MessageType.Reaction
  | MessageType.File | MessageType.PluginCard | MessageType.PluginUpdate
  | MessageType.CallEvent

type MessageStatus = "sending" | "sent" | "delivered" | "read"

interface ReplyTo {
  id: string
  senderName: string
  content: string        // snapshot at send time
}

interface FileMeta {
  files: FileEntry[]
}

interface FileEntry {
  filename: string
  mimeType: string
  size: number
  infoHash: string
}
```

### Attachment

```typescript
interface Attachment {
  id: string             // UUIDv7
  roomCode: string
  messageId: string
  filename: string
  mimeType: string
  size: number
  infoHash: string       // permanent WebTorrent reference
  data?: ArrayBuffer     // only if size < 5MB, raw binary
  blobURL?: string       // runtime only, never persisted
  status: AttachmentStatus
  createdAt: number
}

type AttachmentStatus = "seeding" | "pending" | "downloading" | "complete" | "failed"
```

### Room

```typescript
type RoomType = "text" | "dm"

interface Room {
  roomCode: string
  roomSecret?: string      // secure room's r2_ capability, sealed at rest; never in rosters or plugin APIs
  type: RoomType
  name: string
  channels?: Channel[]     // text and voice channels (channels.ts); absent until one is made
  lastSeenLamport: number  // unread count derived from this
  seenAt?: number          // when the user last read or wrote here (ms, this device)
  createdAt: number
  pfpData?: ArrayBuffer    // local upload - blobURL generated at runtime
  pfpURL?: string          // external URL (tenor, giphy, etc) - stored as-is
  // pfpData and pfpURL mutually exclusive
}

interface DMRoom extends Room {
  type: "dm"
  participantDid: string
}
```

### Profiles

```typescript
interface OwnProfile {
  id: "own"
  did: string
  nickname: string
  pfpData?: ArrayBuffer
  pfpURL?: string          // stored as-is if external URL
  updatedAt: number
}

interface PeerProfile {
  did: string              // PK
  nickname: string
  pfpData?: ArrayBuffer
  pfpURL?: string
  updatedAt: number
}

// pfp rendering:
//   pfpData present → URL.createObjectURL(new Blob([pfpData])) at runtime
//   pfpURL present  → use directly as <img src>
//   setting one clears the other
//
// A peer's avatar or banner URL is kept only if it is http(s), or a base64
// raster data: URL (no SVG; ~1.4 MB, a banner ~1.5 MB) whose header claims
// at most 4096 px a side. GIF, PNG, WebP and JPEG headers are read, others
// pass. Checked on receipt and again on every load from storage.
//
// An image GifImage takes for animated (a data:image/gif or data:image/webp,
// a .gif or .webp url, or one its caller marks animated, as a GIF in a
// message) shows once a copy of it has loaded and its size is known: past
// 4096x4096 pixels it is a placeholder, never decoded. Its still frame is
// drawn at the size it is shown (1024 px a side at most, drawn again when
// that box grows), and what plays is that same copy, not the url fetched
// again. The viewer a message's image opens in takes it the same way: a copy
// of its own, measured before anything decodes it and shown itself; past
// the bound it says the image is too large to show, and offers no
// conversion (one draws the whole picture on a canvas). Any other image is
// a plain img that the browser decodes at full size, once per url however
// many places show it: a linked avatar whose url names no animated format,
// a link preview's image, a still picture in a message and in its viewer.
```

### Identity struct

```typescript
interface MnemonicRecord {
  id: "mnemonic"
  salt: Uint8Array
  iv: Uint8Array
  encrypted: ArrayBuffer   // AES-GCM encrypted mnemonic
}

interface KeypairRecord {
  id: "keypair"
  did: string
  publicKey: Uint8Array    // ed25519, cached
  // privateKey NEVER stored - derived at unlock, held in memory only
}
```

### Watermark

```typescript
interface WatermarkRecord {
  id: string               // "roomCode:senderId"
  roomCode: string
  senderId: string
  maxLamport: number
}
```

### Pending Message

```typescript
interface PendingMessage {
  id: string               // same id as WireMessage
  to: string               // recipient did:key
  message: WireMessage     // already encrypted
  createdAt: number
  attempts: number
}
```

### Wire Types

```typescript
// chat message - sent over wire and persisted on receipt
interface WireChatMessage {
  type: ChatMessageType
  id: string
  senderId: string
  senderName: string
  senderDid?: string
  sig?: string
  timestamp: number
  lamport: number
  content: string
  channel?: string       // see Message.channel; signed (sigV 4) whenever present
  meta?: FileMeta
  replyTo?: ReplyTo
  reactionTo?: string
  reactionEmoji?: string
  reactionOp?: "add" | "remove"
}

// presence - wire only
interface WireProfile      { type: MessageType.Profile;      name: string; did: string | null; avatarUrl: string | null
                             // proof that `did` owns the sending peerId, see Peer Identity Binding
                             peerId?: string; bindingSig?: string }
// A profile goes to each connected peer once, over one room the two share,
// and again only when it changes: a room click, a resume or a network change
// sends it only to peers that were never delivered the current one.
interface WireCallPresence { type: MessageType.CallPresence; inCall: boolean
                             // also: the room and voice channel of the call, and
                             // `media`, the epochs of the sender's encrypted SFU streams
                             roomCode?: string; voiceRoomCode?: string; voiceChannel?: string
                             media?: WireMediaPresence }
interface WireRoomName     { type: MessageType.RoomName;     name: string }

// sync - wire only
interface WireSyncDigest   { type: MessageType.SyncDigest;   watermarks: Record<string, number>;
                             nonce?: number }          // echoed by its SyncNone; absent from older senders
interface WireSyncBatch    { type: MessageType.SyncBatch;    messages: WireChatMessage[]; batchIndex: number; totalBatches: number;
                             live?: boolean            // one send's direct copy, not history repair
                             order?: "head" | "asc" }  // place in a paced push; absent from older senders
interface WireSyncComplete { type: MessageType.SyncComplete }
interface WireSyncNone     { type: MessageType.SyncNone;     nonce?: number }  // the digest it answers; absent from older senders

type AnyWireMessage =
  | WireChatMessage | WireProfile | WireCallPresence | WireRoomName
  | WireSyncDigest | WireSyncBatch | WireSyncComplete | WireSyncNone

// helpers
function wireToMessage(wire: WireChatMessage, roomCode: string): Message  // adds roomCode + attachments: []
function messageToWire(msg: Message): WireChatMessage                      // strips storage-only fields
function isChatMessage(msg: AnyWireMessage): msg is WireChatMessage        // type guard
```

### Sync Protocol

```typescript
// all messages share a single type discriminant - no kind/wire wrapper
// { type: MessageType.SyncDigest, watermarks: { ... } }

// watermarks are a vector clock: senderId → maxLamport seen from that sender
type Watermarks = Record<string, number>
```

```txt
on connect (both peers):
  → send SyncDigest { watermarks }

also sent:
  → on a gap: a live message more than one past the ROOM's lamport clock
    (not the sender's last lamport, which jumps whenever someone else
    spoke) - a digest to its sender, for that message's room. A row missed
    from one sender while others kept the clock moving is no gap: a
    reconnect's digests find it, but a frame lost on a channel that stayed
    up is found only by a digest exchanged before that sender's next
    message arrives
  → by the 15s repair tick, to a peer silent that long, for the open room
    and one background room per tick - backing off per peer and room
    (15s, 30s, ... up to 5 minutes) while exchanges find nothing missing
    either way; a message, a push or an exchange that finds a difference
    starts it over

on receive SyncDigest:
  → compare their watermarks against mine, and against the senders I hold
    rows from - kept in memory per room (one read of the room the first
    time it is asked about, then every stored row updates it), so a digest
    that lacks nothing costs no read of the room
  → push everything they're missing as SyncBatch[] + SyncComplete -
    throttled per peer and room (10s), the push being what costs; it reads
    only from the lowest of their watermarks for a sender they are behind
    on (sync-push.ts), one push at a time per peer and room:
    - order "head": the newest page first (the 50 rows a page shows, plus
      any plugin updates between them), so the page they render arrives
      first; a push that fits on one page has no head
    - order "asc": everything older, OLDEST first, so whatever part of the
      push arrives leaves no gap below it
    - each frame goes out once the room channel accepted the one before
      (it refuses past 32 frames / 4 MB in flight); 4 back to back, then
      one per 150ms, which an older receiver on a slow phone - verifying
      each batch before it reads the next frame - keeps ahead of
    - a refused frame is retried (250ms, 1s), then the push stops; the
      SyncComplete goes out only once every batch was accepted
  → a digest that brings no push - nothing they lack, the push window not
    open yet, or a read that found nothing - is answered with SyncNone,
    echoing the digest's nonce, so the asker stops holding its room for it
    (below). A push already running to that peer answers instead. Older
    builds never send SyncNone, and ignore it as a type they do not know
  → they do the same - one round trip, bidirectional, no host election

on receive SyncBatch:
  → drop ids already held BEFORE verifying (clear fields, no decrypt): a
    held row is never overwritten, so its copy needs no verdict, and a held
    id from another room or sender is refused. Only the rest are verified;
    a signature that already verified this session is not checked again
  → bulkPut to IDB (idempotent - put by id)
  → claim watermarks (max semantics, never regress) - but a watermark says
    "I hold everything this sender wrote up to here", and nobody offers what
    is below it again, so a push only claims what cannot skip a row
    (sync-inbound.ts). A push's batches are handled one at a time, in the
    order they arrived - a DM's frames, which look the conversation up on
    the way in, wait in line per peer and conversation so none overtakes
    the one before it, its SyncComplete included:
    - "asc" batches claim as each is stored, while every earlier batch of the
      push was stored too (a missing or refused batch stops the claims)
    - "head" batches, and an older build's unmarked batches, claim only once
      the push completes: every batch it announced (totalBatches) arrived,
      in order - which also tells a cut-off push from a whole one, so it
      does not wait on SyncComplete either
    - rows already held count: their stored lamport, not the copy's
    - while a push into the room is open, or one stopped short and none has
      completed since, or a digest we sent is unanswered, every other
      advance there (live messages, our own sends) waits in memory and is
      written when that ends. A digest is answered by its peer's push (which
      holds the room itself from its first frame), SyncComplete or a
      SyncNone carrying that digest's nonce - with two digests out to one
      peer, the answer to the first does not end the wait the second set;
      an older build never sends SyncNone, so when it has nothing to push
      the wait runs out after 15s
    - those waiting advances count as held when a peer's digest is weighed:
      a row we stored but have not claimed yet is not one to ask them for.
      The cost: such a row can sit above rows of its sender we never got,
      and once it is claimed nobody offers those again - the gap every live
      message claimed over at once before rooms were held. Asking instead
      had peers push the held rows back on nearly every exchange in a room
      with an older build, whose silence holds the room 15s per digest
    - an older build whose push stops short (it lost batches past the
      channel's window, newest first) would re-send the same newest rows on
      every digest: what it delivered is advertised to that peer alone, for
      the session; every other peer is still asked for everything
  → live batch (one send's direct copy): claims row by row, like any live
    message - waiting while the room is held as above - and merges into the
    view now. In a protected room the sender gives this copy only to roster
    members its broadcast did not reach - the broadcast already went down
    the same verified channel to everyone else
  → repair batch: park rows for the view (sync-view.ts), flushed ONCE per
    burst - 250ms quiet, 1s at most, or on SyncComplete. At the flush, rows
    at/above the loaded window's floor are appended; anything below it (or
    everything, for an empty view) triggers ONE re-read of the newest page,
    identity-preserving, and stays in storage behind "load older"
  → the view mounts a window of what it holds - the newest 100 rows while it
    follows the bottom, 200 at most (chat-window.ts). While it follows, a
    view holding over 400 rows lets go of all but the newest 200, keeping a
    message being replied to and what follows it (storage keeps them), which
    moves the floor up
  → count the frame for the room's syncing pill (sync-progress.svelte.ts):
    batchIndex/totalBatches across every pusher, cleared on SyncComplete or
    after 20s without a frame

on receive SyncComplete:
  → once the push's batches are all in and handled (or it stalls):
  → flush the room's parked rows; re-sort in-memory list if out of order
  → send SyncDigest to all OTHER connected peers (gossip propagation)
    so data spreads through partial meshes without requiring direct connections

SyncRequest removed - push-on-digest replaces it, saving one round trip
```

---

## Future: Yjs Channel Doc

*Designed, not wired - the yjs dependency is not installed. The `yjsDocs`
IndexedDB store exists (and is carried through device sync) so adding this
later needs no schema migration. Reactions are persisted messages today.*

```typescript
// per channel - edits, deletes, pins, topic
// keyed in IndexedDB as "channel:{roomCode}"

channelDoc.getArray<string>('pins')
channelDoc.getText('topic')
```

### Resolved Message (UI)

```typescript
interface ResolvedMessage extends Message {
  content: string
  edited: boolean
  deleted: boolean
  reactions: Record<string, string[]>  // emoji → senderId[]
}

function resolveMessage(msg: Message, channelDoc: Y.Doc): ResolvedMessage {
  const edit = channelDoc.getMap('edits').get(msg.id)   as { content: string } | undefined
  const del  = channelDoc.getMap('deletes').get(msg.id) as { deletedAt: number } | undefined
  const rxns = channelDoc.getMap('reactions').get(msg.id)
  return {
    ...msg,
    content:   del ? "" : (edit?.content ?? msg.content),
    edited:    !!edit && !del,
    deleted:   !!del,
    reactions: rxns ? yReactionsToRecord(rxns) : {},
  }
}
```

---

## Lamport Clock

```typescript
// send:    clock++
// observe: clock = max(local, received); the next send increments it

function sortMessages(a: Message, b: Message): number {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0 // binary, matching IndexedDB
}
```

Rooms and DMs allocate from per-conversation logical counters, seeded from stored
messages and sync/read watermarks. Device wall clocks do not participate in new
sequence allocation. Legacy epoch-sized DM counters remain valid floors; signed
history and watermarks are not rewritten. History pagination uses `(lamport, id)`
so concurrent messages sharing a counter cannot be skipped at a page boundary.

Sender dates are reported metadata, not chronological guarantees. Offline
concurrent messages sort deterministically once peers have the same set of
messages; their actual real-world order cannot be inferred. Older clients still
use timestamp-first display until upgraded. A newly paired device must sync
before it can continue the other device's counter: disconnected devices using
the same identity can still collide in the existing per-sender sync watermarks.
This change does not replace that sync protocol with a per-device event log.

Local wall-clock jumps and invalid relay reservation TTLs produce actionable
clock notices. Relay expiry validation remains in force; logical conversation
ordering does not make relay reservations independent of UTC.

---

## Sync Flow

```txt
peer joins room → rendezvous on the Go relay (/awful/rendezvous/2.0.0,
length-prefixed JSON: REGISTER/UNREGISTER → PEERS/PEER_JOINED/PEER_LEFT;
a stream that fails or drops is reopened after 2 s, doubling to 60 s,
jittered, and back to 2 s once the relay answers on one)
→ dials peers via libp2p (WebRTC direct, circuit-relay fallback, 3 dial
attempts with backoff) → a protected room channel (/awful/room/2.0.0, see
DataChannel Limits) per secure room or DM and peer; only legacy rooms
still use the gossipsub topic app:room:{roomCode}

on each connection (both sides independently):
  → send SyncDigest { watermarks }          // vector clock of what I have

on receive SyncDigest:
  → compute what they're missing            // their watermarks < mine
  → push SyncBatch[] + SyncComplete         // they do the same symmetrically

result:
  → one round trip per peer pair
  → no host election, no single point of failure
  → each SyncComplete triggers gossip to other peers
    (spreads data through partial meshes without direct connections)

signature policy on receive (MANDATORY since 2026-08):
  → sigV 3 ONLY (sigV 4, v3 plus the channel, for a message in a room
    channel other than the original chat), verified against the canonical
    rebuilt with the AUTHENTICATED room - the room channel's, or a legacy
    room's topic (the wire carries no roomCode). sigV 2 was
    retired on 2026-08-28: it signed neither the type nor the room, so a
    valid v2 signature was still a working cross-room replay - and since
    storage puts by the globally unique id, the replay MOVED the receiver's
    original rather than copying it
  → sigV 1 and 2, and unsigned messages, are REJECTED, with one exception:
    unsigned rows inside a DM sync batch from the authenticated DM
    counterparty (or the own identity's paired device) are accepted -
    receiver-stored DM history predates signing
  → deterministic rejects (no sig, sigV outside {3,4}, a channel tag that
    is malformed or does not match the sigV) CLAIM watermarks
    so the sender stops re-pushing the same dead backlog every digest;
    only signed-but-failing rows keep the floor open for retry
```

---

## Identity

### Key Derivation

```txt
password → PBKDF2(salt, 600_000, SHA-256) → AES-256-GCM key → decrypt mnemonic
          (records written at the old 100_000 carry their count and are
          re-sealed at 600_000 on their next successful unlock)
mnemonic (BIP39, 12 words) → BIP39 seed, first 32 bytes = ed25519 scalar
did:key = "did:key:" + base58btc(0xed01 + publicKey)

NOTE: deliberately NOT SLIP-0010 - changing derivation would break every
existing identity. Seed and mnemonic buffers are zeroed after derivation.
```

### Unlock Flow

```txt
app open → prompt password → PBKDF2 → AES-GCM decrypt → derive keypair → hold in memory
lock     → zero out private key bytes → null session
```

### Message Signature

```typescript
// v1 (legacy): `${id}:${senderId}:${lamport}:${content}` - kept only so old
// local rows can be re-verified; REJECTED on the wire.
// v2 (RETIRED 2026-08-28, rejected on the wire) - covered reaction fields,
// replyTo.id and file meta, but neither the type nor the room, so a valid v2
// signature was still a working cross-room replay:
const canonicalV2 = JSON.stringify([id, senderId, lamport, content,
  reactionTo, reactionEmoji, reactionOp, replyTo?.id, metaFileStrings])
// v3 (current, msg.sigV === 3) - additionally binds type and roomCode, so a
// message can't be replayed into another room or retyped:
const canonicalV3 = JSON.stringify([3, type, roomCode, id, senderId, lamport,
  content, reactionTo, reactionEmoji, reactionOp, replyTo?.id, metaFileStrings])
// v4 (msg.sigV === 4) - v3 plus the room channel, used only for a message in
// a channel other than the original chat (which stays v3, so older builds
// still verify it), so a message can't be moved to another channel:
const canonicalV4 = JSON.stringify([4, type, roomCode, channel, id, senderId,
  lamport, content, reactionTo, reactionEmoji, reactionOp, replyTo?.id,
  metaFileStrings])
// sign with private key in memory
// verify with pubkey decoded from senderDid (did:key); senderDid must ALWAYS
// equal senderId (a peerId-form senderId once skipped this check, so any key
// could sign as anyone); ed25519 verification runs with zip215:false, which
// rejects small-order keys that would otherwise verify any signature; and the
// verifier reconstructs roomCode from the authenticated room channel (or a
// legacy room's gossipsub topic), never from the wire
```

### Peer Identity Binding

A device's libp2p key is NOT its identity key. Devices signed into the same
account share one did:key, and deriving the peerId from it gave them all the
same peerId: a relay reservation is per peerId and a node refuses to dial its
own, so only one device could ever connect.

```txt
identity key  ed25519 from the BIP39 mnemonic. Same on every device. Signs
              messages, owns the did:key.
device key    32 random bytes, generated once per device and kept in
              localStorage (NOT IndexedDB - device sync copies IDB sections
              across, which would hand the key to the other device and put
              the peerId collision back). Seeds the libp2p peerId.
```

Because the DID can no longer be computed from a peerId, the link is proven:

```typescript
// signed by the identity key, sent on the Profile message
content = `awful:peer-binding:v1:${did}:${peerId}`
bindingSig = hex(ed25519.sign(utf8(content), identityPrivateKey))
```

The receiver binds `peerId -> did` only when ALL of these hold:

```txt
1. msg.peerId equals the peerId of the connection it arrived on
2. bindingSig verifies against the pubkey decoded from msg.did
3. both fields are present
```

Otherwise the profile is dropped, name and avatar included. Noise has already
proven the sender holds the private key for that peerId, so a signature over
that same peerId ties the two identities together: replaying somebody else's
binding fails check 1, and forging one fails check 2. A peerId is never turned
into a DID by guesswork - an unbound peer keeps showing as its peerId rather
than being attributed to an identity that may not be theirs.

---

## DM Encryption

```txt
DMs travel over direct libp2p streams - noise-encrypted end-to-end between
the two peers (the relay only forwards ciphertext, even on circuit relay).

On top of that, a DM is a secure room of its own: its frames ride the
protected room channel (/awful/room/2.0.0) sealed with AES-256-GCM under
the DM's room keys (room-security/envelope.ts). Its room secret comes from
static X25519 between the two identity keys (room-security/pairwise.ts);
once both sides advertise an ML-KEM-768 key, the DM introduction moves it
to a hybrid of that and an ML-KEM shared secret (room-security/pq-dm.ts).
Static keys: no forward secrecy. The older messaging.ts helpers
("awful-dm-v1") are not on this path. The offline mailbox (below) has its
own sealed-box crypto.
```

---

## Offline DM Mailbox

```txt
Problem: DMs need both peers online at once; the mailbox lets the relay
hold an encrypted envelope for an offline recipient. Default ON, with a
quirks disclosure.

Crypto (frontend/src/lib/mailbox-crypto.ts, "awful-mailbox-v1"):
  sealed box - ephemeral-static X25519 ECDH against the recipient's
  identity key (ed25519 converted to Montgomery form), no prior handshake.
  The sealed PLAINTEXT carries the sender's did + an ed25519 signature
  binding the envelope to the recipient (a blob has no transport to
  authenticate it). Plaintext pads to fixed buckets (1 KiB / 4 KiB /
  15 KiB) so blob sizes leak almost nothing; larger content stays p2p-only.

Relay side (relay/mailbox.go):
  blobs keyed by a hash of the recipient DID; 16 KiB blob cap; unclaimed
  blobs expire after 48 h; deposits rate-limited and a global byte quota
  caps total mailbox disk. Collect, ack and the two push calls
  authenticate with an ed25519 signature by the recipient DID (accepted
  with or without the multibase z prefix) over
  "awful-mailbox:v2:<action>:<relay host>:<device>:<unix-ts>:<hex sha256
  of the body>", sent as "Authorization: AwfulMailbox-v2 <did> <ts>
  <sig>"; the body carries a random nonce and each proof is accepted
  once. The old proof over "awful-mailbox:<unix-ts>" alone is still
  accepted for collect only, while pre-v2 clients age out.
  Devices: collect and ack carry the device's libp2p peerId. An ack hides
  the blob from THAT device only; the blob leaves at TTL or quota
  eviction, so a phone and a desktop on one identity each collect it
  (the client dedups by message id against storage). A client that sends
  no device gets the old delete-on-ack. At the global quota, blobs some
  device has already acked give way to new deposits, oldest first; a blob
  no device has acked is never removed to make room.
  Kinds: the sealed plaintext carries a kind - a chat envelope, a DM
  sync batch (files, plugin cards, without inline bytes), or a delivery
  or read receipt - so receipts and attachments reach a sleeping phone
  too, not only text. Blobs without a kind are chat.

Client collect: on unlock/startup, fetch + unseal + ack, and never before
  this device's node has started: collect and ack always name the device.
  Undecryptable blobs are poison-acked (deleted) so they cannot wedge the
  box; transient failures keep the blob for the next poll, and so does a
  stranger's DM that the full message requests cannot take yet, and a DM
  batch (files, cards) for a conversation left unjoined because others
  already hold all the joins they may (dm.svelte.ts, MAX_DMS_JOINED_FOR_THEM).
  Message-id dedup against storage stops replays.

What the relay learns: THAT a DID has mail and roughly when - never
  content, never which identity sent it (ephemeral key, no sender field
  outside the sealed plaintext). It does see the depositor's IP address at
  the HTTP layer like any request, and the same process holds every peer's
  libp2p connection, so an operator could tie a deposit to a connected
  peer by address and time. Anonymity here is against the recipient and
  the wire, not against the operator.
```

---

## File Transfer

```txt
Secure rooms (rd2_) and DMs. Every file is encrypted before it leaves the
device (room-security/file-crypto.ts: a fresh key per file, 1 MiB AES-GCM
chunks bound to the file id, size and chunk index). The descriptor holding
the key travels only inside the signed, end-to-end encrypted message;
WebTorrent sees an opaque name and ciphertext.

send:
  1. encrypt into OPFS staging (ciphertext) → seed it, pieces read from the
     file itself → infoHash
  2. keep the ciphertext in room-v2-ciphertext/<infoHash>; the seed reads
     from there on
  3. store Attachment { infoHash, encryption, status: "seeding" },
     data: the ciphertext when it is 5MB or less
  4. broadcast the message with the file descriptors

receive:
  1. store Attachment { status: "pending" }
  2. wtClient.add(infoHash) → status: "downloading"
  3. torrent done → ciphertext to room-v2-ciphertext/<infoHash> → decrypted
     IN MEMORY, no File until every chunk authenticates → blobURL
     → status: "seeding" (data: the ciphertext when 5MB or less)

room open (first time in a session):
  read the room's rows (attachments.byRoom, metadata only). Every file this
  device holds (room-v2-ciphertext/<infoHash>, or the row's data) is held:
  "pending", this device counted as a seeder, never fetched again. Nothing
  is seeded, re-hashed or rewritten; a row of 5MB or less that never got
  its copy of the file gets it, once, copied from room-v2-ciphertext.

held files (files.svelte.ts): a decrypted file stays in memory for the
session, so a held file is decrypted only
  - when its message is loaded in the open conversation (the room open's
    page, an older page scrolled back to, a message arriving), if it is a
    picture, video or sound of 64MB or less - whoever sent it, whatever
    the auto-download setting, since nothing is fetched; newest first, one
    at a time;
  - or when someone asks for it: its Download button or a plugin, whatever
    its size, or auto-download as another member's picture, video or sound
    of 64MB or less comes on screen (files.svelte.ts autoDownloadOnRender).
  Decrypted IN MEMORY from room-v2-ciphertext, or from the row's data when
  this device has no durable copy (which is then written, once) → blobURL.
  Anything else waits for its Download button. An ask nobody made - a
  message arriving, a peer announcing what it holds - leaves a held file
  held (webtorrent.ts ensureDownload). One restore per file at a time,
  whoever asks (files.svelte.ts restoreStoredFile).

serving (a peer's link connects for a file with no torrent here):
  seed room-v2-ciphertext/<infoHash> as it is - the original opaque name
  and 256 KiB pieces, so the infoHash is the signed one - with the pieces
  read from the file itself (CiphertextChunkStore). Never decrypted, and so
  not on screen: the file stays held here (see held files). The
  first serve in a session hashes the ciphertext (webtorrent builds the
  torrent before seeding it) - seconds for hundreds of MB on a phone - and
  a link that times out meanwhile is dialled again and finds the seed.

status: written to the rows when it changes, read without the file bytes.
A torrent's progress becomes a snapshot at most every 250 ms.

OPFS (the origin's private file system) holds ciphertext only, never a
decrypted file:
  room-v2-ciphertext/<infoHash>   durable, until a wipe
  room-v2-pieces/<lease>/...      a download's piece store, for one session
  room-v2-transfers/<lease>/...   a send's ciphertext until it is kept
  <lease>: each file transport (transport/file/opfs-lease.ts) holds the Web
  Lock "awful:opfs:<lease>" for its session. A page starting, and a lock,
  remove every lease directory whose lock is free (its page closed or
  crashed) - nothing can on the way out of a closed tab - and entries from
  before leases existed once no other page holds or waits for awful:node or
  a quick call's storage lock. The duress wipe removes all of OPFS.

blobURL:
  created: download done, or a held file shown (see held files); always
           from an in-memory File
  revoked: session reset (lock, identity switch) or page unload
```

---

## DataChannel Limits

```txt
chat text:         16,384 code units (longer goes as message.txt, see
                   Long Messages); a room channel message up to 4 MB, sent
                   in 256 KiB sealed pieces; a direct frame up to 4 MB
SyncBatch:         max 20 messages per batch
direct streams:    4-byte big-endian length-prefixed frames
                   (file signaling, rendezvous; a DM's envelopes ride its
                   room channel)
room channels:     one /awful/room/2.0.0 stream per protected room and peer,
                   opened by either side; when both open one at once, the
                   stream the smaller peerId started is kept (as for DM
                   introductions), even when the larger peer's hello lands
                   after it proved: for 10 s after, a stream the larger peer
                   opens for the room is let in beside it and replaces it
                   only once it proves too. Until it proves or fails, the
                   smaller peer's sends to them in that room wait for it,
                   since the larger peer's end of the old one may be gone
                   up to 256 proven per connection plus 64 handshakes, and
                   1024 proven in all; past that the least recently used one
                   quiet for 30 s is closed, and the next send reopens it.
                   A client from before reopening counts members by open
                   channels and never reopens one, so one of these closed to
                   it leaves it silent to us in that room until the relay
                   lists us to it again or we send there first
                   a member stays a member while connected, channel open or
                   not, until the room is left, the relay sends PEER_LEFT, or
                   a fresh channel is refused twice. No PEER_LEFT comes for a
                   member who left while our rendezvous was down: the first
                   send to them, refused, is how we learn it, and until then
                   they count
                   openings: 64 at once, the rest queued; a pair the relay
                   lists that has no channel is retried, 5 s doubling to 5 min
```

---

## Voice/Video

```txt
Voice:
  - p2p WebRTC over libp2p signaling (mic only, audio stays peer-to-peer always)
  - Web Audio input gain + output volume + device selection
  - input chain:  mic → GainNode → MediaStreamDestination → peers
  - output chain: remoteStream → GainNode → AudioContext.destination (per peer)
  - gain supports boost above 1.0 via Web Audio
  - DeepFilterNet3 strength (Settings > Camera & audio > Advanced settings, device-
    local): most removed while speaking 6-40 dB (default 25), in pauses up
    to 60 dB (default 45), pauses kept 3 dB or more above speech so the
    package always builds its pause gate. The package reads both only when
    it builds its node, so a change rebuilds the node in a new 48 kHz
    context and moves a call or mic test onto it. Adjusting it live would
    need the package to expose the model's attenuation setter (libDF's
    df_set_atten_lim, exported by its wasm, not bound by its worklet).

Video:
  - mediasoup SFU over dedicated /sfu WebSocket signaling
  - camera and screen published as separate sources ("camera" | "screen")
  - recv/send transports created after router capabilities exchange
  - sfu/ is a Node process (mediasoup is not Bun-compatible); the client
    talks to its WebSocket directly (VITE_SFU_URL)
  - unexpected WS drop mid-call → the client reconnects with the resume
    token from auth:joined, and the SFU, which holds the session 15 s
    (SFU_RESUME_GRACE_MS), answers auth:resumed and keeps it on the new
    socket; failing that, a full automatic rejoin (device + transports +
    republish of live local tracks), retried with backoff up to 30 s
  - cameras are sent at up to three sizes at once (simulcast: a quarter,
    half and full size, each with a bitrate cap; 1080p captured on a
    computer, 720p on a phone; transport/camera-quality.ts). The SFU gives
    each viewer what its connection carries, and the viewer asks for no
    more than its tile needs (ms:set-layers, spatialLayer on ms:consume).
    Screen shares are one stream
  - end-to-end encrypted, always, no setting (docs/design/video-e2ee.md):
    camera, screen and screen-share audio frames are sealed in a worker
    with AES-256-GCM (encoded transforms) before packetisation, under a
    per-stream key from the room's media root (deriveRoomKeys purpose
    "media"), the voice channel, the sender, the kind and a random epoch
    announced in CallPresence. The SFU forwards ciphertext; VP8 keyframe
    and size bytes stay clear but authenticated. Fail closed: a frame that
    cannot be sealed is dropped, one that does not open is never shown, and
    a browser with no transform API sends and shows no video. Video codec
    pinned to VP8. No forward secrecy: the room secret plus a recording
    decrypts the recording. A client on an older build gets no video to or
    from updated clients until it reloads

Screen share audio (share-audio.ts):
  - problem: whole-system audio re-captures awful.chat's own playback of
    every remote participant, so everyone hears themselves echoed back
  - buildShareOptions() requests windowAudio:"window" + restrictOwnAudio
    (inside the audio constraint, never at the top level) plus the
    Chromium picker-shaping options (systemAudio, selfBrowserSurface,
    surfaceSwitching, monitorTypeSurfaces, audioSelection). One options
    object, no user-agent sniffing - unsupported members are silently
    ignored per the WebIDL dictionary spec
  - classifyShareAudio() checks what was ACTUALLY captured
    (videoTrack.getSettings().displaySurface,
    audioTrack.getSettings().restrictOwnAudio) rather than trusting the
    request: windowAudio degrades to system audio silently, and
    getSupportedConstraints().restrictOwnAudio reports "supported" even on
    platforms (Linux) that can never honour it
  - verdict kinds: "application-scoped" (tab audio, or a window share with
    own-audio removal confirmed), "system-audio-own-audio-stripped" (whole
    screen, own-audio removal confirmed), "echo-risk" (own-audio removal
    NOT confirmed on a non-tab surface), "no-audio" (no audio track at all)
  - default is fail-closed: an "echo-risk" audio track is stopped and
    removed before it reaches the SFU, and the sharer is told why in one
    sentence. Settings > Camera & audio has a device-local, room-invisible
    opt-in ("Screen Share Audio") to publish it anyway
  - real per-application audio (not just own-audio filtering) exists only
    on Windows 11 with Chrome 146+ and macOS 14.2+ with Chrome 150+; it
    never exists on Linux, ChromeOS, Firefox, or Safari - those either get
    a fail-closed silent share or the sharer's explicit opt-in
  - audioTrack.onmute/onunmute are wired so a share whose audio goes silent
    mid-call (own-audio suppression leaving nothing to send, or an
    output-device change) is reported instead of silently dead

Remote cameras (mediasoup.ts setWantedCameras, call-cameras.svelte.ts):
  - every remote camera producer is consumed when announced, as before
  - it stays received only while something shows it: a camera tile the
    stage has on screen (IntersectionObserver), the spotlight (floating
    panel, picture in picture), or a popped-out window
  - and while its owner is speaking, unless a pin or a watched share holds
    the spotlight, or there is none (a quick call has no floating panel or
    picture in picture): a speaker takes the spotlight after 1.5 s of
    speech (SPEAKER_TAKEOVER_MS), and a camera asked for at the first word
    is playing by then rather than black for the round trip
  - unshown for 5 s → ms:close-consumer and a local close; newly shown →
    a fresh ms:consume + ms:resume-consumer (the SFU asks for a keyframe on
    resume). No new wire message
  - a failed return is tried once more after 3 s; failing twice drops the
    kept track (the tile shows the person), and the camera is tried again
    only once it goes unshown and is shown again, or by a rejoin's replay.
    An equal set of shown cameras changes nothing
  - while parked the app keeps the last track (no trackRemoved), so "has
    video" stays true for the spotlight and the grid filters; a parked
    camera's ms:producer-closed, peer-left or a rejoin removes it
  - a producer that closes while its consume is in flight (after the SFU
    answered it), by ms:producer-closed or with its owner's ms:peer-left
    (which the SFU sends alone): the late consumer is closed with
    ms:close-consumer and never reaches the app as a track, for any
    consume, first or not
  - when that consume stands in for a track the app still holds (a stall's
    re-consume, a rebuilt recv transport), ms:producer-closed tells the app
    the track is gone (trackRemoved), as it does for a live consumer
  - screen shares are never parked; no opinion yet (or no call) = every
    camera received

Screen share transmissions:
  - remote screen producers emit transmissionAvailable(peerId, producerId)
  - UI shows pending "Click to watch" tile (not auto-consumed)
  - watchTransmission(peerId, producerId) consumes screen producers for that peer
  - stopWatchingTransmission() closes consumer and restores pending tile
  - transmissionEnded(peerId) clears pending/watching state
  - delayed screen-audio producers are auto-consumed while already watching
  - SFU emits producer-closed so stopped shares remove stale pending tiles

Late join behavior:
  - SFU replays existing producers to newly joined peers
  - client queues early ms:new-producer signals until recv transport is ready
```

---

## Room Codes

```txt
room:  a room secret, "r2_" + 32 random bytes as lowercase base32 (RFC 4648,
       no padding, 52 characters) - see room-security/keys.ts. It is the
       room's capability: holding it is membership. A permanent invite link
       carries it after the "#" (/r/#r2_...) so it never reaches a server,
       and it is sealed at rest. Peers and the relay see only the derived
       public ID, "rd2_" + 32 bytes of base32 (deriveRoomKeys), which finds
       the room but cannot join it; the SFU sees a different one per voice
       channel, "rs2_" + a public key derived from the secret (see SFU
       Connection Authentication). Rooms from before security v2
       (13-character Crockford, or 16 or 6 hex) open as read-only archives
       and can be moved to a new room (room-security/legacy-move.ts).
short: six characters, a 2-character public locator and a 4-character
       password in lowercase Crockford base32 (k5t-8r5), that hand the room
       secret over OPAQUE through the relay's /invite mailbox, with an
       ML-KEM-768 secret alongside - see room-security/invitation-pairing.ts.
       The inviter chooses how many people it lets in (1-25) and how long it
       lives (1, 5, 10 or 30 minutes); it allows one start per person plus four
       for mistyped tries, the relay holds it to the same limits
       (relay/pairing.go), and it closes after the last person. The
       inviter's app answers each pairing, so it must stay open while the
       code is live. /r/#<code> is the same code as a link.
DM:    "dm-" + hex(sha256(sort([didA, didB]).join("|")))[0..40]
       (deterministic - both peers derive the same local id without
       coordination). It is a local reference only and never goes on the
       network: there a DM is a secure room whose secret only the two
       identities can derive (see DM Encryption), seen as its rd2_ ID.
```

---

## Telemetry

A bounded in-memory flight recorder, always on from boot, plus three vantages
on one session and a separate analysis application. Nothing leaves the tab
unless the user exports a bundle or turns the opt-in on.

```typescript
// frontend/src/lib/telemetry/schema.ts - mirrored in dashboard/src/lib/schema.ts
interface DiagEvent {
  seq: number; // 1-based per session; a gap means the ring or throttle dropped
  t: number; // ms since the session's startedAt, integer
  kind: DiagKind; // 121 frozen literals: session.*, relay.*, rv.*, peer.*,
  // stream.*, app.*, dm.*, ice.*, voice.*, sfu.*, file.*,
  // storage.*, runtime.*, counters, fault.injected, meta.suppressed
  sev: "debug" | "info" | "warn" | "error";
  peer: string | null; // FULL peerId, or null
  room: string | null; // a bundle-local ordinal ("r1"), NEVER a room code
  d?: Record<string, string | number | boolean | null>; // <=12 keys, strings <=200
}

interface ClientBundle {
  schemaVersion: 1;
  bundleId: string; // 16 random bytes, minted at export
  sessionId: string; // 16 random bytes, minted in LibP2PTransport.connect()
  createdAt: number;
  startedAt: number;
  vantage: "client";
  app: { version: string; commit: string };
  env: { ua: string };
  config: {
    apiHost: string; // a HOST, never a URL with a path
    relayPeerId: string;
    sfuHosts: string[];
    configured: boolean;
  };
  self: { peerId: string }; // NO did, not even the uploader's own
  rooms: Array<{ ref: string; kind: "text" | "dm" | "sync"; joinedAt: number }>;
  peers: Array<{
    peerId: string;
    identityRef: string | null; // "i1" - peerIds that PROVED one DID
    firstSeen: number;
    lastSeen: number;
  }>;
  counters: Record<string, number>; // t.* transport, a.* app, f.* faults
  events: DiagEvent[];
  sfuSnapshots: SfuSnapshot[]; // the last 8; too large for a d bag
  meta: {
    ringCapacity: number;
    dropped: number; // evicted by wraparound
    suppressed: Record<string, number>; // per kind, by the throttle
    faultsActive: boolean;
    truncated: boolean; // trimmed to fit an upload
  };
  relayView?: RelayVantage; // stapled by the relay at ingest
}
```

```txt
RECORDING
  always on, in memory, from boot - a bug is over by the time anyone thinks
  to flip a switch, so the switch is on every EXIT, never on the recording
  ring:      4096 events, wraparound, per-kind budget of 20/s (60/s for an
             error kind; 5/s for app.msg.*, 2/s for peer.rtt and
             file.progress). One hot kind must not evict every rare event.
             frontend/src/lib/telemetry/ring.ts
  taps:      one edit inside each of the three buses' private emit, so every
             event is recorded - including the nine TransportStatus variants
             that reach no UI at all.
             frontend/src/lib/telemetry/taps.ts
  probes:    ~60 hand-placed rec(ev(...)) lines at the sites where the
             information exists nowhere else: a silent catch, a console.warn,
             a bare return.

EXITS (each gated, all off by default)
  disk:      diagPrefs.persist - sealed chunks in the `diagnostics` store,
             3 sessions and 8 MB, never synced and never backed up.
             frontend/src/lib/telemetry/store.ts
  file:      the Diagnostics settings pane exports awful-diag-<id>.json.
             frontend/src/lib/telemetry/bundle.ts
  network:   diagPrefs.upload - POST <apiUrl>/telemetry, signed with the
             DEVICE libp2p key. Without TELEMETRY_ENABLED=1 the relay answers
             204 and the button hides.
             frontend/src/lib/telemetry/upload.ts

THREE VANTAGES ON ONE SESSION
  client:    the bundle above
  relay:     stapled at ingest - registry counts, per-stream open/close with
             the REAL close reason, and a per-peer event ring (up to 256
             events, dropped once nothing has been recorded for that peer
             for 30 minutes). relay/telemetry.go
  sfu:       ms:diag returns a live snapshot (transports, producers,
             consumers, room siblings); SFU_TELEMETRY=1 also prints one
             [sfu-telemetry] JSON line per room per 10s sweep.
             sfu/telemetry.ts
  joined by peerId: no shared secret and no new wire message. Clock skew is
  solved from peer.clock samples by least squares.
  dashboard/src/lib/analysis/merge.ts

FILE TRANSFER SLOTS
  Secure rooms and DMs drop inline bytes. An accepted WebTorrent download
  (including /qs) can request a single ciphertext piece up to 128 KiB on
  its offer. The first holder can race negotiation with a session-bound
  reply on an already proven direct room stream, never a relay circuit.
  The receiver checks the exact length and torrent info hash, then uses
  the usual AES-GCM publication path. Missing or invalid replies do not
  delay the swarm. Encrypted downloads express interest during metadata
  exchange. After the first block, WebTorrent's startup rate estimate
  allows up to 16 outstanding blocks (subject to the peer request limit)
  until measured throughput catches up, 1 MiB arrives or 1.5 seconds pass.
  Only a legacy room's history push carries a held file of
  512 KiB or less inline. Completed downloads release their WebRTC links so
  queued files can use the bounded connection slots. The torrent and bytes
  remain available to serve new inbound requests. Late close/error callbacks
  from retired links must not remove replacement connections.

SCREEN-SHARE RECOVERY
  During publisher session replacement, ms:producer-closed carries
  replacing: true. Viewers remove the old tracks but preserve watch intent,
  automatically consuming replacement screen producers. Ordinary producer
  closure still ends the watch once no screen consumers remain. Ending only
  screen audio does not end a surviving video stream; callbacks from retired
  consumers cannot remove replacement tracks.

VOICE TIMING
  Retry backoff, redial rate limits, handshake age and media watchdogs use
  monotonic elapsed time. Correcting the OS clock must neither postpone
  recovery nor expire an otherwise healthy voice connection.
  The voice-setup finding recognizes ICE state connected/completed and PC
  state connected (plus legacy voice.ice.connected). Attempts canceled or
  replaced before the deadline are not failures. A timeout requires elapsed
  evidence from the same captured source; a capture ending during setup is
  inconclusive. A later successful retry does not erase a real earlier timeout.

REDACTION (enforced by tests, not by convention)
  room code:      NEVER. A client bundle uses an ordinal ("r1"); a relay
                  bundle uses "h:"+HMAC(bootSecret, code)[0..12], and the
                  boot secret is never persisted.
  did:key:        NEVER, not even the uploader's own. Devices that proved one
                  DID share an ordinal ("i1") instead.
  content:        NEVER. No content, no meta.files, no infoHash, no
                  attachment bytes, no nickname, no avatar. A message becomes
                  a byte length; a file becomes an ordinal ("f1").
  peerId:         allowed in full - the relay and the SFU already have it.
  ICE:            candidate TYPES and the selected tuple's protocol and LOCAL
                  port only. Never a candidate address.
  errors:         name and message only. Never a stack: a stack carries local
                  filesystem paths.
  upload auth:    the DEVICE libp2p key. An Ed25519 peerId is an identity
                  multihash, so the public key is inside it and the relay can
                  check a signature against the claimed peerId. Signing with
                  the identity key would disclose a did:key -> peerId binding.
  frontend/src/lib/telemetry/redact.ts, bundle.test.ts

ANALYSIS
  the frontend runs NONE. It records, persists, exports and uploads. A
  separate operator console ingests bundles and raw container logs,
  reconstructs the topology over time, runs 34 deterministic rules that name
  what went wrong and where, and builds a prompt pack that asks an AI why.
  dashboard/ - not deployed, run locally against a relay admin token.
```

---

## Server Privacy

```txt
relay knows:   libp2p peerId + which room IDs it registered (rendezvous;
               a secure room's or DM's public rd2_ ID, never its secret);
               with the offline mailbox, THAT a DID has pending mail
               (sealed blobs, padded sizes, no sender attribution);
               with Web Push (on by default, per-device switch in Settings),
               one push endpoint per device - a stable identifier issued by
               the phone's push vendor (Apple, Google, Mozilla) - and it
               sends that vendor a content-free "check your box" at most
               once a minute per identity when mail arrives, and to a
               device once until that device collects (or an hour
               passes). The vendor learns the timing of those wake-ups,
               never what they are about; the relay learns how many
               devices an identity has subscribed. A deposit names no
               sender, so anyone who knows a DID - a message request
               included - can still make a closed app ring once;
               where traffic is relayed, the rhythm of typing indicators:
               a small frame every few seconds to the room's peers while
               someone writes (never their content; off with "Show when
               I'm typing")
never knows:   message content, file content, who sent a mailbox blob -
               all traffic it forwards is noise-encrypted end-to-end
               between peers, mailbox blobs are sealed to the recipient
SFU knows:     who is in which SFU room, when, from which address, and how
               much each sends; frame sizes, timing and which frames are
               keyframes. Camera, screen and screen-share audio reach it
               end-to-end encrypted (docs/design/video-e2ee.md), so it
               cannot see or hear them, but it can drop, delay or freeze a
               stream; voice never touches it
all p2p:       messages, files, voice - direct between peers
```

```txt
with telemetry (TELEMETRY_ENABLED=1, and the user opted in) the relay
additionally knows: that peerId's own connection diagnostics - dial and
reservation outcomes, ICE candidate TYPES, transport states, timings,
counters and error codes. Never message or file content, never a did:key,
never a room code (a bundle carries opaque room refs), never an ICE
candidate address. Bundles expire after 7 days.
with SFU telemetry (SFU_TELEMETRY=1) the SFU additionally LOGS, to its own
container log, the SFU room IDs (rs2_) and peerIds it already routes for, plus its
transport states and producer/consumer scores. Never a remote candidate
address.
```

---

## WebAuthn

```txt
Purpose: Biometric/hardware key authentication as alternative to password
Flow:
  1. Register credential with authenticator during setup
  2. Authenticate using biometric/hardware key instead of password: the
     credential's PRF output → HKDF → AES-GCM key → the stored password
  3. Same key derivation path: PBKDF2 → AES-GCM → mnemonic decryption
Storage: the "webauthn" record of the IndexedDB identity store: credential
  ID, PRF salt, and the password AES-GCM-encrypted under the PRF-derived key
```

---

## Future: Roles + Permissions (Hash Chain Model)

*Deferred - implement after core is stable*

When roles are needed, the model is:

```txt
room creation:
  roomCode embeds commitment to creatorDid
  genesis entry signed by creator → stored in Yjs
  genesis is the trust anchor - verifiable from roomCode alone

role changes:
  each mutation is a SignedMutation { update, signer, sig, lamport }
  signer's role at mutation time determines if it is accepted
  replayed in lamport order - post-revocation mutations rejected

hash chain:
  each entry references prevHash = sha256(previous entry)
  omitting an entry breaks the chain → detectable
  peer serving truncated chain exposed when longer valid chain exists
  owner coming online with full chain → rollback of invalid optimistic state

known limitation:
  if only malicious peers are reachable, role state may be stale
  mitigated by syncing from multiple peers + longest valid chain wins
  the relay can optionally store and serve the chain
```

---

## PWA

```txt
Manifest: /manifest.webmanifest (vite-plugin-pwa), id "/", scope "/",
  start_url /app, theme and background #09090b, maskable icon, wide and
  narrow screenshots, launch_handler navigate-existing, two shortcuts
  (?new=1 new room, ?sync=1 device sync)
Service Worker: /sw.js. Precaches the shell and hashed assets (not the
  DTLN worklet or shiki grammars, cached on first use, nor DeepFilterNet3's
  wasm and model, fetched on first use); every in-scope
  navigation is answered from the precached index.html, revalidated in the
  background; /config.json is never cached by the worker or the HTTP cache.
  The app keeps the last copy it read in localStorage and a later launch
  starts from it, applying the fresh read when it lands, so only a first
  launch waits on the network for it - and a launch of /qs or /qc, which
  exist only if the fresh read says so. The transport gives a read still
  in flight up to a second before it connects: the relay it dials is kept
  for the session. registerType "prompt": a new build waits until the user
  accepts the reload.
Startup: the entry bundle is the landing page. /app and /r/ first show the
  setup or unlock screen from a chunk of their own and fetch the app behind
  it in idle time, under Save-Data too, since the worker precaches the same
  chunks; the app mounts at the first unlock and keeps the screen after, its
  own lock screen included. /qs and /qc are chunks of their own. index.html
  carries each page's chunk list, which main.ts preloads while /config.json
  is read.
Address: the app stays at /app whatever is open. The room and channel, or
  the DM, a tab is on is kept in its history entry, sealed under a key in
  localStorage that a wipe or an account change removes (room-location.ts),
  so a reload, Back and Forward return to it and the address names neither.
  An /r/ link is read and the address set to /app as the page starts
  (main.ts), before any other script loads, locked or with no account too;
  an invitation is parked for the setup, unlock and app screens, and outlives
  a reload of the tab. Only a page whose first script never runs leaves the
  link in the address. An old /r/#rd2_... address opens that room. Two tabs
  that each make the sealing key end on the one stored, and re-seal what they
  hold under it.
Install: the deferred beforeinstallprompt is captured at boot and offered
  once the app is usable; iOS gets Share > Add to Home Screen guidance.
Share Target: POST /share-target (multipart: title, text, url, files),
  intercepted by the service worker, sealed under the device key in the
  awful-share-target database, consumed at unlock into the open room or a
  room picker. nginx also serves the shell at that path for the case where
  no worker controls the page yet.
File handler: .awfulbackup opens the app with the file parked for restore.
Protocol handler: web+awfl://<code> maps to /r/#<encoded url> (after the
  "#", so a capability stays out of request paths and logs); the router
  strips the scheme and joins the room.
```

---

## SFU Connection Authentication

The video server issues `auth:challenge` with a fresh 256-bit hex nonce for
each WebSocket. Within 10 seconds, the client sends `join` with `roomCode`,
`peerId`, and a base64 Ed25519 `signature` over the UTF-8 JSON serialization
of `["awful:sfu:join:v1", nonce, roomCode, peerId]`. The server extracts the
public key from the application's canonical libp2p Ed25519 peer ID and consumes
the nonce once, before allocating a room or probing an incumbent session.
`auth:joined` acknowledges admission. Unsigned legacy joins are rejected.

The join also proves room membership. Its `roomCode` is an SFU room ID,
`rs2_` + the base64url Ed25519 public key of a seed derived from the room
secret (deriveRoomKeys purpose "sfu-signing"; each voice channel other than
the room's original call gets its own seed, room-security/sfu.ts), and it
carries a `capability`: that seed's signature over
`["awful:sfu:room:v2", nonce, roomCode, peerId]`. Only a member can compute
either. The SFU accepts no other room ID (sfu/auth.ts verifyRoomAdmission).

Deploy the frontend and SFU together; older clients must reload. Media is
protected from the SFU operator separately, by end-to-end encryption (see
Voice/Video). Quick calls sign with their ephemeral session key.
Blank numeric SFU environment variables use defaults; malformed/out-of-range
values fail startup. Rejoin probes default to 3000 ms and diagnostics to a
10000 ms minimum interval.

## Long Messages and Invite Entry

Outgoing text exceeding 16,384 JavaScript string code units after mention
serialization becomes a UTF-8 `message.txt` attachment, preserving the text.
The same path serves rooms, replies, and DMs (including the floating panel).
The file counts toward the receiver's attachment limit. Composers retain their
draft on rejected sends and show the error; offline queued delivery still uses
the existing sending status. Attachment availability follows ordinary file
transfer rules.

Join accepts a permanent link (r2_ after the "#"), a short code typed or as
/r/#<code>, or a QR of either, through the shared parser (invite.ts). A legacy
code opens only its read-only archive. A short code that has expired, been
cancelled or let in everyone it was made for is refused at once.

## Open Graph (OG) Proxy

```txt
Purpose: Fetch preview metadata through the relay. The relay sees the complete
         requested URL; directly loaded preview images/video still expose the
         client's IP to their hosts.
Privacy: App Settings > External previews and media is on by default.
         When disabled, message preview metadata requests and core remote
         avatars/GIFs are blocked. Local/blob/data attachments remain available.
         GIF search, explicitly opened links, plugin network access and
         websites opened as apps (/app, a sandboxed iframe that sees the
         client's IP, after a notice; docs/awful-contract.md) are separate
         user-initiated surfaces, not covered by this media switch.
Endpoint: /og/preview?url=<encoded_url> on the Go relay's API port
         (/og is an alias; /klipy/* proxies GIF search the same way)
Response: JSON { title, description, image, siteName, url, video, mediaType }
Caching: the relay keeps each answer in memory for an hour (a failure for
         five minutes), concurrent asks for one URL share a single fetch, and
         only a real fetch spends the per-address rate budget. Answers carry
         Cache-Control: private, max-age=3600 (300 for a failure) so the
         browser does not ask again on every redraw. The relay holds the
         URLs it was asked about for that long, within 1024 entries and
         8 MiB counting URLs and answers alike; a URL over 8 KiB is fetched
         for each ask and never kept.
Limit:   30 fetches a minute per client. Past it the answer is 429 with a
         Retry-After naming when the window ends, and the app asks again then.
Cost:    24 links are fetched and 2 pages parsed at once, 8 links for any one
         client. Past that a link waits up to 4 s for its turn, and is answered
         503 (not remembered as failed) if it never comes; then it has 10 s.
         64 KiB of a server's headers and 2 MiB of a page are read, text is cut
         to 100-1000 bytes, a URL over 4 KiB is none.
Media:   a URL that is itself a picture or a video is its own preview; the
         relay reads no more than its headers. A video the page gives as
         anything but a video file (YouTube, Vimeo embeds) opens on its site.
Instagram: a post is asked of Instagram, and when that gives nothing (it
         refuses many servers), of kkinstagram.com, a third party that is
         told the post and which picture of it, nothing else. Profiles are
         not sent there.
Security: URL allowlist/blocklist, size limits, timeout protection
```

---

## Backup Files

```txt
Settings > Data > Download my data writes an encrypted envelope:
  { format: "awful.chat/backup-encrypted", version: 2,
    kdf: { salt, iterations: 600_000 }, iv, ciphertext }
  ciphertext = AES-256-GCM over the JSON export (every store, opened),
  key = PBKDF2(passphrase chosen at export time). The passphrase is never
  stored; a lost passphrase is a lost file.
Restore accepts this envelope and the older plaintext .json/.awfulbackup
  exports unchanged. Replace-mode restore asks for the account password
  first so rows are sealed on write (see Device Sync > Security).
```

---

## Password Persistence

```txt
Storage: password AES-256-GCM encrypted under a NON-EXTRACTABLE CryptoKey,
         both stored in a dedicated IndexedDB ("awful-auth") - never in a
         cookie, never sent over the network, not readable via document.cookie
Expiry: user-configurable duration (default 15 days), optional sliding reset
Opt-in: new identity setup does not remember the password by default.
Biometrics: enrollment clears remembered credentials. Remembered-password
            reads/writes also refuse access while WebAuthn is enrolled, including
            credentials left by older versions. Password fallback must be typed.
Migration: a legacy plaintext "awful_password" cookie is read once,
           migrated into the encrypted store, then deleted
Fallback: manual password entry (or WebAuthn/biometric unlock) when absent
Clearing: disabling "remember" or logout deletes the record
Limit: code running in the origin can still USE the key (client-only
       storage ceiling) - WebAuthn PRF unlock is the hardware-backed path
```

---

## Future: Sequential Sync Queue

*Deferred - only worth implementing if rooms grow large with many simultaneous joins*

**Problem:** When a peer joins and connects to N peers at once, all N digest exchanges happen in parallel. Each peer responds independently with what the joiner is missing - so the same messages can arrive from multiple peers before any response has been processed, wasting bandwidth.

```txt
A connects to B and C simultaneously:
  A → B: digest             A → C: digest
  B → A: pushes missing     C → A: pushes same missing  ← duplicate on air
```

**Solution:** Queue digest sends and process them sequentially - wait for SyncComplete from peer N before sending digest to peer N+1. By the time you reach C, your watermarks reflect what B already sent, so C only pushes the delta.

```typescript
const _syncQueue: string[] = []
let _syncRunning = false

async function _queueSync(peerId: string): Promise<void> {
  _syncQueue.push(peerId)
  if (_syncRunning) return
  _syncRunning = true
  while (_syncQueue.length > 0) {
    const next = _syncQueue.shift()!
    await _sendDigest(next).catch(() => {})
    await _
    waitForSyncComplete(next).catch(() => {})  // resolves on SyncComplete or timeout
  }
  _syncRunning = false
}
```

**Tradeoff:** Adds latency on join - you wait for the first peer's full push before starting with the second. For small rooms (2 to 5 peers) with modest history, parallel is faster and the duplicate data is negligible. Sequential only pays off with larger rooms or large histories where duplicate transmission is significant.

**Current behavior:** Parallel. Each peer connection runs an independent digest/push cycle. Duplicate data in flight is bounded to messages missing at join time, sent once per already-connected peer.

---

## Device Sync

### Overview

Implemented bidirectional device sync with two modes:

1. **Replace** - Wipes target device and imports everything from source
2. **Addition/Merge** - Keeps target's identity and merges data from both devices

### UI Flow

#### IdentitySetup (New Device Flow)

- Always uses **Replace** mode
- The new device (target) scans the QR the existing device shows, or types
  its code
- The source allows it → password prompt → sync
- Complete database replacement

#### Settings - Sync Section

Two buttons:

##### 1. "Generate QR code" (source)

- Shows the QR code for the other device (its typed code on request)
- A new device that scans it replaces all its data, identity included
  (with the password); a device that scans it from "Scan QR code" merges
- Shows a comparison code and asks "Allow this device?" before sending

##### 2. "Scan QR code" (Addition mode, target)

- Scans the other device's QR
- Only between two devices of the same account
- Target keeps its identity
- Messages, rooms, attachments merged from both

### Key Behaviors

**Replace Mode:**

- Source exports identity + all data
- Target wipes database
- Target imports everything
- Password required for identity

**Addition Mode:**

- Source skips identity export
- Target keeps existing identity
- Target doesn't wipe database
- Data merged (deduplication by ID)

**Progress, on both screens:**

- 0 to 10: connected, identity sent. 10 to 90: the eight data sections on
  the wire, in a fixed order, the bar moving per batch. 90 to 99: the
  target writing what arrived, which on a phone with a real history takes
  longer than the transfer did. 100: the target's completion frame landed.
- The target reports its import (`sync_import_progress { percent }`, at most
  every two seconds) so the source's bar follows it and the source's ack
  timeout (120 s) bounds silence rather than the whole import.
- Frames are closed at 128 KB (one item may be up to 2.2 MB, alone), and a
  frame is kept until the target's ack. It is sent again on a fresh channel
  when its channel closes, and over another of the two devices' connections
  when nothing is heard: 8 s, plus the time what is outstanding takes at
  128 KiB/s, doubling. The target takes a batch that arrives twice once. The
  request, the closing manifest and the target's completion are sent again the
  same way; the source answers the completion with `sync_done`.
- The export goes over the direct connection when there is one.
- A device that goes away mid-sync is waited for, 60 s, and the sync goes on
  where it was. Before anything was allowed, the target asks again.
- Every frame the source sends has a 30 s ceiling: a stream whose far end
  stopped reading never drains, and the source used to park at whatever
  percentage it had reached with no error. The target's own watchdog is
  60 s of silence during the transfer, cleared once the import starts.
- The label says which phase it is: "Syncing data", "Importing on this
  device", or "The other device is importing".

### Security

- QR codes expire after 5 minutes - enforced by the SOURCE tearing down its
  sync server (the code's own expires field is untrusted input)
- 128-bit token in the QR (truncated to 8 chars in the manual short code);
  the source verifies it on every ExportRequest before exporting anything
- The QR carries the source's libp2p peerId (the short code carries chars
  8-16 of it, after the constant `12D3KooW` prefix: `room8-token8-peer8`).
  The target only talks to a peer whose Noise-authenticated peerId matches,
  so a stranger who registers into the ephemeral room first - the relay
  operator can - is never handed the token and never trusted as the source.
  Codes from older builds (two parts, or no peerId) are rejected.
- Imported records are shape-checked (types, sizes, known message types)
  before they touch IndexedDB; malformed ones are dropped and counted.
  Signatures are NOT re-verified on import: pre-v3 history could not pass
- Nothing is sent until someone allows it on the source: both screens show
  the same six-digit comparison code, derived from both peerIds, the token
  and a fresh nonce (sync-protocol.ts syncComparisonCode)
- A merge never touches the target's identity: an identity section
  in the payload is dropped, so a hostile source cannot swap the account
  out from under the device
- A merge is only between devices of the same account: the source proves
  it with the account key's signature over its own peerId, and a target on
  another account refuses the merge
- The target asks for the account password BEFORE importing, unlocks the
  incoming mnemonic, arms the at-rest key, and only then writes: imported
  rows are sealed on first write, never parked in plaintext for a later
  sweep. Cancelling the prompt leaves the device untouched
- The typed short code is shown only on request; until then the source
  accepts nothing but the full 128-bit token from the QR
- P2P connection via ephemeral rooms
- Password required for identity sync
- Data transferred over encrypted WebRTC
- WebAuthn records are never synced (credential is bound to the source
  device's authenticator and would be unusable on the target)

### Future Enhancements

- Check saved password before prompting
- Better merge conflict resolution (thinking in having a events table and merge based on timestamps, latest always wins)
