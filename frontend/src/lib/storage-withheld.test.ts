import { beforeEach, expect, it } from "vitest";
import {
  getAttachmentsByInfoHash,
  getSeedableFiles,
  getWithheldFileHashes,
  putAttachment,
  setAttachmentsWithheld,
  updateAttachmentStatus,
  wipeLocalDatabase,
} from "./storage";
import { initStorageCrypto } from "./storage-crypto";
import type { Attachment } from "./types/message";

beforeEach(async () => {
  await initStorageCrypto(new Uint8Array(32).fill(42));
  await wipeLocalDatabase();
});

const row = (id: string, infoHash: string, status: Attachment["status"] = "seeding"): Attachment => ({
  id, roomCode: "room-a", messageId: `m-${id}`, infoHash, filename: "song.mp3",
  mimeType: "audio/mpeg", size: 4, status, createdAt: 1,
  data: new Uint8Array(4).fill(7).buffer,
});

it("Stop sharing marks every row of the file, keeps its bytes, and is undone by Share again", async () => {
  await putAttachment(row("a", "h-1"));
  await putAttachment(row("b", "h-1")); // the same file sent twice
  await putAttachment(row("c", "h-2"));

  await setAttachmentsWithheld("h-1", true);
  expect(await getWithheldFileHashes()).toEqual(new Set(["h-1"]));
  const rows = await getAttachmentsByInfoHash("h-1");
  expect(rows.map((r) => r.withheld)).toEqual([true, true]);
  expect(rows.every((r) => r.data?.byteLength === 4)).toBe(true);
  // Not announced to anyone; the other file still is.
  expect((await getSeedableFiles()).map((e) => e.file.infoHash)).toEqual(["h-2"]);

  await setAttachmentsWithheld("h-1", false);
  expect(await getWithheldFileHashes()).toEqual(new Set());
  expect((await getSeedableFiles()).map((e) => e.file.infoHash).sort()).toEqual(["h-1", "h-2"]);
});

it("survives a later status change to the row", async () => {
  await putAttachment(row("a", "h-1", "complete"));
  await setAttachmentsWithheld("h-1", true);
  await updateAttachmentStatus("a", "seeding");
  const [stored] = await getAttachmentsByInfoHash("h-1");
  expect(stored).toMatchObject({ status: "seeding", withheld: true });
});
