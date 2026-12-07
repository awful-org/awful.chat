/**
 * From the landing page into the app, under a white flash.
 *
 * The landing page reaches the app by loading /app as a new document, as its
 * plain links always did: page-translation.ts relies on it, and so does
 * everything that reads the address once at startup. So the flash is in two
 * halves. The landing page grows it until the screen is white and leaves;
 * the new document starts under the same white (main.ts puts it up before
 * anything else runs) and fades it once the app's first screen is in
 * (App.svelte). A flag in sessionStorage tells the one about the other.
 */

const KEY = "awful:landing-flash";

let held: HTMLElement | null = null;

/** The smoothstep every part of the hero eases with. */
export const ease = (t: number) => t * t * (3 - 2 * t);

/** Run fn(t) for t from 0 to 1 over ms milliseconds, once a frame. */
export function animate(ms: number, fn: (t: number) => void): Promise<void> {
  return new Promise((done) => {
    const s = performance.now();
    (function frame(now: number) {
      const t = Math.min(1, (now - s) / ms);
      fn(t);
      if (t < 1) requestAnimationFrame(frame);
      else done();
    })(s);
  });
}

/** Load the app (or /qs, /qc), saying that the screen is white as it goes. */
export function enterApp(flash: boolean, path = "/app"): void {
  try {
    if (flash) sessionStorage.setItem(KEY, "1");
  } catch {
    // No storage: the app opens without the fade, which is all that is lost.
  }
  window.location.assign(path);
}

function whiteLayer(): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none";
  document.body.appendChild(el);
  return el;
}

/**
 * The flash: white from a point - the fingers' touch, or a button - that
 * glows and flickers a moment, then swells past the edges of the screen.
 * Resolves with the layer once the screen is white; glow, if given, is the
 * fresco's light at the fingertips, brightening along with it.
 */
export async function burst(
  at: { x: number; y: number },
  glow?: (g: number) => void
): Promise<HTMLElement> {
  const el = whiteLayer();
  const paint = (r: number) => {
    el.style.background = `radial-gradient(circle at ${at.x}px ${at.y}px, #fff 0, #fff ${r}px, rgba(255, 255, 255, 0) ${r * 2.6 + 40}px)`;
  };
  const flick = (t: number) => 0.94 + 0.06 * Math.sin(t * Math.PI * 3); // a breath, not a strobe
  await animate(380, (t) => {
    glow?.((0.15 + 0.5 * t) * flick(t));
    paint((4 + 26 * t) * flick(t));
  });
  const reach = Math.hypot(Math.max(at.x, innerWidth - at.x), Math.max(at.y, innerHeight - at.y));
  await animate(420, (t) => {
    glow?.(0.65 + 0.35 * t);
    paint(30 + t * t * t * reach);
  });
  el.style.background = "#fff";
  return el;
}

/** With reduced motion: no burst of light, the screen fades to white. */
export async function fadeToWhite(): Promise<HTMLElement> {
  const el = whiteLayer();
  el.style.background = "#fff";
  el.style.opacity = "0";
  await animate(260, (t) => (el.style.opacity = String(t)));
  return el;
}

/** Keep a white layer up within the page until releaseFlash fades it. */
export function holdWhite(el: HTMLElement): void {
  if (held && held !== el) held.remove();
  held = el;
}

/** A landing page never arrives under the flash: drop a flag left behind. */
export function forgetFlash(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}


/**
 * The new document's half: if the landing page left under the flash, cover
 * this one in the same white at once. Synchronous, and first in main.ts, so
 * nothing paints before it.
 */
export function holdFlash(): void {
  let flag: string | null = null;
  try {
    flag = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
  if (!flag || !document.body) return;
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;background:#fff;pointer-events:none";
  document.body.appendChild(el);
  held = el;
}

/**
 * Fade the white once the first screen is up: a beat, then half a second.
 * Does nothing when there is no flash, and only once when there is.
 */
export function releaseFlash(): void {
  const el = held;
  if (!el) return;
  held = null;
  // Two frames: the screen that was just rendered has been painted.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      setTimeout(async () => {
        await animate(520, (t) => {
          el.style.opacity = String(1 - ease(t));
        });
        el.remove();
      }, 90);
    })
  );
}
