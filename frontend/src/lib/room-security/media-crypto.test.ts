import { describe, expect, it } from "vitest";
import { deriveRoomKeys, newRoomSecret } from "./keys";
import {
  clearHeaderLength, deriveStreamKey, FrameOpener, FrameSealer, hasMediaMagic, importMediaKey,
  isMediaEpoch, MEDIA_FRAME_OVERHEAD, newMediaEpoch, type MediaStreamId,
} from "./media-crypto";
import { MEDIA_KINDS, type MediaKind } from "$lib/transport/media-e2ee-types";

const root = () => deriveRoomKeys(newRoomSecret()).mediaKey;
const stream = (over: Partial<MediaStreamId> = {}): MediaStreamId => ({
  voiceChannel: "", senderPeerId: "12D3KooWSender", kind: "camera", epoch: newMediaEpoch(), ...over,
});
const keyFor = (r: Uint8Array, s: MediaStreamId) => importMediaKey(deriveStreamKey(r, s));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
/** Random bytes that do not end in the magic. */
const plainFrame = (n: number) => {
  const frame = random(n);
  if (n > 0) frame[n - 1] = 0x00;
  return frame;
};
/** The counter a sealed frame carries: the last 4 bytes of its nonce. */
const counterOf = (sealed: Uint8Array) =>
  new DataView(sealed.buffer, sealed.byteOffset).getUint32(sealed.length - 5 - 4);

async function pair(s: MediaStreamId = stream()) {
  const r = root();
  return { r, s, sealer: new FrameSealer(await keyFor(r, s)), opener: new FrameOpener(await keyFor(r, s)) };
}

it("authenticates the original header and payload even when a frame view is reused", async () => {
  const { sealer, opener } = await pair();
  const view = random(100).subarray(3, 91);
  const original = view.slice();
  const sealing = sealer.seal(view, 10);
  view.fill(0);
  const sealed = await sealing;
  const packet = new Uint8Array(sealed.length + 2);
  packet.set(sealed, 2);
  const opening = opener.open(packet.subarray(2), 10);
  packet.fill(0);
  expect(await opening).toEqual(original);
});

describe("media epochs", () => {
  it("are 16 random bytes in canonical base64url", () => {
    const a = newMediaEpoch();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(isMediaEpoch(a)).toBe(true);
    expect(newMediaEpoch()).not.toBe(a);
  });

  it("refuses anything else", () => {
    for (const bad of [undefined, null, 16, {}, "", "A".repeat(21), "A".repeat(23), "A".repeat(22) + "=",
      "AAAAAAAAAAAAAAAAAAAAA+", "AAAAAAAAAAAAAAAAAAAAA/", "AAAAAAAAAAAAAAAAAAAAAB" /* spare bits set */]) {
      expect(isMediaEpoch(bad)).toBe(false);
    }
  });
});

describe("media root", () => {
  it("is a fifth room key, distinct from the others and stable", () => {
    const secret = newRoomSecret();
    const keys = deriveRoomKeys(secret);
    expect(keys.mediaKey).toHaveLength(32);
    expect(deriveRoomKeys(secret).mediaKey).toEqual(keys.mediaKey);
    for (const other of [keys.membershipKey, keys.encryptionKey, keys.sfuSigningSeed]) {
      expect(keys.mediaKey).not.toEqual(other);
    }
  });
});

