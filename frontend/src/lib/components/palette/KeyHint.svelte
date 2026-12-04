<script lang="ts">
  /**
   * A keyboard shortcut as a hint: one <kbd> per key, labelled the way this
   * machine labels them ("⌘K" on a Mac, "Ctrl K" elsewhere), then what it
   * does.
   *
   * Drawn only where something points precisely - a mouse or a trackpad, so
   * most likely a keyboard too. A phone or a tablet on its own has no keys
   * to press, and a shortcut there is noise.
   *
   *   <KeyHint text="finds rooms and actions" />   (Mod+K, the palette)
   *   <KeyHint keys={["Mod", "F"]} />
   */
  import { shortcutKeys } from "$lib/platform";

  let {
    keys = ["Mod", "K"],
    text,
    class: className = "",
  }: {
    /** "Mod" is the app's shortcut key: Cmd on a Mac, Ctrl elsewhere. */
    keys?: string[];
    text?: string;
    class?: string;
  } = $props();

  const shown = $derived(shortcutKeys(keys));
</script>

<span class="hidden items-center gap-1 any-pointer-fine:inline-flex {className}">
  <span class="inline-flex items-center gap-0.5">
    {#each shown as key, i (i)}<kbd
        class="rounded border border-border px-1 font-mono text-[10px] leading-4">{key}</kbd
      >{/each}
  </span>
  {#if text}<span>{text}</span>{/if}
</span>
