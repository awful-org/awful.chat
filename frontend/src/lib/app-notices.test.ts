import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_DISMISS_MS,
  PausableTimer,
  STORAGE_WARNING,
  STORAGE_WARNING_QUIET_MS,
  autoDismisses,
  isStickyMessage,
  isStorageWarning,
  rememberStorageWarningClosed,
  storageWarningDue,
} from "./app-notices";

describe("which toasts go on their own", () => {
  it("lets a passing warning go and keeps errors and warnings to act on", () => {
    expect(autoDismisses({ tone: "warning", sticky: false })).toBe(true);
    expect(autoDismisses({ tone: "error", sticky: false })).toBe(false);
    expect(autoDismisses({ tone: "warning", sticky: true })).toBe(false);
  });

  it("treats the stored-data and clock warnings as ones to act on", () => {
    expect(isStickyMessage(STORAGE_WARNING)).toBe(true);
    expect(isStickyMessage("A bad update on 2026-09-02 damaged 3 stored records on this device")).toBe(true);
    expect(isStickyMessage("Backup file received - open Settings > Data to restore it.")).toBe(true);
    expect(isStickyMessage("Check automatic date and time.")).toBe(true);
    expect(isStickyMessage("DeepFilterNet noise suppression can't run on this device")).toBe(false);
  });

  it("waits about eight seconds", () => {
    expect(AUTO_DISMISS_MS).toBe(8_000);
  });
});

describe("PausableTimer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires once after its time", () => {
    const fire = vi.fn();
    new PausableTimer(1000, fire);
    vi.advanceTimersByTime(999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("stops while held and resumes with what was left", () => {
    const fire = vi.fn();
    const t = new PausableTimer(1000, fire);
    vi.advanceTimersByTime(600);
    t.hold("hover");
    vi.advanceTimersByTime(10_000);
    expect(fire).not.toHaveBeenCalled();
    t.release("hover");
    vi.advanceTimersByTime(399);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("keeps waiting until every hold is released", () => {
    const fire = vi.fn();
    const t = new PausableTimer(1000, fire);
    t.hold("hover");
    t.hold("focus");
    t.release("hover");
    vi.advanceTimersByTime(5000);
    expect(fire).not.toHaveBeenCalled();
    t.release("focus");
    vi.advanceTimersByTime(1000);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("ignores a release it never held and never fires once cancelled", () => {
    const fire = vi.fn();
    const t = new PausableTimer(1000, fire);
    t.release("hover");
    t.hold("hidden");
    t.release("focus");
    vi.advanceTimersByTime(5000);
    expect(fire).not.toHaveBeenCalled();
    t.cancel();
    t.release("hidden");
    vi.advanceTimersByTime(5000);
    expect(fire).not.toHaveBeenCalled();
  });
});

describe("the storage warning", () => {
  function memory() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
  }

  it("is recognised by its text", () => {
    expect(isStorageWarning(STORAGE_WARNING)).toBe(true);
    expect(isStorageWarning("Backup file received")).toBe(false);
  });

  it("is raised until closed, then quiet for a week", () => {
    const store = memory();
    const now = 1_800_000_000_000;
    expect(storageWarningDue(now, store)).toBe(true);
    rememberStorageWarningClosed(now, store);
    expect(storageWarningDue(now + 1, store)).toBe(false);
    expect(storageWarningDue(now + STORAGE_WARNING_QUIET_MS - 1, store)).toBe(false);
    expect(storageWarningDue(now + STORAGE_WARNING_QUIET_MS, store)).toBe(true);
  });

  it("is raised when the record is unreadable or from the future", () => {
    const now = 1_800_000_000_000;
    const store = memory();
    store.setItem("awful:storage-warning-closed:v1", "garbage");
    expect(storageWarningDue(now, store)).toBe(true);
    rememberStorageWarningClosed(now + 60_000, store);
    expect(storageWarningDue(now, store)).toBe(true);
    expect(storageWarningDue(now, null)).toBe(true);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(storageWarningDue(now, throwing)).toBe(true);
    expect(() => rememberStorageWarningClosed(now, throwing)).not.toThrow();
  });
});
