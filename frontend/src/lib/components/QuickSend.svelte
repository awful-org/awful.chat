<script lang="ts">
  /**
   * /qs - the whole page. No sidebar, no chat, no identity: what the code
   * names is a swarm that exists for as long as somebody in it holds the
   * file. Everyone who finishes one serves it on, so "the sender" stops
   * being a role after the first delivery.
   */
  import { onDestroy, onMount } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import QRCode from "qrcode";
  import { Check, Copy, Download, Hash, Loader2, QrCode, Upload, UserPlus, Users, X } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import ShortCodeLimits from "./ShortCodeLimits.svelte";
  import FrescoBackdrop from "../../landing/FrescoBackdrop.svelte";
  import { formatSize } from "$lib/utils";
  import type { FileDescriptor } from "$lib/transport/types";
  import type { RoomSecret } from "$lib/room-security/keys";
  import { parsePairingCode } from "$lib/room-security/pairing-code";
  import { formatTimeLeft, formatTransferRate } from "$lib/quick/transfer-format";
  import { joinInvitationPairing } from "$lib/invite-pairing";
  import {
    cancelShortCode,
    hostShortCode,
    liveShortCode,
    shortCodeOutcome,
  } from "$lib/short-codes.svelte";
  import {
    acceptFile,
    declineFile,
    hasPendingHandover,
    isOfferBeingDownloaded,
    offerFiles,
    quickSend,
    removeOfferedFile,
    quickSendLink,
    setQuickSendMode,
    startQuickSend,
    stopQuickSend,
  } from "$lib/quick/quick-send.svelte";

  let copied = $state(false);
  let dragging = $state(false);
  let showQr = $state(false);
  let qr = $state("");
  let showHow = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let showShort = $state(false);
  let makingShort = $state(false);
  let shortError = $state("");
  let typedCode = $state("");
  let joining = $state<AbortController | null>(null);
  let joinError = $state("");
  let now = $state(Date.now());
  /** Offers this page asked for, so Accept turns into progress at once. */
  const asked = new SvelteSet<string>();

  const link = $derived(quickSend.code ? quickSendLink(quickSend.code) : "");
  const shownLink = $derived(link.replace(/^https?:\/\//, ""));
  const alone = $derived(quickSend.peers === 0);
  /** A download of ours still moving, which closing the tab would destroy. */
  const busy = $derived(
    [...quickSend.transfers.values()].some((t) => t.status === "downloading")
  );
  const pending = $derived(quickSend.incoming.filter(isPending));
  const secret = $derived(quickSend.code as RoomSecret);
  const short = $derived(quickSend.code ? liveShortCode(secret) : null);
  const shortEnded = $derived(quickSend.code ? shortCodeOutcome(secret) : null);
  const shortLeft = $derived.by(() => {
    const s = Math.max(0, Math.ceil(((short?.expiresAt ?? 0) - now) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  });
  /** A page nobody has used yet: where someone arriving with a code starts. */
  const fresh = $derived(
    alone && !quickSend.offered.length && !quickSend.incoming.length && !quickSend.preparing.length
  );

  // A short code answers for this room only while the room is open here.
  $effect(() => {
    const code = quickSend.code as RoomSecret;
    if (!code) return;
    return () => {
      cancelShortCode(code);
      showShort = false;
      shortError = "";
    };
  });

  // A one-time link that has delivered reaches nothing; neither may its code.
  $effect(() => {
    if (quickSend.status === "closed" && quickSend.code) cancelShortCode(quickSend.code as RoomSecret);
  });

  $effect(() => {
    if (!short) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  /** Download speed per file, smoothed, from how fast its progress moves. */
  const samples = new Map<string, { at: number; bytes: number; rate: number }>();
  let speeds = $state<Record<string, number>>({});
  $effect(() => {
    const at = performance.now();
    const next: Record<string, number> = {};
    // A declined or removed file leaves the map without passing through a
    // status that would have cleared its sample.
    for (const hash of samples.keys()) if (!quickSend.transfers.has(hash)) samples.delete(hash);
    for (const [hash, t] of quickSend.transfers) {
      if (t.status !== "downloading" || t.finishing) { samples.delete(hash); continue; }
      const bytes = (t.progress ?? 0) * t.size;
      const prev = samples.get(hash);
      if (!prev) { samples.set(hash, { at, bytes, rate: 0 }); continue; }
      const seconds = (at - prev.at) / 1000;
      if (seconds >= 0.5) {
        const rate = Math.max(0, (bytes - prev.bytes) / seconds);
        prev.rate = prev.rate ? prev.rate * 0.7 + rate * 0.3 : rate;
        prev.at = at;
        prev.bytes = bytes;
      }
      if (prev.rate) next[hash] = prev.rate;
    }
    speeds = next;
  });

  $effect(() => {
    if (!showQr || !link) { qr = ""; return; }
    let current = true;
    void QRCode.toDataURL(link, { width: 280, margin: 2 })
      .then((image) => { if (current) qr = image; })
      .catch(() => {});
    return () => { current = false; };
  });

  onMount(() => {
    void start();
    // A pasted link arrives as a hash change on an already-open page.
    const onHash = () => void start();
    const onHide = () => stopQuickSend();
    window.addEventListener("hashchange", onHash);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("pagehide", onHide);
    };
  });

  onDestroy(() => {
    joining?.abort();
    stopQuickSend();
  });

  /** Bumped by every start, so a superseded one does not carry on. */
  let starts = 0;

  async function start() {
    const run = ++starts;
    const fromLink = window.location.hash.slice(1);
    asked.clear();
    // Whatever this page arrives at now wins over a code still being traded.
    joining?.abort();
    joining = null;
    joinError = "";
    // `/qs#k5t-8r5`: a short code, which has to be traded for the room first.
    if (fromLink && parsePairingCode(fromLink)) {
      history.replaceState(history.state, "", "/qs");
      stopQuickSend();
      typedCode = fromLink;
      if ((await redeem(fromLink)) || run !== starts) return;
      await startQuickSend();
      if (quickSend.code) history.replaceState(history.state, "", `/qs#${quickSend.code}`);
      return;
    }
    await startQuickSend(fromLink || undefined);
    // The code IS the secret, so it lives in the fragment and never in the
    // path - same reasoning as room invites, see App.svelte. Writing it back
    // makes the address bar the link to share, and survives a reload.
    if (!fromLink && quickSend.code) {
      history.replaceState(history.state, "", `/qs#${quickSend.code}`);
    }
  }

  async function newShortCode(limits: { uses: number; ttlMs: number }) {
    if (makingShort || !quickSend.code) return;
    const wanted = secret;
    makingShort = true;
    shortError = "";
    try {
      await hostShortCode(wanted, limits);
      // The room changed while the code was being made: the cleanup that
      // cancels this room's codes ran before this one existed.
      if (quickSend.code !== wanted || quickSend.status !== "ready") cancelShortCode(wanted);
    } catch {
      if (quickSend.code === wanted) shortError = "Couldn't get a short code right now. Try again, or use the link.";
    } finally {
      makingShort = false;
    }
  }

  /**
   * Trade a short code for the room it stands for, then join that room. The
   * room secret lands in the fragment, the same as following the full link.
   */
  async function redeem(code: string): Promise<boolean> {
    if (!parsePairingCode(code)) {
      joinError = "Codes look like k5t-8r5.";
      return false;
    }
    joining?.abort();
    const controller = new AbortController();
    joining = controller;
    joinError = "";
    try {
      const room = await joinInvitationPairing(code, controller.signal);
      if (joining !== controller) return false;
      typedCode = "";
      // Replace, not push: Back must not rejoin the room this page left.
      history.replaceState(history.state, "", `/qs#${room}`);
      void start();
      return true;
    } catch (err) {
      if (joining !== controller) return false;
      joinError = err instanceof Error && !controller.signal.aborted
        ? err.message
        : "That code didn't work. Ask for a new one.";
      return false;
    } finally {
      if (joining === controller) joining = null;
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // Clipboard denied: the address bar already holds the same link.
    }
  }

  async function take(list: FileList | null) {
    if (!list?.length) return;
    await offerFiles([...list]);
    if (input) input.value = ""; // so the same file can be picked twice
  }

  function hasFiles(e: DragEvent): boolean {
    return !!e.dataTransfer?.types.includes("Files");
  }

  // Any file dragged over the page is caught, whatever the state: left to
  // the browser, a drop opens the file and navigates away from the session.
  function onDragOver(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging = quickSend.status === "ready";
    if (!dragging && e.dataTransfer) e.dataTransfer.dropEffect = "none";
  }

  function onDragLeave(e: DragEvent) {
    // Leaving for a child is not leaving the page.
    if (!e.relatedTarget) dragging = false;
  }

  function onDrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging = false;
    if (quickSend.status === "ready") void take(e.dataTransfer?.files ?? null);
  }

  function isPending(file: FileDescriptor): boolean {
    if (asked.has(file.infoHash)) return false;
    const t = quickSend.transfers.get(file.infoHash);
    return !t?.blobURL && t?.status !== "downloading" && t?.status !== "failed";
  }

  function accept(file: FileDescriptor, retry = false) {
    asked.add(file.infoHash);
    acceptFile(file.infoHash, retry);
  }

  function acceptAll() {
    for (const file of pending) accept(file);
  }

  function decline(file: FileDescriptor) {
    asked.delete(file.infoHash);
    void declineFile(file.infoHash);
  }

  function leave() {
    // pagehide tears the session down; beforeunload asks first if a
    // download is still running, in either direction.
    window.location.assign("/");
  }

  const peopleText = $derived(
    alone ? "Just you" : `${quickSend.peers + 1} in the room`
  );
  const claimed = $derived(quickSend.isHost && hasPendingHandover());

  function yoursStatus(file: FileDescriptor): string {
    const t = quickSend.transfers.get(file.infoHash);
    // The seeder set counts this device too.
    const others = Math.max(0, (t?.seeders ?? 0) - 1);
    if (claimed) return "Reserved for one recipient";
    if (alone) return "Offered · waiting for someone to join";
    if (others >= quickSend.peers) return "Everyone here has it";
    // Only people who share it on announce it, so no announcement is not proof
    // that nobody has it (Save-Data receivers never announce).
    const parts = [others ? `${others} of ${quickSend.peers} have it` : "Offered"];
    if (t?.peers) parts.push(`${t.peers} connected`);
    return parts.join(" · ");
  }

  function preparationStatus(file: {
    phase: "encrypting" | "hashing" | "caching";
    progress: number;
  }): string {
    const phase = file.phase === "encrypting" ? "Encrypting"
      : file.phase === "hashing" ? "Hashing" : "Saving to browser";
    return `${Math.round(file.progress * 100)}% · ${phase}`;
  }

  function downloadStatus(file: FileDescriptor): string {
    const t = quickSend.transfers.get(file.infoHash);
    if (t?.finishing) return "Finishing · verifying and saving…";
    if (t?.status !== "downloading") return "Connecting…";
    const progress = t.progress ?? 0;
    const parts = [`${Math.round(progress * 100)}%`];
    const rate = speeds[file.infoHash];
    if (rate) {
      parts.push(formatTransferRate(rate));
      const left = (file.size * (1 - progress)) / rate;
      parts.push(formatTimeLeft(left));
    }
    return parts.join(" · ");
  }
</script>

<!-- On the window, not the page: the dialogs render outside it. -->
<svelte:window
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
  onbeforeunload={(e) => {
    if (!busy && !isOfferBeingDownloaded()) return;
    e.preventDefault();
    return "";
  }}
/>

<div
  class="fresco-page relative min-h-dvh overflow-y-auto bg-background text-foreground font-mono text-[13px] px-4 pb-8 sm:pb-12"
  style="padding-top: calc(var(--art-h) * 0.74 - 20px)"
>
  <!-- A file handed from one person to another: the fingers touching. -->
  <FrescoBackdrop />
  <input
    bind:this={input}
    type="file"
    multiple
    class="hidden"
    onchange={(e) => void take(e.currentTarget.files)}
  />

  <main
    class="relative mx-auto max-w-[860px] rounded-xl border bg-card text-card-foreground overflow-hidden transition-colors {dragging
      ? 'border-primary'
      : 'border-border'}"
  >
    <header class="px-6 py-5 flex flex-col gap-3.5 border-b border-border">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h1 class="display-title flex items-center gap-3">
          <span
            class="size-2 rounded-full {quickSend.status === 'ready' && !alone
              ? 'bg-primary'
              : 'bg-muted-foreground'}"
          ></span>
          Quick send
        </h1>
        {#if quickSend.status === "ready"}
          <!-- Baseline, not center: centered boxes only line up the ink in
               fonts with balanced line metrics, and the mono fallback differs
               per platform. At 12px the icon is as tall as the letters; the
               1px nudge puts its ink, not its box, on the baseline. -->
          <span class="text-xs text-muted-foreground flex items-baseline gap-1.5">
            <Users class="size-3 shrink-0 relative top-px" />
            {peopleText}{quickSend.heardMode === "once" ? " · one-time link" : ""}
          </span>
        {/if}
      </div>

      {#if quickSend.status === "ready"}
        <div class="flex flex-wrap gap-2">
          <span
            class="w-full sm:w-auto sm:flex-1 min-w-0 rounded-lg border border-input dark:bg-input/30 px-3 py-2.5 text-muted-foreground truncate select-all"
            title={link}>{shownLink}</span
          >
          <Button
            variant={alone ? "default" : "outline"}
            class="h-11 flex-1 sm:flex-none font-mono text-xs"
            onclick={copyLink}
          >
            {#if copied}
              <Check class="size-3.5" /> Copied
            {:else}
              <Copy class="size-3.5" /> Copy link
            {/if}
          </Button>
          <Button
            variant="outline"
            class="h-11 shrink-0 font-mono text-xs"
            aria-haspopup="dialog"
            onclick={() => (showShort = true)}
          >
            <Hash class="size-3.5" /> Short code
          </Button>
          <Button
            variant="outline"
            size="icon"
            class="size-11 shrink-0"
            aria-label="Show QR code"
            aria-haspopup="dialog"
            onclick={() => (showQr = true)}
          >
            <QrCode class="size-4" />
          </Button>
        </div>
        {#if claimed}
          <div role="status" class="space-y-1 text-xs leading-relaxed">
            <p class="font-medium">One recipient has claimed this link. Delivery isn’t confirmed yet.</p>
            <p class="text-muted-foreground">
              They can retry in the same tab. If they reload or close it, leave this room
              and open Quick send again to share a new link.
            </p>
          </div>
        {:else if fresh}
          <form
            autocomplete="off"
            class="flex flex-wrap items-center gap-x-3 gap-y-2"
            onsubmit={(e) => {
              e.preventDefault();
              void redeem(typedCode);
            }}
          >
            <label for="qs-code" class="text-xs text-muted-foreground">
              Have a code from another device?
            </label>
            <div class="flex flex-1 min-w-56 gap-2">
              <input
                id="qs-code"
                bind:value={typedCode}
                placeholder="k5t-8r5"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                enterkeyhint="go"
                maxlength="12"
                disabled={!!joining}
                class="flex-1 min-w-0 h-11 rounded-lg border border-input bg-transparent dark:bg-input/30 px-3 tracking-widest placeholder:text-muted-foreground/60 disabled:opacity-60"
              />
              <Button
                type="submit"
                variant="secondary"
                class="h-11 font-mono"
                disabled={!!joining || !typedCode.trim()}
              >
                {#if joining}
                  <Loader2 class="size-3.5 animate-spin" /> Joining
                {:else}
                  Join
                {/if}
              </Button>
            </div>
          </form>
        {/if}
      {/if}
      {#if joinError}
        <p class="text-xs text-destructive" role="alert">{joinError}</p>
      {/if}
    </header>

    {#if quickSend.status === "connecting" || quickSend.status === "idle"}
      <p class="px-6 py-8 text-xs text-muted-foreground flex items-center gap-2">
        <Loader2 class="size-3.5 animate-spin" />
        {joining ? "Joining with the code… keep the other device on the page" : "Connecting…"}
      </p>
    {:else if quickSend.status === "failed"}
      <div class="px-6 py-6 space-y-3">
        <p class="text-xs text-destructive">
          {quickSend.error ?? "Could not connect."}
        </p>
        <Button variant="outline" size="sm" class="font-mono" onclick={() => void start()}>
          Try again
        </Button>
      </div>
    {:else if quickSend.status === "closed"}
      <div class="px-6 py-6 space-y-2">
        <p class="text-sm">Delivered · this link is closed.</p>
        <p class="text-xs text-muted-foreground leading-relaxed">
          Somebody has the whole file, so nothing more is served from here and
          the link no longer reaches anything. Whoever received it still has
          it - a one-time link limits who can fetch it from you, not what they
          do with it afterwards.
        </p>
      </div>
    {:else}
      {#if quickSend.error}
        <p class="px-6 pt-4 text-xs text-destructive" role="alert">{quickSend.error}</p>
      {/if}

      <div class="grid md:grid-cols-2">
        <section
          class="min-w-0 px-6 pt-5 pb-6 flex flex-col gap-2.5 border-b md:border-b-0 md:border-r border-border"
          aria-labelledby="qs-yours"
        >
          <div class="flex items-center justify-between min-h-7">
            <h2 id="qs-yours" class="text-xs font-medium text-muted-foreground">Yours</h2>
            {#if quickSend.offered.length}
              <span class="text-xs text-muted-foreground">{quickSend.offered.length} offered</span>
            {/if}
          </div>

          {#if !quickSend.offered.length && !quickSend.preparing.length}
            <div
              class="flex-1 min-h-48 rounded-[10px] border border-dashed px-4 py-7 flex flex-col items-center justify-center gap-2.5 text-center transition-colors {dragging
                ? 'border-primary bg-primary/5'
                : 'border-input'}"
            >
              <Upload class="size-5.5 text-muted-foreground" />
              <span class="text-muted-foreground">Drop files here, or</span>
              <Button variant="secondary" class="h-11 font-mono" onclick={() => input?.click()}>
                Choose files
              </Button>
            </div>
          {/if}

          {#each quickSend.preparing as file (file.id)}
            <div class="flex items-center gap-2.5 rounded-lg border border-border px-3 py-2.5" aria-live="polite">
              <div class="flex-1 min-w-0 flex flex-col gap-1.5">
                <div class="flex justify-between gap-2">
                  <span class="truncate">{file.filename}</span>
                  <span class="text-xs text-muted-foreground shrink-0">{formatSize(file.size)}</span>
                </div>
                <div
                  class="h-[3px] rounded-sm bg-muted overflow-hidden"
                  role="progressbar"
                  aria-label="Preparing {file.filename}"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(file.progress * 100)}
                >
                  <div
                    class="h-full bg-primary transition-[width]"
                    style="width: {Math.round(file.progress * 100)}%"
                  ></div>
                </div>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {preparationStatus(file)}
                </span>
              </div>
              <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
            </div>
          {/each}

          {#each quickSend.offered as file (file.infoHash)}
            <div class="flex items-center gap-2.5 rounded-lg border border-border px-3 py-2.5">
              <div class="flex-1 min-w-0 flex flex-col gap-1.5">
                <div class="flex justify-between gap-2">
                  <span class="truncate">{file.filename}</span>
                  <span class="text-xs text-muted-foreground shrink-0">{formatSize(file.size)}</span>
                </div>
                <span class="text-xs text-muted-foreground truncate">{yoursStatus(file)}</span>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                class="shrink-0 text-muted-foreground"
                aria-label="Stop offering {file.filename}"
                title="Stop offering it and delete the cached copy"
                onclick={() => void removeOfferedFile(file.infoHash)}
              >
                <X class="size-3.5" />
              </Button>
            </div>
          {/each}

          {#if quickSend.offered.length || quickSend.preparing.length}
            <button
              type="button"
              class="min-h-11 rounded-lg border border-dashed text-xs text-muted-foreground hover:text-foreground hover:border-ring transition-colors cursor-pointer {dragging
                ? 'border-primary bg-primary/5'
                : 'border-input'}"
              onclick={() => input?.click()}
            >
              + Add more, or drop files anywhere
            </button>
          {/if}
        </section>

        <section class="min-w-0 px-6 pt-5 pb-6 flex flex-col gap-2.5" aria-labelledby="qs-offered">
          <div class="flex items-center justify-between min-h-7">
            <h2 id="qs-offered" class="text-xs font-medium text-muted-foreground flex items-center gap-2">
              Offered to you
              {#if pending.length}
                <span
                  class="text-[11px] font-bold rounded-full px-1.5 bg-primary text-primary-foreground"
                  aria-label="{pending.length} waiting">{pending.length}</span
                >
              {/if}
            </h2>
            {#if pending.length > 1}
              <button
                type="button"
                class="text-xs text-primary py-1 cursor-pointer hover:underline underline-offset-4"
                onclick={acceptAll}
              >
                Accept all
              </button>
            {/if}
          </div>

          {#if !quickSend.incoming.length}
            <div class="flex-1 min-h-48 rounded-[10px] border border-border px-4 py-7 flex flex-col items-center justify-center gap-2.5 text-center">
              <UserPlus class="size-5.5 text-muted-foreground" />
              {#if alone}
                <span>Nobody else is here yet</span>
                <span class="text-xs text-muted-foreground max-w-64">
                  Send them the link. When someone joins and shares, it shows up here.
                </span>
              {:else}
                <span>Nothing offered yet</span>
              {/if}
            </div>
          {/if}

          {#each quickSend.incoming as file (file.infoHash)}
            {@const transfer = quickSend.transfers.get(file.infoHash)}
            {@const waiting = isPending(file)}
            <div
              class="flex items-center gap-2.5 rounded-lg border px-3 py-2.5 {waiting
                ? 'border-input bg-muted/40'
                : 'border-border'}"
            >
              <div class="flex-1 min-w-0 flex flex-col gap-1.5">
                <div class="flex justify-between gap-2">
                  <span class="truncate">{file.filename}</span>
                  <span class="text-xs text-muted-foreground shrink-0">{formatSize(file.size)}</span>
                </div>
                {#if !waiting && transfer?.status !== "failed"}
                  <div class="h-[3px] rounded-sm bg-muted overflow-hidden">
                    <div
                      class="h-full bg-primary transition-[width]"
                      style="width: {transfer?.blobURL ? 100 : Math.round((transfer?.progress ?? 0) * 100)}%"
                    ></div>
                  </div>
                {/if}
                {#if transfer?.status === "failed"}
                  <span class="text-xs text-destructive">{transfer.error ?? "Transfer failed."}</span>
                {:else if transfer?.blobURL}
                  <span class="text-xs text-muted-foreground">
                    Done{transfer.seeding ? " · sharing it on" : ""}
                  </span>
                {:else if waiting}
                  <span class="text-xs text-muted-foreground">Accept to download</span>
                {:else}
                  <span class="text-xs text-muted-foreground tabular-nums">{downloadStatus(file)}</span>
                {/if}
              </div>

              {#if transfer?.blobURL}
                <!-- The bytes are already here; this is the save. -->
                <Button
                  variant="outline"
                  size="icon-sm"
                  class="shrink-0"
                  href={transfer.blobURL}
                  download={file.filename}
                  aria-label="Save {file.filename}"
                  title="Save"
                >
                  <Download class="size-4" />
                </Button>
              {:else if transfer?.status === "failed"}
                <div class="flex items-center gap-0.5 shrink-0">
                  <Button variant="outline" size="sm" class="font-mono text-xs" onclick={() => accept(file, true)}>
                    Retry
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground"
                    aria-label="Dismiss {file.filename}"
                    onclick={() => decline(file)}
                  >
                    <X class="size-3.5" />
                  </Button>
                </div>
              {:else if waiting}
                <div class="flex items-center gap-0.5 shrink-0">
                  <Button size="sm" class="font-mono text-xs" onclick={() => accept(file)}>Accept</Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground"
                    aria-label="Decline {file.filename}"
                    onclick={() => decline(file)}
                  >
                    <X class="size-3.5" />
                  </Button>
                </div>
              {:else}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="shrink-0 text-muted-foreground"
                  aria-label="Cancel downloading {file.filename}"
                  onclick={() => decline(file)}
                >
                  <X class="size-3.5" />
                </Button>
              {/if}
            </div>
          {/each}
        </section>
      </div>
    {/if}

    <footer class="px-6 py-3 border-t border-border flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {#if quickSend.status === "ready" && quickSend.isHost}
        <label
          class="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground cursor-pointer min-h-8"
          title="The first person to request a file reserves the link. It closes when they confirm delivery."
        >
          <input
            type="checkbox"
            checked={quickSend.mode === "once"}
            onchange={(e) => setQuickSendMode(e.currentTarget.checked ? "once" : "multi")}
            class="size-4 rounded border-input bg-background accent-primary cursor-pointer"
          />
          Close room after the first handover
        </label>
      {:else if quickSend.status === "ready" && quickSend.heardMode === "once"}
        <span class="text-xs text-muted-foreground">
          One-time link · keep this tab open without reloading until the download finishes.
          This page won’t share the file with others.
        </span>
      {:else}
        <span></span>
      {/if}
      <div class="flex items-center gap-4">
        <button
          type="button"
          class="text-xs text-muted-foreground hover:text-foreground underline-offset-4 hover:underline py-2 cursor-pointer"
          aria-expanded={showHow}
          aria-controls="qs-how"
          onclick={() => (showHow = !showHow)}
        >
          How it works
        </button>
        {#if quickSend.status === "ready"}
          <button
            type="button"
            class="text-xs text-destructive hover:underline underline-offset-4 py-2 cursor-pointer"
            onclick={leave}
          >
            Leave room
          </button>
        {/if}
      </div>
    </footer>

    {#if showHow}
      <p id="qs-how" class="px-6 pb-4 text-xs text-muted-foreground leading-relaxed">
        Hand a file to one person or several, with no account. The relay
        introduces you and TURN may carry the connection when two sides cannot
        reach each other directly · the file is never stored on a server, and none
        can read it.
        {#if quickSend.heardMode === "once"}
          Anyone with the link can join. The first person to request a file
          reserves the link, even if they disconnect. The room closes when
          their browser confirms delivery.
        {:else}
          Anyone with the link can join. Recipients can share completed files
          with others in the room, so the sender can leave once somebody has a copy.
        {/if}
      </p>
    {/if}
  </main>
  <p class="mx-auto mt-3 max-w-[860px] text-center text-xs text-muted-foreground">
    Peer-to-peer · no account · anyone with the link can join
  </p>

  <!-- Modals, so opening either moves nothing on the page. -->
  <Dialog.Root bind:open={showShort}>
    <Dialog.Content class="font-mono sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>Short code</Dialog.Title>
        <Dialog.Description class="text-xs">
          Lets in the people you choose, for the time you choose. Keep this page open while it's live.
        </Dialog.Description>
      </Dialog.Header>
      <div id="qs-short" class="flex flex-col gap-3" aria-live="polite">
        {#if short}
          <div class="rounded-lg border border-border bg-background px-4 py-5 flex flex-col items-center gap-2 text-center">
            <p class="text-3xl font-bold tracking-[0.2em] select-all">{short.code}</p>
            <p class="text-xs text-muted-foreground leading-relaxed">
              On the other device, open <span class="text-foreground">{window.location.host}/qs</span>
              and type it
            </p>
            <p class="text-xs text-muted-foreground">
              {short.uses === 1 ? "Works once" : `${short.joined} of ${short.uses} joined`} · {shortLeft} left
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            class="font-mono text-xs text-muted-foreground self-center"
            onclick={() => cancelShortCode(secret)}
          >
            Cancel code
          </Button>
        {:else}
          {#if shortError || shortEnded}
            <p class="text-xs {shortError ? 'text-destructive' : 'text-muted-foreground'}">
              {shortError || shortEnded}
            </p>
          {/if}
          <ShortCodeLimits busy={makingShort} onSubmit={(limits) => void newShortCode(limits)} />
        {/if}
      </div>
    </Dialog.Content>
  </Dialog.Root>

  <Dialog.Root bind:open={showQr}>
    <Dialog.Content class="font-mono sm:max-w-sm">
      <Dialog.Header>
        <Dialog.Title>Scan to join</Dialog.Title>
      </Dialog.Header>
      <div class="flex justify-center py-2">
        {#if qr}
          <img
            src={qr}
            alt="QR code of the quick send link"
            class="size-56 rounded-lg [image-rendering:pixelated]"
          />
        {:else}
          <div class="size-56 rounded-lg bg-muted animate-pulse"></div>
        {/if}
      </div>
    </Dialog.Content>
  </Dialog.Root>
</div>
