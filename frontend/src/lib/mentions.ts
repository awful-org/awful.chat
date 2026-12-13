/**
 * Mention token handling for @-mentions in chat.
 *
 * Wire format: mentions live inside msg.content as tokens `@[<did>]`, e.g.
 * `@[did:key:z6Mk...]`. Content is covered by message signature, so mentions
 * are tamper-proof.
 *
 * `@[all]` is the room-wide mention: it pings every member. A client that
 * predates it reads "all" as a DID it has no name for and shows the first 12
 * characters of it - "@all" - so the chip still reads right there; it just
 * does not ping.
 */

/** The token body of the room-wide mention: `@[all]` on the wire. */
export const ALL_MENTION = "all";

export interface DraftOptions {
  /** Treat a typed `@all` as the room-wide mention. Off in DMs. */
  all?: boolean;
}

/** One run of draft text, tagged with the DID when it is a real mention. */
export interface DraftSegment {
  /** The text exactly as it appears in the draft (mentions keep their `@`). */
  text: string;
  /** DID for a recorded mention, `null` for plain text. */
  did: string | null;
}

/**
 * Split a draft into plain-text and mention runs.
 *
 * This is the single place that decides which `@Name` in a draft is a real
 * mention. Both the wire serializer and the composer's highlight read it, so
 * what the user sees highlighted is exactly what gets signed as `@[did]` -
 * they cannot drift apart.
 *
 * Only names the user picked from the mention popup count. Hand-typed
 * `@Charlie` stays literal text, and `@Alice-bot` does not match `Alice`.
 *
 * @param content The draft with human-readable names
 * @param nameToDidMap Map from display names to DIDs
 * @returns The draft split into consecutive segments (concatenating `text`
 *   reproduces `content` exactly)
 */
export function segmentDraft(
  content: string,
  nameToDidMap: ReadonlyMap<string, string>,
  options: DraftOptions = {}
): DraftSegment[] {
  if (!content) return [];

  // `@all` is the one name that counts when typed by hand, as on Discord: it
  // is fixed, so there is nothing to pick. A member really named "all" who
  // was picked from the popup keeps the name.
  const typedAll = !!options.all && !nameToDidMap.has(ALL_MENTION);
  const map = typedAll
    ? new Map([...nameToDidMap, [ALL_MENTION, ALL_MENTION]])
    : nameToDidMap;

  // Longest name first: a JS alternation takes the first branch that matches
  // at a position, so this order IS the collision precedence. With both "Ana"
  // and "Anna" recorded, "@Anna" must not resolve to "Ana".
  const names = Array.from(map.keys()).sort(
    (a, b) => b.length - a.length
  );
  if (names.length === 0) return [{ text: content, did: null }];

  // The trailing guard keeps "@Alice-bot" and "@Alices" literal.
  const pattern = new RegExp(
    `@(?:${names.map(escapeRegex).join("|")})(?![\\w-])`,
    "g"
  );

  const segments: DraftSegment[] = [];
  let cursor = 0;

  for (const match of content.matchAll(pattern)) {
    const did = map.get(match[0].slice(1));
    if (did === undefined) continue;
    // A typed @all has to start a word: "me@all.example" is an address.
    if (typedAll && did === ALL_MENTION && match.index > 0 && !/\s/.test(content[match.index - 1])) {
      continue;
    }
    if (match.index > cursor) {
      segments.push({ text: content.slice(cursor, match.index), did: null });
    }
    segments.push({ text: match[0], did });
    cursor = match.index + match[0].length;
  }

  if (cursor < content.length) {
    segments.push({ text: content.slice(cursor), did: null });
  }

  return segments;
}

/**
 * Replace all recorded @Name mentions with @[did] tokens in content.
 * Unrecorded @something text is left untouched.
 *
 * @param content The message content with human-readable names
 * @param nameToDidMap Map from display names to DIDs
 * @returns Content with @Name replaced by @[did] tokens
 */
export function serialize(
  content: string,
  nameToDidMap: ReadonlyMap<string, string>,
  options: DraftOptions = {}
): string {
  return segmentDraft(content, nameToDidMap, options)
    .map((segment) =>
      segment.did === null ? segment.text : `@[${segment.did}]`
    )
    .join("");
}

/**
 * Convert @[did] tokens in content to human-readable @Name mentions.
 * Resolves current display names at render time for rename-proof display.
 *
 * @param content The message content with @[did] tokens
 * @param resolveName Function to resolve a DID to its display name
 * @returns Content with @[did] tokens replaced by mention chips (as HTML)
 */
