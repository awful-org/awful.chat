/**
 * messaging.ts - message signing, verification, and DM encryption
 *
 * Responsible for:
 *   - Canonical message serialization (the form that gets signed)
 *   - ed25519 sign/verify over Message objects
 *   - X25519 key agreement and AES-GCM DM encryption/decryption
 *
 * All functions that operate on the private key require an unlocked session
 * (call unlockIdentity from identity.ts first).
 */

import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex, unhex, utf8 } from "./utils";
import { didToPublicKey, requireSession } from "./identity/identity";
import { MessageType, type Message } from "./types/message";
import { fileSignatureBinding } from "./room-security/file-descriptor";

/**
 * Legacy (v1) canonical form: only id/senderId/lamport/content are signed.
 * Kept for verifying messages produced before sigV 2 existed.
 */
export function canonicalContent(
  msg: Pick<Message, "id" | "senderId" | "lamport" | "content">
): string {
  return `${msg.id}:${msg.senderId}:${msg.lamport}:${msg.content}`;
}

type Signable = Pick<
  Message,
  | "id"
  | "senderId"
  | "lamport"
  | "content"
  | "reactionTo"
  | "reactionEmoji"
  | "reactionOp"
  | "replyTo"
  | "meta"
> & { sigV?: number; type?: MessageType; roomCode?: string; timestamp?: number; channel?: string };

/**
 * v2 canonical form - additionally covers reaction fields, the replied-to
 * message id, and file metadata (infoHashes!) so none of them can be
 * swapped in transit on a validly signed message. JSON array encoding is
 * deterministic and unambiguous regardless of content characters.
 * Excludes `timestamp` - wall-clock time is untrusted.
 */
export function canonicalContentV2(msg: Signable): string {
  return JSON.stringify([
    msg.id,
    msg.senderId,
    msg.lamport,
    msg.content,
    msg.reactionTo ?? null,
    msg.reactionEmoji ?? null,
    msg.reactionOp ?? null,
    msg.replyTo?.id ?? null,
    msg.meta?.files?.map(
      fileSignatureBinding
    ) ?? null,
  ]);
}

/**
 * v3 canonical form - additionally covers `type` and `roomCode`. Without
 * them a relaying peer could flip a signed Text into a PluginUpdate, or
 * replay one room's signed history into another room's sync batch, with the
 * signature still verifying. The wire carries no roomCode (rooms are
 * topic-derived), so verifiers reconstruct this canonical with the
 * AUTHENTICATED room they are filing the message under.
 */
export function canonicalContentV3(msg: Signable): string {
  return JSON.stringify([
    3,
    msg.type ?? null,
    msg.roomCode ?? null,
    msg.id,
    msg.senderId,
    msg.lamport,
    msg.content,
    msg.reactionTo ?? null,
    msg.reactionEmoji ?? null,
    msg.reactionOp ?? null,
    msg.replyTo?.id ?? null,
    msg.meta?.files?.map(
      fileSignatureBinding
    ) ?? null,
    // Ephemerals are live-only, never stored history. Sign freshness so a
    // captured update cannot be refreshed by changing its wall-clock value.
    ...(msg.type === MessageType.PluginEphemeral ? [msg.timestamp ?? null] : []),
  ]);
}

/**
 * v4 canonical form - v3 plus the CHANNEL the message was written in
 * (channels.ts). Without it a relaying peer could move a signed message into
 * another channel of the same room, and it would still verify. Used only for
 * a message in a channel other than the room's original chat, so everything
 * written there stays v3 and every older build still verifies it.
 *
 * An older build never misfiles a v4 message: its verifyIncoming accepts
 * sigV 3 and nothing else, and refuses the rest as "sig-version" - so a
 * channel message is dropped there, never shown in the original chat. (Its
 * canonicalFor, which falls back to v1 for a version it does not know, is
 * only reached through verifyMessage on a backup merge, where a v4 signature
 * cannot verify against the v1 string either.)
 */
export function canonicalContentV4(msg: Signable): string {
  return JSON.stringify([
    4,
    msg.type ?? null,
    msg.roomCode ?? null,
    msg.channel ?? null,
    msg.id,
    msg.senderId,
    msg.lamport,
    msg.content,
    msg.reactionTo ?? null,
    msg.reactionEmoji ?? null,
    msg.reactionOp ?? null,
    msg.replyTo?.id ?? null,
    msg.meta?.files?.map(
      fileSignatureBinding
    ) ?? null,
    // As in v3. No build signs an ephemeral with v4, but a canonical that
    // left freshness out would be one a captured update could be replayed in.
    ...(msg.type === MessageType.PluginEphemeral ? [msg.timestamp ?? null] : []),
  ]);
}

