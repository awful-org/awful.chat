import {
  attachmentEpoch,
  getAttachment,
  getAttachmentsByInfoHash,
  getAttachmentsByMessage,
  getAttachmentsWithData,
  getRoomParticipants,
  getSeedableFiles,
  getWithheldFileHashes,
  putAttachment,
  setAttachmentsWithheld,
  updateAttachmentStatus,
  updateAttachmentData,
} from "$lib/storage";
import {
  _peerIdToDid,
  _transport,
  MAX_PERSISTED_ATTACHMENT_BYTES,
  transportState,
} from "./transport.svelte";
import type {
  Attachment,
  FileEntry,
  FileSignalWireMessage,
  Message,
} from "$lib/types/message";
import { base64ToBytes, encode } from "$lib/utils";
import { mediaPrefs } from "$lib/media-prefs.svelte";
import { dmPanel } from "$lib/dm-panel.svelte";
import { untrack } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import type { FileTransferSnapshot, FileSignalEnvelope } from "./types";
import type { WebTorrentFileTransport } from "./file/webtorrent";
import { ROOM_SECURITY_V2_RELEASED } from "$lib/room-security/invitation-release";
import { isLegacyArchive } from "$lib/room-security/legacy-archive";
import { safeBlobType } from "$lib/safe-mime";

let _fileTransport: WebTorrentFileTransport | null = null;
let _initialized = false;
let _fileEpoch = 0;

function fileOperationGuard(): () => void {
  const epoch = _fileEpoch;
  return () => {
    if (epoch !== _fileEpoch) throw new Error("Attachment session ended");
  };
}

/**
 * Files held here and not shared from here (Attachment.withheld): the sender
 * chose Stop sharing. Read from storage once a session, before anything is
 * served or announced, and handed to the file transport, which does the
 * refusing.
 */
export const withheldFiles = new SvelteSet<string>();
let _withheldLoad: { epoch: number; ready: Promise<void> } | null = null;

function _withheldReady(): Promise<void> {
  const epoch = _fileEpoch;
  if (_withheldLoad?.epoch === epoch) return _withheldLoad.ready;
  const ready: Promise<void> = getWithheldFileHashes().then(
    (hashes) => {
      if (epoch !== _fileEpoch) return;
      for (const infoHash of hashes) withheldFiles.add(infoHash);
      _fileTransport?.setWithheldFiles(withheldFiles);
    },
    (error: unknown) => {
      // Storage not readable yet: the next caller reads it again.
      if (_withheldLoad?.ready === ready) _withheldLoad = null;
      throw error;
    },
  );
  _withheldLoad = { epoch, ready };
  return ready;
}

/**
 * Stop sharing a file from this device, or share it again. This device
 * keeps its copy and shows it either way; whoever downloaded it already
 * keeps theirs, and can still pass it on.
 */
export async function setFileSharing(infoHash: string, share: boolean): Promise<void> {
  const guard = fileOperationGuard();
  await _withheldReady();
  guard();
  await setAttachmentsWithheld(infoHash, !share, guard);
  guard();
  if (share) withheldFiles.delete(infoHash);
  else withheldFiles.add(infoHash);
  await getFileTransport().setWithheld(infoHash, !share);
  guard();
  // Whoever lost track of this device while it was withheld (a reload, a
  // reconnect: it was not announced then) learns it holds the file again.
  if (share) void _announceFileToRoomPeers(infoHash).catch(() => {});
  const current = transportState.fileTransfers.get(infoHash);
  if (!current) return;
  withFileTransfer({
    ...current,
    seeding: share,
    // This device counted once: a held file read back already counts it.
    seeders: share ? Math.max(1, current.seeders) : Math.max(0, current.seeders - (current.seeding ? 1 : 0)),
    ...(current.done || current.blobURL
      ? { status: share ? ("seeding" as const) : ("complete" as const), done: true, progress: 1 }
      : {}),
  });
}

/** _announceStoredFilesTo for one file, to everyone connected who is in a
 *  room it was sent in. */
async function _announceFileToRoomPeers(infoHash: string): Promise<void> {
  const epoch = _fileEpoch;
  const rows = await getAttachmentsByInfoHash(infoHash, { skipBytes: true });
  if (epoch !== _fileEpoch) return;
  for (const row of rows) {
    if (!row.roomCode.startsWith("rd2_") && !row.roomCode.startsWith("dm-")) continue;
    const file: FileEntry = {
      infoHash: row.infoHash, filename: row.filename, mimeType: row.mimeType,
      size: row.size, encryption: row.encryption,
    };
    for (const peerId of _transport.peers()) {
      if (!_transport.isRoomPeer(row.roomCode, peerId)) continue;
      _transport.sendRoom(peerId, row.roomCode, encode({
        type: "__file_signal",
        payload: { kind: "file-seeder", file },
      } satisfies FileSignalWireMessage));
    }
  }
}

function getFileTransport(): WebTorrentFileTransport {
  if (!_fileTransport)
    throw new Error("File transport not initialized. Call initFiles() first.");
  return _fileTransport;
}

/** False when no row holds the file yet - its message is still being stored. */
async function _persistAttachmentStatusForInfoHash(
  infoHash: string,
  status: Attachment["status"],
  guard = fileOperationGuard(),
): Promise<boolean> {
  // The ids and statuses only: the file bytes stay sealed.
  const attachments = await getAttachmentsByInfoHash(infoHash, { skipBytes: true });
  guard();
  await Promise.all(
    attachments.map((attachment) =>
      attachment.status === status
        ? undefined
        : updateAttachmentStatus(attachment.id, status, guard)
    )
  );
  return attachments.length > 0;
}