export function humanize(
  content: string,
  resolveName: (did: string) => string
): string {
  // Same reason as escapeHtml's coercion, one level up: `content` is a
  // TypeScript claim about a JSON.parse result, so a peer can send a number or
  // an object and it still signs and verifies. `.replace` on those throws, and
  // callers run on paths where one throw loses the message - the DM receive
  // path's only handler is .catch(console.error), so the throw skips the
  // append and the DM stays invisible until reload.
  if (typeof content !== "string") return "";
  // Match @[did] tokens
  // Allow any characters inside the brackets that are valid in a DID
  return content.replace(/@\[([^\[\]]+)\]/g, (match, did) => {
    // Names are PEER-CONTROLLED and this string ends up inside {@html}:
    // escaping here is what stands between a nickname like
    // "<img onerror=...>" and script execution in every viewer.
    const name = escapeHtml(resolveName(did));
    return `<span class="font-medium text-primary">@${name}</span>`;
  });
}

/**
 * One emoji as the eye sees it: a flag, a keycap, or a pictograph with its
 * skin tone, variation selector, tag sequence and ZWJ joins - so a family or a
 * profession stays ONE span and scales as one glyph.
 *
 * Only what draws as an emoji: Emoji_Presentation, or a text-default symbol
 * explicitly asked for with U+FE0F. A bare (c), (R) or TM stays text-sized, as
 * does a digit.
 */