/** Pick the canonical form matching the message's signature version. */
export function canonicalFor(msg: Signable): string {
  if (msg.sigV === 4) return canonicalContentV4(msg);
  if (msg.sigV === 3) return canonicalContentV3(msg);
  return msg.sigV === 2 ? canonicalContentV2(msg) : canonicalContent(msg);
}

// ── ed25519 sign / verify ─────────────────────────────────────────────────────

/**
 * Sign a message with the current identity's private key.
 * Returns a new message object with `senderDid` and `sig` attached.
 *
 * @throws If the identity is locked.
 */
export function signMessage(message: Message): Message {
  const { privateKey, did } = requireSession();
  // v4 only for a channel message: the original chat stays v3, which is what
  // keeps older builds reading it (canonicalContentV4).
  const sigV = message.channel ? 4 : 3;
  const canonical = sigV === 4 ? canonicalContentV4(message) : canonicalContentV3(message);
  const sig = ed25519.sign(utf8(canonical), privateKey);
  return { ...message, senderDid: did, sig: hex(sig), sigV };
}

/**
 * The exact string a peer signs to prove that a did:key controls a libp2p
 * peerId. Domain separated so a binding proof can never be replayed as a
 * signature over anything else.
 */
export function peerBindingContent(did: string, peerId: string): string {
  return `awful:peer-binding:v1:${did}:${peerId}`;
}

/**
 * Prove that this identity owns the given libp2p peerId.
 * @throws If the identity is locked.
 */
export function signPeerBinding(peerId: string): {
  did: string;
  bindingSig: string;
} {
  const { privateKey, did } = requireSession();
  const sig = ed25519.sign(utf8(peerBindingContent(did, peerId)), privateKey);
  return { did, bindingSig: hex(sig) };
}

/**
 * Verify a peer's claim that `did` owns `peerId`.
 * The caller must pass the peerId of the *authenticated* connection the claim
 * arrived on - noise already proved the sender holds that peerId's key, so a
 * valid signature over it is what ties the two identities together.
 */
export async function verifyPeerBinding(
  did: string,
  peerId: string,
  bindingSig: string
): Promise<boolean> {
  if (!did || !peerId || !bindingSig) return false;
  return verifySignature(did, bindingSig, peerBindingContent(did, peerId));
}

/**
 * Verify an ed25519 signature over a canonical content string.
 * Pure function - does not require an unlocked session.
 * Returns false (never throws) on any verification failure.
 *
 * @param senderDid - The signer's did:key identifier.
 * @param sig       - Hex-encoded signature produced by signMessage.
 * @param content   - The exact canonical string that was signed.
 */
/**
 * The WebCrypto key for a sender, or null when that sender's key is refused.
 * Checked once per sender with noble, then cached: WebCrypto's Ed25519 accepts
 * an all-zero signature from a small-order public key for ANY message (it does
 * not refuse small-order keys the way `zip215: false` does below), so a key
 * reaches WebCrypto only once noble has decoded it strictly and found it is
 * not small order. Bounded: cleared whole past the cap, which only costs a
 * re-import.
 */
const _verifyKeys = new Map<string, Promise<CryptoKey | null>>();
const VERIFY_KEY_CACHE = 4096;
/** Whether this browser's WebCrypto does Ed25519; learned on first use. */
let _subtleEd25519: Promise<boolean> | null = null;

function subtleEd25519(): Promise<boolean> {
  _subtleEd25519 ??= (async () => {
    try {
      const subtle = globalThis.crypto?.subtle;
      if (!subtle) return false;
      const probe = ed25519.getPublicKey(new Uint8Array(32).fill(7));
      await subtle.importKey("raw", probe as BufferSource, { name: "Ed25519" }, false, ["verify"]);
      return true;
    } catch {
      return false;
    }
  })();
  return _subtleEd25519;
}

function verifyKeyFor(senderDid: string, publicKey: Uint8Array): Promise<CryptoKey | null> {
  let key = _verifyKeys.get(senderDid);
  if (!key) {
    if (_verifyKeys.size >= VERIFY_KEY_CACHE) _verifyKeys.clear();
    key = (async () => {
      try {
        // Strict decode (canonical encoding), then refuse small order.
        if (ed25519.Point.fromBytes(publicKey, false).isSmallOrder()) return null;
        return await crypto.subtle.importKey("raw", publicKey as BufferSource, { name: "Ed25519" }, false, ["verify"]);
      } catch {
        return null;
      }
    })();
    _verifyKeys.set(senderDid, key);
  }
  return key;
}

