<script lang="ts">
  /**
   * The typing line: three small dots, then "**Ana** is typing…" - the names
   * set apart in bold, the rest muted, at the timestamp size. The view gives
   * it a strip of its own that is always there, so the line coming and going
   * never moves the chat; it only fades, quickly, and not at all under
   * prefers-reduced-motion.
   *
   * Hidden from assistive tech: the view keeps a live region that says it
   * once, when typing starts (nextTypingAnnouncement).
   */
  import { fade } from "svelte/transition";
  import { prefersReducedMotion } from "svelte/motion";
  import type { TypingPart } from "$lib/typing";
  import TypingDots from "./TypingDots.svelte";

  interface Props {
    /** typingParts' pieces; null when nobody is typing. */
    parts: TypingPart[] | null;
    class?: string;
  }
  let { parts, class: className = "" }: Props = $props();

  /** The last words, kept while the line fades out. */
  let last: TypingPart[] = [];
  const words = $derived(parts ? (last = parts) : last);
  const fadeMs = $derived(prefersReducedMotion.current ? 0 : 120);
</script>

{#if parts}
  <div
    class="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground {className}"
    aria-hidden="true"
    data-typing-line
    transition:fade={{ duration: fadeMs }}
  >
    <TypingDots />
    <!-- One line, no whitespace between the pieces: their own spaces are
         the only ones ("Ana" + ", " + "Bo"). -->
    <span class="min-w-0 truncate"
      >{#each words as part, i (i)}{#if part.name}<span class="font-semibold text-foreground/80"
            >{part.text}</span
          >{:else}{part.text}{/if}{/each}</span
    >
  </div>
{/if}
