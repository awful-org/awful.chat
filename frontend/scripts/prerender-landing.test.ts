import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LANDING_VARIANTS, renderLanding } from "../src/landing/prerender";
// @ts-expect-error - plain .mjs, no types
import { checkPage, fillShell, structuredFaqQuestions } from "./prerender-landing.mjs";

const shell = readFileSync("index.html", "utf8");
/** The shell's document, without its structured data, which names the questions too. */
const shellBody = shell.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "");
const questions: string[] = structuredFaqQuestions(shell);

describe("the pre-rendered landing page", () => {
  it("carries the heading and every FAQ question, in every variant", () => {
    expect(questions.length).toBeGreaterThan(5);
    for (const flags of Object.values(LANDING_VARIANTS)) {
      const html = fillShell(shell, renderLanding(flags));
      expect(html).toMatch(/<h1[^>]*>Privacy is <span[^>]*>not<\/span> optional\.<\/h1>/);
      for (const q of questions) expect(html).toContain(q);
      // The build's own check, minus what only a build has.
      expect(checkPage(html, { css: "", faqQuestions: questions, assetExists: () => true })
        .filter((p: string) => !p.startsWith("class "))).toEqual([]);
    }
  });

  it("puts the page inside the app's element, once, and nowhere else", () => {
    const html = fillShell(shell, renderLanding({ useQs: true, useQc: true }));
    expect(html.match(/<div id="app">/g)).toHaveLength(1);
    expect(html).toContain('<div id="app"><div data-prerendered>');
    expect(html.indexOf("<h1")).toBeGreaterThan(html.indexOf('<div id="app">'));
    // Everything but the app's element is the shell, byte for byte.
    expect(html.replace(/<div id="app">[\s\S]*<\/div><\/div>(?=\s*<script)/, '<div id="app"></div>')).toBe(shell);
  });

  it("is in no other page: the shell every other path gets is empty", () => {
    expect(shell).toContain('<div id="app"></div>');
    expect(shellBody).not.toMatch(/<h1/);
    expect(shellBody).not.toContain("Privacy is");
    for (const q of questions) expect(shellBody).not.toContain(q);
  });

  it("shows the No account section and its nav entry only with /qs or /qc on", () => {
    const off = renderLanding({ useQs: false, useQc: false });
    const qs = renderLanding({ useQs: true, useQc: false });
    const qc = renderLanding({ useQs: false, useQc: true });
    expect(off).not.toContain('id="quick"');
    expect(off).not.toContain(">No account</a>");
    expect(qs).toContain(">No account</a>");
    expect(off).toContain("03 Identity");
    expect(qs).toContain('href="/qs"');
    expect(qs).not.toContain('href="/qc"');
    expect(qc).toContain('href="/qc"');
    expect(qc).not.toContain('href="/qs"');
    expect(qs).toContain("04 Identity");
  });

  it("refuses a shell without exactly one empty app element", () => {
    expect(() => fillShell("<body></body>", "x")).toThrow();
    expect(() => fillShell('<div id="app"></div><div id="app"></div>', "x")).toThrow();
  });
});
