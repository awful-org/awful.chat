import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Wiring only. The rules are tested as behaviour where they live:
 * typing.test.ts (the words and which are names, what the live region
 * says) and typing.svelte.test.ts (blocked people). What is left is where
 * the components put the line and what they hand it - there is no DOM in
 * these tests - and the CSS that stills the dots. How it looks is for a
 * browser.
 */
const chat = readFileSync("src/lib/components/ChatView.svelte", "utf8");
const panel = readFileSync("src/lib/components/FloatingDmPanel.svelte", "utf8");
const line = readFileSync("src/lib/components/TypingIndicator.svelte", "utf8");
const dots = readFileSync("src/lib/components/TypingDots.svelte", "utf8");

/** From `from` up to `to`, both found after `start`. */
function between(source: string, from: string, to: string): string {
  const a = source.indexOf(from);
  expect(a, from).toBeGreaterThan(-1);
  const b = source.indexOf(to, a);
  expect(b, to).toBeGreaterThan(a);
  return source.slice(a, b);
}

describe("ChatView: the typing strip", () => {
  // The line used to sit squeezed against the input.
  it("is not in the composer", () => {
    const composer = chat.slice(chat.indexOf("<form\n      onsubmit"));
    expect(composer).not.toContain("TypingIndicator");
    expect(composer).not.toContain("typingPieces");
    expect(composer).not.toContain("typingText");
  });

  // Under the scrolled list, not in it: the line shows wherever the reader
  // is, and nothing in the list moves when it comes or goes.
  it("sits under the message list, outside its scrolled content, always there", () => {
    const tail = between(chat, "{#each visiblePluginErrors", "{#if settling ||");
    const closeList = tail.indexOf("</div>\n      </div>");
    const strip = tail.indexOf('<div class="flex h-6 shrink-0 items-center px-4">');
    expect(closeList).toBeGreaterThan(-1);
    expect(strip).toBeGreaterThan(closeList);
    const stripBody = tail.slice(strip);
    expect(stripBody).toContain("<TypingIndicator parts={typingPieces} />");
    expect(stripBody.slice(0, stripBody.indexOf("<TypingIndicator"))).not.toContain("{#if");
  });

  it("speaks only what nextTypingAnnouncement says", () => {
    expect(chat).toContain("nextTypingAnnouncement(typingAnnounced, typingRoom, typingText)");
    expect(chat).toMatch(/aria-live="polite" aria-atomic="true">\s*\{typingSpoken\}/);
  });
});

describe("FloatingDmPanel: the typing strip", () => {
  it("sits under its list, always there while the panel is open", () => {
    const tail = between(panel, "bind:this={list}", "{#if inboxWarning}");
    const strip = tail.indexOf('<div class="flex h-6 shrink-0 items-center px-2">');
    expect(strip).toBeGreaterThan(-1);
    expect(tail.slice(strip)).toContain("<TypingIndicator parts={typingPieces} />");
  });

  // Collapsed there is no list, so the header says it, with the same dots.
  it("says it in the header only while minimized", () => {
    const header = between(panel, "{#if peerTyping && dmPanel.minimized}", "{/if}");
    expect(header).toContain("<TypingDots />");
  });

  it("keeps its live region mounted while minimized", () => {
    expect(panel).toMatch(/aria-live="polite" aria-atomic="true">\s*\{typingSpoken\}/);
    expect(panel.indexOf("{typingSpoken}")).toBeLessThan(panel.indexOf("{#if !dmPanel.minimized}"));
  });
});

describe("TypingIndicator and TypingDots", () => {
  it("is hidden from assistive tech: the live region speaks for it", () => {
    expect(line).toContain('aria-hidden="true"');
    expect(line).not.toContain("aria-live");
    expect(dots).toContain('aria-hidden="true"');
  });

  it("fades quickly, and not at all under reduced motion", () => {
    expect(line).toContain("prefersReducedMotion.current ? 0 : 120");
    expect(line).toContain("transition:fade={{ duration: fadeMs }}");
  });

  it("stills the dots under reduced motion", () => {
    expect(dots).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.typing-dots > span \{\s*animation: none;/
    );
  });
});
