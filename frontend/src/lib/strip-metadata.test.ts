import { afterEach, describe, expect, it } from "vitest";
import {
  crc32,
  exifOrientation,
  stripFileMetadata,
  stripGif,
  stripJpeg,
  stripMetadataForSend,
  stripPng,
  stripWebp,
} from "./strip-metadata";
import { mediaPrefs, setStripMetadata } from "./media-prefs.svelte";

const enc = new TextEncoder();
const str = (s: string) => enc.encode(s);
type Part = Uint8Array | number[];
const cat = (...parts: Part[]): Uint8Array<ArrayBuffer> => {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
};
const be16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const be32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const le32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const has = (bytes: Uint8Array, needle: string) =>
  Buffer.from(bytes).includes(Buffer.from(needle));
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** Little-endian TIFF: Make = "SECRETCAM", then Orientation, then a GPS IFD pointer. */
function exifTiff(orientation: number): Uint8Array {
  const make = str("SECRETCAM\0");
  const entries = 3;
  const ifdEnd = 8 + 2 + entries * 12 + 4;
  const le16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  return cat(
    str("II"), le16(42), le32(8),
    le16(entries),
    le16(0x010f), le16(2), le32(make.length), le32(ifdEnd), // Make, ASCII, offset
    le16(0x0112), le16(3), le32(1), le16(orientation), le16(0),
    le16(0x8825), le16(4), le32(1), le32(0), // GPS IFD pointer
    le32(0),
    make,
  );
}

function seg(marker: number, payload: Uint8Array): Uint8Array {
  return cat([0xff, marker], be16(payload.length + 2), payload);
}

const SOF0 = seg(0xc0, Uint8Array.from([8, 0, 2, 0, 3, 1, 1, 0x11, 0]));
const DQT = seg(0xdb, new Uint8Array(65));
const DHT = seg(0xc4, Uint8Array.from([0, ...new Array(16).fill(0)]));
const SOS = seg(0xda, Uint8Array.from([1, 1, 0, 0, 63, 0]));
// Entropy-coded data with a stuffed 0xFF and a restart marker inside.
const SCAN = Uint8Array.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
const ICC = seg(0xe2, cat(str("ICC_PROFILE\0"), [1, 1], str("colour")));

