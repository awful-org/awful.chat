<script lang="ts">
  /**
   * The landing page's fresco as the backdrop of a first screen: the first
   * run, Quick send, a quick call's lobby. Across the top of the screen,
   * fading out below the hands, behind everything else on the page; the page
   * puts its card under it with the .fresco-page class (app.css).
   *
   * The picture and its code are chunks of their own, loaded after the screen
   * is up: an invite or call link shows one of these screens first, and the
   * picture should not hold that up.
   */
  import "./fonts.css";
  import { onMount } from "svelte";
  import type { Fresco, FrescoArt } from "./fresco";

  let { pose = "touching" }: { pose?: "touching" | "near" | "apart" } = $props();

  let box = $state<HTMLDivElement | null>(null);
  let cv = $state<HTMLCanvasElement | null>(null);
  let ov = $state<HTMLCanvasElement | null>(null);
  let ready = $state(false);
  let fresco: Fresco | null = null;
  let reduced = false;
  let handoff: typeof import("./handoff") | null = null;

  onMount(() => {
    let gone = false;
    reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = pose;
    Promise.all([import("./fresco"), import("./handoff"), import("./assets/art.json")]).then(
      ([{ createFresco }, h, art]) => {
        if (gone || !box || !cv || !ov) return;
        handoff = h;
        fresco = createFresco({
          box,
          cv,
          ov,
          art: art.default as unknown as FrescoArt,
          reduced,
          still: start,
        });
        ready = true;
        if (start !== "touching") return;
        // Arrived touching: the light at the touch dies down to an ember.
        if (reduced) fresco.setGlow(0.3);
        else void h.animate(1600, (t) => fresco?.setGlow(1 - 0.7 * h.ease(t)));
      },
      (e) => console.warn("[fresco] the backdrop could not load", e)
    );
    return () => {
      gone = true;
      fresco?.destroy();
      fresco = null;
    };
  });

  /**
   * Close the fingers and flash the screen white from where they meet, and
   * keep it white until releaseFlash (handoff.ts). False, and nothing done,
   * when the picture is not up or motion is reduced: the caller just goes on.
   */
  export async function touchAndFlash(): Promise<boolean> {
    const f = fresco,
      h = handoff;
    if (!f || !h || reduced) return false;
    const at = await f.touch();
    h.holdWhite(await h.burst(at, (g) => f.setGlow(g)));
    return true;
  }
</script>

<div class="fresco-backdrop" class:ready bind:this={box} aria-hidden="true">
  <canvas bind:this={cv}></canvas>
  <canvas bind:this={ov}></canvas>
</div>

<style>
  .fresco-backdrop {
    position: fixed;
    /* Behind the page's content; .fresco-page isolates, so not behind its
       background. */
    z-index: -1;
    inset: 0 0 auto;
    height: var(--art-h, clamp(220px, 42vh, 460px));
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.9s ease;
    mask-image: linear-gradient(to bottom, #000 50%, transparent);
  }
  .fresco-backdrop.ready {
    opacity: 1;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
</style>