/**
 * The status each file's rows were last brought to this session. A torrent
 * reports itself for every block it moves - a request in, a header and a
 * block out, three times per 16 KiB served - and every report re-read the
 * file's rows twice, decrypting the whole file each time, to find the
 * status already written: serving one 5 MB picture to one peer decrypted
 * gigabytes, and the reads queued up faster than they drained.
 */
const _persistedStatus = new Map<string, Attachment["status"]>();

async function _persistDownloadedBlob(
  infoHash: string,
  blob: Blob
): Promise<void> {
  const guard = fileOperationGuard();
  const fileTransport = getFileTransport();
  const attachments = await getAttachmentsByInfoHash(infoHash, { skipBytes: true });
  guard();
  if (!attachments.length) return;

  // The BLOB's real length decides this, not attachment.size - that is the
  // sender's claim, taken from a wire descriptor. A row claiming 1 KB passed
  // the gate and whatever the torrent actually delivered was then read whole
  // and written to IndexedDB, so the cap bounded nothing an attacker cared
  // about. The bytes are in hand here; there is no reason to ask anyone else.
  const data =
    attachments.some(attachment => !attachment.encryption) && blob.size <= MAX_PERSISTED_ATTACHMENT_BYTES
      ? await blob.arrayBuffer()
      : undefined;

  // Patch, never whole-record put: the record read above predates the (long)
  // blob read, and a blind put clobbered whatever status the seeding path
  // wrote in the meantime.
  // Re-sends share the same file. Read its ciphertext once and seal one
  // row at a time: each row has its own authenticated metadata, and doing
  // them all at once holds several full-size buffers per message.
  let ciphertext: Promise<ArrayBuffer | undefined> | undefined;
  for (const attachment of attachments) {
    guard();
    try {
      const bytes = attachment.encryption
        ? await (ciphertext ??= fileTransport.persistableCiphertext(infoHash, MAX_PERSISTED_ATTACHMENT_BYTES))
        : data;
      guard();
      if (bytes) await updateAttachmentData(attachment.id, bytes, guard);
      else await updateAttachmentStatus(attachment.id, attachment.encryption ? "seeding" : "complete", guard);
    } catch {
      // Best effort per row: a damaged copy must not block other messages.
      guard();
    }
  }
}

