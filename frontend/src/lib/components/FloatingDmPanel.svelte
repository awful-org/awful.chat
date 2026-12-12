<script lang="ts">
  import { foldCallCards } from "$lib/call-card";
  import { applyEdits } from "$lib/edits";
  import { tick, untrack } from "svelte";
  import { CornerUpLeft, Minus, Send, X } from "@lucide/svelte";
  import { Tip } from "$lib/components/ui/tooltip";
  import { draggable } from "$lib/actions/draggable";
  import {
    BAR_HEIGHT,
    HEIGHT,
    panelWidth,
    dmPanel,
    defaultPanelPosition,
  } from "$lib/dm-panel.svelte";
  import {
    closeDmPanel,
    dmInboxNoticeFor,
    isDmRequestRoom,
    sendDirectMessage,
    sendDmTyping,
  } from "$lib/transport/dm.svelte";
  import {
    TypingAnnouncer,
    nextTypingAnnouncement,
    typingParts,
    type TypingPart,
  } from "$lib/typing";
  import { typersIn, typingPrefs } from "$lib/typing.svelte";
  import { mailboxPrefs } from "$lib/transport/mailbox.svelte";
  import { displayPrefs } from "$lib/display-prefs.svelte";
  import { resolveChatFontStack } from "$lib/chat-font";
  import {
    requestFileDownload,
    isSelfSender,
    transportState,
  } from "$lib/transport/transport.svelte";
  import {
    commonEmoji,
    emojiToken,
    insertEmoji,
    searchEmoji,
    type EmojiSuggestion,
  } from "$lib/emoji-autocomplete";
  import MsgRender from "./MsgRender.svelte";
  import TypingDots from "./TypingDots.svelte";
  import TypingIndicator from "./TypingIndicator.svelte";
  import { MessageType, type Message } from "$lib/types/message";
  import { dmReceiptIds } from "$lib/dm-receipt";
  import type { ChatDraft } from "$lib/chat-drafts.svelte";
  import { serialize } from "$lib/mentions";

  interface Props {
    composer: ChatDraft;
    /** Focus this conversation in the DMs tab and close the panel. */
    onExpand: (peerId: string) => void;
  }
  let { onExpand, composer }: Props = $props();

  const draft = $derived(composer.text);
  let sendError = $state<string | null>(null);
  let sending = $state(false);
  /** Same warning as the DMs tab: offline, and either inbox off. */
  const inboxWarning = $derived(
    dmPanel.peerId ? dmInboxNoticeFor(dmPanel.peerId, !mailboxPrefs.enabled) : null
  );
  let list = $state<HTMLDivElement | null>(null);

  // Emoji shortcode autocomplete (":wave" -> popup -> unicode). Same pure
  // logic MentionInput.svelte drives its own popup with; this input is a
  // compact with no mention picker, so it is wired directly rather than
  // pulling in MentionInput's mirror-and-highlight machinery, whose padding
  // is baked in for the composer's overlaid icon buttons and would leave a
  // large dead gap in this panel's much narrower input.
  let inputEl = $state<HTMLTextAreaElement | null>(null);
  const dmInputId = $props.id();
  let caret = $state(0);
  let selectionEnd = $state(0);
  let focused = $state(false);
  let composing = $state(false);
  let dismissedAt = $state<number | null>(null);
  let emojiSuggestions = $state<EmojiSuggestion[]>([]);
  let emojiSelected = $state(0);
  let emojiSearching = $state(false);
  const emojiToken_ = $derived(focused && !composing ? emojiToken(draft, caret, selectionEnd) : null);
  const emojiOpen = $derived(!!emojiToken_ && dismissedAt !== emojiToken_.start && !emojiToken_.closed);

  function syncCaret() {
    caret = inputEl?.selectionStart ?? 0;
    selectionEnd = inputEl?.selectionEnd ?? caret;
  }

  $effect(() => {
    const current = emojiToken_;
    if (!current) { dismissedAt = null; return; }
    if (dismissedAt === current.start) return;
    const atDraft = draft;
    emojiSuggestions = commonEmoji(current.query);
    emojiSelected = 0;
    emojiSearching = true;
    let cancelled = false;
    void searchEmoji(current.query).then((results) => {
      if (cancelled || !composer.active || draft !== atDraft) return;
      emojiSearching = false;
      emojiSuggestions = results;
      const exact = results.find((emoji) => emoji.shortcode === current.query);
      if (current.closed && exact) void chooseEmoji(exact);
    });
    return () => { cancelled = true; };
  });

  async function chooseEmoji(emoji: EmojiSuggestion) {
    if (!emojiToken_) return;
    const next = insertEmoji(draft, emojiToken_, emoji.unicode);
    composer.text = next.value;
    emojiSuggestions = [];
    await tick();
    if (!composer.active || !inputEl) return;
    inputEl.focus();
    inputEl.setSelectionRange(next.caret, next.caret);
    syncCaret();
  }

  // Reactions are folded onto their target elsewhere; on their own they are
  // rows with nothing to read.
  // A call's end card folds into its start, as in the pane (call-card.ts).
  const callCards = $derived(foldCallCards(dmPanel.messages, MessageType.CallEvent));
  // Each message with its author's latest edit; an edit row is not one of
  // its own (edits.ts). In a DM every sender id is already a DID.
  let lastEdited: Map<string, Message> | undefined;
  const edited = $derived.by(() => {
    const { shown, byTarget } = applyEdits(dmPanel.messages, (id) => id, lastEdited);
    lastEdited = byTarget;
    return shown;
  });
  const visible = $derived(
    edited.filter(
      (m) =>
        m.type !== MessageType.Reaction &&
        m.type !== MessageType.Edit &&
        !callCards.foldedEnds.has(m.id)
    )
  );
  const receiptIds = $derived(new Set(dmReceiptIds(visible, isSelfSender)));

  /**
   * Same rule the chat pane uses: a header when the speaker changes, or after a
   * two minute gap. A DM has two participants, so the name and the time are the
   * whole header - the pane's avatars, colours and tags do not fit 340px.
   */
  function startsGroup(current: Message, previous?: Message): boolean {
    if (!previous) return true;
    if (current.senderId !== previous.senderId) return true;
    return current.timestamp - previous.timestamp > 2 * 60 * 1000;
  }

  function formatTime(ts: number): string {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  let width = $state(panelWidth());
  let viewportHeight = $state(typeof window === "undefined" ? HEIGHT + 16 : window.innerHeight);
  const height = $derived(Math.min(dmPanel.minimized ? BAR_HEIGHT : HEIGHT, Math.max(BAR_HEIGHT, viewportHeight - 16)));
  const chatFontStack = $derived(
    resolveChatFontStack(displayPrefs.chatFontFamily),
  );

  // A viewport that shrank under a parked panel (rotation, a resized window)
  // would otherwise leave it half off screen with its drag handle out of reach.
  function clampToViewport(): void {
    width = panelWidth();
    viewportHeight = window.innerHeight;
    if (!dmPanel.peerId) return;
    dmPanel.x = Math.max(8, Math.min(dmPanel.x, window.innerWidth - width - 8));
    dmPanel.y = Math.max(8, Math.min(dmPanel.y, window.innerHeight - height - 8));
  }

  $effect(() => {
    // Opening reads as a position of 0,0 before the store is seeded.
    if (dmPanel.peerId && dmPanel.x === 0 && dmPanel.y === 0) {
      Object.assign(dmPanel, defaultPanelPosition());
    }
  });

  $effect(() => {
    // Track the newest message so an arriving reply is not left below the fold.
    if (!list || dmPanel.minimized) return;
    visible.length;
    list.scrollTop = list.scrollHeight;
  });

  // Typing indicator, both ways. The "stop" goes to the peer the burst was
  // announced to, even once the panel has moved on to someone else.
  const typing = new TypingAnnouncer<string>(sendDmTyping);
  const peerTyping = $derived(!!dmPanel.roomCode && typersIn(dmPanel.roomCode).length > 0);
  /** The line under the list, as the chat pane says it; "typing…" with no name known. */
  const typingPieces = $derived<TypingPart[] | null>(
    peerTyping
      ? dmPanel.peerName
        ? typingParts([dmPanel.peerName])
        : [{ text: "typing…", name: false }]
      : null
  );
  const typingText = $derived(typingPieces?.map((p) => p.text).join("") ?? null);
  /** What the live region says: the words when typing starts, then quiet. */
  let typingAnnounced = { room: "", text: "" };
  const typingSpoken = $derived.by(
    () =>
      (typingAnnounced = nextTypingAnnouncement(typingAnnounced, dmPanel.roomCode ?? "", typingText))
        .text
  );

  /** A message request stays silent until accepted, as it does in the view. */
  function noteDraftTyping(): void {
    const hasText = typingPrefs.sendTyping && !!dmPanel.peerId &&
      !(dmPanel.roomCode && isDmRequestRoom(dmPanel.roomCode)) && draft.trim().length > 0;
    typing.input(hasText, Date.now(), () => dmPanel.peerId);
  }

  function stopTyping(): void {
    typing.stop();
  }

  $effect(() => {
    void dmPanel.peerId;
    return () => untrack(stopTyping);
  });

  async function send(): Promise<void> {
    const body = draft.trim();
    const peerId = dmPanel.peerId;
    const target = composer;
    if (!body || !peerId || sending || !target.active || dmPanel.roomCode !== target.roomCode) return;
    sending = true;
    const clearSubmitted = target.captureSend();
    sendError = null;
    try {
      // Explicit peer: the panel is not the conversation the view is on, which
      // is the entire point of it.
      const text = serialize(body, target.mentions, { all: false });
      await sendDirectMessage(text, { peerId, expectedRoom: target.roomCode });
      if (clearSubmitted()) stopTyping();
    } catch (err) {
      if (!target.active || dmPanel.roomCode !== target.roomCode) return;
      sendError = err instanceof Error ? err.message : "Could not send; your draft has been kept.";
    } finally {
      sending = false;
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    // IME Enter commits composition, not an emoji or a message.
    if (e.isComposing || composing || e.keyCode === 229) return;
    if (emojiOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        dismissedAt = emojiToken_!.start;
        return;
      }
      if (["ArrowDown", "ArrowUp", "Enter", "Tab"].includes(e.key) && !e.shiftKey) {
        if (emojiSuggestions.length) {
          e.preventDefault();
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            emojiSelected = (emojiSelected + (e.key === "ArrowDown" ? 1 : -1) + emojiSuggestions.length) % emojiSuggestions.length;
          } else {
            void chooseEmoji(emojiSuggestions[emojiSelected]);
          }
          return;
        }
        if (emojiSearching && e.key === "Enter") { e.preventDefault(); return; }
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }
</script>

<svelte:window onresize={clampToViewport} />

{#if dmPanel.peerId}
  <!--
    z-50 is the app's chrome layer, shared with context menus and dialogs, and
    the panel belongs with them: it floats over a live call without stealing
    focus the way a modal dialog would.
  -->
  <!--
    The same two properties ChatView declares. Miss this and a DM read in the
    floating panel disagrees with the same DM read in the room.
  -->
  <div
    class="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-border bg-card font-(family-name:--chat-font-family) shadow-2xl"
    style="left: {dmPanel.x}px; top: {dmPanel.y}px; width: {width}px; height: {height}px; --chat-font-family: {chatFontStack}"
  >
    <div
      use:draggable={{
        get: () => ({ x: dmPanel.x, y: dmPanel.y }),
        set: (pos) => {
          dmPanel.x = pos.x;
          dmPanel.y = pos.y;
        },
        size: () => ({ width, height }),
      }}
      class="flex h-13 shrink-0 cursor-grab touch-none items-center gap-1 border-b border-border bg-muted/40 px-2 active:cursor-grabbing"
    >
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="truncate text-xs font-medium">
          {dmPanel.peerName || "Direct message"}
        </span>
        {#if peerTyping && dmPanel.minimized}
          <!-- Collapsed to the bar there is no list, so no typing strip. -->
          <span class="flex items-center gap-1 text-[10px] text-muted-foreground">
            <TypingDots />
            <span class="truncate">typing…</span>
          </span>
        {/if}
      </span>

      <Tip text="Open in the DMs tab">
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={() => dmPanel.peerId && onExpand(dmPanel.peerId)}
            aria-label="Expand conversation"
            class="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <CornerUpLeft class="size-3.5 rotate-180" />
          </button>
        {/snippet}
      </Tip>
      <Tip text={dmPanel.minimized ? "Expand panel" : "Collapse to the bar"}>
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={() => (dmPanel.minimized = !dmPanel.minimized)}
            aria-label={dmPanel.minimized ? "Restore panel" : "Minimize panel"}
            class="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <Minus class="size-3.5" />
          </button>
        {/snippet}
      </Tip>
      <Tip text="Close">
        {#snippet children(props)}
          <button
            {...props}
            type="button"
            onclick={closeDmPanel}
            aria-label="Close conversation panel"
            class="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <X class="size-3.5" />
          </button>
        {/snippet}
      </Tip>
    </div>

    <!-- Always mounted, minimized too, so "is typing" is read once, when it
         starts (nextTypingAnnouncement), and the dots never. -->
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {typingSpoken}
    </p>

    {#if !dmPanel.minimized}
      <div
        bind:this={list}
        style="--chat-font-size: {displayPrefs.chatFontSize}px"
        class="flex-1 overflow-y-auto px-2 py-1.5 text-(length:--chat-font-size) leading-normal"
      >
        {#if dmPanel.loading}
          <div role="status" aria-label="Loading messages" class="flex h-full items-center justify-center">
            <div class="size-2 animate-pulse rounded-full bg-muted-foreground"></div>
          </div>
        {:else if visible.length === 0}
          <p class="select-none px-1 py-4 text-center text-xs text-muted-foreground">
            No messages yet.
          </p>
        {:else}
          {#each visible as msg, i (msg.id)}
            {@const own = isSelfSender(msg.senderId)}
            {#if startsGroup(msg, visible[i - 1])}
              <div
                class="mt-1.5 flex items-baseline gap-1.5 text-xs first:mt-0"
              >
                <span
                  class="truncate font-medium text-(length:--chat-font-size) {own
                    ? 'text-primary'
                    : 'text-foreground'}"
                >
                  {own
                    ? "You"
                    : dmPanel.peerName ||
                      transportState.peerNames.get(msg.senderDid || msg.senderId) ||
                      msg.senderName}
                </span>
                <span class="shrink-0 text-[10px] text-muted-foreground">
                  {formatTime(msg.timestamp)}
                </span>
              </div>
            {/if}
            <MsgRender
              {msg}
              isOwn={own}
              fileTransfers={transportState.fileTransfers}
              onRequestFileDownload={requestFileDownload}
              showReceipt={receiptIds.has(msg.id)}
              callEnd={callCards.endOf.get(msg.id) ?? null}
              callOpen={callCards.open?.row.id === msg.id}
            />
          {/each}
        {/if}
      </div>
      <!-- The typing strip, as in the chat pane: 24px under the list, always
           there, so the line never moves a message; px-2 is the list's and
           the composer's inner edge. -->
      <div class="flex h-6 shrink-0 items-center px-2">
        <TypingIndicator parts={typingPieces} />
      </div>

      {#if inboxWarning}<p role="status" class="border-t border-border bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground">{inboxWarning}</p>{/if}
      {#if sendError}<p role="alert" class="px-2 py-1 text-xs text-destructive">{sendError}</p>{/if}
      {#if draft.length > 16384}<p role="status" class="px-2 text-xs text-muted-foreground">This long message will be sent as message.txt.</p>{/if}
      <div class="flex shrink-0 items-center gap-1.5 border-t border-border p-2">
        <div class="relative min-w-0 flex-1">
          {#if emojiOpen}
            <div class="absolute bottom-full left-0 z-50 mb-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-lg">
              <div class="px-3 py-2 text-[10px] font-mono text-muted-foreground">Emojis · ↑↓ navigate · Enter select · Esc cancel</div>
              <div id={`${dmInputId}-emojis`} role="listbox" aria-label="Emoji suggestions" class="max-h-36 overflow-y-auto">
                {#each emojiSuggestions as emoji, index (emoji.unicode)}
                  <button type="button" role="option" aria-selected={emojiSelected === index}
                    id={`${dmInputId}-emoji-${index}`}
                    class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted {emojiSelected === index ? 'bg-muted' : ''}"
                    onpointerdown={(event) => event.preventDefault()}
                    onclick={() => void chooseEmoji(emoji)}>
                    <span class="text-base">{emoji.unicode}</span><span class="truncate font-mono">:{emoji.shortcode}:</span>
                  </button>
                {:else}
                  <div role="status" class="px-3 py-2 text-xs text-muted-foreground">{emojiSearching ? "Searching emojis..." : "No matching emojis"}</div>
                {/each}
              </div>
            </div>
          {/if}
          <textarea
            rows="1"
            bind:this={inputEl}
            bind:value={composer.text}
            autocomplete="off"
            onkeydown={onKeydown}
            oninput={() => { syncCaret(); noteDraftTyping(); }}
            onkeyup={syncCaret}
            onclick={syncCaret}
            onselect={syncCaret}
            onfocus={() => { focused = true; syncCaret(); }}
            onblur={() => (focused = false)}
            oncompositionstart={() => (composing = true)}
            oncompositionend={() => { composing = false; syncCaret(); }}
            placeholder="Message {dmPanel.peerName}"
            aria-label="Message"
            aria-autocomplete="list"
            aria-controls={emojiOpen ? `${dmInputId}-emojis` : undefined}
            aria-activedescendant={emojiOpen && emojiSuggestions.length ? `${dmInputId}-emoji-${emojiSelected}` : undefined}
            class="block w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-primary"
          ></textarea>
        </div>
        <button
          type="button"
          onclick={send}
          disabled={!draft.trim() || sending}
          aria-label="Send"
          class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md bg-primary text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Send class="size-3.5" />
        </button>
      </div>
    {/if}
  </div>
{/if}
