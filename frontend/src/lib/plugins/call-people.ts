/**
 * Who a call tile may ask about (`CallTilePeople`), read from the call
 * roster. Reactive: read inside an effect, it runs again as people join,
 * leave or drop out, and as this user opens or closes a tile.
 */
import { voiceChannelsIn } from "$lib/transport/voice-channels";
import { openTilesIn } from "./activity.svelte";
import type { CallPeople } from "./call-tiles.svelte";

export function callPeople(roomCode: string): CallPeople {
  const inCall = new Set<string>();
  // The whole room's: a tile shows in every voice channel of it.
  for (const members of voiceChannelsIn(roomCode).values()) {
    for (const { did } of members) if (did) inCall.add(did);
  }
  return { inCall, openTiles: openTilesIn(roomCode) };
}
