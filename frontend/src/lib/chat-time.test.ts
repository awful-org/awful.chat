import { expect, it } from "vitest";
import { formatTime } from "./chat-time";

it("matches the original chat clock for every minute and on repeat renders", () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 59, 999);
  for (let i = 0; i < 1440; i++) {
    const ts = start + i * 60_000;
    const expected = new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    expect(formatTime(ts)).toBe(expected);
    expect(formatTime(ts)).toBe(expected);
  }
});

it("handles invalid dates, pre-epoch times and both US DST boundaries", () => {
  for (const ts of [
    NaN, Infinity, 9e15, -1, 0,
    Date.UTC(2026, 2, 8, 6, 59), Date.UTC(2026, 2, 8, 7),
    Date.UTC(2026, 10, 1, 5, 59), Date.UTC(2026, 10, 1, 6),
  ]) {
    expect(formatTime(ts)).toBe(
      new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }),
    );
  }
});
