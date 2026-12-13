/**
 * Per-frame encryption of SFU media (docs/design/video-e2ee.md): stream key
 * derivation, sealing and opening one encoded frame, and the receiver's
 * replay window.
 *
 * Pure and worker-safe: the media worker imports this file, so it must not
 * reach the DOM, Svelte or anything that holds app state.
 *
 * A sealed frame is
 *
 *   [ clear header ][ ciphertext ][ tag 16 ][ nonce 12 ][ version 1 ][ magic 4 ]
 *
 * The clear header stays readable because the SFU and the browser's own
 * depacketiser parse the start of a frame. It, the version and the magic are
 * the AES-GCM additional data, so none of them can be altered. The nonce is
 * not in the additional data; it needs no tag of its own, since a changed
 * nonce decrypts under a different keystream and fails the tag.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad as base64url } from "./base64url";
import { MEDIA_KINDS, type MediaKind } from "$lib/transport/media-e2ee-types";

const te = new TextEncoder();

const NONCE = 12;
const PREFIX = 8;
const VERSION = 0x01;
/**
 * "awfm", awful media. Encoded VP8 and Opus end in entropy-coded bytes, so a
 * plain frame ends in these four about once in 2^32 frames. The single
 * version byte could not do this alone: about one plain frame in 256 ends in
 * 0x01. Runs of 0x00 or 0xff, which padding and some encoders produce, were
 * avoided on purpose.
 */
const MAGIC = Uint8Array.of(0x61, 0x77, 0x66, 0x6d);
/** Tag, nonce, version and magic: 16 + 12 + 1 + 4. */
export const MEDIA_FRAME_OVERHEAD = 33;

/** Counters a receiver still accepts below the highest one it has seen,
 * counting the highest itself: the window SRTP keeps, sized for frames
 * rather than packets. */
const REPLAY_WINDOW = 1024;
const COUNTER_LIMIT = 0x1_0000_0000;

/**
 * Salt for the stream key's HKDF extract step: a fixed label, not random.
 * The input key is already a uniform 32-byte HKDF output (keys.ts, purpose
 * "media"), so the salt adds no strength; what it adds is domain separation
 * at the extract step, so that no other derivation ever made from this root
 * can share a pseudorandom key with the media keys. It cannot be random: the
 * sender and every receiver must reach the same key with nothing exchanged
 * but the epoch, and the epoch is already bound in the info.
 */
const SALT = te.encode("awful/media/v1/salt");

export function newMediaEpoch(): string {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(16)));
}

/** base64url without padding of exactly 16 bytes, in its one canonical form. */
export function isMediaEpoch(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(value)) return false;
  try {
    return base64url.decode(value).length === 16;
  } catch {
    return false;
  }
}

export interface MediaStreamId {
  voiceChannel: string;
  senderPeerId: string;
  kind: MediaKind;
  epoch: string;
}

function isUsableRoot(root: unknown): root is Uint8Array {
  if (!(root instanceof Uint8Array) || root.length !== 32) return false;
  // An all-zero root is what a wiped room key looks like, and anyone can
  // derive stream keys from it, the SFU included.
  let any = 0;
  for (const byte of root) any |= byte;
  return any !== 0;
}

/**
 * The 32-byte AES-256-GCM key of one stream. Binding the channel, the sender
 * and the kind is what stops the SFU from passing one stream off as
 * another; binding the epoch stops it from replaying an earlier stream.
 * The info is a JSON array, so no two different streams can encode to the
 * same bytes. `mediaRoot` is read, not wiped: the caller owns it.
 *
 * The default voice channel is the empty string, so an empty channel is
 * valid; an empty sender is not.
 */
export function deriveStreamKey(mediaRoot: Uint8Array, stream: MediaStreamId): Uint8Array {
  if (!isUsableRoot(mediaRoot)) throw new Error("Media root unavailable");
  const { voiceChannel, senderPeerId, kind, epoch } = stream ?? ({} as MediaStreamId);
  if (typeof voiceChannel !== "string" || voiceChannel.length > 256 ||
      typeof senderPeerId !== "string" || senderPeerId.length === 0 || senderPeerId.length > 256 ||
      !MEDIA_KINDS.includes(kind) || !isMediaEpoch(epoch)) {
    throw new Error("Invalid media stream");
  }
  const info = te.encode(JSON.stringify(["awful/media/v1", voiceChannel, senderPeerId, kind, epoch]));
  return hkdf(sha256, mediaRoot, SALT, info, 32);
}

