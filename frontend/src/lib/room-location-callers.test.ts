import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The body of a function in a source file, up to the next one at its depth. */
function body(source: string, signature: string): string {
  const at = source.indexOf(signature);
  expect(at, signature).toBeGreaterThan(-1);
  const end = source.indexOf("\n  }\n", at);
  return source.slice(at, end);
}

describe("where room-location is used", () => {
  it("takes an incoming link out of the address before main.ts waits or loads anything", () => {
    const main = readFileSync("src/main.ts", "utf8");
    const at = main.indexOf("takeRoomFromAddress();");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(main.indexOf("await "));
    expect(at).toBeLessThan(main.indexOf("preloadPage("));
    expect(at).toBeLessThan(main.indexOf("mount("));
  });

  // In room A, an invitation pasted for room B: Back from B goes to A. The
  // entry A stands for must not be overwritten on the way.
  it("joins without rewriting the history entry it was joined from", () => {
    const view = readFileSync("src/lib/components/AppView.svelte", "utf8");
    const join = body(view, "async function handleJoin(");
    expect(join).not.toMatch(/history\.(replaceState|pushState)/);
    expect(join).toContain("showPlace(roomPlace(");
  });

  it("leaves to the next unlock what the entry stands for, as a reload does", () => {
    const view = readFileSync("src/lib/components/AppView.svelte", "utf8");
    expect(view).toContain("park(placeToReopen(opening));");
  });
});
