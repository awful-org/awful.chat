// From frontend/: node scripts/bench-file-latency.mjs [RTT ms] [KiB] [pairs] [Mbps]
// PIPELINE_ONLY=1 compares just the startup window, keeping early interest.
// Chromium loopback, actual SimplePeer/WebTorrent + OPFS. Delay signaling
// and application data, rate-limit only WebTorrent data (not direct pieces).
// ICE/DTLS/SCTP remain local. First/last block timestamps are taken when
// simulated data enters loopback. doneMs starts at the download request.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { build } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const [rtt = 200, kib = 96, pairs = 3, mbps = 0] = process.argv.slice(2).map(Number);
const base = process.env.BASE || "bab84e4";
const sources = [
  "transport/file/webtorrent.ts",
  "transport/file/ciphertext-store.ts",
  "room-security/file-staging.ts",
  "transport/file/opfs-store.ts",
  "room-security/file-crypto.ts",
].map((path) => resolve("src/lib", path));
async function bundle(name) {
  const output = await build({
    configFile: false,
    logLevel: "error",
    plugins: [
      nodePolyfills(),
      {
        name: "bench-entry",
        resolveId(id) {
          if (id === resolve("bench-entry")) return id;
        },
        load(id) {
          if (process.env.PIPELINE_ONLY && id.endsWith("/file/startup-window.ts") && name === "before")
            return "export function boostStartupWindow() {}";
          if (id === resolve("bench-entry"))
            return `
        export { WebTorrentFileTransport } from "$lib/transport/file/webtorrent";
        export { SecureRoomChannel } from "$lib/room-security/channel";
        export { newRoomSecret, deriveRoomKeys } from "$lib/room-security/keys";`;
          if (sources.includes(id) && name === "before" && !process.env.PIPELINE_ONLY) {
            return execFileSync(
              "git",
              ["show", `${base}:frontend/${id.slice(process.cwd().length + 1)}`],
              { encoding: "utf8" }
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        $lib: resolve("src/lib"),
        webtorrent: "webtorrent/webtorrent.min.js",
      },
    },
    build: {
      write: false,
      lib: {
        entry: "bench-entry",
        name,
        formats: ["iife"],
      },
    },
  });
  return output[0].output[0].code;
}
const scripts = await Promise.all(["before", "after"].map(bundle));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  chromiumSandbox: true,
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  await page.route("http://localhost/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
  );
  await page.goto("http://localhost/");
  // Allow local ICE candidates on machines without working mDNS.
  await page.evaluate(async () => {
    const fake = await navigator.mediaDevices.getUserMedia({ audio: true });
    fake.getTracks().forEach((t) => t.stop());
  });
  for (const content of scripts) await page.addScriptTag({ content });
  const results = [];
  for (let i = 0; i < pairs; i++) {
    for (const fast of i % 2 ? [true, false] : [false, true]) {
      const result = await page.evaluate(transfer, { rtt, kib, fast, mbps });
      results.push(result);
    }
  }
  console.table(results);
} finally {
  await browser.close();
}

async function transfer({ rtt, kib, fast, mbps }) {
  const {
    WebTorrentFileTransport,
    SecureRoomChannel,
    newRoomSecret,
    deriveRoomKeys,
  } = fast ? window.after : window.before;
  const sender = new WebTorrentFileTransport(() => "sender");
  const receiver = new WebTorrentFileTransport(() => "receiver");
  const raw = new Uint8Array(kib * 1024);
  for (let i = 0; i < raw.length; i++) raw[i] = i % 251;
  const input = new File([raw], "bench.bin");
  const phases = {};
  const [file] = await sender.seedEncryptedFiles([input], (_, phase) => {
    phases[phase] ??= performance.now();
  });
  const prepared = performance.now();
  const send = RTCDataChannel.prototype.send;
  const lanes = new WeakMap();
  let active = true;
  let firstBlock = null;
  let lastBlock = null;
  let piece = false;
  const delay = (fn, queue = 0) =>
    setTimeout(() => {
      if (active) fn();
    }, rtt / 2 + queue);
  RTCDataChannel.prototype.send = function (data) {
    const copy = structuredClone(data);
    // Serialize each direction at the selected application bandwidth.
    const now = performance.now();
    const lane = lanes.get(this) ?? { end: 0, tail: Promise.resolve() };
    lanes.set(this, lane);
    lane.end = Math.max(now, lane.end) + (mbps ? copy.byteLength / (125 * mbps) : 0);
    // Timer rounding must not reorder the wire's header and payload.
    const ready = new Promise(resolve => delay(resolve, lane.end - now));
    lane.tail = Promise.all([lane.tail, ready]).then(() => {
      if (this.readyState !== "open") return;
      if (copy.byteLength >= 1024) {
        lastBlock = performance.now() - start;
        firstBlock ??= lastBlock;
      }
      send.call(this, copy);
    });
  };
  const keys = deriveRoomKeys(newRoomSecret());
  const encode = (obj) => new TextEncoder().encode(JSON.stringify(obj));
  const decode = (data) => JSON.parse(new TextDecoder().decode(data));
  const write = (other) => async (frame) => {
    const bytes = encode(frame);
    delay(() => other().receive(decode(bytes), bytes.length));
  };
  const a = new SecureRoomChannel(
    keys,
    "sender",
    "receiver",
    "responder",
    write(() => b),
    (data) => sender.handleSignal("receiver", decode(data)),
    () => {}
  );
  const b = new SecureRoomChannel(
    keys,
    "receiver",
    "sender",
    "initiator",
    write(() => a),
    (data) => {
      const msg = decode(data);
      if (msg.piece) {
        firstBlock ??= performance.now() - start;
        piece = true;
      }
      receiver.handleSignal("sender", msg);
    },
    () => {}
  );
  await Promise.all([a.ready, b.ready]);
  sender.onPeerConnect("receiver");
  receiver.onPeerConnect("sender");
  sender.on("signal", (_, msg) => a.send(encode(msg)));
  receiver.on("signal", (_, msg) => b.send(encode(msg)));
  receiver.registerSeeder(file, "sender");
  const start = performance.now();
  let timer;
  try {
    const blob = await new Promise((resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              JSON.stringify({
                piece,
                 firstBlock,
                fast,
                lastBlock,
                progress: receiver.getTransfer(file.infoHash)?.progress,
                status: receiver.getTransfer(file.infoHash)?.status,
              })
            )
          ),
        30000 + (mbps ? kib * 1024 / (125 * mbps) : 0)
      );
      receiver.on("downloaded", (_, blob) => resolve(blob));
      receiver.ensureDownload(file);
    });
    const done = performance.now() - start;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length !== raw.length || bytes.some((v, i) => v !== raw[i]))
      throw new Error("Wrong content");
    return {
      rtt,
      kib,
      mbps,
      fast,
      piece,
      encryptMs: Math.round(phases.hashing - phases.encrypting),
      hashMs: Math.round(phases.caching - phases.hashing),
      cacheMs: Math.round(prepared - phases.caching),
      firstBlockMs: Math.round(firstBlock),
      tailMs: piece ? null : Math.round(done - lastBlock),
      doneMs: Math.round(done),
    };
  } finally {
    clearTimeout(timer);
    active = false;
    a.close();
    b.close();
    RTCDataChannel.prototype.send = send;
    receiver.destroy();
    sender.destroy();
  }
}
