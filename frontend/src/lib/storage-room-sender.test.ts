import { beforeEach, expect, it, vi } from "vitest";
import { bulkPutMessages, getDB, roomHasMessageFrom } from "./storage";
import { initStorageCrypto } from "./storage-crypto";
import { MessageType, type Message } from "./types/message";

function message(i: number, senderId: string, roomCode = "archive"): Message {
  return {
    id: `msg-${String(i).padStart(6, "0")}`,
    roomCode, senderId, senderName: "Alice", timestamp: 1000 + i, lamport: i,
    type: MessageType.Text, content: `message ${i}`, attachments: [],
  };
}

beforeEach(async () => {
  await initStorageCrypto(new Uint8Array(32).fill(7));
  await (await getDB()).clear("messages");
});

it("requires the sender and room on the same row, even for prolific senders", async () => {
  await bulkPutMessages([
    ...Array.from({ length: 100 }, (_, i) => message(i, "alice", "other")),
    message(100, "bob"),
  ]);
  expect(await roomHasMessageFrom("archive", "alice")).toBe(false);
  expect(await roomHasMessageFrom("archive", "bob")).toBe(true);
  await bulkPutMessages([message(101, "alice")]);
  expect(await roomHasMessageFrom("archive", "alice")).toBe(true);
});

it("respects the room lamport range and the end of plaintext migration", async () => {
  const db = await getDB();
  await db.put("messages", message(-1, "alice"));
  await db.put("messages", message(0, "bob"));
  expect(await roomHasMessageFrom("archive", "alice")).toBe(false);
  expect(await roomHasMessageFrom("archive", "bob")).toBe(true);
  vi.stubGlobal("localStorage", { getItem: () => "done" });
  try {
    expect(await roomHasMessageFrom("archive", "bob")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

// From frontend, run against either revision of storage.ts:
// BENCH_ROOM_SENDER=1 node_modules/.bin/vitest run src/lib/storage-room-sender.test.ts
it.runIf(process.env.BENCH_ROOM_SENDER === "1")("benchmarks archive membership", async () => {
  for (let start = 0; start < 10_000; start += 500) {
    await bulkPutMessages(Array.from({ length: 500 }, (_, j) => {
      const i = start + j;
      return message(i, i === 42 ? "former-member" : `regular-${i % 20}`);
    }));
  }
  for (const [sender, expected] of [
    ["former-member", true], ["unknown", false], ["regular-1", true],
  ] as const) {
    const times = [];
    for (let i = 0; i < 18; i++) {
      const start = performance.now();
      const result = await roomHasMessageFrom("archive", sender);
      const elapsed = performance.now() - start;
      expect(result).toBe(expected);
      if (i >= 3) times.push(elapsed);
    }
    process.stdout.write(`${sender} median ms: ${times.sort((a, b) => a - b)[7]}\n`);
  }
}, 120_000);
