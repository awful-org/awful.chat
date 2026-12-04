/**
 * The hand-over from the pre-rendered landing page to the live one.
 *
 * At / nginx serves the landing page already rendered (prerender.ts) inside
 * the app's element. Mounting the app there would add a second copy, and the
 * app shows a pulse while it reads the identity, so the copy cannot just be
 * thrown away when the app starts either. Instead main.ts moves the
 * pre-rendered page out of the way, still on screen, and mounts the app
 * hidden; the live landing page swaps itself in once it is in the document,
 * before the next paint. The two are the same markup, so nothing moves.
 */

const MARK = "data-prerendered";

/**
 * main.ts, before mounting: if the page arrived pre-rendered, keep it showing
 * in front of the app's element and hide that element until the live page is
 * ready. Returns whether it did.
 */
export function holdPrerendered(root: HTMLElement): boolean {
  const still = root.querySelector<HTMLElement>(`:scope > [${MARK}]`);
  if (!still) return false;
  root.before(still);
  root.hidden = true;
  return true;
}

/**
 * The live page is in: drop the pre-rendered copy and show the app, in one
 * go. Keeps the scroll position and, if a link or field of the copy had the
 * focus, gives it to the same one in the live page. Safe to call when there
 * is nothing to swap.
 */
export function releasePrerendered(): void {
  const still = document.querySelector<HTMLElement>(`body > [${MARK}]`);
  const root = document.getElementById("app");
  if (!still || !root) return;
  const focusable = ".landing a[href], .landing button, .landing input";
  const focused = still.contains(document.activeElement)
    ? [...still.querySelectorAll(focusable)].indexOf(document.activeElement as Element)
    : -1;
  const y = scrollY;
  still.remove();
  root.hidden = false;
  if (scrollY !== y) scrollTo(0, y);
  if (focused >= 0) root.querySelectorAll<HTMLElement>(focusable)[focused]?.focus();
}
