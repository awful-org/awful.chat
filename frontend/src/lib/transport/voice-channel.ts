/**
 * Voice channels: several calls in one room, a person in at most one.
 *
 * A voice channel is not a room of its own. The transport room, its
 * membership and its chat stay one; the audio never went through the room
 * anyway (it is the P2P mesh or the SFU). What the room carries is the
 * signalling of who is in a call, so a channel is a tag on that signalling
 * and a call is named by (roomCode, voiceChannel).
 *
 * The empty string is the DEFAULT channel: the room's original call, with
 * exactly the wire format it always had. Old app versions and DMs only ever
 * know that one.
 */

// One definition of a channel id and of the default channel, shared with
// the channel list ($lib/channels.ts). Whether an id is in a room's list is
// deliberately not asked here: any well-formed id is a valid call tag. The
// list arrives over sync like any other room state, and a call in a channel
// whose entry has not reached us yet must still connect.
import { DEFAULT_VOICE_CHANNEL, isChannelId } from "../channels";
import { isMediaEpoch } from "$lib/room-security/media-crypto";
import { MEDIA_KINDS, type MediaKind, type WireMediaPresence } from "./media-e2ee-types";
export { DEFAULT_VOICE_CHANNEL, isChannelId };

export function isVoiceChannel(value: unknown): value is string {
  return value === DEFAULT_VOICE_CHANNEL || isChannelId(value);
}

/**
 * Channels exist in group rooms only. A DM has just its one call: its call
 * cards, its "missed call" and its end-of-call bookkeeping all assume so.
 */
export function roomHasVoiceChannels(roomCode: string): boolean {
  return !roomCode.startsWith("dm-");
}

/** Which call: the room, and the voice channel within it. */
export interface CallTag {
  roomCode: string;
  voiceChannel: string;
}

export function sameCall(
  a: CallTag | null | undefined,
  b: CallTag | null | undefined
): boolean {
  return !!a && !!b && a.roomCode === b.roomCode && a.voiceChannel === b.voiceChannel;
}

/**
 * The CallPresence frame for a call (or for no call).
 *
 * The default channel keeps the old frame byte for byte: `roomCode` names the
 * room, and there is no channel field. Any other channel names its room in
 * `voiceRoomCode` instead, and leaves `roomCode` out. That is on purpose: an
 * old client reads only `inCall` and `roomCode`, and to it a frame with no
 * `roomCode` means "not in a call it can name". So somebody in a channel an
 * old client cannot join simply is not in its call, rather than a member of
 * its default call that it keeps dialling and that never answers.
 */
export function callPresenceFields(
  call: CallTag | null,
  media?: WireMediaPresence
): { inCall: boolean; roomCode?: string; voiceRoomCode?: string; voiceChannel?: string; media?: WireMediaPresence } {
  if (!call) return { inCall: false, roomCode: undefined };
  // `media` is one more field beside the ones an old client reads, and an
  // old client reads nothing else, so a frame with it means to an old
  // client exactly what the same frame without it does. Never on a leave:
  // out of a call there is nothing to announce.
  const extra = media ? { media } : {};
  if (call.voiceChannel === DEFAULT_VOICE_CHANNEL) return { inCall: true, roomCode: call.roomCode, ...extra };
  return { inCall: true, voiceRoomCode: call.roomCode, voiceChannel: call.voiceChannel, ...extra };
}

/**
 * What a CallPresence frame says about its sender's encrypted media
 * (docs/design/video-e2ee.md, "Epochs"), or null for nothing.
 *
 * `v` is the version the sender encrypts what it sends with. One below
 * MEDIA_E2EE_VERSION, or none at all, is a build that needs updating; 0 is
 * read like any other version, so the call UI can say so.
 *
 * Strict, because an epoch read here becomes a key: `v` must be a
 * non-negative integer and every epoch present a well-formed one. Anything malformed
 * counts as no announcement at all, the same as an older build's frame, so
 * a half-read field can never put one kind under a wrong epoch. Unknown
 * keys are ignored: a later version may add some.
 */
export function mediaFromPresence(frame: unknown): WireMediaPresence | null {
  if (!frame || typeof frame !== "object") return null;
  const media = (frame as Record<string, unknown>).media;
  if (!media || typeof media !== "object" || Array.isArray(media)) return null;
  const m = media as Record<string, unknown>;
  const v = m.v;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return null;
  const out: WireMediaPresence = { v };
  for (const kind of MEDIA_KINDS) {
    if (!Object.prototype.hasOwnProperty.call(m, kind)) continue;
    const epoch = m[kind];
    if (epoch === undefined) continue;
    if (!isMediaEpoch(epoch)) return null;
    out[kind] = epoch;
  }
  const counters = countersFromPresence(m.c);
  if (counters && Object.keys(counters).length) out.c = counters;
  // Malformed is no order at all, the same as an older build's frame: it
  // never costs the epochs beside it.
  if (typeof m.n === "number" && Number.isSafeInteger(m.n) && m.n >= 0) out.n = m.n;
  return out;
}

