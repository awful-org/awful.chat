import type { CallCardPayload } from "./call-card";

export interface IncomingCall {
  roomCode: string;
  did: string;
  callId: string;
}

export const incomingCall = $state<{ pending: IncomingCall | null }>({ pending: null });
let deadline: ReturnType<typeof setTimeout> | undefined;

export function dismissCallAlert(): void {
  clearTimeout(deadline);
  incomingCall.pending = null;
}

/** Live cards and call presence travel independently. Hold the invitation
 * briefly for presence, but never let duplicate starts extend the deadline. */
export function receiveCallCard(roomCode: string, did: string, card: CallCardPayload): void {
  const current = incomingCall.pending;
  if (card.phase === "end") {
    if (current?.roomCode === roomCode && current.callId === card.callId) dismissCallAlert();
    return;
  }
  if (current || !roomCode.startsWith("dm-")) return;
  incomingCall.pending = { roomCode, did, callId: card.callId };
  deadline = setTimeout(dismissCallAlert, 30_000);
}
