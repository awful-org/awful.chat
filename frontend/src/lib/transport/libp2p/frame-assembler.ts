/**
 * Length-prefixed frames (a 4-byte big-endian length, then that many bytes)
 * out of a stream's chunks, with linear copying.
 *
 * The inbound direct stream used to merge every chunk into one growing buffer
 * - a full copy per chunk - so a 4 MB frame arriving in 16 KB pieces cost
 * about half a gigabyte of copying on the main thread, from anyone able to
 * dial us. Normally only the final frame is copied. Tiny fragments are
 * packed together to bound the overhead of keeping one object per byte.
 */

export class FrameTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(`frame too large (${bytes} bytes)`);
  }
}

export class FrameAssembler {
  #chunks: Uint8Array[] = [];
  #held = 0;
  #pack: Uint8Array | null = null;

  /** The limit, or a function read at each header: a stream whose peer has
   *  not proven anything yet can be held to less than one that has. */
  constructor(private readonly maxFrameBytes: number | (() => number)) {}

  /**
   * Take one chunk; resolve every frame it completes, in order. Throws
   * FrameTooLargeError as soon as a header announces more than the limit,
   * before anything of that frame is buffered past its first chunk.
   */
  push(chunk: Uint8Array): Uint8Array[] {
    this.add(chunk);
    const frames: Uint8Array[] = [];
    for (let frame = this.next(); frame; frame = this.next()) frames.push(frame);
    return frames;
  }

  /** Hold a chunk without taking any frame out of it yet. */
  add(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    const tail = this.#chunks.length - 1;
    if (this.#pack && this.#chunks[tail].length + chunk.length <= this.#pack.length) {
      const used = this.#chunks[tail].length;
      this.#pack.set(chunk, used);
      this.#chunks[tail] = this.#pack.subarray(0, used + chunk.length);
    } else if (tail >= 31 && chunk.length < 512) {
      // Allocate only as data arrives, never based on an announced length.
      this.#pack = new Uint8Array(4096);
      this.#pack.set(chunk);
      this.#chunks.push(this.#pack.subarray(0, chunk.length));
    } else {
      this.#pack = null;
      this.#chunks.push(chunk);
    }
    this.#held += chunk.byteLength;
  }

  /**
   * The next whole frame, or null when it has not all arrived. One at a time,
   * so a limit that depends on what earlier frames did is read after each.
   * Throws FrameTooLargeError as soon as the header is over the limit.
   */
  next(): Uint8Array | null {
    if (this.#held < 4) return this.#wait();
    const length = this.#peekLength();
    const max = typeof this.maxFrameBytes === "function" ? this.maxFrameBytes() : this.maxFrameBytes;
    if (length > max) throw new FrameTooLargeError(length);
    if (this.#held < 4 + length) return this.#wait();
    return this.#take(4 + length).subarray(4);
  }

  /** Bytes held toward frames that have not all arrived. */
  get held(): number {
    return this.#held;
  }

  // A partial header after a completed frame can otherwise pin a whole
  // multi-megabyte receive buffer until another message arrives. Only trim
  // when waiting, never between complete frames in the same receive event.
  #wait(): null {
    if (this.#chunks.length === 1) {
      const part = this.#chunks[0];
      if (part.buffer.byteLength >= 16384 && part.byteLength * 8 <= part.buffer.byteLength) {
        this.#chunks[0] = new Uint8Array(part);
      }
    }
    return null;
  }

  /** The big-endian length in the first four held bytes, across chunks. */
  #peekLength(): number {
    let length = 0;
    let left = 4;
    for (const chunk of this.#chunks) {
      for (let i = 0; i < chunk.length; i++) {
        length = length * 256 + chunk[i];
        if (--left === 0) return length;
      }
    }
    throw new Error("incomplete frame header");
  }

  /** Remove and return the first `n` held bytes, copying only those. */
  #take(n: number): Uint8Array {
    this.#pack = null;
    const out = new Uint8Array(n);
    let offset = 0;
    let consumed = 0;
    while (offset < n) {
      const chunk = this.#chunks[consumed];
      const k = Math.min(n - offset, chunk.byteLength);
      if (k === chunk.byteLength) {
        out.set(chunk, offset);
        consumed++;
      } else {
        out.set(chunk.subarray(0, k), offset);
        this.#chunks[consumed] = chunk.subarray(k);
      }
      offset += k;
    }
    // Shifting once per fragment repeatedly moves the whole remaining queue.
    if (consumed === this.#chunks.length) this.#chunks.length = 0;
    else if (consumed) this.#chunks.splice(0, consumed);
    this.#held -= n;
    return out;
  }
}
