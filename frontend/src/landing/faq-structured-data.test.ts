import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * index.html's FAQPage JSON-LD mirrors the landing page's FAQ. Search engines
 * cross-check the two, and structured data for a question the page does not
 * show is against their rules, so the questions must be the same, in the same
 * order. (The answers there may be shorter; that part is for a person.)
 */
describe("the FAQ structured data", () => {
  it("asks exactly the questions the landing page shows", () => {
    const html = readFileSync("index.html", "utf8");
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
      (m) => JSON.parse(m[1])
    );
    const faq = blocks.find((b) => b["@type"] === "FAQPage");
    expect(faq).toBeTruthy();
    const structured = faq.mainEntity.map((q: { name: string }) => q.name);

    const landing = readFileSync("src/Landing.svelte", "utf8");
    const onPage = [...landing.matchAll(/^\s*q: "(.*)",$/gm)].map((m) => m[1]);

    expect(onPage.length).toBeGreaterThan(0);
    expect(structured).toEqual(onPage);
  });
});