export function initFiles(fileTransport: WebTorrentFileTransport): void {
  if (_initialized) return;
  _initialized = true;
  _fileTransport = fileTransport;

  // Anything whose bytes we still hold can be served, whether or not its
  // conversation is the one currently open.
  _fileTransport.setLocalFileLookup(async (infoHash) => {
    const epoch = _fileEpoch;
    // Not knowing what is withheld, nothing is served.
    try { await _withheldReady(); } catch { return null; }
    if (epoch !== _fileEpoch || withheldFiles.has(infoHash)) return null;
    const rows = await getAttachmentsByInfoHash(infoHash, { skipBytes: true });
    if (epoch !== _fileEpoch) return null;
    const encrypted = rows.find((attachment) => attachment.encryption);
    if (encrypted) {
      // Served as the ciphertext it is. This used to decrypt the file, and
      // publish it, just because a peer asked - for a conversation that need
      // not even be open.
      if (await getFileTransport().seedStoredFile(encrypted)) return null;
      // Not in this device's file store (a restored backup, a synced
      // device): the row's own copy, read only now that it is needed.
      const full = await getAttachment(encrypted.id);
      if (epoch === _fileEpoch && full?.data) await getFileTransport().seedStoredFile(full, full.data);
      return null;
    }
    if (!rows.length) return null;
    const stored = (await getAttachmentsByInfoHash(infoHash)).find((attachment) => attachment.data);
    if (epoch !== _fileEpoch) return null;
    if (!stored?.data) return null;
    if (stored.roomCode.startsWith("rd2_") || stored.roomCode.startsWith("dm-")) return null;
    return new File([stored.data], stored.filename, {
      type: stored.mimeType,
      lastModified: stored.createdAt,
    });
  }, async (infoHash, asked) => {
    // A download asked for a protected file: one this device holds is never
    // fetched again. One on screen already - sent from here this session,
    // or shown before - needs nothing.
    if (transportState.fileTransfers.get(infoHash)?.blobURL) return true;
    const epoch = _fileEpoch;
    const withBytes = new Set<string>();
    const rows = (await getAttachmentsByInfoHash(infoHash, { skipBytes: true, withBytes }))
      .filter((attachment) => attachment.encryption);
    const stored = rows.find((attachment) => withBytes.has(attachment.id)) ?? rows[0];
    if (epoch !== _fileEpoch || !stored) return false;
    // Its Download button, a plugin, auto-download as it comes on screen:
    // shown from here.
    if (asked) return restoreStoredFile(stored);
    // Nobody asked - a message arriving, a seeder announcing it. Held here,
    // it stays held until its message is loaded or it is asked for (see
    // _showsByItself): every peer announces all it holds on connecting, and
    // showing each file it named decrypted into memory the files of rooms
    // nobody had opened.
    if (!withBytes.has(stored.id) && !(await getFileTransport().holdsCiphertext(stored))) return false;
    if (epoch !== _fileEpoch) return false;
    _markHeld([stored]);
    return true;
  });

  // A held file shows by itself once its message is loaded in the open
  // conversation (see _showsByItself): the first page of a room open, an
  // older page scrolled back to, a message arriving. A look through the
  // loaded messages each time they change; nothing is read until a file
  // is to be shown.
  $effect.root(() => {
    $effect(() => {
      const roomCode = transportState.roomCode;
      const messages = transportState.messages;
      untrack(() => {
        if (roomCode) void _showLoadedHeldFiles(roomCode, messages).catch(() => {});
      });
    });
    // The floating DM panel loads its conversation's messages apart from the
    // view's, and its held files show by themselves the same way.
    $effect(() => {
      const roomCode = dmPanel.roomCode;
      const messages = dmPanel.messages;
      untrack(() => {
        if (roomCode) void _showLoadedHeldFiles(roomCode, messages).catch(() => {});
      });
    });
  });

  _fileTransport.on("signal", (peerId, envelope) => {
    void routeFileSignal(peerId, envelope).catch(() => {});
  });

  _fileTransport.on("transfer", (snapshot) => {
    // A protected file seeded from its ciphertext alone - a peer asked for
    // it - is held here but was never decrypted, so it is not on screen:
    // it stays held, shown from this device's copy once its message is
    // loaded or it is asked for. As "seeding" it showed neither the picture
    // nor the Download button.
    const unseen =
      !!snapshot.encryption && snapshot.status === "seeding" && !snapshot.blobURL &&
      !transportState.fileTransfers.get(snapshot.infoHash)?.blobURL;
    // Never adopt the file transport's own blobURL: it keeps that URL in its
    // own map and re-sends it on every wire/upload/seed event, so once this
    // map had swapped it for a URL of ours (and revoked it), the next event
    // swapped the dead one back in - and the room, already marked hydrated,
    // never rebuilt it. The picture for a download is minted below instead.
    withFileTransfer({
      ...snapshot,
      blobURL: undefined,
      ...(unseen ? { status: "pending" as const, done: false } : {}),
    });

    const { infoHash, status } = snapshot;
    if (
      (status === "seeding" || status === "complete" || status === "failed") &&
      _persistedStatus.get(infoHash) !== status
    ) {
      _persistedStatus.set(infoHash, status);
      // No row yet, or a write that failed: the next report tries again.
      const retry = () => {
        if (_persistedStatus.get(infoHash) === status) _persistedStatus.delete(infoHash);
      };
      _persistAttachmentStatusForInfoHash(infoHash, status).then(
        (stored) => { if (!stored) retry(); },
        retry,
      );
    }
  });

  _fileTransport.on("downloaded", (infoHash, blob, restored) => {
    const guard = fileOperationGuard();
    const current = transportState.fileTransfers.get(infoHash);
    if (current && !current.blobURL) {
      // Retyped here too: a torrent's blob is typed from its file name, which
      // the sender chose, and a .svg or .html one opened as a page from the
      // download link would run on the app's origin.
      withFileTransfer({
        ...current,
        blobURL: URL.createObjectURL(new Blob([blob], { type: safeBlobType(current.mimeType) })),
      });
    }
    // Read back from this device's own storage, there is nothing new to
    // keep: storing it anyway re-sealed the row of every file in every room
    // opened, once a session (a row missing its copy is mended by the room
    // open instead - see _keepRowCopies). Nor anything to seed below: a
    // stored file is always a protected one.
    if (restored) return;
    _persistDownloadedBlob(infoHash, blob).catch(() => {});

    getAttachmentsByInfoHash(infoHash, { skipBytes: true })
      .then(async (attachments) => {
        guard();
        const existingTransfer = transportState.fileTransfers.get(infoHash);
        if (existingTransfer?.seeding || withheldFiles.has(infoHash)) return;
        const attachment = attachments[0];
        if (!attachment) return;
        if (attachment.encryption) return;
        if (attachment.roomCode.startsWith("rd2_") || attachment.roomCode.startsWith("dm-")) return;
        const file = new File([blob], attachment.filename, {
          type: attachment.mimeType,
          lastModified: Date.now(),
        });
        await getFileTransport().seedFiles([file]);
        guard();
        await _persistAttachmentStatusForInfoHash(infoHash, "seeding", guard);
      })
      .catch(() => {});
  });
}

/** A torrent announcing to all connected peers must not disclose a private
 * conversation's inventory. Resolve ownership before emitting any signaling.
 * Files not stored yet are announced by their signed chat message instead. */
async function routeFileSignal(peerId: string, envelope: FileSignalEnvelope): Promise<void> {
  const guard = fileOperationGuard();
  const infoHash = envelope.kind === "file-seeder" ? envelope.file.infoHash : envelope.infoHash;
  const room = await fileRoomForPeer(peerId, infoHash);
  guard();
  if (!room) {
    getFileTransport().signalUndelivered(peerId, envelope);
    return;
  }
  const frame = encode({
    type: "__file_signal", payload: envelope,
  } satisfies FileSignalWireMessage);
  if (envelope.kind === "file-wt-signal" && envelope.piece !== undefined) {
    await _withheldReady();
    guard();
    const epoch = _fileEpoch;
    const allowed = () => epoch === _fileEpoch && !withheldFiles.has(infoHash);
    if (allowed()) await _transport.sendDirectPiece(peerId, room, frame, allowed);
  } else if (!(await _transport.sendRoom(peerId, room, frame))) {
    getFileTransport().signalUndelivered(peerId, envelope);
  }
}

/** Incoming v2 requests must arrive on the file's authenticated room channel,
 * not merely from someone who shares an unrelated conversation. */
