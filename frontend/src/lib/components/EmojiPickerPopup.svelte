<script lang="ts">
  import { Tabs } from "bits-ui";
  import { Select, SelectContent, SelectItem, SelectTrigger } from "$lib/components/ui/select";
  import { LazyTip } from "$lib/components/ui/tooltip";
  import { KAOMOJI_CATEGORIES } from "$lib/kaomoji";

  interface Props {
    open: boolean;
    /**
     * Viewport rect of the element that opened the picker. Anchoring to the
     * trigger rather than to the pointer is what makes keyboard activation
     * land in the same place as a click - a synthetic click reports
     * clientX/clientY of 0, which used to pin the panel to the top-left
     * corner.
     */
    anchor: DOMRect | null;
    /** Side to try first. The panel flips when that side has no room. */
    prefer?: "above" | "below";
    showKaomoji?: boolean;
    onSelect: (text: string) => void;
    onClose: () => void;
  }

  let {
    open,
    anchor,
    prefer = "above",
    showKaomoji = false,
    onSelect,
    onClose,
  }: Props = $props();

  /** Keep-out distance from the viewport edges. */
  const MARGIN = 8;
  /** Breathing room between the trigger and the panel. */
  const GAP = 6;

  // The position uses the CSS size until the panel has been measured.
  let panelWidth = $state(340);
  let panelHeight = $state(0);

  let viewportWidth = $state(0);
  let viewportHeight = $state(0);

  let picker = $state<HTMLElement | null>(null);
  let activeTab = $state("emoji");
  let kaomojiCategory = $state("all");
  const visibleKaomojiCategories = $derived(
    kaomojiCategory === "all"
      ? KAOMOJI_CATEGORIES
      : KAOMOJI_CATEGORIES.filter(({ label }) => label === kaomojiCategory)
  );

  $effect(() => {
    if (!open) {
      activeTab = "emoji";
      kaomojiCategory = "all";
    }
  });

  // The picker is a custom element, so it upgrades in place once the
  // definition loads - no need to carry the library before the first open.
  //
  // Opening it means looking for an emoji, so the search box takes the focus.
  // It lives in the picker's shadow root and only exists once the element has
  // upgraded AND rendered (it loads its emoji data first), so it is waited
  // for a few frames rather than assumed. Not on a touch screen: there the
  // focus pulls up the keyboard, which covers the grid the tap opened.
  $effect(() => {
    const el = picker;
    if (!open || !el) return;
    const openingFocus = document.activeElement;
    let cancelled = false;
    void import("emoji-picker-element").then(async () => {
      if (window.matchMedia("(pointer: coarse)").matches) return;
      await customElements.whenDefined("emoji-picker");
      for (let frame = 0; frame < 60 && !cancelled; frame++) {
        // Loading can finish after the user has already moved to the tabs.
        if (document.activeElement !== openingFocus || el.closest("[hidden]")) return;
        const search = el.shadowRoot?.querySelector<HTMLInputElement>("input[type=search]");
        if (search) {
          search.focus({ preventScroll: true });
          return;
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
    });
    return () => {
      cancelled = true;
    };
  });

  function select(text: string) {
    onSelect(text);
    onClose();
  }

  const position = $derived.by(() => {
    if (!anchor || viewportWidth === 0) return { left: MARGIN, top: MARGIN };

    const height = panelHeight || (showKaomoji ? 462 : 422);
    const roomAbove = anchor.top - MARGIN - GAP;
    const roomBelow = viewportHeight - anchor.bottom - MARGIN - GAP;
    const preferAbove = prefer === "above";

    // Take the preferred side when it fits, the other side when only that
    // fits, and otherwise the roomier side - clamping then does the rest.
    const preferredRoom = preferAbove ? roomAbove : roomBelow;
    const otherRoom = preferAbove ? roomBelow : roomAbove;
    let above: boolean;
    if (preferredRoom >= height) above = preferAbove;
    else if (otherRoom >= height) above = !preferAbove;
    else above = roomAbove >= roomBelow;

    const rawTop = above
      ? anchor.top - GAP - height
      : anchor.bottom + GAP;
    // Centre on the trigger horizontally; the clamp pulls it back in when the
    // trigger sits near an edge, which is the normal case for composer icons.
    const rawLeft = anchor.left + anchor.width / 2 - panelWidth / 2;

    const maxLeft = Math.max(MARGIN, viewportWidth - panelWidth - MARGIN);
    const maxTop = Math.max(MARGIN, viewportHeight - height - MARGIN);

    return {
      left: Math.min(Math.max(rawLeft, MARGIN), maxLeft),
      top: Math.min(Math.max(rawTop, MARGIN), maxTop),
    };
  });
</script>

{#snippet emojiPicker()}
  <!-- An un-upgraded custom element is inline and ignores height. -->
  <emoji-picker
    bind:this={picker}
    class="dark"
    style="display:block;width:100%;height:var(--picker-height);"
    onemoji-click={(e: CustomEvent<{ unicode: string }>) => select(e.detail.unicode)}
  ></emoji-picker>
{/snippet}

<svelte:window
  bind:innerWidth={viewportWidth}
  bind:innerHeight={viewportHeight}
  onkeydown={(e) => {
    if (!open || e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    onClose();
  }}
/>

{#if open}
  <button
    type="button"
    class="fixed inset-0 z-40 cursor-default"
    aria-label="Close emoji picker"
    onclick={onClose}
  ></button>

  <div
    class="fixed z-50 w-85 max-w-[calc(100vw-16px)] overflow-hidden rounded-md border border-border bg-card shadow-xl"
    style:left={`${position.left}px`}
    style:top={`${position.top}px`}
    style:--picker-height={`min(420px, calc(100dvh - ${showKaomoji ? 58 : 18}px))`}
    bind:offsetWidth={panelWidth}
    bind:offsetHeight={panelHeight}
  >
    {#if showKaomoji}
      <Tabs.Root bind:value={activeTab}>
        <Tabs.List aria-label="Character picker" class="flex h-10 border-b border-border">
          <Tabs.Trigger
            value="emoji"
            class="flex-1 border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground"
          >Emoji</Tabs.Trigger>
          <Tabs.Trigger
            value="kaomoji"
            class="flex-1 border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground"
          >Kaomoji</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="emoji">
          {@render emojiPicker()}
        </Tabs.Content>
        <Tabs.Content value="kaomoji" style="height:var(--picker-height);">
          {#if activeTab === "kaomoji"}
            <div class="flex h-full flex-col">
              <div class="shrink-0 border-b border-border p-2">
                <Select type="single" bind:value={kaomojiCategory}>
                  <SelectTrigger
                    aria-label="Kaomoji category"
                    class="w-full bg-background font-mono data-[state=open]:rounded-b-none data-[state=open]:border-border data-[state=open]:bg-popover data-[state=open]:shadow-none data-[state=open]:focus-visible:ring-0 dark:data-[state=open]:bg-popover dark:data-[state=open]:hover:bg-popover"
                  >
                    <span class="truncate">{kaomojiCategory === "all" ? "All" : kaomojiCategory}</span>
                  </SelectTrigger>
                  <SelectContent
                    showScrollbar
                    align="start"
                    sideOffset={-1}
                    class="w-(--bits-select-anchor-width) min-w-0 rounded-t-none border-border font-mono shadow-none data-[side=bottom]:translate-y-0 data-[side=top]:translate-y-0 [&_[data-select-viewport]]:max-h-45 [&_[data-select-viewport]]:min-w-0 [&_[data-select-viewport]]:overscroll-contain"
                  >
                    <SelectItem value="all">All</SelectItem>
                    {#each KAOMOJI_CATEGORIES as { label } (label)}
                      <SelectItem value={label}>{label}</SelectItem>
                    {/each}
                  </SelectContent>
                </Select>
              </div>
              {#key kaomojiCategory}
                <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
                  {#each visibleKaomojiCategories as { label: category, kaomojis } (category)}
                    <section>
                      {#if kaomojiCategory === "all"}
                        <h3 class="px-1 py-1 text-xs font-medium text-muted-foreground">{category}</h3>
                      {/if}
                      <div class="grid grid-cols-2 gap-1">
                        {#each kaomojis as { label, text } (text)}
                          <LazyTip text={label}>
                            {#snippet children(props)}
                              <button
                                {...props}
                                type="button"
                                class="min-h-9 rounded px-1 font-mono text-sm wrap-anywhere hover:bg-muted focus-visible:bg-muted"
                                aria-label={label}
                                onclick={() => select(text)}
                              >{text}</button>
                            {/snippet}
                          </LazyTip>
                        {/each}
                      </div>
                    </section>
                  {/each}
                </div>
              {/key}
            </div>
          {/if}
        </Tabs.Content>
      </Tabs.Root>
    {:else}
      {@render emojiPicker()}
    {/if}
  </div>
{/if}

<style>
  /* The picker draws in its own shadow root and only reads these variables,
     so the app's tokens are handed in here: one surface, the app's border and
     focus colours, and the primary green for the category marker. Text
     inherits the body font. The tighter category padding lets every
     category fit the panel's width. */
  emoji-picker {
    --background: var(--card);
    --border-color: var(--border);
    --border-size: 0;
    --indicator-color: var(--primary);
    --input-border-color: var(--input);
    --input-border-radius: calc(var(--radius) - 2px);
    --input-font-color: var(--foreground);
    --input-placeholder-color: var(--muted-foreground);
    --input-font-size: 0.8125rem;
    --input-padding: 0.25rem 0.5rem;
    --outline-color: var(--ring);
    --category-font-color: var(--muted-foreground);
    --category-font-size: 0.75rem;
    --button-hover-background: var(--muted);
    --button-active-background: var(--muted);
    --category-emoji-padding: 0.3rem;
  }
</style>