/** Non-extractable AES-256-GCM key; zero-fills `raw`, whether or not the
 * import succeeds. */
export async function importMediaKey(raw: Uint8Array): Promise<CryptoKey> {
  try {
    if (!(raw instanceof Uint8Array) || raw.length !== 32) throw new Error("Invalid media key");
    const copy = new Uint8Array(raw);
    try {
      return await crypto.subtle.importKey("raw", copy, "AES-GCM", false, ["encrypt", "decrypt"]);
    } finally {
      copy.fill(0);
    }
  } finally {
    if (raw instanceof Uint8Array) raw.fill(0);
  }
}

/**
 * How many leading bytes stay readable. A VP8 keyframe needs its 10-byte
 * header (frame tag, start code, picture size), a delta frame its 3-byte
 * frame tag. Opus keeps none: one clear TOC byte is a valid Opus header, and
 * a client older than this feature decoded the ciphertext behind it as near
 * full-scale noise. The worker puts a prefix of its own in front of a sealed
 * audio frame instead, one that Opus decoders reject.
 */
export function clearHeaderLength(kind: MediaKind, frameType: string | undefined): number {
  if (kind === "screen-audio") return 0;
  return frameType === "key" ? 10 : 3;
}

/**
 * Whether the frame ends in the magic, that is, claims to be sealed. Only
 * the last four bytes count: a frame that claims to be sealed must then
 * open or be dropped, even if it is too short to be a real one.
 */
export function hasMediaMagic(frame: Uint8Array): boolean {
  const n = frame.length;
  if (n < MAGIC.length) return false;
  for (let i = 0; i < MAGIC.length; i++) {
    if (frame[n - MAGIC.length + i] !== MAGIC[i]) return false;
  }
  return true;
}

function additionalData(header: Uint8Array): Uint8Array<ArrayBuffer> {
  const aad = new Uint8Array(header.length + 1 + MAGIC.length);
  aad.set(header, 0);
  aad[header.length] = VERSION;
  aad.set(MAGIC, header.length + 1);
  return aad;
}

// Web Crypto snapshots its input before returning the promise. Pass a view
// over the encoded frame instead of copying the entire payload twice.
function payload(frame: Uint8Array, start: number, end = frame.length): Uint8Array<ArrayBuffer> {
  if (frame.buffer instanceof ArrayBuffer) {
    return new Uint8Array(frame.buffer, frame.byteOffset + start, end - start);
  }
  // Shared buffers are not valid BufferSources for SubtleCrypto.
  return frame.slice(start, end);
}

/** `clear` past the end of the frame means "all of it is header". */
function clampClear(clear: number, length: number): number | null {
  if (!Number.isSafeInteger(clear) || clear < 0) return null;
  return Math.min(clear, length);
}

/**
 * Seals the frames of one stream. Each instance draws its own random nonce
 * prefix and counts from zero; the prefix is never passed in or carried over,
 * because a reused prefix with a restarted counter repeats a nonce. One
 * instance serves every frame sent under its key, every simulcast layer
 * included: a second instance under the same key would be refused by the
 * receiver, which pins the first prefix it sees.
 */
export class FrameSealer {
  private readonly prefix = crypto.getRandomValues(new Uint8Array(PREFIX));
  private next = 0;

  constructor(private readonly key: CryptoKey) {}

  /** The counter the next seal() will use. The sender announces it, so a
   * receiver that joins late can refuse everything sealed before (the
   * opener's floor). */
  get counter(): number {
    return this.next;
  }

  /** True once all 2^32 counters are used; seal() then throws, and the
   * sender must start a new epoch. */
  get exhausted(): boolean {
    return this.next >= COUNTER_LIMIT;
  }

  async seal(frame: Uint8Array, clear: number): Promise<Uint8Array> {
    const headerLength = clampClear(clear, frame.length);
    if (headerLength === null) throw new Error("Invalid clear header length");
    if (this.exhausted) throw new Error("Media frame counter exhausted");
    // Taken before the first await, so concurrent seals never share one.
    const counter = this.next++;
    const nonce = new Uint8Array(NONCE);
    nonce.set(this.prefix, 0);
    new DataView(nonce.buffer).setUint32(PREFIX, counter);
    const aad = additionalData(frame.subarray(0, headerLength));
    const sealed = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
      this.key, payload(frame, headerLength),
    ));
    // `sealed` is the ciphertext with the tag already on its end.
    const out = new Uint8Array(headerLength + sealed.length + NONCE + 1 + MAGIC.length);
    out.set(aad.subarray(0, headerLength), 0);
    out.set(sealed, headerLength);
    let at = headerLength + sealed.length;
    out.set(nonce, at); at += NONCE;
    out[at++] = VERSION;
    out.set(MAGIC, at);
    return out;
  }
}

