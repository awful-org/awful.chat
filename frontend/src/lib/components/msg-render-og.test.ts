import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ogPictureFit } from "$lib/og-preview";

const source = readFileSync("src/lib/components/MsgRender.svelte", "utf8");
const chat = readFileSync("src/lib/components/ChatView.svelte", "utf8");

describe("Open Graph preview layout", () => {
  it("marks the whole request lifecycle for the conversation settling gate", () => {
    expect(source).toContain("let ogLoading = $state(false)");
    expect(source).toContain("ogLoading = true");
    expect(source).toContain("data-og-loading={ogLoading ? \"true\" : undefined}");
    expect(source).toContain("ogLoading = false;");
    expect(chat).toContain("!el.querySelector('[data-og-loading=\"true\"]')");
  });

  it("holds the picture's frame open before the preview is known", () => {
    expect(source).toMatch(/\{:else if ogPending\}\s*<div[^>]*style=\{OG_FRAME_STYLE\}/);
    // The held frame, the picture and the video's poster: all the same one.
    expect(source.match(/style=\{OG_FRAME_STYLE\}/g)).toHaveLength(3);
  });

  it("fills the frame with a picture of nearly its shape and shows others whole", () => {
    const fit = (imageWidth?: number, imageHeight?: number) =>
      ogPictureFit({ url: "", mediaType: "image", imageWidth, imageHeight });
    expect(fit(1200, 630)).toBe("object-cover");
    expect(fit(1280, 720)).toBe("object-cover");
    expect(fit(400, 400)).toBe("object-contain");
    expect(fit()).toBe("object-contain");
  });

  it("clears loading on success, on failure and while told to wait", () => {
    const fetching = source.slice(source.indexOf("fetchOgPreview(previewUrl"));
    expect(fetching.match(/ogLoading = false/g)!.length).toBeGreaterThanOrEqual(3);
  });

  it("gives a video element only what it can play, and links the rest", () => {
    expect(source).toContain("playableVideo(ogPreview)");
    expect(source).toContain("src={ogVideo}");
    expect(source).not.toContain("src={ogPreview.video}");
  });
});
