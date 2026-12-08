import { describe, expect, it } from "vitest";
import { applyEdits, latestEditable } from "./edits";
import { MessageType, type Message } from "./types/message";

function row(over: Partial<Message> & Pick<Message, "id" | "lamport">): Message {
  return {
    roomCode: "r",
    senderId: "did:a",
    senderName: "A",
    timestamp: over.lamport * 1000,
    type: MessageType.Text,
    content: "",
    attachments: [],
    ...over,
  };
}

const same = (id: string) => id;

describe("applyEdits", () => {
  it("shows the author's latest edit, by lamport", () => {
    const msg = row({ id: "m", lamport: 1, content: "helo" });
    const e1 = row({ id: "e1", lamport: 2, type: MessageType.Edit, reactionTo: "m", content: "hello" });
    const e2 = row({ id: "e2", lamport: 3, type: MessageType.Edit, reactionTo: "m", content: "hello!" });
    const { shown } = applyEdits([msg, e2, e1], same);
    expect(shown[0].content).toBe("hello!");
    expect(shown[0].editedAt).toBe(3000);
    expect(msg.content).toBe("helo");
  });

  it("breaks a lamport tie by id, so every device agrees", () => {
    const msg = row({ id: "m", lamport: 1, content: "a" });
    const x = row({ id: "x", lamport: 2, type: MessageType.Edit, reactionTo: "m", content: "x" });
    const y = row({ id: "y", lamport: 2, type: MessageType.Edit, reactionTo: "m", content: "y" });
    expect(applyEdits([msg, x, y], same).shown[0].content).toBe("y");
    expect(applyEdits([msg, y, x], same).shown[0].content).toBe("y");
  });

  it("ignores an edit from anyone but the author", () => {
    const msg = row({ id: "m", lamport: 1, content: "mine" });
    const forged = row({
      id: "e", lamport: 2, senderId: "did:b", type: MessageType.Edit, reactionTo: "m", content: "theirs",
    });
    const { shown } = applyEdits([msg, forged], same);
    expect(shown[0]).toBe(msg);
  });

  it("does not let someone else's later edit hide the author's", () => {
    const msg = row({ id: "m", lamport: 1, content: "a" });
    const mine = row({ id: "e1", lamport: 2, type: MessageType.Edit, reactionTo: "m", content: "b" });
    const theirs = row({
      id: "e2", lamport: 3, senderId: "did:b", type: MessageType.Edit, reactionTo: "m", content: "c",
    });
    expect(applyEdits([msg, mine, theirs], same).shown[0].content).toBe("b");
  });

  it("matches the author across peerId and DID forms", () => {
    const msg = row({ id: "m", lamport: 1, senderId: "12D3peer", content: "a" });
    const edit = row({ id: "e", lamport: 2, senderId: "did:a", type: MessageType.Edit, reactionTo: "m", content: "b" });
    const authorOf = (id: string) => (id === "12D3peer" ? "did:a" : id);
    expect(applyEdits([msg, edit], authorOf).shown[0].content).toBe("b");
  });

  it("edits only text, never a file or a plugin card", () => {
    const file = row({ id: "f", lamport: 1, type: MessageType.File, content: "cap" });
    const edit = row({ id: "e", lamport: 2, type: MessageType.Edit, reactionTo: "f", content: "new" });
    expect(applyEdits([file, edit], same).shown[0]).toBe(file);
  });

  it("refuses an edit that claims to come before its message", () => {
    const msg = row({ id: "m", lamport: 5, content: "a" });
    const edit = row({ id: "e", lamport: 4, type: MessageType.Edit, reactionTo: "m", content: "b" });
    expect(applyEdits([msg, edit], same).shown[0]).toBe(msg);
  });

  it("hands back the same objects when nothing changed", () => {
    const plain = row({ id: "p", lamport: 1, content: "x" });
    const msg = row({ id: "m", lamport: 2, content: "a" });
    const edit = row({ id: "e", lamport: 3, type: MessageType.Edit, reactionTo: "m", content: "b" });
    const list = [plain, msg, edit];
    const first = applyEdits(list, same);
    const second = applyEdits([...list, row({ id: "n", lamport: 4, content: "new" })], same, first.byTarget);
    expect(second.shown[0]).toBe(plain);
    expect(second.shown[1]).toBe(first.shown[1]);
    expect(applyEdits([plain], same).shown).toEqual([plain]);
  });
});

describe("latestEditable", () => {
  it("finds my newest text message, skipping others and files", () => {
    const rows = [
      row({ id: "1", lamport: 1, senderId: "me" }),
      row({ id: "2", lamport: 2, senderId: "me", type: MessageType.Reply }),
      row({ id: "3", lamport: 3, senderId: "me", type: MessageType.File }),
      row({ id: "4", lamport: 4, senderId: "you" }),
    ];
    expect(latestEditable(rows, (id) => id === "me")?.id).toBe("2");
    expect(latestEditable(rows, () => false)).toBeNull();
  });
});
