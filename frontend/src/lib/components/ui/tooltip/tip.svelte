<script lang="ts">
  /**
   * Convenience wrapper for the common case: one icon button, one label.
   *
   * The trigger props are handed to the child rather than rendered as their own
   * button, so the tooltip attaches to the real control - no nested buttons,
   * and it still opens on keyboard focus.
   *
   *   <Tip text="Leave room">
   *     {#snippet children(props)}
   *       <Button {...props} variant="ghost" size="icon">...</Button>
   *     {/snippet}
   *   </Tip>
   *
   * `content` draws the tooltip instead of `text`, for one that carries more
   * than a label (a shortcut hint). `text` is still required: it is what an
   * empty or disabled Tip is decided on.
   */
  import { Tooltip as TooltipPrimitive } from "bits-ui";
  import TooltipContent from "./tooltip-content.svelte";
  import type { Snippet } from "svelte";

  let {
    text,
    side = "top",
    delayDuration = 250,
    disabled = false,
    ignoreNonKeyboardFocus = false,
    suppressed = false,
    keepOnClick = false,
    content,
    contentClass,
    children,
  }: {
    text: string;
    side?: "top" | "right" | "bottom" | "left";
    delayDuration?: number;
    /** Skip the tooltip entirely (e.g. on touch devices). */
    disabled?: boolean;
    /**
     * Open on keyboard focus only, not on a focus a dialog moves there by
     * itself when it opens (a close button can be the first thing in it).
     */
    ignoreNonKeyboardFocus?: boolean;
    /**
     * Keep the tooltip shut for now, and close it if it is up: while what the
     * control opened covers the spot. Unlike `disabled`, the control is not
     * rendered again, so it keeps focus.
     */
    suppressed?: boolean;
    /**
     * Stay up when the control is pressed: for a button whose press changes
     * what the tooltip says, so the new text is read where the old one was.
     */
    keepOnClick?: boolean;
    content?: Snippet;
    /** Classes for the tooltip box, for a `content` that needs another shape. */
    contentClass?: string;
    children: Snippet<[Record<string, unknown>]>;
  } = $props();

  let open = $state(false);
  $effect(() => {
    if (suppressed) open = false;
  });
</script>

{#if disabled || !text}
  {@render children({})}
{:else}
  <!-- Provider lives here so a Tip works anywhere: bits-ui throws
       'Context "Tooltip.Provider" not found' at render time without it, which
       takes the whole component tree down, not just the tooltip. -->
  <TooltipPrimitive.Provider {delayDuration} {ignoreNonKeyboardFocus}>
    <TooltipPrimitive.Root bind:open disabled={suppressed} disableCloseOnTriggerClick={keepOnClick}>
      <TooltipPrimitive.Trigger>
        {#snippet child({ props })}
          {@render children(props)}
        {/snippet}
      </TooltipPrimitive.Trigger>
      <TooltipContent {side} class={contentClass}
        >{#if content}{@render content()}{:else}{text}{/if}</TooltipContent
      >
    </TooltipPrimitive.Root>
  </TooltipPrimitive.Provider>
{/if}