describe("deriveStreamKey", () => {
  it("is deterministic and leaves the root alone", () => {
    const r = root();
    const before = Uint8Array.from(r);
    const s = stream();
    const a = deriveStreamKey(r, s);
    expect(a).toHaveLength(32);
    expect(deriveStreamKey(r, s)).toEqual(a);
    expect(r).toEqual(before);
  });

  it("binds the channel, the sender, the kind, the epoch and the room", () => {
    const r = root();
    const s = stream();
    const base = deriveStreamKey(r, s);
    for (const other of [
      { ...s, voiceChannel: "general" }, { ...s, senderPeerId: "12D3KooWOther" },
      { ...s, kind: "screen" as const }, { ...s, kind: "screen-audio" as const }, { ...s, epoch: newMediaEpoch() },
    ]) expect(deriveStreamKey(r, other)).not.toEqual(base);
    expect(deriveStreamKey(root(), s)).not.toEqual(base);
  });

  it("refuses a wiped, missing or wrong-length root", () => {
    const s = stream();
    for (const bad of [new Uint8Array(32), new Uint8Array(0), random(31), random(33), undefined, null, Array(32).fill(1)]) {
      expect(() => deriveStreamKey(bad as Uint8Array, s)).toThrow("Media root unavailable");
    }
    // What leaveRoom leaves behind in a held reference.
    const r = root();
    r.fill(0);
    expect(() => deriveStreamKey(r, s)).toThrow();
  });

  it("refuses an invalid stream", () => {
    const r = root();
    for (const bad of [
      stream({ epoch: "short" }), stream({ epoch: "" }), stream({ senderPeerId: "" }),
      stream({ kind: "voice" as MediaKind }), stream({ voiceChannel: 7 as unknown as string }),
      stream({ voiceChannel: "x".repeat(257) }), stream({ senderPeerId: "x".repeat(257) }),
    ]) expect(() => deriveStreamKey(r, bad)).toThrow("Invalid media stream");
  });
});

describe("importMediaKey", () => {
  it("imports a non-extractable AES-GCM key and wipes the raw bytes", async () => {
    const raw = deriveStreamKey(root(), stream());
    const key = await importMediaKey(raw);
    expect(key.extractable).toBe(false);
    expect(key.algorithm.name).toBe("AES-GCM");
    expect(raw).toEqual(new Uint8Array(32));
  });

  it("refuses a wrong length, and wipes it anyway", async () => {
    const raw = random(16);
    await expect(importMediaKey(raw)).rejects.toThrow();
    expect(raw).toEqual(new Uint8Array(16));
  });
});

describe("clearHeaderLength", () => {
  it("keeps a VP8 header readable and no Opus byte", () => {
    expect(clearHeaderLength("camera", "key")).toBe(10);
    expect(clearHeaderLength("screen", "key")).toBe(10);
    expect(clearHeaderLength("camera", "delta")).toBe(3);
    expect(clearHeaderLength("screen", undefined)).toBe(3);
    expect(clearHeaderLength("screen-audio", undefined)).toBe(0);
    expect(clearHeaderLength("screen-audio", "key")).toBe(0);
  });
});

