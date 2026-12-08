import { MessageType, type Message } from "$lib/types/message";

/** Messages whose text can be edited: what a person typed, nothing else. */
const EDITABLE = new Set<string>([MessageType.Text, MessageType.Reply]);

/** Longest edit kept, the same budget a message has on the way in. */
export const MAX_EDIT_LENGTH = 16_384;

export function isEditable(msg: Pick<Message, "type">): boolean {
  return EDITABLE.has(msg.type);
}

/**
 * Show each message with its author's latest edit.
 *
 * An edit is a message of its own, signed like any other, naming its target
 * in `reactionTo`. It counts only when its author is the target's author,
 * compared through `authorOf` so a row sent before the sender's binding was
 * known (peerId form) matches one sent after (DID form). Anyone else's
 * "edit" is ignored. The latest edit wins by lamport, then by id, the same
 * order the timeline uses, so every device lands on the same text.
 *
 * Messages without an edit come back as the same objects, so the rows that
 * did not change keep their identity. An edited one comes back as a copy
 * with the new content and `editedAt`; the previous copy is reused while
 * the same edit stands, for the same reason.
 */
export function applyEdits(
  messages: readonly Message[],
  authorOf: (senderId: string) => string,
  previous?: ReadonlyMap<string, Message>
): { shown: Message[]; byTarget: Map<string, Message> } {
  // Who wrote each message that can be edited. Only their edits are
  // weighed: a later "edit" from anyone else must not even displace theirs.
  const authors = new Map<string, { author: string; lamport: number }>();
  for (const m of messages) {
    if (isEditable(m)) authors.set(m.id, { author: authorOf(m.senderId), lamport: m.lamport });
  }
  const latest = new Map<string, Message>();
  for (const m of messages) {
    if (m.type !== MessageType.Edit || !m.reactionTo || typeof m.content !== "string") continue;
    const target = authors.get(m.reactionTo);
    if (!target || authorOf(m.senderId) !== target.author) continue;
    // An edit older than the message cannot be one: the author's clock had
    // already passed it when they wrote the message.
    if (m.lamport <= target.lamport) continue;
    const held = latest.get(m.reactionTo);
    if (held && (held.lamport > m.lamport || (held.lamport === m.lamport && held.id > m.id))) continue;
    latest.set(m.reactionTo, m);
  }
  const byTarget = new Map<string, Message>();
  if (latest.size === 0) return { shown: messages as Message[], byTarget };
  const shown = messages.map((m) => {
    const edit = latest.get(m.id);
    if (!edit) return m;
    const before = previous?.get(m.id);
    const content = edit.content.slice(0, MAX_EDIT_LENGTH);
    const copy =
      before &&
      before.content === content &&
      before.editedAt === edit.timestamp &&
      before.status === m.status &&
      sameRow(before, m)
        ? before
        : { ...m, content, editedAt: edit.timestamp };
    byTarget.set(m.id, copy);
    return copy;
  });
  return { shown, byTarget };
}

/** The copy was made from this very row (status aside, which is checked). */
function sameRow(copy: Message, row: Message): boolean {
  return copy.id === row.id && copy.lamport === row.lamport && copy.replyTo === row.replyTo;
}

/**
 * The message ArrowUp opens for editing: the newest one of mine that can be
 * edited, among those shown.
 */
export function latestEditable(
  shown: readonly Message[],
  isMine: (senderId: string) => boolean
): Message | null {
  for (let i = shown.length - 1; i >= 0; i--) {
    const m = shown[i];
    if (isEditable(m) && isMine(m.senderId)) return m;
  }
  return null;
}
