/**
 * The landing page as HTML, for the build to write out (scripts/
 * prerender-landing.mjs) so that the server's answer for / carries the
 * page's words instead of an empty element. Crawlers that run no
 * JavaScript, link scrapers and AI crawlers read the head and nothing else
 * otherwise, and the hero is a canvas.
 *
 * Rendered once per combination of the two optional pages, because the
 * page differs with them (the No account section, its nav entry, the
 * section numbers). The container picks the one its configuration names
 * (docker-entrypoint.d/43-awful-landing.sh).
 */
import { render } from "svelte/server";
import Landing from "../Landing.svelte";
import { setRuntimeConfig } from "$lib/runtime-config";

export interface LandingFlags {
  useQs: boolean;
  useQc: boolean;
}

/** The four variants, by the file name each is written to. */
export const LANDING_VARIANTS: Record<string, LandingFlags> = {
  "landing.html": { useQs: false, useQc: false },
  "landing-qs.html": { useQs: true, useQc: false },
  "landing-qc.html": { useQs: false, useQc: true },
  "landing-qs-qc.html": { useQs: true, useQc: true },
};

/** The page's markup, as the browser will render it for these flags. */
export function renderLanding(flags: LandingFlags): string {
  setRuntimeConfig(flags);
  return render(Landing).body;
}
