/**
 * Metadata removal for files on their way out of this device.
 *
 * A phone photo carries where it was taken, the camera, the time to the
 * second and often a thumbnail of the uncropped original; a phone video
 * carries the same in its moov box. None of it is the picture, and all of it
 * would reach everyone in the room. This takes it out, in the browser,
 * before the file is encrypted and seeded.
 *
 * Everything is done on the container's own structure, never by decoding
 * and re-encoding: no quality is lost and an animated image stays animated.
 * What is kept is what a decoder needs to show the file as it was meant:
 * JFIF, ICC colour profiles, Adobe's colour-transform marker, PNG colour and
 * animation chunks, and the EXIF orientation (rewritten as the only tag
 * left), so a photo held sideways still shows upright.
 *
 * A file that is not one of the formats below, or that does not parse
 * cleanly, is sent exactly as it was: a missed strip leaves the file as
 * private as before, a wrong one would break it.
 *
 * Handled: JPEG, PNG/APNG, WebP, GIF, HEIC/HEIF/AVIF (Exif and XMP items),
 * MP4/MOV/M4A/3GP (user data, timestamps and telemetry tracks such as GPS),
 * MP3 (ID3v1, ID3v2, APEv2), FLAC and WAV. Not handled: TIFF/DNG, PDF,
 * Office documents, SVG, WebM/MKV, Ogg.
 */

import { mediaPrefs } from "$lib/media-prefs.svelte";

/** Images are rewritten in memory; past this the file goes as it is. */
const MAX_IN_MEMORY = 64 * 1024 * 1024;
/** The most of a video's moov box, or a FLAC header, read into memory. */
const MAX_HEADER_READ = 64 * 1024 * 1024;

type Bytes = Uint8Array<ArrayBuffer>;

async function read(blob: Blob, start: number, end: number): Promise<Bytes> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function ascii(b: Uint8Array, at: number, len: number): string {
  let s = "";
  for (let i = 0; i < len && at + i < b.length; i++) s += String.fromCharCode(b[at + i]);
  return s;
}

function concat(parts: Uint8Array[]): Bytes {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const u16be = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u32be = (b: Uint8Array, at: number) =>
  ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);
const u32le = (b: Uint8Array, at: number) =>
  ((b[at + 3] << 24) >>> 0) + ((b[at + 2] << 16) | (b[at + 1] << 8) | b[at]);