export async function fileRoomForPeer(peerId: string, infoHash: string, incomingRoom?: string | null): Promise<string | null> {
  const epoch = _fileEpoch;
  // Every file signal asks this, once per candidate: rooms only, no bytes.
  const attachments = await getAttachmentsByInfoHash(infoHash, { skipBytes: true });
  if (epoch !== _fileEpoch) return null;
  const did = _peerIdToDid.get(peerId);
  const rooms = new Set(attachments.map(a => a.roomCode));
  for (const room of rooms) {
    if (ROOM_SECURITY_V2_RELEASED && !room.startsWith("rd2_") && !room.startsWith("dm-")) continue;
    if (incomingRoom !== undefined && (room.startsWith("rd2_") || room.startsWith("dm-")) && incomingRoom !== room) continue;
    const authorized = room.startsWith("rd2_") || room.startsWith("dm-")
      ? _transport.isRoomPeer(room, peerId)
      : !!did && (await getRoomParticipants(room)).includes(did);
    if (epoch !== _fileEpoch) return null;
    if (!authorized) continue;
    return room;
  }
  return null;
}

/**
 * Ceiling for bytes that ride inline in the message itself. Kept well under
 * the 4MB frame limit even inside a sync batch (batches are size-aware).
 */
export const INLINE_FILE_MAX_BYTES = 512 * 1024;

/**
 * Pull the wire-only inline bytes out of a file message - ALWAYS, before the
 * message is stored anywhere - and adopt them in the background: verify
 * against the signed infoHash, persist, seed, render.
 */
export function stripAndAdoptInlineFiles(msg: {
  id: string;
  roomCode: string;
  meta?: { files: FileEntry[] };
}): void {
  for (const file of msg.meta?.files ?? []) {
    const b64 = file.inline;
    if (b64 === undefined) continue;
    delete file.inline;
    if (file.encryption || msg.roomCode.startsWith("rd2_") || msg.roomCode.startsWith("dm-")) continue;
    if (typeof b64 !== "string" || b64.length > INLINE_FILE_MAX_BYTES * 1.5) {
      continue;
    }
    _adoptInline(msg.roomCode, msg.id, file, b64).catch(() => {});
  }
}

async function _adoptInline(
  roomCode: string,
  messageId: string,
  file: FileEntry,
  b64: string
): Promise<void> {
  const guard = fileOperationGuard();
  const existing = await getAttachmentsByInfoHash(file.infoHash);
  guard();
  if (existing.some((a) => a.data)) return; // already hold the bytes
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64ToBytes(b64);
  } catch {
    return;
  }
  if (bytes.byteLength !== file.size) return;

  const f = new File([bytes], file.filename, { type: safeBlobType(file.mimeType) });
  // The infoHash is inside the message signature and seeding recomputes it
  // from the bytes, so a match proves these are the bytes the sender signed -
  // inline data needs no trust in the peer that relayed it.
  const [desc] = await getFileTransport().seedFiles([f]);
  guard();
  if (desc?.infoHash !== file.infoHash) {
    console.warn(
      "[files] inline bytes do not match the signed infoHash - ignored"
    );
    return;
  }

  // The live message handler creates the attachment records; give it a
  // moment before concluding this message has none (the sync path never
  // creates any, so after the wait we make our own). A short POLL, not one
  // blind 2s sleep - that sleep was a 2-second floor on every received
  // image before its bytes registered and the picture appeared.
  let records = await getAttachmentsByMessage(messageId);
  guard();
  for (let i = 0; i < 10 && !records.length; i++) {
    await new Promise((r) => setTimeout(r, 200));
    guard();
    records = await getAttachmentsByMessage(messageId);
    guard();
  }
  const buf = bytes.buffer as ArrayBuffer;
  if (records.length) {
    await Promise.all(
      records
        .filter((r) => r.infoHash === file.infoHash && !r.data)
        .map((r) => updateAttachmentData(r.id, buf, guard))
    );
  } else {
    await putAttachment({
      id: crypto.randomUUID(),
      roomCode,
      messageId,
      filename: file.filename,
      mimeType: file.mimeType,
      size: file.size,
      infoHash: file.infoHash,
      width: file.width,
      height: file.height,
      status: "seeding",
      createdAt: Date.now(),
      data: buf,
    }, guard);
  }

  guard();
  withFileTransfer({
    ...file,
    status: "seeding",
    progress: 1,
    done: true,
    seeding: true,
    peers: 0,
    seeders: 1,
    blobURL: URL.createObjectURL(f),
  });
}

export function maybePeerIdFromSenderId(senderId: string): string | null {
  const connectedPeers = _transport.peers();
  if (connectedPeers.includes(senderId)) return senderId;
  for (const [peerId, did] of _peerIdToDid) {
    if (did === senderId && connectedPeers.includes(peerId)) return peerId;
  }
  return null;
}

/**
 * Ceiling on a fetch nobody asked for.
 *
 * Auto-download is ON by default for image/video/audio, so a single message
 * naming a large file makes every recipient pull it without a click - and the
 * size that decides "large" is the sender's own claim, checked against the
 * torrent's real length only once the metadata lands. 64 MB is well past any
 * ordinary photo, voice note or clip; anything bigger waits for its Download
 * button, which has no ceiling because a person asked for it.
 */
export const AUTO_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;

export function shouldAutoDownload(mimeType: string, size?: number): boolean {
  // The preference gates every automatic fetch path in one place - message
  // receipt, seeder announce and render-time backfill all route through
  // here. Off means media waits for its Download button like any other file.
  if (!mediaPrefs.autoDownloadMedia) return false;
  if (typeof size === "number" && size > AUTO_DOWNLOAD_MAX_BYTES) return false;
  // Audio joins the list so a track can just be played: the inline player has
  // nothing to play until the bytes are here, and audio is smaller than the
  // video already being fetched.
  return (
    mimeType.startsWith("image/") ||
    mimeType.startsWith("video/") ||
    mimeType.startsWith("audio/")
  );
}

