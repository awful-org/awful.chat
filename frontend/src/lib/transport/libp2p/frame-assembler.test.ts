import { describe, expect, it } from "vitest";
import { FrameAssembler, FrameTooLargeError } from "./frame-assembler";

function frame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  new DataView(out.buffer).setUint32(0, payload.length, false);
  out.set(payload, 4);
  return out;
}
const bytes = (...values: number[]) => new Uint8Array(values);

describe("FrameAssembler", () => {
  it("packs tiny fragments across slab boundaries and preserves a following frame", () => {
    const payload = new Uint8Array(20000).map((_, i) => i & 255);
    const wire = frame(payload);
    const assembler = new FrameAssembler(payload.length);
    let i = 0;
    for (const n of [1, 509, 4, 512, 7]) {
      const end = i + 3900;
      while (i < end) {
        const size = Math.min(n, end - i);
        assembler.add(wire.subarray(i, i + size));
        i += size;
      }
    }
    assembler.add(bytes(...wire.subarray(i), 0, 0));
    expect(assembler.next()).toEqual(payload);
    expect(assembler.next()).toBeNull();
    expect(assembler.held).toBe(2);
    expect(assembler.push(bytes(0, 1, 42))).toEqual([bytes(42)]);
  });

  it("keeps a partial frame independent of a large receive buffer once drained", () => {
    const chunk = new Uint8Array(65536);
    new DataView(chunk.buffer).setUint32(0, chunk.length - 6);
    const assembler = new FrameAssembler(chunk.length);
    expect(assembler.push(chunk)).toHaveLength(1);
    expect(assembler.held).toBe(2);
    chunk.fill(255);
    expect(assembler.push(bytes(0, 1, 9))).toEqual([bytes(9)]);
  });

  it("rejects unsigned high-bit lengths even with a fragmented header", () => {
    const assembler = new FrameAssembler(1024);
    assembler.add(bytes(0xff));
    assembler.add(bytes(0xff, 0xff, 0xff));
    expect(() => assembler.next()).toThrow("frame too large (4294967295 bytes)");
  });

  it("keeps the next header when the last fragment straddles frames", () => {
    const assembler = new FrameAssembler(1024);
    assembler.add(bytes(0, 0, 0, 3, 1));
    assembler.add(bytes(2));
    assembler.add(bytes(3, 0, 0));
    assembler.add(bytes(0, 1, 4));
    expect(assembler.next()).toEqual(bytes(1, 2, 3));
    expect(assembler.held).toBe(5);
    expect(assembler.next()).toEqual(bytes(4));
    expect(assembler.held).toBe(0);
  });

  it("yields whole frames only, across any chunking", () => {
    const stream = new Uint8Array([...frame(bytes(1, 2, 3)), ...frame(bytes()), ...frame(bytes(9))]);
    for (const size of [1, 2, 3, 5, 7, stream.length]) {
      const assembler = new FrameAssembler(1024);
      const out: number[][] = [];
      for (let i = 0; i < stream.length; i += size) {
        for (const f of assembler.push(stream.subarray(i, i + size))) out.push([...f]);
      }
      expect(out).toEqual([[1, 2, 3], [], [9]]);
    }
  });

  it("refuses a header over the limit before buffering the frame", () => {
    const assembler = new FrameAssembler(8);
    expect(() => assembler.push(frame(new Uint8Array(9)).subarray(0, 4))).toThrow(FrameTooLargeError);
  });

  it("assembles a 4 MB frame from 16 KB pieces in linear time", () => {
    const payload = new Uint8Array(4 * 1024 * 1024).map((_, i) => i & 0xff);
    const whole = frame(payload);
    const assembler = new FrameAssembler(4 * 1024 * 1024);
    const started = performance.now();
    let got: Uint8Array | undefined;
    for (let i = 0; i < whole.length; i += 16 * 1024) {
      got = assembler.push(whole.subarray(i, i + 16 * 1024))[0] ?? got;
    }
    expect(got?.length).toBe(payload.length);
    expect(got?.[123_456]).toBe(123_456 & 0xff);
    // The quadratic merge took seconds here; this takes milliseconds.
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("FrameAssembler one frame at a time", () => {
  it("reads the limit after each frame, so an earlier frame can raise it", () => {
    let limit = 4;
    const assembler = new FrameAssembler(() => limit);
    const small = new Uint8Array([0, 0, 0, 2, 1, 2]);
    const big = new Uint8Array([0, 0, 0, 6, 1, 2, 3, 4, 5, 6]);
    const both = new Uint8Array(small.length + big.length);
    both.set(small);
    both.set(big, small.length);
    assembler.add(both);
    expect(Array.from(assembler.next()!)).toEqual([1, 2]);
    limit = 16;
    expect(Array.from(assembler.next()!)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(assembler.next()).toBeNull();
  });

  it("refuses a header over the limit before the frame arrives", () => {
    const assembler = new FrameAssembler(() => 8);
    assembler.add(new Uint8Array([0, 0, 1, 0, 9]));
    expect(() => assembler.next()).toThrow(FrameTooLargeError);
  });
});
