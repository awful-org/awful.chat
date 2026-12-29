/**
 * Mobile swipes in the chat: left on a message row to reply (the row
 * follows the finger), right anywhere in the message area to open the rooms
 * sidebar (nothing moves). While that sidebar is open, left anywhere on it
 * or on the dimmed chat beside it closes it.
 *
 * Decisions use the RAW finger travel; only the drawing is damped. The old
 * code compared the damped offset against the threshold, and its curve
 * (x * (1 - (x/180)^1.2)) peaked near 51px and fell back to 0 by 180px - a
 * 60px reply threshold was unreachable, and a long swipe snapped back.
 */

/** Finger travel, in px, that commits a reply (leftward). */
export const REPLY_THRESHOLD = 72;
/** Finger travel, in px, that opens the rooms sidebar (rightward) or closes it (leftward). */
export const SIDEBAR_THRESHOLD = 70;
/** The furthest a row is drawn from rest, however far the finger goes. */
export const MAX_DRAG = 72;

/**
 * Where to draw the row for a raw horizontal travel: one-to-one near rest,
 * easing toward MAX_DRAG, never past it and never back toward 0.
 */
export function dragOffset(raw: number): number {
  return Math.sign(raw) * MAX_DRAG * (1 - Math.exp(-Math.abs(raw) / MAX_DRAG));
}

/** Finger travel, in px, before a touch is read as going any direction. */
export const SWIPE_DEADZONE = 20;
/** How much more sideways than vertical a touch must go to be a swipe. */
export const SWIPE_DIRECTION_RATIO = 1.75;

/**
 * Watches one-finger touches on an area and calls `onSwipe` once per touch,
 * when its sideways travel satisfies `commits`. A touch that sets off
 * vertically is a scroll, and is left alone for good.
 */
export function regionSwipe(commits: (dx: number) => boolean, onSwipe: () => void) {
  let from: { x: number; y: number; sideways: boolean } | null = null;
  const end = () => {
    from = null;
  };
  return {
    start(e: TouchEvent) {
      const t = e.touches.length === 1 ? e.touches[0] : null;
      from = t ? { x: t.clientX, y: t.clientY, sideways: false } : null;
    },
    move(e: TouchEvent) {
      if (!from || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - from.x;
      const absX = Math.abs(dx);
      const absY = Math.abs(e.touches[0].clientY - from.y);
      if (absX < SWIPE_DEADZONE && absY < SWIPE_DEADZONE) return;
      if (!from.sideways) {
        if (absX > absY * SWIPE_DIRECTION_RATIO) from.sideways = true;
        else if (absY > absX) return end();
      }
      if (from.sideways && commits(dx)) {
        end();
        onSwipe();
      }
    },
    end,
  };
}

export type SwipeAction = "reply" | "sidebar" | null;

/** What a swipe of this raw travel has committed to, if anything. */
export function swipeAction(raw: number): SwipeAction {
  if (raw <= -REPLY_THRESHOLD) return "reply";
  if (raw >= SIDEBAR_THRESHOLD) return "sidebar";
  return null;
}
