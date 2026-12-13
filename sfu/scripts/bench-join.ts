// From sfu/: node --import tsx scripts/bench-join.ts
// Measures verifyJoin alone. Generate inputs and sign outside the timed region.
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import bs58 from "bs58";
import { joinPayload, verifyJoin } from "../auth";

const hash = (s: string) => createHash("sha256").update(s).digest();
const key = createPrivateKey({
  format: "der", type: "pkcs8",
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), hash("bench")]),
});
const raw = Buffer.from(createPublicKey(key).export({ format: "jwk" }).x!, "base64url");
const peer = bs58.encode(Buffer.concat([Buffer.from([0, 36, 8, 1, 18, 32]), raw]));
const room = `rs2_${hash("room").toString("base64url")}`;
const inputs = Array.from({ length: 4096 }, (_, i) => {
  const nonce = hash(String(i)).toString("hex");
  const signature = sign(null, Buffer.from(joinPayload(nonce, room, peer)), key).toString("base64");
  const suffix = bs58.encode(hash(nonce));
  return { nonce, signature, peer, oversized: (peer + suffix + suffix).slice(0, 128),
    legacy: bs58.encode(Buffer.concat([Buffer.from([0x12, 0x20]), hash(nonce)])) };
});

for (const field of ["legacy", "oversized", "peer"] as const) {
  const count = field === "peer" ? 512 : inputs.length;
  function batch(repeats: number) {
    let accepted = 0;
    const start = performance.now();
    for (let r = 0; r < repeats; r++) {
      for (let i = 0; i < count; i++) {
        const input = inputs[i];
        if (verifyJoin(input.nonce, room, input[field], input.signature)) accepted++;
      }
    }
    const elapsed = performance.now() - start;
    assert.equal(accepted, field === "peer" ? count * repeats : 0);
    return elapsed;
  }
  let repeats = 1;
  while (batch(repeats) < 40) repeats *= 2;
  const samples = Array.from({ length: 9 }, () => batch(repeats) * 1e6 / (count * repeats));
  samples.sort((a, b) => a - b);
  console.log(`${field}: median ${samples[4].toFixed(2)} ns/check (9 × ${count * repeats})`);
}
