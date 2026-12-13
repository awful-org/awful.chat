/**
 * Model: several tabs of one profile and the one node seat (node-lock.ts).
 *
 * Each tab runs its own copy of the real module against one shared Lock
 * Manager, and uses it the way transport.svelte.ts does: connect() waits for
 * the seat, an identity lock gives it up, "Use here" claims it, and a tab
 * told to step down queues for it again.
 *
 * Run: pnpm test:tear (or ./node_modules/.bin/tear test <this file> --runs 300)
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { drain, FakeBrowser, FakeTimers } from "../tear-support/browser-fakes";

type NodeLock = typeof import("./node-lock");

const TABS = 3;
const SEAT = "awful:node";
const SOURCE = join(import.meta.dirname, "node-lock.ts");

declare global {
  // eslint-disable-next-line no-var
  var __nodeLockTabs: Record<string, unknown>;
}

/**
 * One copy of node-lock.ts per tab: the module keeps its state at module
 * level and reads `navigator`, `BroadcastChannel` and `setTimeout` as
 * globals (`clearTimeout` too), so each copy gets them shadowed with its own tab's.
 */
let copies = 0;
async function loadFor(env: unknown): Promise<NodeLock> {
  const key = `copy${copies++}`;
  (globalThis.__nodeLockTabs ??= {})[key] = env;
  const js = ts.transpileModule(readFileSync(SOURCE, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const file = join(mkdtempSync(join(tmpdir(), "node-lock-tear-")), `${key}.mjs`);
  writeFileSync(
    file,
    `const { navigator, BroadcastChannel, setTimeout, clearTimeout } = globalThis.__nodeLockTabs.${key};\n${js}`
  );
  return (await import(pathToFileURL(file).href)) as NodeLock;
}

/** A tab, as far as the seat goes: what transport.svelte.ts does with it. */
class Tab {
  /** The user is unlocked here and the tab should be running the node. */
  wants = false;
  /** The "open in another tab" notice (transportState.nodeHeldElsewhere). */
  waiting = false;
  closed = false;
  timers = new FakeTimers();
  lock!: NodeLock;

  events = {
    onWaiting: (waiting: boolean) => {
      this.waiting = waiting;
    },
    // _stepDown(): tear the node down, then connect() again to queue up.
    onRelease: () => {
      void this.lock.acquireNodeLock(this.events);
    },
  };

  connect(): void {
    this.wants = true;
    void this.lock.acquireNodeLock(this.events);
  }

  /** Identity locked: _disconnectWithoutBroadcasting(). */
  disconnect(): void {
    this.wants = false;
    this.lock.releaseNodeLock();
  }
}

interface App {
  browser: FakeBrowser;
  tabs: Tab[];
}

type Act =
  | { op: "connect"; tab: number }
  | { op: "lock"; tab: number }
  | { op: "useHere"; tab: number }
  | { op: "elapse"; tab: number }
  | { op: "close"; tab: number };

interface Snap {
  owner: string | null;
  tabs: { held: boolean; wants: boolean; waiting: boolean; closed: boolean; timers: number }[];
}

const browser = host<App, Act, null, Snap>({
  async open() {
    const b = new FakeBrowser();
    const tabs: Tab[] = [];
    for (let i = 0; i < TABS; i++) {
      const tab = new Tab();
      tab.lock = await loadFor({
        navigator: { locks: b.locks(`tab${i}`) },
        BroadcastChannel: b.channelClass(`tab${i}`),
        setTimeout: tab.timers.setTimeout,
        clearTimeout: tab.timers.clearTimeout,
      });
      tabs.push(tab);
    }
    return { browser: b, tabs };
  },
  async act(app, a) {
    const tab = app.tabs[a.tab];
    if (a.op === "connect") tab.connect();
    else if (a.op === "lock") tab.disconnect();
    else if (a.op === "useHere") tab.lock.claimNodeLock();
    else if (a.op === "elapse") tab.timers.fireAll();
    else {
      tab.closed = true;
      tab.wants = false;
      app.browser.close(`tab${a.tab}`);
    }
    await drain();
    return null;
  },
  observe: (app) => ({
    owner: app.browser.holder(SEAT),
    tabs: app.tabs.map((t) => ({
      held: !t.closed && t.lock.holdsNodeLock(),
      wants: t.wants,
      waiting: t.waiting,
      closed: t.closed,
      timers: t.timers.size,
    })),
  }),
});

export default test<Act, undefined, { browser: typeof browser }>({
  id: "node-lock",
  maxSteps: 12,
  hosts: { browser },
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];
    w.snapshots.browser.tabs.forEach((t, tab) => {
      if (t.closed) return;
      if (!t.wants) out.push(choice<Act>({ op: "connect", tab }, 6));
      if (t.wants) out.push(choice<Act>({ op: "lock", tab }, 2));
      // "Use here" is only on screen under the waiting notice.
      if (t.waiting) out.push(choice<Act>({ op: "useHere", tab }, 4));
      if (t.timers > 0) out.push(choice<Act>({ op: "elapse", tab }, 4));
      out.push(choice<Act>({ op: "close", tab }, 1));
    });
    return out;
  },
  act(w, a) {
    w.hosts.browser.send(a);
  },
  check(w) {
    const { owner, tabs } = w.snapshots.browser;
    const live = tabs.map((t, i) => ({ ...t, id: `tab${i}` })).filter((t) => !t.closed);
    const holders = live.filter((t) => t.held);

    // Two nodes with one peerId is the outage the seat exists to prevent.
    expect(holders.map((t) => t.id).length <= 1, "one-node-at-most").toEqual(true);
    // A tab that thinks it holds the seat does hold the lock, and the other
    // way round: a lock held by a tab that does not know never comes back.
    // (Two "Use here" takeovers pending in one tab once stole from each
    // other and left the tab owning a lock it thought it had lost.)
    for (const t of live) {
      expect(t.held ? owner : t.id, `held-means-lock:${t.id}`).toEqual(t.id);
      expect(owner === t.id ? t.held : true, `lock-means-held:${t.id}`).toEqual(true);
    }
    // The seat sits with a tab that runs the node, not one that is locked.
    // (A tab that locked while it waited once kept its place in the queue,
    // and a "Use here" takeover outlived the claim it was for.)
    for (const t of live) {
      if (!t.wants) expect(owner === t.id || t.held, `locked-tab-has-no-seat:${t.id}`).toEqual(false);
      if (!t.wants) expect(t.waiting, `locked-tab-not-waiting:${t.id}`).toEqual(false);
    }
    // Somebody who wants the node has it.
    if (live.some((t) => t.wants)) {
      expect(holders.length, "seat-taken-when-wanted").toEqual(1);
    }
    // A tab left without the seat says so ("open in another tab").
    for (const t of live) {
      if (t.wants && !t.held) expect(t.waiting, `waiter-is-told:${t.id}`).toEqual(true);
      if (t.held) expect(t.waiting, `holder-not-waiting:${t.id}`).toEqual(false);
    }
  },
});