/** Largest frame counter a sender can have reached: it is 4 bytes. */
const MAX_FRAME_COUNTER = 2 ** 32;

/**
 * The `c` of a media announcement: per kind, a frame counter the sender had
 * reached. Each a non-negative integer no larger than 2^32; unknown kinds
 * ignored. Anything malformed is no counters at all - which only means a
 * floor of 0, what every stream had before counters were announced - and
 * never costs the epochs beside it.
 */
function countersFromPresence(value: unknown): Partial<Record<MediaKind, number>> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const c = value as Record<string, unknown>;
  const out: Partial<Record<MediaKind, number>> = {};
  for (const kind of MEDIA_KINDS) {
    if (!Object.prototype.hasOwnProperty.call(c, kind)) continue;
    const n = c[kind];
    if (n === undefined) continue;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > MAX_FRAME_COUNTER) return undefined;
    out[kind] = n;
  }
  return out;
}

/**
 * Which call a CallPresence frame puts its sender in, or null for none.
 *
 * Null covers leaving, and also every frame that does not name a call
 * cleanly: no room, a malformed channel id, a channel in a DM, a frame that
 * names its room both ways. Treating those as "not in a call" is what an
 * unrecognised room already got, and is what an old client makes of a
 * channel frame. Whether the sender may be in that room at all is not
 * decided here: the transport checks membership.
 */
export function callFromPresence(frame: unknown): CallTag | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Record<string, unknown>;
  if (f.inCall !== true) return null;
  if (f.voiceChannel === undefined) {
    if (f.voiceRoomCode !== undefined) return null;
    if (typeof f.roomCode !== "string" || !f.roomCode) return null;
    return { roomCode: f.roomCode, voiceChannel: DEFAULT_VOICE_CHANNEL };
  }
  // The default channel is said by leaving the field out, never by "".
  if (!isChannelId(f.voiceChannel)) return null;
  if (f.roomCode !== undefined) return null;
  if (typeof f.voiceRoomCode !== "string" || !f.voiceRoomCode) return null;
  if (!roomHasVoiceChannels(f.voiceRoomCode)) return null;
  return { roomCode: f.voiceRoomCode, voiceChannel: f.voiceChannel };
}

/** A peer's call from the two roster maps, or null if it is in none. */
export function callOfPeer(
  rooms: ReadonlyMap<string, string>,
  channels: ReadonlyMap<string, string>,
  peerId: string
): CallTag | null {
  const roomCode = rooms.get(peerId);
  if (!roomCode) return null;
  return { roomCode, voiceChannel: channels.get(peerId) ?? DEFAULT_VOICE_CHANNEL };
}

/** Everyone the roster places in this one call. */
export function peersInCall(
  rooms: ReadonlyMap<string, string>,
  channels: ReadonlyMap<string, string>,
  call: CallTag
): string[] {
  const peers: string[] = [];
  for (const [peerId, roomCode] of rooms) {
    if (roomCode !== call.roomCode) continue;
    if ((channels.get(peerId) ?? DEFAULT_VOICE_CHANNEL) === call.voiceChannel) peers.push(peerId);
  }
  return peers;
}

/**
 * Who is in each voice channel of one room: channel id -> peer ids. The
 * default channel is always there, empty or not, so the room's original call
 * has a place to be drawn; another channel appears only while somebody is in
 * it. `self` adds us to the channel we are in, when it is this room.
 */
export function voiceChannelRoster(
  rooms: ReadonlyMap<string, string>,
  channels: ReadonlyMap<string, string>,
  roomCode: string,
  self?: { peerId: string; call: CallTag | null }
): Map<string, string[]> {
  const roster = new Map<string, string[]>([[DEFAULT_VOICE_CHANNEL, []]]);
  const add = (channel: string, peerId: string) => {
    const list = roster.get(channel);
    if (list) list.push(peerId);
    else roster.set(channel, [peerId]);
  };
  if (self?.call && self.call.roomCode === roomCode) add(self.call.voiceChannel, self.peerId);
  for (const [peerId, theirRoom] of rooms) {
    if (theirRoom !== roomCode || peerId === self?.peerId) continue;
    add(channels.get(peerId) ?? DEFAULT_VOICE_CHANNEL, peerId);
  }
  return roster;
}