const EMOJI_PART = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}️)(?:\p{Emoji_Modifier}|️)?[\u{E0020}-\u{E007F}]*`;
const EMOJI = String.raw`\p{Regional_Indicator}{2}|[#*0-9]️?⃣|${EMOJI_PART}(?:‍(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\p{Emoji_Modifier}|️)?)*`;

const EMOJI_RE = new RegExp(EMOJI, "gu");

/** Wrap every emoji in already-escaped text for a size of its own. */
export function wrapEmoji(escaped: string): string {
  return escaped.replace(EMOJI_RE, (m) => `<span class="emoji">${m}</span>`);
}

/**
 * Convert @[did] tokens in content to human-readable @Name mentions as plain text.
 * Used for previews and notifications where HTML is not appropriate.
 * Resolves current display names at render time for rename-proof display.
 *
 * @param content The message content with @[did] tokens
 * @param resolveName Function to resolve a DID to its display name
 * @returns Content with @[did] tokens replaced by plain text @Name
 */
export function humanizeMentions(
  content: string,
  resolveName: (did: string) => string
): string {
  // Non-string content is treated as empty here for the same reason as in
  // humanize above: this is the notification-body path, and on DM receive a
  // throw here skips the rest of the delivery bookkeeping.
  if (typeof content !== "string") return "";
  // Match @[did] tokens
  return content.replace(/@\[([^\[\]]+)\]/g, (match, did) => {
    const name = resolveName(did);
    return `@${name}`;
  });
}

/** Every token body in content: DIDs, and `all` for the room-wide mention. */
function mentionTargets(content: string): Set<string> {
  if (typeof content !== "string") return new Set();
  return new Set(Array.from(content.matchAll(/@\[([^\[\]]+)\]/g), (m) => m[1]));
}

/** True when content carries the room-wide `@[all]` mention. */
export function mentionsAll(content: string): boolean {
  return mentionTargets(content).has(ALL_MENTION);
}

/**
 * Check if content pings the given DID(s): by name, or through `@[all]`.
 * Compares against both DID forms for compatibility.
 *
 * Who sent it is the caller's business: your own `@all` does not ping you,
 * and only the caller knows the sender.
 *
 * @param content The message content
 * @param selfDids One or more DIDs to check against (typically identity did + transport selfId)
 * @param includeAll Count `@[all]` as mentioning you (default true)
 * @returns true if any of the selfDids are mentioned in content
 */
export function mentionsMe(content: string, selfDids: string[], includeAll = true): boolean {
  const targets = mentionTargets(content);
  if (includeAll && targets.has(ALL_MENTION)) return true;
  return selfDids.some((did) => targets.has(did));
}

/** One offerable mention target. */
export interface MentionCandidate {
  did: string;
  name: string;
  /** Connected right now. Offline members are still offerable. */
  online: boolean;
  /** The room-wide `@all` entry rather than a member. */
  all?: boolean;
}

/** The popup entry for `@all`. */
export const ALL_CANDIDATE: MentionCandidate = {
  did: ALL_MENTION,
  name: ALL_MENTION,
  online: true,
  all: true,
};

export interface MentionCandidateInput {
  /** Undefined in rooms; null while a DM's participant is unresolved. */
  dmPeerId?: string | null;
  /** The room roster, as DIDs. Includes members who are not connected. */
  roomUsers: readonly string[];
  /** Live transport peer ids. */
  peers: readonly string[];
  /** Resolves a peer id or DID to its canonical DID. */
  toDid: (id: string) => string;
  /** Known display name for a DID or peer id, if any. */
  nameOf: (id: string) => string | undefined;
  /** Every id that means "me", so you are never offered yourself. */
  selfIds: readonly string[];
}

/**
 * Build the list of people a draft can mention.
 *
 * Sourced from the room ROSTER, not from live connections. Offering only
 * connected peers meant an offline member never appeared, so their name-to-DID
 * pair never reached the draft map, so `serialize` left the text as a literal
 * `@Name` and `mentionsMe` was false forever: you could not mention somebody who
 * was away, which is when a mention matters most.
 *
 * A member with no known name is dropped. The caller's fallback would be a DID
 * fragment, and `@did:key:z6Mk` is not a mention anybody means to type.
 */
export function buildMentionCandidates(
  input: MentionCandidateInput,
): MentionCandidate[] {
  const { roomUsers, peers, toDid, nameOf, selfIds } = input;
  const mine = new Set(selfIds.filter(Boolean));
  const onlineDids = new Set(peers.map(toDid));
  const seen = new Set<string>();
  const out: MentionCandidate[] = [];

  // A DM shares the transport with rooms. Live peers determine presence,
  // but neither they nor the last room's roster define its participants.
  const candidates = input.dmPeerId === undefined
    ? [...roomUsers, ...peers]
    : [input.dmPeerId];
  for (const raw of candidates) {
    if (!raw || mine.has(raw)) continue;
    const did = toDid(raw);
    if (!did || mine.has(did) || seen.has(did)) continue;
    const name = nameOf(did) ?? nameOf(raw);
    if (!name) continue;
    seen.add(did);
    out.push({ did, name, online: onlineDids.has(did) });
  }

  // People who can answer now come first, then alphabetical, so the list does
  // not reshuffle under the cursor as connections come and go mid-type.
  out.sort(
    (a, b) =>
      Number(b.online) - Number(a.online) || a.name.localeCompare(b.name),
  );
  return out;
}

/**
 * Filter the mention popup and put the most useful match first. A prefix is
 * stronger evidence of intent than a substring elsewhere in the name: @re
 * means "renger" before "jubarex", even when Jubarex is online and Renger
 * is not. Online state and alphabetical order break ties within each tier.
 */
export function filterMentionCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
): MentionCandidate[] {
  const lower = query.toLowerCase();
  // A bare "@" lists everyone, `@all` last: Enter on it picks a person.
  if (!lower) return [...candidates.filter((c) => !c.all), ...candidates.filter((c) => c.all)];
  // `@all` leads only once typed out in full, and matches only by prefix.
  // Short of that it goes last: "@a" + Enter means Alice or Carla, never a
  // ping to everyone.
  const rank = (c: MentionCandidate) => (!c.all ? 1 : c.name === lower ? 2 : 0);
  return candidates
    .filter((candidate) =>
      candidate.all
        ? candidate.name.startsWith(lower)
        : candidate.name.toLowerCase().includes(lower))
    .sort((a, b) => {
      const aPrefix = a.name.toLowerCase().startsWith(lower);
      const bPrefix = b.name.toLowerCase().startsWith(lower);
      return rank(b) - rank(a) ||
        Number(bPrefix) - Number(aPrefix) ||
        Number(b.online) - Number(a.online) ||
        a.name.localeCompare(b.name);
    });
}

/**
 * Escape special regex characters in a string.
 * Used to safely include user-provided names in regex patterns.
 *
 * @param str The string to escape
 * @returns The escaped string safe for use in regex
 */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeHtml(str: unknown): string {
  // Coerced, not assumed: display names come off the wire with no runtime type
  // check, so resolveName can hand back a number or an object. `.replace` on
  // those throws, and this is the {@html} mention path - one malformed profile
  // would kill the render of every message that mentions it.
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