function be32(v: number): Bytes {
  return Uint8Array.of((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}
function le32(v: number): Bytes {
  return Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

// ---------------------------------------------------------------------------
// EXIF orientation: the one tag worth keeping
// ---------------------------------------------------------------------------

/** The Orientation tag (1-8) from a TIFF-structured EXIF block, or 1. */
export function exifOrientation(tiff: Uint8Array): number {
  if (ascii(tiff, 0, 6) === "Exif\0\0") tiff = tiff.subarray(6);
  if (tiff.length < 8) return 1;
  const order = ascii(tiff, 0, 2);
  if (order !== "II" && order !== "MM") return 1;
  const le = order === "II";
  const r16 = (at: number) => (le ? tiff[at] | (tiff[at + 1] << 8) : u16be(tiff, at));
  const r32 = (at: number) => (le ? u32le(tiff, at) : u32be(tiff, at));
  if (r16(2) !== 42) return 1;
  const ifd = r32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = r16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return 1;
    if (r16(entry) === 0x0112 && r16(entry + 2) === 3) {
      const v = r16(entry + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** A TIFF block holding nothing but the orientation. */
function orientationTiff(orientation: number): Bytes {
  return Uint8Array.of(
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian, IFD0 at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, // Orientation, SHORT, 1
    0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00 // no next IFD
  );
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

/**
 * Drops EXIF, XMP, IPTC/Photoshop, comments, MPF and every other APPn
 * segment, plus anything after the end of the image (phones append depth
 * maps, gain maps and whole motion-photo videos there). Keeps JFIF without
 * its thumbnail, ICC profiles, the Adobe marker, and the orientation.
 * Returns null when there is nothing to change or the file does not parse.
 */
export function stripJpeg(src: Uint8Array): Bytes | null {
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return null;
  const out: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  let changed = false;
  let orientationWritten = false;
  let at = 2;
  for (;;) {
    if (at >= src.length) return null;
    if (src[at] !== 0xff) return null;
    let m = at + 1;
    while (m < src.length && src[m] === 0xff) m++;
    if (m >= src.length) return null;
    const marker = src[m];
    at = m + 1;
    if (marker === 0xd9) {
      out.push(Uint8Array.of(0xff, 0xd9));
      if (at < src.length) changed = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(Uint8Array.of(0xff, marker));
      continue;
    }
    if (marker === 0xd8 || marker === 0x00) return null;
    if (at + 2 > src.length) return null;
    const len = u16be(src, at);
    if (len < 2 || at + len > src.length) return null;
    const end = at + len;
    const payload = src.subarray(at + 2, end);
    const segment = src.subarray(at - 2, end);

    if (marker === 0xda) {
      // Start of scan: the header, then entropy-coded data up to the next
      // marker that is not a stuffed byte or a restart.
      out.push(segment);
      let p = end;
      while (p < src.length) {
        if (src[p] === 0xff && p + 1 < src.length) {
          const n = src[p + 1];
          if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) {
            p += 2;
            continue;
          }
          break;
        }
        p++;
      }
      out.push(src.subarray(end, p));
      at = p;
      // No end-of-image marker: a truncated file, kept as far as it goes.
      if (p >= src.length) break;
      continue;
    }

    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (!isApp && marker !== 0xfe) {
      out.push(segment);
      at = end;
      continue;
    }

    if (marker === 0xe0 && ascii(payload, 0, 5) === "JFIF\0" && payload.length >= 14) {
      if (len === 16 && payload[12] === 0 && payload[13] === 0) {
        out.push(segment);
      } else {
        // Same header, no thumbnail.
        const jfif = new Uint8Array(18);
        jfif.set([0xff, 0xe0, 0x00, 0x10]);
        jfif.set(payload.subarray(0, 12), 4);
        out.push(jfif);
        changed = true;
      }
    } else if (marker === 0xe2 && ascii(payload, 0, 12) === "ICC_PROFILE\0") {
      out.push(segment);
    } else if (marker === 0xee && ascii(payload, 0, 5) === "Adobe") {
      out.push(segment);
    } else {
      changed = true;
      if (marker === 0xe1 && ascii(payload, 0, 6) === "Exif\0\0" && !orientationWritten) {
        const orientation = exifOrientation(payload.subarray(6));
        if (orientation !== 1) {
          const tiff = orientationTiff(orientation);
          const seg = new Uint8Array(4 + 6 + tiff.length);
          seg.set([0xff, 0xe1, ((seg.length - 2) >> 8) & 0xff, (seg.length - 2) & 0xff]);
          seg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
          seg.set(tiff, 10);
          out.push(seg);
          orientationWritten = true;
        }
      }
    }
    at = end;
  }
  return changed ? concat(out) : null;
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Bytes {
  const body = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) body[i] = type.charCodeAt(i);
  body.set(data, 4);
  return concat([be32(data.length), body, be32(crc32(body))]);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Ancillary chunks that shape how the image looks. Every other ancillary
 * chunk (tEXt, zTXt, iTXt, eXIf, tIME, caBX and private ones) is dropped. */
const PNG_KEEP = new Set([
  "tRNS", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "cICP", "mDCV", "cLLI",
  "bKGD", "hIST", "pHYs", "sPLT", "acTL", "fcTL", "fdAT",
]);

export function stripPng(src: Uint8Array): Bytes | null {
  if (src.length < 8 || PNG_SIGNATURE.some((v, i) => src[i] !== v)) return null;
  const out: Uint8Array[] = [src.subarray(0, 8)];
  let changed = false;
  let at = 8;
  let ended = false;
  while (at < src.length) {
    if (at + 12 > src.length) return null;
    const len = u32be(src, at);
    const type = ascii(src, at + 4, 4);
    const end = at + 12 + len;
    if (end > src.length) return null;
    // Critical chunks (upper-case first letter) are always kept.
    const critical = type.charCodeAt(0) >= 0x41 && type.charCodeAt(0) <= 0x5a;
    if (critical || PNG_KEEP.has(type)) {
      out.push(src.subarray(at, end));
    } else {
      changed = true;
      if (type === "eXIf") {
        const orientation = exifOrientation(src.subarray(at + 8, at + 8 + len));
        if (orientation !== 1) out.push(pngChunk("eXIf", orientationTiff(orientation)));
      }
    }
    at = end;
    if (type === "IEND") {
      ended = true;
      break;
    }
  }
  if (!ended) return null;
  if (at < src.length) changed = true;
  return changed ? concat(out) : null;
}

// ---------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------

const WEBP_KEEP = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);

export function stripWebp(src: Uint8Array): Bytes | null {
  if (src.length < 20 || ascii(src, 0, 4) !== "RIFF" || ascii(src, 8, 4) !== "WEBP") return null;
  const chunks: Uint8Array[] = [];
  let changed = false;
  let vp8x: Bytes | null = null;
  let exifKept = false;
  let at = 12;
  while (at < src.length) {
    if (at + 8 > src.length) return null;
    const type = ascii(src, at, 4);
    const size = u32le(src, at + 4);
    const dataEnd = at + 8 + size;
    if (dataEnd > src.length) return null;
    // Chunks are padded to an even length; a missing final pad is tolerated.
    const end = Math.min(src.length, dataEnd + (size & 1));
    if (type === "VP8X") {
      vp8x = src.slice(at, end);
      chunks.push(vp8x);
    } else if (WEBP_KEEP.has(type)) {
      chunks.push(src.subarray(at, end));
    } else {
      changed = true;
      // VP8X always comes first; a simple-format file cannot carry EXIF.
      if (type === "EXIF" && vp8x && !exifKept) {
        const orientation = exifOrientation(src.subarray(at + 8, dataEnd));
        if (orientation !== 1) {
          const tiff = orientationTiff(orientation);
          chunks.push(concat([Uint8Array.of(0x45, 0x58, 0x49, 0x46), le32(tiff.length), tiff]));
          exifKept = true;
        }
      }
    }
    at = end;
  }
  if (!changed) return null;
  if (vp8x && vp8x.length >= 9) {
    // Flags: clear XMP (0x04); EXIF (0x08) only if the orientation stayed.
    vp8x[8] = (vp8x[8] & ~0x0c) | (exifKept ? 0x08 : 0);
  }
  const body = concat(chunks);
  return concat([Uint8Array.of(0x52, 0x49, 0x46, 0x46), le32(body.length + 4), Uint8Array.of(0x57, 0x45, 0x42, 0x50), body]);
}

// ---------------------------------------------------------------------------
// GIF
// ---------------------------------------------------------------------------

/** Application extensions a player needs: looping, and a colour profile. */
const GIF_KEEP_APPS = new Set(["NETSCAPE2.0", "ANIMEXTS1.0", "ICCRGBG1012"]);

/** Drops comment extensions and application extensions such as XMP. */
export function stripGif(src: Uint8Array): Bytes | null {
  const sig = ascii(src, 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  if (src.length < 13) return null;
  let at = 13;
  if (src[10] & 0x80) at += 3 * (1 << ((src[10] & 7) + 1));
  const out: Uint8Array[] = [src.subarray(0, at)];
  let changed = false;

  /** The end of a run of sub-blocks starting at p, or -1. */
  const skipBlocks = (p: number): number => {
    for (;;) {
      if (p >= src.length) return -1;
      const n = src[p];
      p += 1 + n;
      if (n === 0) return p;
    }
  };

  for (;;) {
    if (at >= src.length) return null;
    const b = src[at];
    if (b === 0x3b) {
      out.push(src.subarray(at, at + 1));
      if (at + 1 < src.length) changed = true;
      break;
    }
    if (b === 0x2c) {
      if (at + 10 > src.length) return null;
      let p = at + 10;
      if (src[at + 9] & 0x80) p += 3 * (1 << ((src[at + 9] & 7) + 1));
      const end = skipBlocks(p + 1); // past the LZW minimum code size
      if (end < 0) return null;
      out.push(src.subarray(at, end));
      at = end;
      continue;
    }
    if (b === 0x21) {
      if (at + 2 > src.length) return null;
      const label = src[at + 1];
      const end = skipBlocks(at + 2);
      if (end < 0) return null;
      let keep = label !== 0xfe;
      if (label === 0xff) {
        keep = src[at + 2] === 11 && GIF_KEEP_APPS.has(ascii(src, at + 3, 11));
      }
      if (keep) out.push(src.subarray(at, end));
      else changed = true;
      at = end;
      continue;
    }
    return null;
  }
  return changed ? concat(out) : null;
}

// ---------------------------------------------------------------------------
// ISO base media: MP4 / MOV / M4A / 3GP video and audio, HEIC / HEIF / AVIF
// ---------------------------------------------------------------------------
//
// Every edit here is in place: a box is blanked by renaming it 'free' and
// zeroing what it held, sample bytes are overwritten with zeros, and nothing
// changes length. The sample tables point into mdat by absolute offset, so a
// single byte moved would break the file.

/** Still-image brands, where the top-level meta box IS the picture. */
const ISO_IMAGE_BRANDS = new Set([
  "avif", "avis", "heic", "heix", "heim", "heis", "hevc", "hevx", "hevm",
  "hevs", "mif1", "mif2", "msf1", "jxl ", "crx ",
]);
const XMP_UUID = "be7acfcb97a942e89c71999491e3afac";

/** Sample entries that carry telemetry: GoPro, DJI, Google camera motion,
 * generic timed metadata, Apple's boxed metadata, URI metadata. */
const METADATA_SAMPLE_ENTRIES = new Set(["gpmd", "djmd", "camm", "mett", "metx", "mebx", "urim"]);
/** Track handlers that are metadata by definition. */
const METADATA_HANDLERS = new Set(["meta", "data"]);
/** Text tracks: dropped only when their text reads as a GPS log (DJI and
 * dashcams write one as subtitles). Real subtitles are left alone. */
const TEXT_HANDLERS = new Set(["text", "sbtl", "subt"]);
const GPS_TEXT = /GPS|latitude|longitude/i;
/** The most of a text track read to decide whether it is a GPS log. */
const TEXT_PROBE_BYTES = 1024 * 1024;

interface Range {
  start: number;
  end: number;
}

interface HeifItemRange extends Range {
  /** Exif, or else XMP. */
  exif: boolean;
  /** The item's first extent, where its header goes. */
  first: boolean;
}

function uuidHex(b: Uint8Array, at: number): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += b[at + i].toString(16).padStart(2, "0");
  return s;
}

interface Box {
  at: number;
  size: number;
  header: number;
  type: string;
}

/** Box header at `at` within `end`: its total size and header length. */
function boxHeader(b: Uint8Array, at: number, end: number): Box | null {
  if (at + 8 > end) return null;
  let size = u32be(b, at);
  let header = 8;
  if (size === 1) {
    if (at + 16 > end) return null;
    const hi = u32be(b, at + 8);
    if (hi > 0x1fffff) return null;
    size = hi * 0x100000000 + u32be(b, at + 12);
    header = 16;
  } else if (size === 0) {
    size = end - at;
  }
  if (size < header || at + size > end) return null;
  return { at, size, header, type: ascii(b, at + 4, 4) };
}

/** The first child of the given type inside [start, end). */
function child(b: Uint8Array, start: number, end: number, type: string): Box | null {
  let at = start;
  while (at < end) {
    const box = boxHeader(b, at, end);
    if (!box) return null;
    if (box.type === type) return box;
    at += box.size;
  }
  return null;
}

/** Follow a path of child types down from a box. */
function path(b: Uint8Array, from: Box, types: string[]): Box | null {
  let box: Box | null = from;
  for (const type of types) {
    if (!box) return null;
    box = child(b, box.at + box.header, box.at + box.size, type);
  }
  return box;
}

/** Turn a box into an empty 'free' box of the same size, so no offset in
 * the file moves and no reader looks inside it. */
function blankBox(b: Uint8Array, at: number, size: number, header: number): void {
  b.set([0x66, 0x72, 0x65, 0x65], at + 4);
  b.fill(0, at + header, at + size);
}

/** A bounds-checked big-endian reader; throws past the end. */
class Reader {
  constructor(private b: Uint8Array, public p: number, private end: number) {}
  private need(n: number): void {
    if (this.p + n > this.end) throw new RangeError("short box");
  }
  u8(): number {
    this.need(1);
    return this.b[this.p++];
  }
  u16(): number {
    this.need(2);
    const v = u16be(this.b, this.p);
    this.p += 2;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = u32be(this.b, this.p);
    this.p += 4;
    return v;
  }
  /** An unsigned integer of 0, 4 or 8 bytes. */
  uN(size: number): number {
    if (size === 0) return 0;
    if (size === 4) return this.u32();
    if (size === 8) {
      const hi = this.u32();
      if (hi > 0x1fffff) throw new RangeError("offset too large");
      return hi * 0x100000000 + this.u32();
    }
    throw new RangeError("bad field size");
  }
  fourcc(): string {
    this.need(4);
    const s = ascii(this.b, this.p, 4);
    this.p += 4;
    return s;
  }
  cstr(): string {
    let s = "";
    for (;;) {
      const c = this.u8();
      if (c === 0) return s;
      s += String.fromCharCode(c);
    }
  }
}

/**
 * Where a HEIF/AVIF file keeps its Exif and XMP items, in absolute file
 * offsets: the items listed in iinf, located through iloc (construction
 * method 0, the file, or 1, the idat box). [] for a meta box with none;
 * null for anything this does not understand.
 */
export function heifMetadataRanges(meta: Uint8Array, metaAt: number): HeifItemRange[] | null {
  try {
    const top = boxHeader(meta, 0, meta.length);
    if (!top || top.type !== "meta") return null;
    const start = top.header + 4; // FullBox
    const iinf = child(meta, start, top.size, "iinf");
    if (!iinf) return [];
    const iloc = child(meta, start, top.size, "iloc");
    const idat = child(meta, start, top.size, "idat");

    // Which items are metadata.
    const kinds = new Map<number, boolean>(); // item ID -> is Exif
    const iinfVersion = meta[iinf.at + iinf.header];
    let at = iinf.at + iinf.header + 4 + (iinfVersion === 0 ? 2 : 4);
    const iinfEnd = iinf.at + iinf.size;
    while (at < iinfEnd) {
      const infe = boxHeader(meta, at, iinfEnd);
      if (!infe) return null;
      if (infe.type === "infe") {
        const r = new Reader(meta, infe.at + infe.header, infe.at + infe.size);
        const version = r.u8();
        r.p += 3;
        if (version >= 2) {
          const id = version === 2 ? r.u16() : r.u32();
          r.u16(); // protection index
          const type = r.fourcc();
          if (type === "Exif") kinds.set(id, true);
          else if (type === "mime") {
            r.cstr(); // name
            if (r.cstr().toLowerCase().startsWith("application/rdf+xml")) kinds.set(id, false);
          }
        } else {
          const id = r.u16();
          r.u16();
          r.cstr();
          if (r.cstr().toLowerCase().startsWith("application/rdf+xml")) kinds.set(id, false);
        }
      }
      at += infe.size;
    }
    if (!kinds.size) return [];
    if (!iloc) return null;

    // Where they are.
    const r = new Reader(meta, iloc.at + iloc.header, iloc.at + iloc.size);
    const version = r.u8();
    if (version > 2) return null;
    r.p += 3;
    const sizes = r.u8();
    const offsetSize = sizes >> 4;
    const lengthSize = sizes & 15;
    const sizes2 = r.u8();
    const baseSize = sizes2 >> 4;
    const indexSize = version === 0 ? 0 : sizes2 & 15;
    const count = version < 2 ? r.u16() : r.u32();
    const ranges: HeifItemRange[] = [];
    for (let i = 0; i < count; i++) {
      const id = version < 2 ? r.u16() : r.u32();
      const method = version === 0 ? 0 : r.u16() & 15;
      const dataRef = r.u16();
      const base = r.uN(baseSize);
      const extents = r.u16();
      const exif = kinds.get(id);
      for (let e = 0; e < extents; e++) {
        if (indexSize) r.uN(indexSize);
        const offset = r.uN(offsetSize);
        const length = r.uN(lengthSize);
        if (exif === undefined) continue;
        // Another file, an offset into another item, or "to the end": not ours to guess.
        if (dataRef !== 0 || method > 1 || length === 0) return null;
        if (method === 1 && !idat) return null;
        const from = method === 0 ? base + offset : metaAt + idat!.at + idat!.header + base + offset;
        ranges.push({ start: from, end: from + length, exif, first: e === 0 });
      }
    }
    return ranges;
  } catch {
    return null;
  }
}

/** An Exif item with no tags: the 4-byte header offset, then an empty TIFF. */
const EMPTY_EXIF_ITEM = Uint8Array.of(0, 0, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0);
/** An XMP packet with nothing in it. The rest of the item becomes spaces,
 * which XML reads as nothing, where NUL bytes made readers report an error. */
const EMPTY_XMP = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');

/** What replaces a metadata item's bytes: same length, nothing in it. */
function emptyItem(r: HeifItemRange): Bytes {
  const out = new Uint8Array(r.end - r.start);
  if (r.exif) {
    if (r.first && out.length >= EMPTY_EXIF_ITEM.length) out.set(EMPTY_EXIF_ITEM);
  } else {
    out.fill(0x20);
    if (r.first && out.length >= EMPTY_XMP.length) out.set(EMPTY_XMP);
  }
  return out;
}

/**
 * Inside moov: user data and meta boxes (location, make, model, software,
 * dates, titles, cover art) and XMP are blanked; creation and modification
 * times in mvhd, tkhd and mdhd are zeroed.
 */
function scrubMoov(b: Uint8Array, start: number, end: number): boolean {
  let changed = false;
  let at = start;
  while (at < end) {
    const box = boxHeader(b, at, end);
    if (!box) return changed;
    const payload = at + box.header;
    switch (box.type) {
      case "udta":
      case "meta":
        blankBox(b, at, box.size, box.header);
        changed = true;
        break;
      case "uuid":
        if (box.size >= box.header + 16 && uuidHex(b, payload) === XMP_UUID) {
          blankBox(b, at, box.size, box.header);
          changed = true;
        }
        break;
      case "trak":
      case "mdia":
        if (scrubMoov(b, payload, at + box.size)) changed = true;
        break;
      case "mvhd":
      case "tkhd":
      case "mdhd": {
        const v1 = b[payload] === 1;
        const timesEnd = payload + 4 + (v1 ? 16 : 8);
        if (timesEnd <= at + box.size) {
          for (let i = payload + 4; i < timesEnd; i++) {
            if (b[i] !== 0) {
              b[i] = 0;
              changed = true;
            }
          }
        }
        break;
      }
    }
    at += box.size;
  }
  return changed;
}

/** Where every sample of a track lies in the file, adjacent ones merged;
 * null when the tables are missing or do not add up. */
function sampleRanges(b: Uint8Array, stbl: Box): Range[] | null {
  const end = stbl.at + stbl.size;
  const inside = stbl.at + stbl.header;
  const stsz = child(b, inside, end, "stsz");
  const stsc = child(b, inside, end, "stsc");
  const stco = child(b, inside, end, "stco") ?? child(b, inside, end, "co64");
  if (!stsz || !stsc || !stco) return null;
  const sz = stsz.at + stsz.header;
  if (sz + 12 > stsz.at + stsz.size) return null;
  const fixed = u32be(b, sz + 4);
  const count = u32be(b, sz + 8);
  if (count > 5_000_000 || (fixed === 0 && sz + 12 + 4 * count > stsz.at + stsz.size)) return null;
  const sc = stsc.at + stsc.header;
  const entries = u32be(b, sc + 4);
  if (sc + 8 + 12 * entries > stsc.at + stsc.size) return null;
  const co = stco.at + stco.header;
  const wide = stco.type === "co64";
  const chunks = u32be(b, co + 4);
  if (co + 8 + chunks * (wide ? 8 : 4) > stco.at + stco.size) return null;

  const ranges: Range[] = [];
  let sample = 0;
  for (let e = 0; e < entries; e++) {
    const first = u32be(b, sc + 8 + 12 * e);
    const perChunk = u32be(b, sc + 12 + 12 * e);
    const next = e + 1 < entries ? u32be(b, sc + 8 + 12 * (e + 1)) : chunks + 1;
    if (first < 1 || next < first) return null;
    for (let c = first; c < next && c <= chunks; c++) {
      let off = wide
        ? u32be(b, co + 8 + (c - 1) * 8) * 0x100000000 + u32be(b, co + 12 + (c - 1) * 8)
        : u32be(b, co + 8 + (c - 1) * 4);
      for (let s = 0; s < perChunk && sample < count; s++, sample++) {
        const size = fixed || u32be(b, sz + 12 + 4 * sample);
        const last = ranges[ranges.length - 1];
        if (last && last.end === off) last.end += size;
        else ranges.push({ start: off, end: off + size });
        off += size;
      }
    }
  }
  return sample === count ? ranges : null;
}

/**
 * Tracks that carry telemetry (GPS, accelerometer, camera pose) rather than
 * picture or sound: their samples to be zeroed and the trak blanked. A
 * fragmented file is left alone, since its fragments name tracks by ID.
 */
async function telemetryTracks(file: Blob, moov: Uint8Array): Promise<{ trak: Box; samples: Range[] }[]> {
  const top = boxHeader(moov, 0, moov.length);
  if (!top || child(moov, top.header, top.size, "mvex")) return [];
  const found: { trak: Box; samples: Range[] }[] = [];
  let at = top.header;
  while (at < top.size) {
    const trak = boxHeader(moov, at, top.size);
    if (!trak) break;
    at += trak.size;
    if (trak.type !== "trak") continue;
    const hdlr = path(moov, trak, ["mdia", "hdlr"]);
    const stbl = path(moov, trak, ["mdia", "minf", "stbl"]);
    const stsd = stbl && child(moov, stbl.at + stbl.header, stbl.at + stbl.size, "stsd");
    if (!hdlr || !stbl || !stsd) continue;
    const handler = ascii(moov, hdlr.at + hdlr.header + 8, 4);
    const entry = ascii(moov, stsd.at + stsd.header + 12, 4);
    const telemetry = METADATA_HANDLERS.has(handler) || METADATA_SAMPLE_ENTRIES.has(entry);
    if (!telemetry && !TEXT_HANDLERS.has(handler)) continue;
    const samples = sampleRanges(moov, stbl);
    // Tables that do not add up: leave the track exactly as it was.
    if (!samples || samples.some((r) => r.end > file.size)) continue;
    if (!telemetry) {
      let text = "";
      for (const r of samples) {
        if (text.length >= TEXT_PROBE_BYTES) break;
        const bytes = await read(file, r.start, Math.min(r.end, r.start + TEXT_PROBE_BYTES - text.length));
        text += ascii(bytes, 0, bytes.length);
      }
      if (!GPS_TEXT.test(text)) continue;
    }
    found.push({ trak, samples });
  }
  return found;
}

/** A replacement for the bytes [start, end) of the file, of equal length. */
interface Patch extends Range {
  bytes: Bytes;
}

async function stripIsoBmff(file: Blob): Promise<Blob | null> {
  const ftyp = await read(file, 0, 64);
  const ftypSize = u32be(ftyp, 0);
  if (ascii(ftyp, 4, 4) !== "ftyp" || ftypSize < 16) return null;
  let image = false;
  for (let i = 8; i + 4 <= Math.min(ftypSize, ftyp.length); i += 4) {
    if (i !== 12 && ISO_IMAGE_BRANDS.has(ascii(ftyp, i, 4))) image = true;
  }

  const patches: Patch[] = [];
  const zero: Range[] = [];
  const stubs: { at: number; bytes: Uint8Array }[] = [];
  let changed = false;
  let sawMoov = false;
  let at = 0;
  let boxes = 0;
  while (at < file.size) {
    if (++boxes > 10_000) return null;
    const h = await read(file, at, at + 32);
    if (h.length < 8) return null;
    let size = u32be(h, 0);
    let header = 8;
    if (size === 1) {
      if (h.length < 16) return null;
      size = u32be(h, 8) * 0x100000000 + u32be(h, 12);
      header = 16;
    } else if (size === 0) {
      size = file.size - at;
    }
    if (size < header || at + size > file.size) return null;
    const type = ascii(h, 4, 4);
    if (type === "moov") {
      if (sawMoov || size > MAX_HEADER_READ) return null;
      sawMoov = true;
      const moov = await read(file, at, at + size);
      // Found before scrubbing, which blanks the meta boxes the probe skips.
      const tracks = await telemetryTracks(file, moov);
      if (scrubMoov(moov, header, size)) changed = true;
      for (const { trak, samples } of tracks) {
        blankBox(moov, trak.at, trak.size, trak.header);
        zero.push(...samples);
        changed = true;
      }
      patches.push({ start: at, end: at + size, bytes: moov });
    } else if (type === "meta") {
      // HEIF and AVIF keep the picture itself under meta, and Exif and XMP
      // as items beside it. Those items are zeroed where they lie.
      const meta = size <= MAX_HEADER_READ ? await read(file, at, at + size) : null;
      const ranges = meta && heifMetadataRanges(meta, at);
      if (!ranges) {
        if (image) return null;
      } else if (ranges.length) {
        for (const r of ranges) {
          if (r.start < 0 || r.end > file.size || r.end < r.start) return null;
          if (r.end - r.start > MAX_HEADER_READ) return null;
          zero.push(r);
          stubs.push({ at: r.start, bytes: emptyItem(r) });
        }
        patches.push({ start: at, end: at + size, bytes: meta! });
        changed = true;
      }
    } else if (
      (type === "udta" || type === "gps " ||
        (type === "uuid" && h.length >= header + 16 && uuidHex(h, header) === XMP_UUID)) &&
      size <= MAX_HEADER_READ
    ) {
      // Top-level user data, a dashcam's GPS log, or XMP.
      const blank = new Uint8Array(size);
      blank.set(h.subarray(0, header));
      blankBox(blank, 0, size, header);
      patches.push({ start: at, end: at + size, bytes: blank });
      changed = true;
    }
    at += size;
  }
  if (!changed) return null;

  // Zero ranges inside a box already in memory are applied there; the rest
  // become patches of their own.
  zero.sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const r of zero) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  let zeroBytes = 0;
  for (const r of merged) {
    const host = patches.find((p) => p.start <= r.start && r.end <= p.end);
    if (host) {
      host.bytes.fill(0, r.start - host.start, r.end - host.start);
      continue;
    }
    if (patches.some((p) => r.start < p.end && p.start < r.end)) return null;
    zeroBytes += r.end - r.start;
    if (zeroBytes > MAX_HEADER_READ) return null;
    patches.push({ ...r, bytes: new Uint8Array(r.end - r.start) });
  }
  for (const stub of stubs) {
    const host = patches.find((p) => p.start <= stub.at && stub.at + stub.bytes.length <= p.end);
    if (host) host.bytes.set(stub.bytes, stub.at - host.start);
  }

  patches.sort((a, b) => a.start - b.start);
  const parts: BlobPart[] = [];
  let pos = 0;
  for (const p of patches) {
    if (p.start < pos) return null;
    if (p.start > pos) parts.push(file.slice(pos, p.start));
    parts.push(p.bytes);
    pos = p.end;
  }
  if (pos < file.size) parts.push(file.slice(pos));
  return new Blob(parts);
}

// ---------------------------------------------------------------------------
// Audio: MP3 / ID3, FLAC, WAV
// ---------------------------------------------------------------------------

/** FLAC metadata blocks a decoder or seeker uses: STREAMINFO, SEEKTABLE,
 * CUESHEET. Vorbis comments, pictures, application data and padding go. */
const FLAC_KEEP = new Set([0, 3, 5]);

async function stripFlac(file: Blob, start: number, end: number): Promise<BlobPart[] | null> {
  let at = start + 4;
  const kept: Bytes[] = [];
  let dropped = false;
  let headerBytes = 0;
  for (;;) {
    const h = await read(file, at, at + 4);
    if (h.length < 4) return null;
    const type = h[0] & 0x7f;
    const len = (h[1] << 16) | (h[2] << 8) | h[3];
    if (type === 127 || at + 4 + len > end) return null;
    if (FLAC_KEEP.has(type)) {
      headerBytes += 4 + len;
      if (headerBytes > MAX_HEADER_READ) return null;
      kept.push(await read(file, at, at + 4 + len));
    } else {
      dropped = true;
    }
    at += 4 + len;
    if (h[0] & 0x80) break;
  }
  if (!kept.length || (kept[0][0] & 0x7f) !== 0) return null;
  if (!dropped) return null;
  kept.forEach((block, i) => {
    block[0] = (block[0] & 0x7f) | (i === kept.length - 1 ? 0x80 : 0);
  });
  return [Uint8Array.of(0x66, 0x4c, 0x61, 0x43), ...kept, file.slice(at, end)];
}

/** ID3v2 tags at the head, ID3v1 and APEv2 at the tail; then FLAC blocks
 * if what is left is a FLAC stream. */
async function stripTaggedAudio(file: Blob): Promise<Blob | null> {
  let start = 0;
  for (let i = 0; i < 8; i++) {
    const h = await read(file, start, start + 10);
    if (h.length < 10 || ascii(h, 0, 3) !== "ID3" || h[3] === 0xff || h[4] === 0xff) break;
    if (h[6] & 0x80 || h[7] & 0x80 || h[8] & 0x80 || h[9] & 0x80) break;
    const size = (h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9];
    const next = start + 10 + size + (h[5] & 0x10 ? 10 : 0);
    if (next > file.size) return null;
    start = next;
  }
  let end = file.size;
  if (end - start >= 128) {
    const tail = await read(file, end - 128, end - 125);
    if (ascii(tail, 0, 3) === "TAG") end -= 128;
  }
  if (end - start >= 32) {
    const foot = await read(file, end - 32, end);
    if (ascii(foot, 0, 8) === "APETAGEX") {
      const tagLen = u32le(foot, 12) + (u32le(foot, 20) & 0x80000000 ? 32 : 0);
      if (tagLen >= 32 && tagLen <= end - start) end -= tagLen;
    }
  }
  if (ascii(await read(file, start, start + 4), 0, 4) === "fLaC") {
    const flac = await stripFlac(file, start, end);
    if (flac) return new Blob(flac);
  }
  if (start === 0 && end === file.size) return null;
  return file.slice(start, end);
}

/** Descriptive WAV chunks: INFO lists, broadcast extension, iXML, ID3, XMP. */
const WAV_DROP = new Set(["bext", "iXML", "id3 ", "ID3 ", "_PMX", "cart", "axml", "DISP"]);

async function stripWav(file: Blob): Promise<Blob | null> {
  const parts: BlobPart[] = [];
  let bodySize = 4; // "WAVE"
  let changed = false;
  let at = 12;
  let chunks = 0;
  while (at + 8 <= file.size) {
    if (++chunks > 10_000) return null;
    const h = await read(file, at, at + 12);
    const id = ascii(h, 0, 4);
    const size = u32le(h, 4);
    // A recording cut short leaves its last chunk claiming more than exists.
    const end = Math.min(file.size, at + 8 + size + (size & 1));
    const drop = WAV_DROP.has(id) || (id === "LIST" && ascii(h, 8, 4) === "INFO");
    if (drop) {
      changed = true;
    } else {
      parts.push(file.slice(at, end));
      bodySize += end - at;
    }
    at = end;
  }
  if (!changed) return null;
  if (at < file.size) {
    parts.push(file.slice(at));
    bodySize += file.size - at;
  }
  return new Blob([Uint8Array.of(0x52, 0x49, 0x46, 0x46), le32(bodySize), Uint8Array.of(0x57, 0x41, 0x56, 0x45), ...parts]);
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

async function inMemory(file: Blob, strip: (b: Uint8Array) => Bytes | null): Promise<Blob | null> {
  if (file.size > MAX_IN_MEMORY) return null;
  const out = strip(await read(file, 0, file.size));
  return out ? new Blob([out]) : null;
}

/** The stripped bytes, or null to send the file as it is. */
async function strippedBlob(file: File): Promise<Blob | null> {
  const head = await read(file, 0, 16);
  if (head.length < 4) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return inMemory(file, stripJpeg);
  if (PNG_SIGNATURE.every((v, i) => head[i] === v)) return inMemory(file, stripPng);
  const fourcc = ascii(head, 0, 4);
  if (fourcc === "GIF8") return inMemory(file, stripGif);
  if (fourcc === "RIFF" && ascii(head, 8, 4) === "WEBP") return inMemory(file, stripWebp);
  if (fourcc === "RIFF" && ascii(head, 8, 4) === "WAVE") return stripWav(file);
  if (ascii(head, 4, 4) === "ftyp") return stripIsoBmff(file);
  if (fourcc.startsWith("ID3") || fourcc === "fLaC") return stripTaggedAudio(file);
  // An MP3 with no ID3v2 header starts on a frame sync; its tags, if any,
  // are at the end.
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && file.type.startsWith("audio/")) {
    return stripTaggedAudio(file);
  }
  return null;
}

/**
 * The file with its metadata removed, under the same name and type, or the
 * very same File when there is nothing to remove, the format is not one
 * handled here, or it does not parse.
 */
export async function stripFileMetadata(file: File): Promise<File> {
  try {
    const out = await strippedBlob(file);
    if (!out) return file;
    return new File([out], file.name, { type: file.type, lastModified: file.lastModified });
  } catch {
    return file;
  }
}

/** The send-path hook: strips each file unless the setting is off. One at a
 * time, so a batch of large photos is not all in memory at once. */
export async function stripMetadataForSend(files: File[]): Promise<File[]> {
  if (!mediaPrefs.stripMetadata) return files;
  const out: File[] = [];
  for (const file of files) out.push(await stripFileMetadata(file));
  return out;
}
