/**
 * The "Don't send my voice" toggle, as every person menu offers it: a call
 * tile's, a member's in the member list, and a message author's in the chat.
 *
 * One builder so the three read as one feature: the same words, the same
 * icon, and the same rule for who gets the row. The choice itself lives in
 * voice.svelte.ts (one list, saved and merged across devices), so a toggle
 * made outside a call holds the next time you join, and one made in a call
 * reaches the live links at once.
 *
 * Pure: no transport, Svelte or DOM.
 */

import { looksLikeDid } from "$lib/identity/identity-utils";

export type VoiceWithholdAction = "withhold-voice" | "send-voice";

export interface VoiceWithholdRow {
  label: string;
  /** Lucide keys, as call-tile-menu's TileMenuIcon names them. */
  icon: "mic" | "mic-off";
  action: VoiceWithholdAction;
}

/**
 * Whether the toggle can be offered for this person: someone else, whose
 * identity is known. The list is kept by did:key, so a peer nobody can name
 * yet has nothing the choice could be remembered under.
 */
export function canWithholdVoiceFrom(
  did: string | null | undefined,
  selfDid: string | null | undefined,
): boolean {
  if (!did || !looksLikeDid(did)) return false;
  return did !== selfDid;
}

/**
 * The row for this person, or null when there is none to offer. Someone
 * already withheld always gets the way back, even if the menu could not
 * offer the choice now.
 */
export function voiceWithholdRow(
  withheld: boolean,
  canWithhold: boolean,
): VoiceWithholdRow | null {
  if (withheld) {
    return { label: "Send my voice again", icon: "mic", action: "send-voice" };
  }
  if (!canWithhold) return null;
  return { label: "Don't send my voice", icon: "mic-off", action: "withhold-voice" };
}

/** What the row's tooltip says, outside the call stage. */
export function voiceWithholdTip(withheld: boolean): string {
  return withheld
    ? "They hear you in calls again"
    : "They get none of your voice in calls, now and the next time you join. Everyone else still hears you.";
}