describe("sealing and opening", () => {
  const cases = MEDIA_KINDS.flatMap((kind): { kind: MediaKind; frameType: string | undefined }[] =>
    kind === "screen-audio" ? [{ kind, frameType: undefined }] :
      [{ kind, frameType: "key" }, { kind, frameType: "delta" }]);

  for (const { kind, frameType } of cases) {
    it(`round-trips a ${kind} ${frameType ?? "audio"} frame`, async () => {
      const { sealer, opener } = await pair(stream({ kind }));
      const clear = clearHeaderLength(kind, frameType);
      const frame = plainFrame(300);
      const sealed = await sealer.seal(frame, clear);
      expect(sealed.length).toBe(frame.length + MEDIA_FRAME_OVERHEAD);
      expect(sealed.subarray(0, clear)).toEqual(frame.subarray(0, clear));
      expect(sealed.subarray(clear, frame.length)).not.toEqual(frame.subarray(clear));
      // Sealed audio keeps no clear byte: its first byte is ciphertext.
      if (kind === "screen-audio") expect(clear).toBe(0);
      expect(hasMediaMagic(sealed)).toBe(true);
      expect(sealed[sealed.length - 5]).toBe(0x01);
      expect(await opener.open(sealed, clear)).toEqual(frame);
    });
  }

  it("does not alter the frame it seals or opens", async () => {
    const { sealer, opener } = await pair();
    const frame = plainFrame(64);
    const copy = Uint8Array.from(frame);
    const sealed = await sealer.seal(frame, 10);
    const sealedCopy = Uint8Array.from(sealed);
    await opener.open(sealed, 10);
    expect(frame).toEqual(copy);
    expect(sealed).toEqual(sealedCopy);
  });

  it("refuses any changed byte: header, body, tag, nonce, version or magic", async () => {
    const { sealer, opener } = await pair();
    const frame = plainFrame(40);
    const sealed = await sealer.seal(frame, 10);
    // Every position, through one opener: refusals must leave it untouched.
    for (let i = 0; i < sealed.length; i++) {
      const altered = Uint8Array.from(sealed);
      altered[i] ^= 0x01;
      expect(await opener.open(altered, 10), `byte ${i}`).toBeNull();
    }
    expect(await opener.open(sealed, 10)).toEqual(frame);
  });

  it("refuses a frame opened with a different clear header length", async () => {
    const { sealer, opener } = await pair();
    const sealed = await sealer.seal(plainFrame(100), 10);
    expect(await opener.open(sealed, 3)).toBeNull();
    expect(await opener.open(sealed, 10)).not.toBeNull();
  });

  it("refuses an unknown version even with the magic", async () => {
    const { sealer, opener } = await pair();
    const sealed = await sealer.seal(plainFrame(50), 3);
    sealed[sealed.length - 5] = 0x02;
    expect(hasMediaMagic(sealed)).toBe(true);
    expect(await opener.open(sealed, 3)).toBeNull();
  });

  it("refuses the wrong sender, kind, channel and epoch", async () => {
    const r = root();
    const s = stream();
    const sealed = await new FrameSealer(await keyFor(r, s)).seal(plainFrame(80), 3);
    for (const other of [
      { ...s, senderPeerId: "12D3KooWOther" }, { ...s, kind: "screen" as const },
      { ...s, voiceChannel: "general" }, { ...s, epoch: newMediaEpoch() },
    ]) expect(await new FrameOpener(await keyFor(r, other)).open(sealed, 3)).toBeNull();
    expect(await new FrameOpener(await keyFor(root(), s)).open(sealed, 3)).toBeNull();
    expect(await new FrameOpener(await keyFor(r, s)).open(sealed, 3)).not.toBeNull();
  });

  it("handles frames shorter than the clear header", async () => {
    const { sealer, opener } = await pair();
    for (const n of [0, 1, 2, 9]) {
      const frame = plainFrame(n);
      const sealed = await sealer.seal(frame, 10);
      expect(sealed.length).toBe(n + MEDIA_FRAME_OVERHEAD);
      expect(sealed.subarray(0, n)).toEqual(frame);
      expect(await opener.open(sealed, 10)).toEqual(frame);
    }
  });

  it("refuses an invalid clear length", async () => {
    const { sealer, opener } = await pair();
    await expect(sealer.seal(plainFrame(20), -1)).rejects.toThrow();
    await expect(sealer.seal(plainFrame(20), 1.5)).rejects.toThrow();
    await expect(sealer.seal(plainFrame(20), Number.NaN)).rejects.toThrow();
    const sealed = await sealer.seal(plainFrame(20), 3);
    expect(await opener.open(sealed, -1)).toBeNull();
    expect(await opener.open(sealed, Number.NaN)).toBeNull();
  });

  it("refuses anything too short to be sealed, magic or not", async () => {
    const { opener } = await pair();
    const short = new Uint8Array(MEDIA_FRAME_OVERHEAD - 1);
    short.set([0x01, 0x61, 0x77, 0x66, 0x6d], short.length - 5);
    expect(hasMediaMagic(short)).toBe(true);
    expect(await opener.open(short, 0)).toBeNull();
    expect(await opener.open(new Uint8Array(0), 0)).toBeNull();
  });
});

describe("hasMediaMagic", () => {
  it("is false for a plain frame", () => {
    expect(hasMediaMagic(plainFrame(500))).toBe(false);
    expect(hasMediaMagic(plainFrame(3))).toBe(false);
    expect(hasMediaMagic(new Uint8Array(0))).toBe(false);
    // A frame ending in the version byte alone is not enough.
    const frame = plainFrame(100);
    frame[99] = 0x01;
    expect(hasMediaMagic(frame)).toBe(false);
  });
});

