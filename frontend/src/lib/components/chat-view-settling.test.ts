import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("src/lib/components/ChatView.svelte", "utf8");

function between(from: string, to: string): string {
  const start = source.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  const end = source.indexOf(to, start);
  expect(end, to).toBeGreaterThan(start);
  return source.slice(start, end);
}

// What a browser paints cannot be seen from here; these hold the choices the
// painted frames were measured with.
describe("a conversation opening", () => {
  it("is covered from its first frame, never once its rows are showing", () => {
    expect(source).toContain("{#if settling || (visibleMessages.length === 0 && syncing !== null)}");
    expect(between("function beginSettling(", "\n  }\n")).not.toContain("setTimeout");
  });

  it("draws the skeleton, and the empty room's words, only if it takes a while", () => {
    expect(between("{#if settling ||", "animate-pulse")).toContain("late-in");
    expect(between("{#if syncing === null}", "No messages yet.")).toContain("late-in");
  });

  it("does not keep stored messages back for a history push", () => {
    expect(between("const landed =", ";")).toContain("!(empty && syncing !== null)");
  });

  it("lands on the newest row before it is painted", () => {
    const landing = between("if (initialScrollDone || !messagesEl", "});");
    expect(landing).toContain('_scrollToBottomNow("instant")');
    expect(landing).not.toContain("requestAnimationFrame");
  });
});

describe("a list following its newest message", () => {
  it("is held at the bottom between layout and paint", () => {
    const follow = between("new ResizeObserver(() => {\n      if (autoScroll && initialScrollDone)", "observer.disconnect()");
    expect(follow).toContain('_scrollToBottomNow("instant")');
    expect(follow).not.toContain("requestAnimationFrame");
    expect(follow).toContain("observer.observe(messagesContentEl)");
    expect(follow).toContain("observer.observe(messagesEl)");
  });
});