/** infoHashes auto-download asked for as their messages rendered, across
 *  every message on screen - one ask per file per session, however often
 *  rows re-render or the same file appears in several rooms. Cleared with
 *  the transfer map on a lock, so the next session asks afresh. */
const _askedOnRender = new Set<string>();

/**
 * Auto-download as a message renders: ask for each of its files that
 * shouldAutoDownload allows, and that is neither here nor on its way, exactly
 * as its Download button would. Never asked again after a failure, so a dead
 * seeder does not turn into a request loop. A stray zip stays a click.
 *
 * The ask is a click to the transport (requestFileDownload): a protected
 * file this device holds is decrypted into memory to be shown, and one it
 * does not hold is fetched. So the ceiling every other ask nobody made has
 * holds here too. Without it, another member's held 2 GB video on the loaded
 * page was decrypted into memory each session, and one not held was fetched,
 * though nobody had clicked anything. Past the ceiling a file waits for its
 * Download button; held files of the loaded page within it show by
 * themselves, whoever sent them (see _showsByItself).
 *
 * `transferOf` is a getter, not the map: the transfers are read only for a
 * file that may be asked for, so a message with nothing to ask for - or
 * any message, with auto-download off - does not run this again for every
 * transfer that moves.
 */
export function autoDownloadOnRender(
  files: readonly FileEntry[],
  transferOf: (infoHash: string) => FileTransferSnapshot | undefined,
  ask: (file: FileEntry) => void,
): void {
  if (!mediaPrefs.autoDownloadMedia) return;
  for (const file of files) {
    if (!shouldAutoDownload(file.mimeType, file.size)) continue;
    const transfer = transferOf(file.infoHash);
    if (transfer && transfer.status !== "pending") continue;
    if (_askedOnRender.has(file.infoHash)) continue;
    _askedOnRender.add(file.infoHash);
    ask(file);
  }
}

export async function fileFingerprint(file: File): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer()
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function withFileTransfer(snapshot: FileTransferSnapshot): void {
  withFileTransfers([snapshot]);
}

/** withFileTransfer for many files at once: one copy of the map, not one
 *  per file - a room open marks every file the room holds. */
function withFileTransfers(snapshots: FileTransferSnapshot[]): void {
  if (!snapshots.length) return;
  const next = new Map(transportState.fileTransfers);
  for (const snapshot of snapshots) {
    const prev = next.get(snapshot.infoHash);

    // Every blobURL offered here was minted for this map alone, and an infoHash
    // names exactly one set of bytes - so the URL already on screen is as good
    // as any newer one. Keep it and drop the duplicate; swapping revoked a URL
    // that something still rendering (or re-sending) could hand back.
    const blobURLToUse = prev?.blobURL ?? snapshot.blobURL;
    if (snapshot.blobURL && snapshot.blobURL !== blobURLToUse) {
      URL.revokeObjectURL(snapshot.blobURL);
    }

    next.set(snapshot.infoHash, {
      ...(prev ?? {}),
      ...snapshot,
      blobURL: blobURLToUse,
    } as FileTransferSnapshot);
  }
  transportState.fileTransfers = next;
}

/**
 * The seedable set, cached until the attachment store changes. Peers reconnect
 * often enough that re-walking every stored blob on each one is not free.
 */
let _seedable: { epoch: number; entries: Awaited<ReturnType<typeof getSeedableFiles>> } | null =
  null;
/**
 * The walk in progress, shared. Peers bind in bursts - every one at startup,
 * a roomful after a relay bounce - and each started a walk of its own over the
 * whole store before any of them could fill the cache.
 */
let _seedableRead: { epoch: number; fileEpoch: number; read: ReturnType<typeof getSeedableFiles> } | null =
  null;

async function _seedableEntries() {
  if (_seedable?.epoch === attachmentEpoch()) return _seedable.entries;
  const epoch = attachmentEpoch();
  const fileEpoch = _fileEpoch;
  let pending = _seedableRead;
  if (pending?.epoch !== epoch || pending.fileEpoch !== fileEpoch) {
    const read = getSeedableFiles();
    pending = _seedableRead = { epoch, fileEpoch, read };
    const clear = () => {
      if (_seedableRead?.read === read) _seedableRead = null;
    };
    read.then(clear, clear);
  }
  const entries = await pending.read;
  if (fileEpoch !== _fileEpoch) return [];
  if (epoch === attachmentEpoch()) _seedable = { epoch, entries };
  return entries;
}

/**
 * Tell a peer about every file we hold that belongs to a room they are in.
 *
 * Seeding is resumed only for the conversation that is open, and a peer only
 * ever dials a seeder it was told about - so a file in any other room was
 * invisible even though its bytes were sitting right here. The room-membership
 * filter is the point: an inventory of everything we hold is not a peer's
 * business, and for a room they ARE in they already have this metadata from
 * the message itself.
 */
export async function _announceStoredFilesTo(peerId: string): Promise<void> {
  const epoch = _fileEpoch;
  const did = _peerIdToDid.get(peerId);
  if (!did) return;
  // Not knowing what is withheld, nothing is announced.
  try { await _withheldReady(); } catch { return; }
  if (epoch !== _fileEpoch) return;
  const entries = await _seedableEntries();
  if (epoch !== _fileEpoch) return;
  const shared = new Map<string, boolean>();
  for (const { roomCode, file } of entries) {
    if (withheldFiles.has(file.infoHash)) continue;
    if (ROOM_SECURITY_V2_RELEASED && !roomCode.startsWith("rd2_") && !roomCode.startsWith("dm-")) continue;
    let isMember = shared.get(roomCode);
    if (isMember === undefined) {
      isMember = roomCode.startsWith("rd2_") || roomCode.startsWith("dm-")
        ? _transport.isRoomPeer(roomCode, peerId)
        : (await getRoomParticipants(roomCode)).includes(did);
      shared.set(roomCode, isMember);
    }
    if (epoch !== _fileEpoch) return;
    if (!isMember) continue;
    _transport.sendRoom(
      peerId,
      roomCode,
      encode({
        type: "__file_signal",
        payload: { kind: "file-seeder", file },
      } satisfies FileSignalWireMessage)
    );
  }
}

