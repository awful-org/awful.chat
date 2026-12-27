import { describe, expect, it } from "vitest";
import { isSpoilerImage, shownFileName, withSpoiler } from "./spoiler-file";

const picture = () => new File([new Uint8Array([1, 2, 3])], "cat.png", { type: "image/png", lastModified: 5 });

describe("spoiler pictures", () => {
  it("marks a picture and takes the mark off again, keeping the rest of the file", async () => {
    const marked = withSpoiler(picture(), true);
    expect(isSpoilerImage(marked.name, marked.type)).toBe(true);
    expect(shownFileName(marked.name, marked.type)).toBe("cat.png");
    expect([marked.type, marked.lastModified, marked.size]).toEqual(["image/png", 5, 3]);
    expect(withSpoiler(marked, true)).toBe(marked);
    const plain = withSpoiler(marked, false);
    expect(plain.name).toBe("cat.png");
    expect(isSpoilerImage(plain.name, plain.type)).toBe(false);
  });

  it("means nothing on a file that is not shown as a picture", () => {
    const text = new File(["x"], "SPOILER_notes.txt", { type: "text/plain" });
    expect(isSpoilerImage(text.name, text.type)).toBe(false);
    expect(shownFileName(text.name, text.type)).toBe("SPOILER_notes.txt");
    expect(withSpoiler(text, true)).toBe(text);
  });

  it("always has a name to show", () => {
    expect(shownFileName("SPOILER_", "image/png")).toBe("image");
    expect(isSpoilerImage(undefined, "image/png")).toBe(false);
  });
});