function jpeg(orientation: number): Uint8Array<ArrayBuffer> {
  return cat(
    [0xff, 0xd8],
    seg(0xe0, cat(str("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 0, 0])),
    seg(0xe1, cat(str("Exif\0\0"), exifTiff(orientation))),
    seg(0xe1, cat(str("http://ns.adobe.com/xap/1.0/\0"), str("<x:xmpmeta>SECRET-XMP</x:xmpmeta>"))),
    ICC,
    seg(0xed, str("Photoshop 3.0\0SECRET-IPTC")),
    seg(0xfe, str("SECRET-COMMENT")),
    DQT, SOF0, DHT, SOS, SCAN,
    [0xff, 0xd9],
    str("SECRET-MOTION-PHOTO"),
  );
}

/** Walk a JPEG's markers; throws on anything malformed. */
function jpegMarkers(b: Uint8Array): { marker: number; payload: Uint8Array }[] {
  expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
  const out: { marker: number; payload: Uint8Array }[] = [];
  let at = 2;
  for (;;) {
    expect(b[at]).toBe(0xff);
    const marker = b[at + 1];
    at += 2;
    if (marker === 0xd9) {
      expect(at).toBe(b.length);
      out.push({ marker, payload: new Uint8Array() });
      return out;
    }
    const len = (b[at] << 8) | b[at + 1];
    expect(at + len).toBeLessThanOrEqual(b.length);
    out.push({ marker, payload: b.subarray(at + 2, at + len) });
    at += len;
    if (marker === 0xda) {
      while (!(b[at] === 0xff && b[at + 1] !== 0 && (b[at + 1] < 0xd0 || b[at + 1] > 0xd7))) at++;
    }
  }
}

describe("JPEG", () => {
  it("drops EXIF, XMP, IPTC, comments and trailing data; keeps what decodes", () => {
    const out = stripJpeg(jpeg(1))!;
    expect(out).not.toBeNull();
    expect(has(out, "SECRET")).toBe(false);
    const markers = jpegMarkers(out).map((m) => m.marker);
    expect(markers).toEqual([0xe0, 0xe2, 0xdb, 0xc0, 0xc4, 0xda, 0xd9]);
    expect(has(out, "ICC_PROFILE")).toBe(true);
    // The scan is carried byte for byte.
    expect(Buffer.from(out).includes(Buffer.from(cat(SOS, SCAN, [0xff, 0xd9])))).toBe(true);
  });

  it("keeps the orientation, and nothing else of the EXIF block", () => {
    const out = stripJpeg(jpeg(6))!;
    expect(has(out, "SECRET")).toBe(false);
    const app1 = jpegMarkers(out).filter((m) => m.marker === 0xe1);
    expect(app1).toHaveLength(1);
    expect(exifOrientation(app1[0].payload)).toBe(6);
    expect(app1[0].payload.length).toBe(6 + 26);
  });

  it("drops a JFIF thumbnail but keeps the header", () => {
    const withThumb = cat(
      [0xff, 0xd8],
      seg(0xe0, cat(str("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 1, 1], [1, 2, 3])),
      DQT, SOF0, DHT, SOS, SCAN, [0xff, 0xd9],
    );
    const app0 = jpegMarkers(stripJpeg(withThumb)!)[0];
    expect(app0.marker).toBe(0xe0);
    expect(app0.payload.length).toBe(14);
    expect([app0.payload[12], app0.payload[13]]).toEqual([0, 0]);
  });

  it("leaves a clean or malformed file alone", () => {
    const clean = cat([0xff, 0xd8], DQT, SOF0, DHT, SOS, SCAN, [0xff, 0xd9]);
    expect(stripJpeg(clean)).toBeNull();
    expect(stripJpeg(jpeg(1).subarray(0, 30))).toBeNull();
  });
});

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = cat(str(type), data);
  return cat(be32(data.length), body, be32(crc32(body)));
}
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = chunk("IHDR", Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));

/** Walk a PNG's chunks, checking every CRC. */
function pngChunks(b: Uint8Array): string[] {
  expect(Array.from(b.subarray(0, 8))).toEqual(PNG_SIG);
  const types: string[] = [];
  let at = 8;
  while (at < b.length) {
    const len = new DataView(b.buffer, b.byteOffset + at).getUint32(0);
    const body = b.subarray(at + 4, at + 8 + len);
    const crc = new DataView(b.buffer, b.byteOffset + at + 8 + len).getUint32(0);
    expect(crc).toBe(crc32(body));
    types.push(String.fromCharCode(...body.subarray(0, 4)));
    at += 12 + len;
  }
  expect(at).toBe(b.length);
  return types;
}

describe("PNG", () => {
  const png = (orientation: number) => cat(
    PNG_SIG, IHDR,
    chunk("tEXt", str("Author\0SECRET")),
    chunk("iTXt", str("XML:com.adobe.xmp\0\0\0\0\0SECRET")),
    chunk("zTXt", str("Comment\0\0SECRET")),
    chunk("tIME", Uint8Array.from([7, 234, 12, 7, 10, 0, 0])),
    chunk("eXIf", exifTiff(orientation)),
    chunk("pHYs", new Uint8Array(9)),
    chunk("acTL", new Uint8Array(8)),
    chunk("fcTL", new Uint8Array(26)),
    chunk("IDAT", Uint8Array.from([1, 2, 3])),
    chunk("fdAT", new Uint8Array(8)),
    chunk("IEND", new Uint8Array()),
    str("SECRET-TRAILER"),
  );

  it("drops text, time and EXIF chunks; keeps image and animation chunks with valid CRCs", () => {
    const out = stripPng(png(1))!;
    expect(has(out, "SECRET")).toBe(false);
    expect(pngChunks(out)).toEqual(["IHDR", "pHYs", "acTL", "fcTL", "IDAT", "fdAT", "IEND"]);
  });

  it("keeps an orientation-only eXIf when the picture is rotated", () => {
    const out = stripPng(png(8))!;
    expect(has(out, "SECRET")).toBe(false);
    expect(pngChunks(out)).toContain("eXIf");
    const at = Buffer.from(out).indexOf("eXIf");
    expect(exifOrientation(out.subarray(at + 4, at + 4 + 26))).toBe(8);
  });

  it("leaves a clean PNG alone", () => {
    expect(stripPng(cat(PNG_SIG, IHDR, chunk("IDAT", Uint8Array.from([1])), chunk("IEND", new Uint8Array())))).toBeNull();
  });
});

function riffChunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  return cat(str(type), le32(data.length), data, data.length & 1 ? [0] : []);
}
function riff(form: string, ...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = cat(str(form), ...chunks);
  return cat(str("RIFF"), le32(body.length), body);
}
function riffChunks(b: Uint8Array): string[] {
  expect(String.fromCharCode(...b.subarray(0, 4))).toBe("RIFF");
  expect(new DataView(b.buffer, b.byteOffset).getUint32(4, true)).toBe(b.length - 8);
  const types: string[] = [];
  let at = 12;
  while (at < b.length) {
    const size = new DataView(b.buffer, b.byteOffset + at).getUint32(4, true);
    types.push(String.fromCharCode(...b.subarray(at, at + 4)));
    at += 8 + size + (size & 1);
  }
  expect(at).toBe(b.length);
  return types;
}

describe("WebP", () => {
  const webp = (orientation: number) => riff(
    "WEBP",
    riffChunk("VP8X", Uint8Array.from([0x0e, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
    riffChunk("ANIM", new Uint8Array(6)),
    riffChunk("ANMF", new Uint8Array(20)),
    riffChunk("EXIF", exifTiff(orientation)),
    riffChunk("XMP ", str("<x>SECRET-XMP</x>")),
  );

  it("drops EXIF and XMP chunks, fixes the flags and the RIFF size, keeps animation", () => {
    const out = stripWebp(webp(1))!;
    expect(has(out, "SECRET")).toBe(false);
    expect(riffChunks(out)).toEqual(["VP8X", "ANIM", "ANMF"]);
    expect(out[20]).toBe(0x02); // animation only
  });

  it("keeps an orientation-only EXIF chunk when rotated", () => {
    const out = stripWebp(webp(3))!;
    expect(has(out, "SECRET")).toBe(false);
    expect(riffChunks(out)).toEqual(["VP8X", "ANIM", "ANMF", "EXIF"]);
    expect(out[20]).toBe(0x0a);
    expect(exifOrientation(out.subarray(out.length - 26))).toBe(3);
  });
});

describe("GIF", () => {
  const appExt = (id: string, data: Uint8Array) =>
    cat([0x21, 0xff, 11], str(id), [data.length], data, [0]);
  const gif = cat(
    str("GIF89a"), [1, 0, 1, 0, 0x80, 0, 0], new Uint8Array(6),
    appExt("NETSCAPE2.0", Uint8Array.from([1, 0, 0])),
    [0x21, 0xfe, 6], str("SECRET"), [0],
    appExt("XMP DataXMP", str("<x>SECRET-XMP</x>")),
    [0x21, 0xf9, 4, 0, 0, 0, 0, 0],
    [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0], [2, 2, 0x4c, 0x01, 0],
    [0x3b],
  );

  it("drops comments and XMP, keeps looping and frames", () => {
    const out = stripGif(gif)!;
    expect(has(out, "SECRET")).toBe(false);
    expect(has(out, "NETSCAPE2.0")).toBe(true);
    expect(out[out.length - 1]).toBe(0x3b);
    expect(Buffer.from(out).includes(Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0, 0x3b]))).toBe(true);
    expect(stripGif(out)).toBeNull();
  });
});

function box(type: string, ...children: Part[]): Uint8Array<ArrayBuffer> {
  const body = cat(...children);
  return cat(be32(body.length + 8), str(type), body);
}

describe("MP4 / MOV", () => {
  const mvhd = box("mvhd", cat([0, 0, 0, 0], be32(0xdeadbeef), be32(0xdeadbeef), new Uint8Array(88)));
  const tkhd = box("tkhd", cat([0, 0, 0, 3], be32(0xdeadbeef), be32(0xdeadbeef), new Uint8Array(72)));
  const mdhd = box("mdhd", cat([0, 0, 0, 0], be32(0xdeadbeef), be32(0xdeadbeef), new Uint8Array(12)));
  const mdat = box("mdat", str("FRAMEDATA"));
  const mp4 = cat(
    box("ftyp", str("isom"), be32(512), str("isommp41")),
    box("moov",
      mvhd,
      box("trak", tkhd, box("mdia", mdhd), box("udta", box("cxyz", str("+12.3-045.6/SECRET")))),
      box("udta", box("cmak", str("SECRET-MAKE"))),
      box("meta", str("com.apple.quicktime.location.ISO6709 SECRET")),
    ),
    mdat,
  );

  it("blanks user data and meta in place and zeroes timestamps, keeping every offset", async () => {
    const file = new File([mp4], "clip.mp4", { type: "video/mp4" });
    const out = await bytesOf(await stripFileMetadata(file));
    expect(out.length).toBe(mp4.length);
    expect(has(out, "SECRET")).toBe(false);
    expect(Buffer.from(out).includes(Buffer.from([0xde, 0xad, 0xbe, 0xef]))).toBe(false);
    // mdat sits exactly where it was.
    expect(Buffer.from(out).indexOf("mdat")).toBe(Buffer.from(mp4).indexOf("mdat"));
    expect(has(out, "free")).toBe(true);
  });

  const full = (type: string, ...children: Part[]) => box(type, [0, 0, 0, 0], ...children);
  const u32s = (...v: number[]) => v.flatMap(be32);
  /** A track whose samples (one per chunk) sit at the given offsets. */
  const trak = (handler: string, entry: string, samples: { at: number; size: number }[]) =>
    box("trak",
      full("tkhd", new Uint8Array(80)),
      box("mdia",
        full("mdhd", new Uint8Array(20)),
        full("hdlr", u32s(0), str(handler), new Uint8Array(13)),
        box("minf", box("stbl",
          full("stsd", u32s(1), box(entry, new Uint8Array(8))),
          full("stsz", u32s(0, samples.length, ...samples.map((s) => s.size))),
          full("stsc", u32s(1, 1, 1, 1)),
          full("stco", u32s(samples.length, ...samples.map((s) => s.at))),
        )),
      ),
    );

  it("zeroes GPS and telemetry tracks in place and keeps picture, sound and real subtitles", async () => {
    const V1 = str("VIDEOFRAME-1"), G1 = str("SECRET-GPMD-1"), T1 = str("GPS (12.3, 45.6)");
    const P1 = str("Hello there"), V2 = str("VIDEOFRAME-2"), G2 = str("SECRET-GPMD-2");
    const ftyp = box("ftyp", str("isom"), be32(512), str("isommp41"));
    const build = (mdatAt: number) => {
      let at = mdatAt + 8;
      const place = (b: Uint8Array) => { const s = { at, size: b.length }; at += b.length; return s; };
      const [v1, g1, t1, p1, v2, g2] = [V1, G1, T1, P1, V2, G2].map(place);
      return box("moov",
        mvhd,
        trak("vide", "avc1", [v1, v2]),
        trak("meta", "gpmd", [g1, g2]),
        trak("sbtl", "tx3g", [t1]),
        trak("sbtl", "tx3g", [p1]),
      );
    };
    const moov = build(ftyp.length + build(0).length);
    const mp4 = cat(ftyp, moov, box("mdat", V1, G1, T1, P1, V2, G2), box("gps ", str("SECRET-DASHCAM")));
    const out = await bytesOf(await stripFileMetadata(new File([mp4], "a.mp4")));
    expect(out.length).toBe(mp4.length);
    for (const gone of ["SECRET", "GPS ("]) expect(has(out, gone)).toBe(false);
    for (const kept of ["VIDEOFRAME-1", "VIDEOFRAME-2", "Hello there"]) {
      expect(Buffer.from(out).indexOf(kept)).toBe(Buffer.from(mp4).indexOf(kept));
    }
    // Two tracks left: the video and the real subtitles.
    const text = Buffer.from(out).toString("latin1");
    expect(text.split("trak").length - 1).toBe(2);
    expect(text.indexOf("mdat")).toBe(Buffer.from(mp4).indexOf("mdat"));
  });

  /** A HEIC: the image item and an Exif item in mdat, an XMP item in idat. */
  function heic(): Uint8Array<ArrayBuffer> {
    const IMAGE = str("PIXELS-PIXELS"), EXIF = cat([0, 0, 0, 0], exifTiff(6));
    const XMP = str("<x:xmpmeta><dc:creator>SECRET-XMP</dc:creator></x:xmpmeta>");
    const ftyp = box("ftyp", str("heic"), be32(0), str("mif1heic"));
    const meta = (mdatAt: number) => full("meta",
      full("hdlr", u32s(0), str("pict"), new Uint8Array(13)),
      box("iinf", [0, 0, 0, 0], be16(3),
        box("infe", [2, 0, 0, 0], be16(1), be16(0), str("hvc1"), [0]),
        box("infe", [2, 0, 0, 0], be16(2), be16(0), str("Exif"), [0]),
        box("infe", [2, 0, 0, 0], be16(3), be16(0), str("mime"), [0], str("application/rdf+xml\0")),
      ),
      box("iloc", [1, 0, 0, 0], [0x44, 0x00], be16(3),
        be16(1), be16(0), be16(0), be16(1), u32s(mdatAt + 8, IMAGE.length),
        be16(2), be16(0), be16(0), be16(1), u32s(mdatAt + 8 + IMAGE.length, EXIF.length),
        be16(3), be16(1), be16(0), be16(1), u32s(0, XMP.length),
      ),
      box("idat", XMP),
    );
    return cat(ftyp, meta(ftyp.length + meta(0).length), box("mdat", IMAGE, EXIF));
  }

  it("zeroes a HEIC's Exif and XMP items in place, leaving the picture", async () => {
    const src = heic();
    const out = await bytesOf(await stripFileMetadata(new File([src], "p.heic", { type: "image/heic" })));
    expect(out.length).toBe(src.length);
    expect(has(out, "SECRET")).toBe(false);
    expect(Buffer.from(out).indexOf("PIXELS-PIXELS")).toBe(Buffer.from(src).indexOf("PIXELS-PIXELS"));
    // The Exif item is now a valid, empty one.
    const at = Buffer.from(src).indexOf(Buffer.from(cat([0, 0, 0, 0], str("II"))));
    expect(Array.from(out.subarray(at, at + 8))).toEqual([0, 0, 0, 0, 0x4d, 0x4d, 0, 0x2a]);
    expect(exifOrientation(out.subarray(at + 4, at + 18))).toBe(1);
    // The XMP item is an empty packet padded with spaces.
    const x = Buffer.from(src).indexOf("<x:xmpmeta><dc:creator>");
    const xmp = Buffer.from(out.subarray(x, x + 58)).toString("latin1");
    expect(xmp).toBe('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>'.padEnd(58, " "));
  });

  it("sends a HEIC it cannot parse as it is", async () => {
    const src = heic();
    // Break iloc's version: unknown layouts are not guessed at.
    const broken = src.slice();
    broken[Buffer.from(src).indexOf("iloc") + 4] = 9;
    const file = new File([broken], "p.heic", { type: "image/heic" });
    expect(await stripFileMetadata(file)).toBe(file);
  });
});

describe("audio", () => {
  const frames = Uint8Array.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);

  it("drops ID3v2, APEv2 and ID3v1 tags from an MP3", async () => {
    const id3v2Body = cat(str("TIT2"), be32(7), [0, 0], str("\0SECRET"));
    const ape = cat(str("SECRET-APE"), str("APETAGEX"), le32(2000), le32(10 + 32), le32(1), le32(0), new Uint8Array(8));
    const id3v1 = cat(str("TAG"), str("SECRET".padEnd(125, "\0")));
    const mp3 = cat(str("ID3"), [4, 0, 0], [0, 0, 0, id3v2Body.length], id3v2Body, frames, ape, id3v1);
    const out = await bytesOf(await stripFileMetadata(new File([mp3], "a.mp3", { type: "audio/mpeg" })));
    expect(out).toEqual(frames);
  });

  it("keeps only STREAMINFO-type blocks in a FLAC", async () => {
    const streaminfo = cat([0x00, 0, 0, 34], new Uint8Array(34).fill(7));
    const comment = cat([0x04, 0, 0, 6], str("SECRET"));
    const picture = cat([0x86, 0, 0, 6], str("SECRET"));
    const flac = cat(str("fLaC"), streaminfo, comment, picture, frames);
    const out = await bytesOf(await stripFileMetadata(new File([flac], "a.flac", { type: "audio/flac" })));
    expect(out).toEqual(cat(str("fLaC"), [0x80, 0, 0, 34], new Uint8Array(34).fill(7), frames));
  });

  it("drops INFO and broadcast chunks from a WAV", async () => {
    const wav = riff(
      "WAVE",
      riffChunk("fmt ", new Uint8Array(16)),
      riffChunk("LIST", cat(str("INFO"), riffChunk("IART", str("SECRET")))),
      riffChunk("bext", str("SECRET-ORIGINATOR")),
      riffChunk("data", Uint8Array.from([1, 2, 3])),
    );
    const out = await bytesOf(await stripFileMetadata(new File([wav], "a.wav", { type: "audio/wav" })));
    expect(has(out, "SECRET")).toBe(false);
    expect(riffChunks(out)).toEqual(["fmt ", "data"]);
  });
});

describe("send path", () => {
  afterEach(() => setStripMetadata(true));

  it("is on by default and keeps the name and type", async () => {
    expect(mediaPrefs.stripMetadata).toBe(true);
    const file = new File([jpeg(1)], "IMG_0001 (holiday).JPG", { type: "image/jpeg" });
    const [out] = await stripMetadataForSend([file]);
    expect(out).not.toBe(file);
    expect(out.name).toBe(file.name);
    expect(out.type).toBe("image/jpeg");
    expect(has(await bytesOf(out), "SECRET")).toBe(false);
  });

  it("leaves files it does not handle untouched", async () => {
    const pdf = new File([str("%PDF-1.4\n/Author (SECRET)\n%%EOF")], "doc.pdf", { type: "application/pdf" });
    const txt = new File([str("hello")], "a.txt", { type: "text/plain" });
    const empty = new File([], "empty.bin");
    const [a, b, c] = await stripMetadataForSend([pdf, txt, empty]);
    expect(a).toBe(pdf);
    expect(b).toBe(txt);
    expect(c).toBe(empty);
  });

  it("sends the original bytes when the setting is off", async () => {
    setStripMetadata(false);
    const original = jpeg(6);
    const file = new File([original], "a.jpg", { type: "image/jpeg" });
    const [out] = await stripMetadataForSend([file]);
    expect(out).toBe(file);
    expect(await bytesOf(out)).toEqual(original);
  });
});
