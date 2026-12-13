import { fileStorageRoot } from "./file-storage";
import { storageView } from "../../utils";
import type { StagedFile } from "../../room-security/file-staging";

/** Opaque ciphertext; durable in OPFS, page-local when storage is unavailable.
 * No keys, names or MIME types enter filesystem paths. */
async function directory() {
  return (await fileStorageRoot()).getDirectoryHandle("room-v2-ciphertext", { create: true });
}
function check(hash: string) {
  if (!/^[a-f0-9]{40}$/i.test(hash)) throw new Error("Invalid ciphertext reference");
}
export async function readCiphertext(hash: string): Promise<File | null> {
  check(hash);
  try { return await (await (await directory()).getFileHandle(hash)).getFile(); }
  catch (e) { if (e instanceof DOMException && e.name === "NotFoundError") return null; throw e; }
}
export async function writeCiphertext(
  hash: string,
  source: Blob | AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
  onProgress?: (bytesWritten: number) => void,
): Promise<File> {
  check(hash);
  signal?.throwIfAborted();
  const dir = await directory();
  const handle = await dir.getFileHandle(hash, { create: true });
  const writer = await handle.createWritable();
  try {
    let written = 0;
    onProgress?.(0);
    if (source instanceof Blob) {
      for (let offset = 0; offset < source.size; offset += 1024 * 1024) {
        signal?.throwIfAborted();
        await writer.write(source.slice(offset, offset + 1024 * 1024));
        written = Math.min(source.size, offset + 1024 * 1024);
        onProgress?.(written);
      }
    } else {
      for await (const chunk of source) {
        signal?.throwIfAborted();
        await writer.write(storageView(chunk));
        written += chunk.byteLength;
        onProgress?.(written);
      }
    }
    signal?.throwIfAborted();
    await writer.close();
    return await handle.getFile();
  } catch (e) {
    await writer.abort().catch(() => {});
    await dir.removeEntry(hash).catch(() => {});
    throw e;
  }
}

/** Sender staging is already ciphertext. Adopt its entry, not a second full
 * copy. Browsers without OPFS move retain the bounded streaming copy path. */
export async function adoptCiphertext(hash: string, staged: StagedFile, signal: AbortSignal, onProgress?: (bytesWritten: number) => void): Promise<File> {
  check(hash);
  signal.throwIfAborted();
  try {
    const moved = await staged.moveTo(await directory(), hash);
    signal.throwIfAborted();
    return moved ?? await writeCiphertext(hash, staged.file, signal, onProgress);
  } catch (error) {
    await removeCiphertext(hash).catch(() => {});
    throw error;
  }
}

/** One traversal of received pieces: persist only ciphertext while the
 * consumer authenticates/decrypts it. Commit before returning any plaintext.
 * No tee/queue: each write and consumer read applies backpressure. */
export async function consumeCiphertext<T>(
  hash: string, source: AsyncIterable<Uint8Array>, signal: AbortSignal,
  consume: (source: AsyncIterable<Uint8Array>) => Promise<T>,
): Promise<T> {
  check(hash);
  signal.throwIfAborted();
  const dir = await directory();
  const handle = await dir.getFileHandle(hash, { create: true });
  const writer = await handle.createWritable();
  let exhausted = false;
  async function* cached() {
    for await (const chunk of source) {
      signal.throwIfAborted();
      await writer.write(storageView(chunk));
      yield chunk;
    }
    exhausted = true;
  }
  try {
    const result = await consume(cached());
    if (!exhausted) throw new Error("Ciphertext consumer stopped early");
    signal.throwIfAborted();
    await writer.close();
    signal.throwIfAborted();
    return result;
  } catch (error) {
    await writer.abort().catch(() => {});
    await dir.removeEntry(hash).catch(() => {});
    throw error;
  }
}
export async function removeCiphertext(hash: string): Promise<void> {
  check(hash);
  await (await directory()).removeEntry(hash).catch(e => {
    if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
  });
}
/** Every directory the file transport keeps in the origin's private file
 * system: this durable store, and the temporary areas of opfs-lease.ts. */
export const FILE_STORE_DIRS = ["room-v2-ciphertext", "room-v2-transfers", "room-v2-pieces"] as const;
export async function wipeCiphertext(): Promise<void> {
  const root = await fileStorageRoot();
  for (const name of FILE_STORE_DIRS) {
    await root.removeEntry(name, { recursive: true }).catch(e => {
      if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
    });
  }
}
