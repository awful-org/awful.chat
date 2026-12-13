import { expect, it, vi } from "vitest";
import { boostStartupWindow } from "./startup-window";

it("preserves the probe and byte accounting, then restores the real rate after startup", () => {
  let total = 0;
  const meter = (bytes = 0) => (total += bytes);
  const wire = { downloaded: 0, downloadSpeed: meter };
  boostStartupWindow(wire);
  expect(wire.downloadSpeed()).toBe(0);
  wire.downloaded += 16384;
  expect(wire.downloadSpeed(16384)).toBe(16384);
  expect(wire.downloadSpeed()).toBeGreaterThan(16384);
  wire.downloaded += 262144;
  expect(wire.downloadSpeed(262144)).toBe(wire.downloaded);
  expect(wire.downloadSpeed).toBe(meter);
});

it("returns slow links to normal scheduling even if they never fill the window", () => {
  vi.useFakeTimers();
  try {
    const meter = () => 1024;
    const wire = { downloaded: 16384, downloadSpeed: meter };
    boostStartupWindow(wire);
    expect(wire.downloadSpeed()).toBeGreaterThan(1024);
    vi.advanceTimersByTime(1500);
    expect(wire.downloadSpeed()).toBe(1024);
    expect(wire.downloadSpeed).toBe(meter);
  } finally {
    vi.useRealTimers();
  }
});
