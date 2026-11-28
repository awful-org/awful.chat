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
