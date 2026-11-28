import { afterEach, describe, expect, it, vi } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { hex, unhex, utf8 } from "./utils";
import { publicKeyToDid } from "./identity/identity";

// verifySignature runs on WebCrypto where the runtime has Ed25519 (node does)
// and on noble where it does not. Both paths must refuse the same forgeries.
const L = 2n ** 252n + 27742317777372353535851937790883648493n;

function withSPlusL(sig: Uint8Array): Uint8Array {
  let s = 0n;
  for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(sig[i]);
  s += L;
  const out = sig.slice();
  for (let i = 32; i < 64; i++) {
    out[i] = Number(s & 255n);
    s >>= 8n;
  }
  return out;
}

const SMALL_ORDER = [
  Uint8Array.from([1, ...new Array(31).fill(0)]),
  unhex("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"),
];

async function cases(verifySignature: (did: string, sig: string, content: string) => Promise<boolean>) {
  const secret = ed25519.utils.randomSecretKey();
  const did = publicKeyToDid(ed25519.getPublicKey(secret));
  const sig = ed25519.sign(utf8("content"), secret);
  expect(await verifySignature(did, hex(sig), "content")).toBe(true);
  expect(await verifySignature(did, hex(sig), "other content")).toBe(false);
  expect(await verifySignature(did, hex(withSPlusL(sig)), "content")).toBe(false);
  expect(await verifySignature(did, hex(sig.slice(0, 63)), "content")).toBe(false);
  for (const key of SMALL_ORDER) {
    const forged = new Uint8Array(64);
    forged.set(key, 0);
    expect(await verifySignature(publicKeyToDid(key), hex(forged), "anything")).toBe(false);
  }
}

describe("verifySignature on both paths", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("WebCrypto: accepts real signatures, refuses forgeries, malleated S and small-order keys", async () => {
    vi.resetModules();
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    const { verifySignature } = await import("./messaging");
    await cases(verifySignature);
    expect(importKey).toHaveBeenCalled();
  });

  it("noble fallback where WebCrypto has no Ed25519", async () => {
    vi.resetModules();
    vi.spyOn(crypto.subtle, "importKey").mockRejectedValue(new DOMException("unsupported", "NotSupportedError"));
    const verify = vi.spyOn(crypto.subtle, "verify");
    const { verifySignature } = await import("./messaging");
    await cases(verifySignature);
    expect(verify).not.toHaveBeenCalled();
  });
});

// WebCrypto checks without the cofactor and noble with it, so a signature its
// own key holder made with a torsion component fails one and passes the
// other. Every client must accept exactly what noble does, or a room's
// history splits by browser.
describe("verifySignature agrees with noble", () => {
  it("accepts a signature with a torsioned R that WebCrypto alone refuses", async () => {
    vi.resetModules();
    const { verifySignature } = await import("./messaging");
    const { sha512 } = await import("@noble/hashes/sha2.js");
    const P = ed25519.Point;
    const n = P.Fn.ORDER;
    const T = P.fromBytes(unhex("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"), false);
    const modN = (x: bigint) => ((x % n) + n) % n;
    const le = (b: Uint8Array) => b.reduceRight((acc, v) => (acc << 8n) | BigInt(v), 0n);
    const toLe = (x: bigint) => { const o = new Uint8Array(32); for (let i = 0; i < 32; i++) { o[i] = Number(x & 255n); x >>= 8n; } return o; };
    const a = modN(12345678901234567890n);
    const A = P.BASE.multiply(a);
    const did = publicKeyToDid(A.toBytes());
    const msg = utf8("content");
    // Grind R = rB + T until the cofactorless equation fails, so WebCrypto refuses it.
    for (let r = 1n; r < 64n; r++) {
      const R = P.BASE.multiply(r).add(T).toBytes();
      const k = modN(le(sha512(new Uint8Array([...R, ...A.toBytes(), ...msg]))));
      const S = modN(r + k * a);
      const sig = new Uint8Array([...R, ...toLe(S)]);
      const key = await crypto.subtle.importKey("raw", A.toBytes() as BufferSource, { name: "Ed25519" }, false, ["verify"]);
      if (await crypto.subtle.verify({ name: "Ed25519" }, key, sig as BufferSource, msg as BufferSource)) continue;
      expect(ed25519.verify(sig, msg, A.toBytes(), { zip215: false })).toBe(true);
      expect(await verifySignature(did, hex(sig), "content")).toBe(true);
      return;
    }
    throw new Error("no torsioned signature that WebCrypto refuses was found");
  });
});
