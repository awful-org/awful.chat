/**
 * Which messages start a group under their author's name and avatar, and
 * which run on under the one above. Kept apart from the chat view so it can be
 * tested without a DOM.
 */

/** Messages from one person this close together read as one run. */
export const GROUP_GAP_MS = 2 * 60 * 1000;

export interface GroupedMessage {
  senderId: string;
  timestamp: number;
  replyTo?: unknown;
}

/**
 * Whether `current` starts a new group: the first message, another author,
 * a gap of more than GROUP_GAP_MS, or a reply. A reply's quote sits above
 * it; without a header between them, the quote read as part of the message
 * above.
 *
 * @param authorOf The same person under any of their ids (a DID, a peer id).
 */
export function startsMessageGroup<T extends GroupedMessage>(
  current: T,
  previous: T | undefined,
  authorOf: (senderId: string) => string = (id) => id
): boolean {
  if (!previous) return true;
  if (current.replyTo) return true;
  if (authorOf(current.senderId) !== authorOf(previous.senderId)) return true;
  return Math.abs(current.timestamp - previous.timestamp) > GROUP_GAP_MS;
}