export async function verifySignature(
  senderDid: string,
  sig: string,
  content: string
): Promise<boolean> {
  try {
    const publicKey = didToPublicKey(senderDid);
    const signature = unhex(sig);
    if (signature.length !== 64) return false;
    // WebCrypto when the browser has Ed25519: a native verify is about twenty
    // times cheaper than the pure-JS one below, and every message, sync row
    // and merge row pays one on the main thread. It refuses a non-canonical
    // S as noble does; the key check above is what it lacks.
    //
    // A yes from it is final: what it accepts, noble accepts. A no is not:
    // it checks without the cofactor, so a signature its own key holder made
    // with a torsion component (or from a mixed-order key) fails here but
    // passes noble below. Taking that no as final would have peers on
    // browsers without Ed25519 in WebCrypto keep rows the others refuse, and
    // a room's history split by browser. So a no falls through to noble, and
    // the accepted set is exactly noble's; only invalid signatures pay its cost.
    if (await subtleEd25519()) {
      const key = await verifyKeyFor(senderDid, publicKey);
      if (!key) return false;
      if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature as BufferSource, utf8(content) as BufferSource)) {
        return true;
      }
    }
    // `zip215: false` is load-bearing. @noble/curves defaults to ZIP215
    // (blockchain consensus) rules, which deliberately accept small-order
    // public keys: the cofactored equation [8]S*B == [8]R + [8][k]A holds for
    // ANY message when A is small order, so a did:key naming a torsion point
    // verifies an all-zero signature over arbitrary content with no private
    // key - and every peer can name that same did, so a did would stop
    // proving key possession. RFC8032/NIST186-5 rules reject small-order A
    // and non-canonical encodings, and reject nothing a real keypair emits.
    return ed25519.verify(signature, utf8(content), publicKey, {
      zip215: false,
    });
  } catch {
    return false;
  }
}

/**
 * Verify the signature on a full Message object.
 * Convenience wrapper around verifySignature.
 * Returns false if senderDid or sig are missing.
 */
export async function verifyMessage(message: Message): Promise<boolean> {
  if (!message.senderDid || !message.sig) return false;
  try {
    return await verifySignature(message.senderDid, message.sig, canonicalFor(message));
  } catch {
    // Invalid encryption descriptors are untrusted input, not verifier failures.
    return false;
  }
}

// ── X25519 key agreement ──────────────────────────────────────────────────────

/**
 * Compute a shared X25519 secret with another peer via ECDH.
 * Requires an unlocked session.
 *
 * @param theirEd25519PubKey - Peer's raw ed25519 public key (from didToPublicKey).
 */
export function computeSharedSecret(
  theirEd25519PubKey: Uint8Array<ArrayBuffer>
): Uint8Array<ArrayBuffer> {
  const { privateKey } = requireSession();
  const myX25519Priv = ed25519.utils.toMontgomerySecret(
    privateKey
  ) as Uint8Array<ArrayBuffer>;
  const theirX25519Pub = ed25519.utils.toMontgomery(
    theirEd25519PubKey
  ) as Uint8Array<ArrayBuffer>;
  const raw = x25519.getSharedSecret(myX25519Priv, theirX25519Pub);
  // Never use raw ECDH output as a key directly - hash for key separation
  // (domain tag) and to erase the curve point's algebraic structure.
  return sha256
    .create()
    .update(utf8("awful-dm-v1"))
    .update(raw)
    .digest() as Uint8Array<ArrayBuffer>;
}

// ── DM encryption / decryption ────────────────────────────────────────────────

/**
 * Encrypt a plaintext string for a recipient identified by their did:key.
 * Derives a shared X25519 secret via ECDH, then encrypts with AES-256-GCM.
 * Requires an unlocked session.
 *
 * @param plaintext    - The UTF-8 string to encrypt.
 * @param recipientDid - The recipient's did:key identifier.
 * @returns `iv` and `ct` as lowercase hex strings for wire transmission.
 */
export async function encryptForRecipient(
  plaintext: string,
  recipientDid: string
): Promise<{ iv: string; ct: string }> {
  const sharedSecret = computeSharedSecret(didToPublicKey(recipientDid));

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await crypto.subtle.importKey(
    "raw",
    sharedSecret,
    "AES-GCM",
    false,
    ["encrypt"]
  );
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    utf8(plaintext)
  );

  return { iv: hex(iv), ct: hex(new Uint8Array(ct)) };
}

/**
 * Decrypt a ciphertext produced by encryptForRecipient.
 * Derives the same shared secret from the sender's ed25519 public key.
 * Requires an unlocked session.
 *
 * @param ct        - Hex-encoded AES-GCM ciphertext.
 * @param iv        - Hex-encoded 12-byte IV.
 * @param senderDid - The sender's did:key identifier.
 */
export async function decryptFromSender(
  ct: string,
  iv: string,
  senderDid: string
): Promise<string> {
  const sharedSecret = computeSharedSecret(didToPublicKey(senderDid));

  const aesKey = await crypto.subtle.importKey(
    "raw",
    sharedSecret,
    "AES-GCM",
    false,
    ["decrypt"]
  );
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unhex(iv) },
    aesKey,
    unhex(ct)
  );

  return new TextDecoder().decode(plaintext);
}
