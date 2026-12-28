import { definePlugin, type HostApi } from "$lib/plugins/api";
import { manifest } from "./manifest";
import AppCard from "./AppCard.svelte";
import AppTile from "./AppTile.svelte";
import { forget, hasAgreed } from "./consent";
import { appUrlProblem, initialState, parseAppCommand, playing, presentPlayers, randomToken, reduce, tileActive, type AppState } from "./logic";

/** The apps this page started: its user is still around for them. */
const startedHere = new Set<string>();
/** One is being sent: its tile can come up before its id is known here. */
let starting = false;

function sayLeft(cardId: string, state: AppState, host: HostApi): void {
  if (host.selfDid() !== state.starter || state.ended || state.starterLeft) return;
  host.sendUpdate(cardId, { t: "left" }).catch((err) => console.warn("[app] could not say we left:", err));
}

export default definePlugin<AppState>({
  manifest,
  card: AppCard,
  callTile: AppTile,
  initialState,
  reduce,
  callTileActive: tileActive,
  onCallJoin: ({ cardId, cardState, host }) => {
    // Closing the page says nothing, so an app from before this visit is
    // settled here: it stays for whoever still has it open, and otherwise
    // does not come back because its starter did.
    if (!starting && !startedHere.has(cardId)) sayLeft(cardId, cardState, host);
  },
  onCallLeave: ({ cardId, cardState, host }) => sayLeft(cardId, cardState, host),
  callTileViewers: (s) => presentPlayers(s).map((p) => p.name),
  callTileActivities: (s) =>
    Object.fromEntries(presentPlayers(s).flatMap((p) => (p.game ? [[p.did, playing(p.game)]] : []))),
  callTileMenu: ({ card, cardState, host }) => [
    // The way back from "Don't show again": the notice shows next time.
    ...(cardState.origin && hasAgreed(cardState.origin)
      ? [
          {
            id: "notice",
            label: "Show the notice again",
            icon: "lucide:shield-alert",
            run: () => forget(cardState.origin),
          },
        ]
      : []),
    ...(host.selfDid() === cardState.starter && !cardState.ended
      ? [
          {
            id: "end",
            label: "End for everyone",
            icon: "lucide:circle-stop",
            danger: true,
            run: () => host.sendUpdate(card.id, { t: "end" }),
          },
        ]
      : []),
  ],
  commands: {
    app: async (args: string, host: HostApi) => {
      const parsed = parseAppCommand(args);
      if (!parsed) {
        throw new Error(
          appUrlProblem(args.trim().split(/\s/)[0] ?? "") ??
            "Use /app https://example.com, then anything the app should get (up to 256 characters).",
        );
      }
      const before = await host.cards().catch(() => []);
      starting = true;
      try {
        startedHere.add(await host.sendCard({
          url: parsed.url.href,
          sessionId: randomToken("s_"),
          salt: randomToken(),
          args: parsed.args,
        }));
      } finally {
        starting = false;
      }
      // One app at a time: the call only shows the newest anyway, so the
      // ones you started end for real instead of lingering as "running".
      // Someone else's can only be ended by them; their card says it was
      // replaced (AppCard).
      const self = host.selfDid();
      for (const c of before) {
        const state = c.state as AppState | undefined;
        if (c.senderDid === self && state && !state.ended) {
          await host.sendUpdate(c.id, { t: "end" }).catch(() => {});
        }
      }
    },
  },
});