/**
 * What a held file needs to be shown without anyone asking for it: to be a
 * picture, a video or a sound - what renders in its message - within the
 * auto-download ceiling, with its message loaded in the open conversation.
 * A decrypted file stays in memory for the session (see stageDecryptedFile),
 * so what is shown by itself follows the page: decrypting every file a room
 * held on its first open cost as much memory as the room's whole history,
 * and a picture-heavy room could end the tab on a phone. Whoever sent it and
 * whatever auto-download says, since nothing is fetched. Anything else this
 * device holds waits for its Download button, which shows it from here at
 * once (the restore handed to setLocalFileLookup).
 */
function _showsByItself(file: Pick<FileEntry, "mimeType" | "size">): boolean {
  return file.size <= AUTO_DOWNLOAD_MAX_BYTES && /^(image|video|audio)\//.test(file.mimeType);
}

/** The protected files each conversation read back this session holds on
 *  this device, by infoHash: their rows, without the bytes. */
const _heldFiles = new Map<string, Map<string, Attachment>>();
/** Held files waiting to be shown by themselves, decrypted one at a time. */
const _showQueue = new Map<string, Attachment>();
let _showing: Promise<void> | null = null;

/**
 * Whether the room's pictures may still change what is on screen: its
 * stored attachments are being read back, or held files are queued or being
 * shown. The chat view waits for this before it shows a conversation it is
 * opening, so the pictures are in place when it appears.
 */
export function attachmentsSettling(roomCode: string): boolean {
  return attachmentHydration.rooms.has(roomCode) || _showing !== null || _showQueue.size > 0;
}
/** Held files this session has tried to show by itself: one that will not
 *  open is not decrypted again every time the page changes. Its Download
 *  button still tries. */
const _autoShown = new Set<string>();

/** Whether a conversation is on screen: open in the view, or in the floating
 *  DM panel. */
function _onScreen(roomCode: string): boolean {
  return roomCode === transportState.roomCode || roomCode === dmPanel.roomCode;
}

/** The messages loaded for a conversation on screen: the view's, or the
 *  floating DM panel's when only the panel shows it. */
function _loadedMessages(roomCode: string): readonly Message[] {
  return roomCode !== transportState.roomCode && roomCode === dmPanel.roomCode
    ? dmPanel.messages
    : transportState.messages;
}

/**
 * Show the held files of the messages `roomCode` has loaded (see
 * _showsByItself): on its first open, and whenever its page changes after.
 * Newest first, as a conversation opens at its newest message.
 */
export function _showLoadedHeldFiles(
  roomCode: string,
  messages: readonly Message[] = _loadedMessages(roomCode),
): Promise<void> {
  const held = _heldFiles.get(roomCode);
  if (held?.size) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].roomCode !== roomCode) continue;
      for (const file of messages[i].meta?.files ?? []) {
        const row = held.get(file.infoHash);
        if (!row || _autoShown.has(row.infoHash) || !_showsByItself(row)) continue;
        if (transportState.fileTransfers.get(row.infoHash)?.blobURL) continue;
        _showQueue.set(row.infoHash, row);
      }
    }
  }
  return _drainShowQueue();
}

function _drainShowQueue(): Promise<void> {
  if (!_showing && _showQueue.size) {
    const run = _showQueued(_fileEpoch).finally(() => {
      if (_showing !== run) return;
      _showing = null;
      // Queued between the last file and this.
      if (_showQueue.size) void _drainShowQueue();
    });
    _showing = run;
  }
  return _showing ?? Promise.resolve();
}

async function _showQueued(epoch: number): Promise<void> {
  while (_showQueue.size && epoch === _fileEpoch) {
    const [infoHash, row] = _showQueue.entries().next().value as [string, Attachment];
    _showQueue.delete(infoHash);
    // Left meanwhile: shown when the conversation is loaded again.
    if (!_onScreen(row.roomCode)) continue;
    const current = transportState.fileTransfers.get(infoHash);
    if (current?.blobURL || current?.status === "downloading") continue;
    _autoShown.add(infoHash);
    // One file that will not open must not keep the rest from showing.
    await restoreStoredFile(row).catch(() => false);
  }
}