/**
 * Opens the frames of one stream and keeps its replay state. Make one per
 * sender, kind and epoch and keep it for the whole call, not per consumer:
 * otherwise the SFU could reset the window by closing and re-announcing a
 * producer.
 *
 * The window is SRTP's: the highest counter seen and the REPLAY_WINDOW
 * counters ending at it. Inside it, each counter is accepted once, in any
 * order, since after a retransmission a later frame can arrive first. Below
 * it, everything is refused. Nothing changes until a tag verifies, so a
 * forged frame cannot move the window or pin a prefix.
 *
 * `floor` is the lowest counter accepted at all: the sender's announced
 * counter when this opener is made. Without it, an opener made for a stream
 * that has been running a while (a late joiner, a rebuilt worker) would
 * accept the stream from counter 0, and the SFU could play the earlier
 * footage as live. 2^32 refuses every frame.
 */
export class FrameOpener {
  private prefix: Uint8Array | null = null;
  private highest = -1;
  /** seen[c % REPLAY_WINDOW] for each counter c in the window. */
  private readonly seen = new Uint8Array(REPLAY_WINDOW);
  private readonly floor: number;

  constructor(private readonly key: CryptoKey, floor = 0) {
    if (!Number.isSafeInteger(floor) || floor < 0 || floor > COUNTER_LIMIT) {
      throw new Error("Invalid media counter floor");
    }
    this.floor = floor;
  }

  /** The plain frame, or null for anything that must be dropped: no magic,
   *  wrong version, failed tag, replayed counter, counter below the floor
   *  or older than the window, or a nonce prefix other than the first one
   *  that authenticated. */
  async open(frame: Uint8Array, clear: number): Promise<Uint8Array | null> {
    const n = frame.length;
    if (n < MEDIA_FRAME_OVERHEAD || !hasMediaMagic(frame)) return null;
    if (frame[n - MAGIC.length - 1] !== VERSION) return null;
    const body = n - MEDIA_FRAME_OVERHEAD;
    const headerLength = clampClear(clear, body);
    if (headerLength === null) return null;
    const nonceAt = n - MAGIC.length - 1 - NONCE;
    const nonce = frame.slice(nonceAt, nonceAt + NONCE);
    const prefix = nonce.subarray(0, PREFIX);
    const counter = new DataView(nonce.buffer).getUint32(PREFIX);
    // Refused before decrypting as well as after: cheap, and the answer
    // cannot change in between except towards refusal.
    if (!this.admissible(prefix, counter)) return null;
    const aad = additionalData(frame.subarray(0, headerLength));
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
        this.key, payload(frame, headerLength, nonceAt),
      );
    } catch {
      return null;
    }
    // Another frame may have authenticated while this one was decrypting.
    if (!this.admissible(prefix, counter)) return null;
    this.record(prefix, counter);
    if (!headerLength) return new Uint8Array(plain);
    const out = new Uint8Array(headerLength + plain.byteLength);
    out.set(aad.subarray(0, headerLength), 0);
    out.set(new Uint8Array(plain), headerLength);
    return out;
  }

  private admissible(prefix: Uint8Array, counter: number): boolean {
    if (this.prefix) {
      for (let i = 0; i < PREFIX; i++) if (prefix[i] !== this.prefix[i]) return false;
    }
    if (counter < this.floor) return false;
    if (counter > this.highest) return true;
    if (this.highest - counter >= REPLAY_WINDOW) return false;
    return this.seen[counter % REPLAY_WINDOW] === 0;
  }

  private record(prefix: Uint8Array, counter: number): void {
    this.prefix ??= Uint8Array.from(prefix);
    if (counter > this.highest) {
      // Slots of counters the window skips over are now outside it or still
      // unseen; either way they must read as unseen.
      if (counter - this.highest >= REPLAY_WINDOW) this.seen.fill(0);
      else for (let c = this.highest + 1; c < counter; c++) this.seen[c % REPLAY_WINDOW] = 0;
      this.highest = counter;
    }
    this.seen[counter % REPLAY_WINDOW] = 1;
  }
}