describe("replay window", () => {
  it("refuses a replayed frame", async () => {
    const { sealer, opener } = await pair();
    const sealed = await sealer.seal(plainFrame(60), 3);
    expect(await opener.open(sealed, 3)).not.toBeNull();
    expect(await opener.open(sealed, 3)).toBeNull();
  });

  it("accepts reordered frames inside the window, each once", async () => {
    const { sealer, opener } = await pair();
    const frames = [];
    for (let i = 0; i < 8; i++) frames.push(await sealer.seal(plainFrame(30), 3));
    for (const i of [5, 3, 4, 0, 7, 1, 2, 6]) expect(await opener.open(frames[i], 3), `frame ${i}`).not.toBeNull();
    for (let i = 0; i < 8; i++) expect(await opener.open(frames[i], 3)).toBeNull();
  });

  it("refuses a frame older than the window", async () => {
    const { sealer, opener } = await pair();
    const frames = [];
    for (let i = 0; i <= 1100; i++) frames.push(await sealer.seal(plainFrame(8), 3));
    expect(await opener.open(frames[1100], 3)).not.toBeNull();
    // The window is the highest counter and the 1023 below it.
    expect(await opener.open(frames[1100 - 1024], 3)).toBeNull();
    expect(await opener.open(frames[0], 3)).toBeNull();
    expect(await opener.open(frames[1100 - 1023], 3)).not.toBeNull();
    expect(await opener.open(frames[1099], 3)).not.toBeNull();
    // A jump of more than a window forgets everything below it.
    const later = [];
    for (let i = 0; i < 2000; i++) later.push(await sealer.seal(plainFrame(1), 0));
    expect(await opener.open(later[1999], 0)).not.toBeNull();
    expect(await opener.open(frames[1098], 3)).toBeNull();
    expect(await opener.open(later[1999 - 1023], 0)).not.toBeNull();
  });

  it("forgets the seen marks of counters that slide out", async () => {
    const { sealer, opener } = await pair();
    const frames = [];
    for (let i = 0; i <= 1030; i++) frames.push(await sealer.seal(plainFrame(4), 0));
    expect(await opener.open(frames[5], 0)).not.toBeNull();
    expect(await opener.open(frames[10], 0)).not.toBeNull();
    // Less than a window ahead, so the window slides rather than resets.
    expect(await opener.open(frames[1030], 0)).not.toBeNull();
    // 1029 shares frame 5's slot; it must read as unseen.
    expect(await opener.open(frames[1029], 0)).not.toBeNull();
    expect(await opener.open(frames[1028], 0)).not.toBeNull();
    expect(await opener.open(frames[10], 0)).toBeNull();
    expect(await opener.open(frames[5], 0)).toBeNull();
  });

  it("moves only after the tag verifies", async () => {
    const { sealer, opener } = await pair();
    const first = await sealer.seal(plainFrame(40), 3);
    // A forgery far ahead: the real frame's bytes with a counter of 5000.
    const forged = await sealer.seal(plainFrame(40), 3);
    new DataView(forged.buffer).setUint32(forged.length - 9, 5000);
    expect(await opener.open(forged, 3)).toBeNull();
    expect(await opener.open(first, 3)).not.toBeNull();
  });

  it("refuses counters below the floor, however recent", async () => {
    const r = root();
    const s = stream();
    const sealer = new FrameSealer(await keyFor(r, s));
    const early = [];
    for (let i = 0; i < 10; i++) early.push(await sealer.seal(plainFrame(20), 3));
    // A late joiner opens with the counter the sender announced.
    const opener = new FrameOpener(await keyFor(r, s), sealer.counter);
    for (const frame of early) expect(await opener.open(frame, 3)).toBeNull();
    const live = [];
    for (let i = 0; i < 3; i++) live.push(await sealer.seal(plainFrame(20), 3));
    // Above the floor the window is as before: reordered frames each once.
    expect(await opener.open(live[2], 3)).not.toBeNull();
    expect(await opener.open(live[0], 3)).not.toBeNull();
    expect(await opener.open(live[1], 3)).not.toBeNull();
    expect(await opener.open(live[1], 3)).toBeNull();
    expect(await opener.open(early[9], 3)).toBeNull();
  });

  it("accepts the floor itself, and refuses everything at a floor of 2^32", async () => {
    const r = root();
    const s = stream();
    const sealer = new FrameSealer(await keyFor(r, s));
    const first = await sealer.seal(plainFrame(20), 3);
    const second = await sealer.seal(plainFrame(20), 3);
    const opener = new FrameOpener(await keyFor(r, s), 1);
    expect(await opener.open(first, 3)).toBeNull();
    expect(await opener.open(second, 3)).not.toBeNull();
    const closed = new FrameOpener(await keyFor(r, s), 0x1_0000_0000);
    (sealer as unknown as { next: number }).next = 0xffff_ffff;
    expect(await closed.open(await sealer.seal(plainFrame(20), 3), 3)).toBeNull();
  });

  it("refuses an invalid floor", async () => {
    const key = await keyFor(root(), stream());
    for (const bad of [-1, 1.5, Number.NaN, Infinity, 0x1_0000_0001, "5" as unknown as number]) {
      expect(() => new FrameOpener(key, bad)).toThrow("Invalid media counter floor");
    }
    expect(() => new FrameOpener(key)).not.toThrow();
    expect(() => new FrameOpener(key, 0x1_0000_0000)).not.toThrow();
  });

  it("is safe under concurrent opens of the same frame", async () => {
    const { sealer, opener } = await pair();
    const sealed = await sealer.seal(plainFrame(100), 3);
    const results = await Promise.all([opener.open(sealed, 3), opener.open(sealed, 3), opener.open(sealed, 3)]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });
});

describe("nonces", () => {
  it("count up from zero under one random prefix per sealer", async () => {
    const { sealer } = await pair();
    expect(sealer.counter).toBe(0);
    const a = await sealer.seal(plainFrame(10), 3);
    expect(sealer.counter).toBe(1);
    const b = await sealer.seal(plainFrame(10), 3);
    expect(sealer.counter).toBe(2);
    expect(counterOf(a)).toBe(0);
    expect(counterOf(b)).toBe(1);
    const prefix = (f: Uint8Array) => f.slice(f.length - 17, f.length - 9);
    expect(prefix(a)).toEqual(prefix(b));
    const other = await new FrameSealer(await keyFor(root(), stream())).seal(plainFrame(10), 3);
    expect(prefix(other)).not.toEqual(prefix(a));
  });

  it("never repeat under concurrent seals", async () => {
    const { sealer } = await pair();
    const sealed = await Promise.all(Array.from({ length: 64 }, () => sealer.seal(plainFrame(16), 3)));
    expect(new Set(sealed.map(counterOf)).size).toBe(64);
  });

  it("refuses a second nonce prefix under the same key", async () => {
    const r = root();
    const s = stream();
    const first = new FrameSealer(await keyFor(r, s));
    const second = new FrameSealer(await keyFor(r, s));
    const opener = new FrameOpener(await keyFor(r, s));
    expect(await opener.open(await first.seal(plainFrame(20), 3), 3)).not.toBeNull();
    expect(await opener.open(await second.seal(plainFrame(20), 3), 3)).toBeNull();
    expect(await opener.open(await first.seal(plainFrame(20), 3), 3)).not.toBeNull();
  });

  it("pin only a prefix that authenticated", async () => {
    const r = root();
    const s = stream();
    const real = new FrameSealer(await keyFor(r, s));
    const opener = new FrameOpener(await keyFor(r, s));
    // A forgery under another prefix arrives first and fails its tag.
    const forged = await new FrameSealer(await keyFor(root(), s)).seal(plainFrame(20), 3);
    expect(await opener.open(forged, 3)).toBeNull();
    expect(await opener.open(await real.seal(plainFrame(20), 3), 3)).not.toBeNull();
  });

  it("run out after 2^32 frames, and the last one still opens", async () => {
    const { sealer, opener } = await pair();
    expect(sealer.exhausted).toBe(false);
    (sealer as unknown as { next: number }).next = 0xffff_fffe;
    expect(sealer.counter).toBe(0xffff_fffe);
    expect(await opener.open(await sealer.seal(plainFrame(10), 3), 3)).not.toBeNull();
    expect(sealer.exhausted).toBe(false);
    const last = await sealer.seal(plainFrame(10), 3);
    expect(counterOf(last)).toBe(0xffff_ffff);
    expect(sealer.exhausted).toBe(true);
    expect(sealer.counter).toBe(0x1_0000_0000);
    expect(await opener.open(last, 3)).not.toBeNull();
    await expect(sealer.seal(plainFrame(10), 3)).rejects.toThrow("exhausted");
    expect(sealer.exhausted).toBe(true);
  });
});