export async function _hydrateFileTransfersFromStorage(
  roomCode: string
): Promise<Attachment[]> {
  if (isLegacyArchive(roomCode)) {
    await hydrateLegacyAttachments(roomCode);
    return [];
  }
  const epoch = _fileEpoch;
  // A secure room's files come back from this device's file store, so the
  // copies inside their rows stay sealed unless a file has nothing else.
  const secure = roomCode.startsWith("rd2_") || roomCode.startsWith("dm-");
  const withBytes = new Set<string>();
  const seedable = await getAttachmentsWithData(roomCode, { skipBytes: secure, withBytes });
  if (epoch !== _fileEpoch) return [];
  const dedup = new Map<string, Attachment>();
  const held = new Map<string, Attachment>();
  /** Rows small enough to carry their file that do not: it is in this
   *  device's file store alone (see _keepRowCopies). */
  const bare: Attachment[] = [];
  // Newest first: they are the ones on screen, and the room used to fill
  // in in storage key order - effectively at random.
  for (const attachment of [...seedable].sort((a, b) => b.createdAt - a.createdAt)) {
    if (!attachment.data && !attachment.encryption) continue;
    if (!dedup.has(attachment.infoHash))
      dedup.set(attachment.infoHash, attachment);
    if (!attachment.encryption) continue;
    if (!held.has(attachment.infoHash)) held.set(attachment.infoHash, attachment);
    if (!withBytes.has(attachment.id) && attachment.size <= MAX_PERSISTED_ATTACHMENT_BYTES) {
      bare.push(attachment);
    }
  }

  // Every protected file this device holds is counted as held here, shown
  // or not; the ones on the page are then shown by themselves.
  _heldFiles.set(roomCode, held);
  _markHeld(held.values());
  if (bare.length) void _keepRowCopies(bare).catch(() => {});
  await _showLoadedHeldFiles(roomCode);

  for (const attachment of dedup.values()) {
    if (epoch !== _fileEpoch) return [];
    if (attachment.encryption) continue;
    if (roomCode.startsWith("rd2_") || roomCode.startsWith("dm-")) continue;
    if (!attachment.data) continue;
    const file: FileEntry = {
      infoHash: attachment.infoHash,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      size: attachment.size,
    };
    // The type is the sender's claim: see safe-mime.ts.
    const blobURL = URL.createObjectURL(
      new Blob([attachment.data], { type: safeBlobType(attachment.mimeType) })
    );
    withFileTransfer({
      ...file,
      status: attachment.status,
      progress: 1,
      done: true,
      seeding: attachment.status === "seeding",
      peers: 0,
      seeders: attachment.status === "seeding" ? 1 : 0,
      blobURL,
    });
  }
  return [...dedup.values()];
}

/** Held files nothing has shown yet: their Download button, with this device
 *  counted as a seeder. A file on screen, a transfer under way, or one that
 *  failed and says why, is left as it is. */
function _markHeld(attachments: Iterable<Attachment>): void {
  const snapshots: FileTransferSnapshot[] = [];
  for (const attachment of attachments) {
    const current = transportState.fileTransfers.get(attachment.infoHash);
    if (current?.blobURL || (current && current.status !== "pending")) continue;
    snapshots.push({
      infoHash: attachment.infoHash, filename: attachment.filename,
      mimeType: attachment.mimeType, size: attachment.size,
      encryption: attachment.encryption, width: attachment.width, height: attachment.height,
      status: "pending", progress: 0, done: false, seeding: false, peers: 0,
      seeders: Math.max(1, current?.seeders ?? 0),
    });
  }
  withFileTransfers(snapshots);
}

/**
 * Rows that never got their copy of the file - its download finished before
 * the row was stored, or the write failed - get it now, once: a backup or a
 * synced device carries a file only in its row. Showing a stored file used to
 * rewrite every row it touched, every session; only these need it, shown or
 * not, and none needs a decrypt: the durable ciphertext, authenticated when
 * it was kept, is copied as it is. One file at a time, in the background.
 */
async function _keepRowCopies(rows: Attachment[]): Promise<void> {
  const guard = fileOperationGuard();
  const byFile = new Map<string, Attachment[]>();
  for (const row of rows) byFile.set(row.infoHash, [...(byFile.get(row.infoHash) ?? []), row]);
  for (const [infoHash, fileRows] of byFile) {
    // Whole, or not at all: a write cut short - the tab closed while a
    // finished download was being kept - leaves an empty file behind, and a
    // row given that as its copy counted as holding the file.
    if (!(await getFileTransport().holdsCiphertext(fileRows[0]))) continue;
    guard();
    const ciphertext = await getFileTransport().persistableCiphertext(infoHash, MAX_PERSISTED_ATTACHMENT_BYTES);
    guard();
    if (!ciphertext) continue;
    await Promise.all(fileRows.map((row) => updateAttachmentData(row.id, ciphertext, guard)));
  }
}

/**
 * Show one stored protected file at a time, whoever asks: a room open, the
 * file coming on screen (auto-download through the local restore) and a
 * plugin reading it used to decrypt it once each, all at once, and keep
 * every copy in memory.
 */
const _restoring = new Map<string, Promise<boolean>>();

/** Show one stored protected file: from this device's durable ciphertext
 *  when it holds it, else from the attachment row's own copy. False when
 *  neither is here. */
export function restoreStoredFile(attachment: Attachment): Promise<boolean> {
  const { infoHash } = attachment;
  let restoring = _restoring.get(infoHash);
  if (!restoring) {
    const restore = _restoreStoredFile(attachment).finally(() => {
      if (_restoring.get(infoHash) === restore) _restoring.delete(infoHash);
    });
    _restoring.set(infoHash, (restoring = restore));
  }
  return restoring;
}

async function _restoreStoredFile(attachment: Attachment): Promise<boolean> {
  const epoch = _fileEpoch;
  // Shown, never shared, when it is withheld: the transport has to know first.
  await _withheldReady().catch(() => {});
  if (epoch !== _fileEpoch) return false;
  const transport = getFileTransport();
  if (attachment.data) return transport.restoreEncryptedFile(attachment, attachment.data);
  // A durable copy that will not open (damaged on disk) falls back to the
  // row's, as one that is missing does.
  if (await transport.restoreEncryptedFile(attachment).catch(() => false)) return true;
  const full = await getAttachment(attachment.id);
  if (epoch !== _fileEpoch || !full?.data) return false;
  return transport.restoreEncryptedFile(full, full.data);
}

