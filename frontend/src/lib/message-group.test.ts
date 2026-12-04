import { describe, expect, it } from "vitest";
import { GROUP_GAP_MS, startsMessageGroup } from "./message-group";

const at = (senderId: string, timestamp: number, replyTo?: { id: string }) => ({
  senderId,
  timestamp,
  replyTo,
});

describe("message groups", () => {
  it("start at the first message and at a new author", () => {
    expect(startsMessageGroup(at("alice", 0), undefined)).toBe(true);
    expect(startsMessageGroup(at("bob", 1000), at("alice", 0))).toBe(true);
  });

  it("run on for the same author within the gap, and break after it", () => {
    expect(startsMessageGroup(at("alice", 1000), at("alice", 0))).toBe(false);
    expect(startsMessageGroup(at("alice", GROUP_GAP_MS + 1), at("alice", 0))).toBe(true);
  });

  it("treat one person's ids as one author", () => {
    const didOf = (id: string) => (id === "peer-1" ? "did:key:alice" : id);
    expect(startsMessageGroup(at("peer-1", 1000), at("did:key:alice", 0), didOf)).toBe(false);
  });

  it("start again at a reply, so its quote is not read as the message above's", () => {
    expect(startsMessageGroup(at("alice", 1000, { id: "m1" }), at("alice", 0))).toBe(true);
  });
});
