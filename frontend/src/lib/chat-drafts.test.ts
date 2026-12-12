import { describe, expect, it } from "vitest";
import { ChatDrafts, DraftSession } from "./chat-drafts.svelte";
import { notifyIdentityLock, notifySessionEnd } from "./identity/lock-events";

describe("chat drafts", () => {
  it("restores each DM verbatim, including its own mention bindings", () => {
    const drafts = new ChatDrafts();
    const a = drafts.forChat("dm-a");
    a.text = "  @Sam\nunfinished ";
    a.setMention("Sam", "did:a");

    const b = drafts.forChat("dm-b");
    expect(b.text).toBe("");
    expect(b.mentions.size).toBe(0);
    b.text = "@Sam";
    b.setMention("Sam", "did:b");

    expect(drafts.forChat("dm-a").text).toBe("  @Sam\nunfinished ");
    expect(drafts.forChat("dm-a").mentions.get("Sam")).toBe("did:a");
    expect(drafts.forChat("dm-b").text).toBe("@Sam");
    expect(drafts.forChat("dm-b").mentions.get("Sam")).toBe("did:b");
  });

  it("clears only the submitted DM when a send finishes after switching", () => {
    const drafts = new ChatDrafts();
    const a = drafts.forChat("dm-a");
    a.text = "@Sam";
    a.setMention("Sam", "did:a");
    const sent = a.captureSend();
    drafts.forChat("dm-b").text = "@Sam";
    expect(sent()).toBe(true);
    expect(drafts.forChat("dm-a").text).toBe("");
    expect(a.mentions.size).toBe(0);
    expect(drafts.forChat("dm-b").text).toBe("@Sam");
  });

  it("keeps a newer edit even when the same words were retyped", () => {
    const a = new ChatDrafts().forChat("dm-a");
    a.text = "hello";
    const sent = a.captureSend();
    a.text = "";
    a.text = "hello";
    expect(sent()).toBe(false);
    expect(a.text).toBe("hello");
  });

  it("isolates channels and forgets drafts on removal or lock", () => {
    const drafts = new ChatDrafts();
    drafts.forChat("room", "one").text = "room draft";
    expect(drafts.forChat("room", "two").text).toBe("");
    drafts.forChat("dm-a").text = "private";
    drafts.forget("room");
    expect(drafts.forChat("room", "one").text).toBe("");
    expect(drafts.forChat("dm-a").text).toBe("private");
    drafts.clear();
    expect(drafts.forChat("dm-a").text).toBe("");
  });

  it("shares the same DM between panel and pane without clearing a newer mention", () => {
    const drafts = new ChatDrafts();
    const panel = drafts.forChat("dm-a");
    const pane = drafts.forChat("dm-a", "");
    pane.text = "@Sam\nhello";
    pane.setMention("Sam", "did:a");
    expect(panel.text).toBe("@Sam\nhello");
    expect(panel.mentions.get("Sam")).toBe("did:a");
    const finish = panel.captureSend();
    pane.setMention("Sam", "did:b");
    expect(finish()).toBe(false);
    expect(panel.mentions.get("Sam")).toBe("did:b");
  });

  it("only rolls back the latest failed attachment, once, into its own chat", () => {
    const drafts = new ChatDrafts();
    const a = drafts.forChat("dm-a");
    a.text = "old";
    const old = a.beginAttachmentSend();
    a.text = "@Sam";
    a.setMention("Sam", "did:a");
    const latest = a.beginAttachmentSend();
    drafts.forChat("dm-b").text = "other";
    expect(old(false)).toBe(false);
    expect(a.text).toBe("");
    expect(latest(false)).toBe(true);
    expect(a.text).toBe("@Sam");
    expect(a.mentions.get("Sam")).toBe("did:a");
    expect(drafts.forChat("dm-b").text).toBe("other");
    expect(latest(false)).toBe(false);
  });

  it.each(["clear", "edit then erase", "stage another file", "success", "remove"])(
    "does not resurrect a caption or mentions after %s", (action) => {
      const drafts = new ChatDrafts();
      const a = drafts.forChat("dm-a");
      a.text = "@Sam";
      a.setMention("Sam", "did:a");
      const finish = a.beginAttachmentSend();
      if (action === "edit then erase") a.text = "new";
      if (action === "clear" || action === "edit then erase") a.text = "";
      if (action === "stage another file") a.changed();
      if (action === "success") finish(true);
      if (action === "remove") drafts.forget("dm-a");
      expect(finish(false)).toBe(false);
      expect(a.text).toBe("");
      expect(a.mentions.size).toBe(0);
    }
  );

  it.each([notifyIdentityLock, notifySessionEnd])("revokes retained references on %s", (end) => {
    const session = new DraftSession();
    const dispose = session.watch(() => {});
    try {
      const a = session.current.forChat("dm-a");
      const b = session.current.forChat("dm-b");
      a.text = b.text = "@Sam";
      a.setMention("Sam", "did:a");
      b.setMention("Sam", "did:b");
      const sent = a.captureSend();
      const rollback = b.beginAttachmentSend();
      end();
      const fresh = session.current.forChat("dm-a");
      expect(fresh.text).toBe("");
      fresh.text = "@Sam";
      a.text = "late callback";
      a.setMention("Sam", "did:old");
      expect(sent()).toBe(false);
      expect(rollback(false)).toBe(false);
      expect(a.text).toBe("");
      expect(a.mentions.size).toBe(0);
      expect(b.text).toBe("");
      expect(b.mentions.size).toBe(0);
      expect(fresh.text).toBe("@Sam");
      expect(fresh.mentions.size).toBe(0);
    } finally {
      dispose();
    }
  });
});