export async function _resumeAttachmentSeeding(
  roomCode: string,
  prefetched?: Attachment[]
): Promise<void> {
  if (isLegacyArchive(roomCode)) return;
  const guard = fileOperationGuard();
  // `prefetched` skips a SECOND full decrypt pass when hydration just did
  // one - hydrate + reseed each decrypting every image in the room doubled
  // the heaviest work a room open does.
  const epoch = _fileEpoch;
  const seedable = prefetched ?? (await getAttachmentsWithData(roomCode));
  const dedup = new Map<string, Attachment>();
  for (const attachment of seedable) {
    if (epoch !== _fileEpoch) return;
    // Protected files are seeded when a peer asks for one (seedStoredFile,
    // through the local file lookup), straight from their ciphertext.
    if (attachment.encryption) continue;
    if (roomCode.startsWith("rd2_") || roomCode.startsWith("dm-")) continue;
    if (!attachment.data || attachment.withheld) continue;
    if (!dedup.has(attachment.infoHash))
      dedup.set(attachment.infoHash, attachment);
  }

  const files = [...dedup.values()].map(
    (attachment) =>
      new File([attachment.data!], attachment.filename, {
        type: attachment.mimeType,
        lastModified: attachment.createdAt,
      })
  );
  if (!files.length) return;

  const seeded = await getFileTransport().seedFiles(files);
  guard();
  await Promise.all(
    seeded.map((entry) =>
      _persistAttachmentStatusForInfoHash(entry.infoHash, "seeding", guard)
    )
  );
}

/**
 * Blob URLs for the room's stored files, meant to run in the BACKGROUND of a
 * room open. Awaiting this in the open path froze the UI for as long as it
 * takes to decrypt every stored image - after a restart with a picture-heavy
 * room, that read as the app being dead. Images now pop in as they hydrate
 * instead. Protected files are not seeded here: a peer that asks for one
 * gets it from its ciphertext (seedStoredFile), with nothing decrypted,
 * re-hashed or written for the files nobody asks for.
 */
/**
 * Which room's stored attachments are being read back right now. Between a
 * room opening and this finishing, a file this device holds has no transfer
 * entry yet, and its chip read "0 seeders" as if it would never arrive; the
 * chip says "loading" instead while this names the room.
 */
export const attachmentHydration = { rooms: new SvelteSet<string>() };
/** Storage-only restoration: never construct a file transport or announce bytes. */
export async function hydrateLegacyAttachments(
  roomCode: string,
  stillCurrent: () => boolean = () => true,
): Promise<void> {
  if (!isLegacyArchive(roomCode)) throw new Error("Not a legacy archive");
  const epoch = _fileEpoch;
  const rows = await getAttachmentsWithData(roomCode);
  if (epoch !== _fileEpoch || !stillCurrent()) return;
  for (const row of rows) {
    // Capability-bearing rows never fall back to plaintext restoration.
    if (row.roomCode !== roomCode || row.encryption || !row.data) continue;
    withFileTransfer({
      infoHash: row.infoHash, filename: row.filename, mimeType: row.mimeType,
      size: row.size, status: "complete", progress: 1, done: true,
      seeding: false, peers: 0, seeders: 0,
      blobURL: URL.createObjectURL(new Blob([row.data], { type: safeBlobType(row.mimeType) })),
    });
  }
}
const _hydrating = new Map<string, number>();
/**
 * Rooms whose attachments have already been decrypted and blob-URL'd this
 * session. A room switch does NOT clear transportState.fileTransfers, so
 * that work survives a reopen - redoing it (decrypt every stored image) on
 * every back-and-forth was the heaviest thing a room open did, for no gain.
 * New attachments that arrive while away are hydrated by their own receipt
 * path, not this bulk pass. Cleared by _resetAttachmentHydration when the
 * transfer map itself is reset (a new session), so a reconnect rebuilds from
 * scratch.
 */
const _hydratedRooms = new Set<string>();

export function _resetAttachmentHydration(): void {
  _fileEpoch++;
  _seedable = null;
  _seedableRead = null;
  _persistedStatus.clear();
  _restoring.clear();
  _heldFiles.clear();
  _showQueue.clear();
  _autoShown.clear();
  _askedOnRender.clear();
  _showing = null;
  _hydratedRooms.clear();
  _hydrating.clear();
  attachmentHydration.rooms.clear();
  withheldFiles.clear();
  _withheldLoad = null;
  _fileTransport?.setWithheldFiles([]);
}

export async function _hydrateAndSeedAttachments(
  roomCode: string
): Promise<void> {
  // Once per room per session. Skip a room already hydrated, and skip one
  // whose first pass is still running (a reopen mid-read would double the
  // decrypt work the counter below was only papering over).
  if (_hydratedRooms.has(roomCode) || _hydrating.has(roomCode)) return;
  const epoch = _fileEpoch;
  _hydrating.set(roomCode, (_hydrating.get(roomCode) ?? 0) + 1);
  attachmentHydration.rooms.add(roomCode);
  try {
    await _withheldReady().catch(() => {});
    if (epoch !== _fileEpoch) return;
    const rows = await _hydrateFileTransfersFromStorage(roomCode);
    if (epoch !== _fileEpoch) return;
    await _resumeAttachmentSeeding(roomCode, rows);
    if (epoch !== _fileEpoch) return;
    _hydratedRooms.add(roomCode);
  } finally {
    if (epoch !== _fileEpoch) return;
    const left = (_hydrating.get(roomCode) ?? 1) - 1;
    if (left <= 0) {
      _hydrating.delete(roomCode);
      attachmentHydration.rooms.delete(roomCode);
    } else {
      _hydrating.set(roomCode, left);
    }
  }
}
