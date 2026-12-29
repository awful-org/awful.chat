import { describe, expect, it, vi } from "vitest";
import {
  MAX_DRAG,
  REPLY_THRESHOLD,
  SIDEBAR_THRESHOLD,
  dragOffset,
  regionSwipe,
  swipeAction,
} from "./swipe";

describe("swipeAction", () => {
  it("replies once the finger has travelled the threshold left", () => {
    expect(swipeAction(-(REPLY_THRESHOLD - 1))).toBeNull();
    expect(swipeAction(-REPLY_THRESHOLD)).toBe("reply");
    // A long swipe still replies - the old damped check read ~0 out here.
    expect(swipeAction(-400)).toBe("reply");
  });

  it("opens the sidebar once the finger has travelled the threshold right", () => {
    expect(swipeAction(SIDEBAR_THRESHOLD - 1)).toBeNull();
    expect(swipeAction(SIDEBAR_THRESHOLD)).toBe("sidebar");
  });
});

describe("dragOffset", () => {
  it("follows the finger near rest and keeps its direction", () => {
    expect(dragOffset(0)).toBe(0);
    expect(dragOffset(-10)).toBeLessThan(0);
    expect(Math.abs(dragOffset(-10))).toBeGreaterThan(8);
  });

  it("only ever grows, and never passes the cap", () => {
    let prev = 0;
    for (let x = 1; x <= 600; x += 10) {
      const d = Math.abs(dragOffset(-x));
      expect(d).toBeGreaterThan(prev);
      expect(d).toBeLessThan(MAX_DRAG);
      prev = d;
    }
  });
});

describe("regionSwipe", () => {
  const touch = (...points: [number, number][]) =>
    ({ touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) }) as unknown as TouchEvent;
  const leftward = () => {
    const onSwipe = vi.fn();
    return { onSwipe, swipe: regionSwipe((dx) => dx <= -SIDEBAR_THRESHOLD, onSwipe) };
  };

  it("fires once per touch, past the threshold and only that way", () => {
    const { onSwipe, swipe } = leftward();
    swipe.start(touch([200, 300]));
    swipe.move(touch([200 - SIDEBAR_THRESHOLD + 1, 300]));
    expect(onSwipe).not.toHaveBeenCalled();
    swipe.move(touch([120, 305]));
    swipe.move(touch([60, 305]));
    expect(onSwipe).toHaveBeenCalledTimes(1);

    swipe.start(touch([100, 300]));
    swipe.move(touch([250, 300]));
    expect(onSwipe).toHaveBeenCalledTimes(1);
  });

  it("leaves a scroll alone, even one that turns sideways", () => {
    const { onSwipe, swipe } = leftward();
    swipe.start(touch([200, 300]));
    swipe.move(touch([195, 340]));
    swipe.move(touch([40, 340]));
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it("ignores two fingers and a touch that has ended", () => {
    const { onSwipe, swipe } = leftward();
    swipe.start(touch([200, 300], [250, 300]));
    swipe.move(touch([40, 300]));
    swipe.start(touch([200, 300]));
    swipe.end();
    swipe.move(touch([40, 300]));
    expect(onSwipe).not.toHaveBeenCalled();
  });
});
