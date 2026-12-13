// From frontend/: node scripts/bench-hot-paths.mjs [trusted baseline revision]
// PLAYWRIGHT_MODULE and CHROME_PATH can point to local installations.
// Set MEMORY=1 to measure retained V8 heap and backing stores after GC.
// Set MEDIA=1 to count explicit typed-array slice copies in media crypto.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "vite";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const baseline = process.argv[2] ?? "b12bda5";
const modules = ["utils", "transport/libp2p/frame-assembler", "transport/backup", "storage", "storage-crypto"];
if (process.env.MEDIA) modules.push("room-security/media-crypto");

async function bundle(name) {
  const result = await build({
    configFile: false, logLevel: "error",
    resolve: { alias: { $lib: resolve("src/lib") } },
    plugins: [{
      name: "bench-entry", enforce: "pre",
      resolveId(id) { if (id === resolve("bench")) return "\0bench"; },
      load(id) {
        if (id === "\0bench") {
          const clock = name === "before"
            ? `export function formatTime(ts) { return new Date(ts).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",hour12:false}); }`
            : `export {formatTime} from "/src/lib/chat-time.ts";`;
          return modules.map(m => `export * from "/src/lib/${m}.ts";`).join("\n") + clock;
        }
        if (name === "before" && modules.some(m => id === resolve(`src/lib/${m}.ts`))) {
          return execFileSync("git", ["show", `${baseline}:frontend/${id.slice(process.cwd().length + 1)}`], { encoding: "utf8" });
        }
      },
    }],
    build: { write: false, target: "es2022", lib: { entry: "bench", formats: ["iife"], name } },
  });
  return result[0].output[0].code;
}

const scripts = await Promise.all(["before", "after"].map(bundle));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, chromiumSandbox: true });
try {
  console.log("Chromium", browser.version(), "baseline", baseline);
  const page = await browser.newPage();
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("http://localhost/");
  if (process.env.MEDIA) {
    for (const content of scripts) await page.addScriptTag({ content });
    console.table(await page.evaluate(async () => {
      const results = [];
      for (const revision of ["before", "after"]) {
        const api = window[revision];
        const key = await api.importMediaKey(crypto.getRandomValues(new Uint8Array(32)));
        const sealer = new api.FrameSealer(key);
        const opener = new api.FrameOpener(key);
        for (const [kind, size] of [["screen", 65536], ["camera", 8192], ["screen-audio", 240]]) {
          const input = crypto.getRandomValues(new Uint8Array(size));
          const slice = Uint8Array.prototype.slice;
          let copied = 0;
          try {
            Uint8Array.prototype.slice = function (...args) {
              const result = slice.apply(this, args);
              copied += result.byteLength;
              return result;
            };
            for (let i = 0; i < 300; i++) {
              const clear = api.clearHeaderLength(kind, i % 60 ? "delta" : "key");
              const output = await opener.open(await sealer.seal(input, clear), clear);
              if (output?.length !== size || !input.every((b, j) => output[j] === b)) {
                throw new Error("Frame mismatch");
              }
            }
          } finally {
            Uint8Array.prototype.slice = slice;
          }
          results.push({ revision, kind, frameBytes: size, rounds: 300, sliceBytes: copied });
        }
      }
      return results;
    }));
  } else if (process.env.MEMORY) {
    const cdp = await page.context().newCDPSession(page);
    async function liveBytes() {
      await cdp.send("HeapProfiler.collectGarbage");
      const { usedSize, backingStorageSize } = await cdp.send("Runtime.getHeapUsage");
      return usedSize + backingStorageSize;
    }
    const rows = [];
    for (const scenario of ["partial header", "64-byte fragments", "1-byte fragments", "clock cache"]) {
      const medians = [];
      for (const revision of ["before", "after"]) {
        const samples = [];
        for (let i = 0; i < 5; i++) {
          // Reload to give the module-level timestamp cache a cold start.
          await page.reload();
          await page.addScriptTag({ content: scripts[revision === "before" ? 0 : 1] });
          // Release the injected script argument before taking the baseline.
          await page.evaluate(() => document.querySelector("script").remove());
          await liveBytes();
          const start = await liveBytes();
          await page.evaluate(({ scenario, revision }) => {
            const api = window[revision];
            if (scenario === "clock cache") {
              for (let m = 0; m < 1440; m++) api.formatTime(m * 60000);
              return;
            }
            window.pending = [];
            const tail = scenario === "partial header";
            const size = tail ? 1024 * 1024 : 128 * 1024;
            for (let i = 0; i < (tail ? 32 : 4); i++) {
              const a = new api.FrameAssembler(size);
              const wire = new Uint8Array(size);
              new DataView(wire.buffer).setUint32(0, tail ? size - 6 : size);
              const step = tail ? size : parseInt(scenario);
              for (let p = 0; p < size; p += step) a.push(wire.slice(p, p + step));
              if (a.held !== (tail ? 2 : size)) throw new Error("wrong frame state");
              window.pending.push(a);
            }
          }, { scenario, revision });
          const end = await liveBytes();
          if (scenario === "clock cache") {
            samples.push(end - start);
          } else {
            await page.evaluate(() => { window.pending = null; });
            samples.push(end - await liveBytes());
          }
        }
        medians.push(samples.sort((a, b) => a - b)[2]);
      }
      rows.push({ scenario, beforeBytes: medians[0], afterBytes: medians[1] });
    }
    console.table(rows);
    // Allocation churn includes garbage collected during the workload.
    // V8's sampler excludes native buffers; these are not peak RSS numbers.
    const allocations = [];
    for (const scenario of ["20 x Base64 1 MiB", "100 x 200 timestamps"]) {
      for (const revision of ["before", "after"]) {
        await page.reload();
        await page.addScriptTag({ content: scripts[revision === "before" ? 0 : 1] });
        await page.evaluate(({ scenario, revision }) => {
          const api = window[revision];
          const data = new Uint8Array(1024 * 1024);
          const stamps = Array.from({ length: 200 }, (_, i) => i * 90000);
          window.work = scenario.startsWith("20 ")
            ? () => api.bytesToBase64(data)
            : () => stamps.map(api.formatTime);
          window.work();
        }, { scenario, revision });
        const samples = [];
        for (let i = 0; i < 5; i++) {
          await liveBytes();
          await cdp.send("HeapProfiler.startSampling", {
            samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
          });
          await page.evaluate(count => {
            for (let j = 0; j < count; j++) window.result = window.work();
          }, parseInt(scenario));
          const { profile } = await cdp.send("HeapProfiler.stopSampling");
          samples.push(profile.samples.reduce((sum, s) => sum + s.size, 0));
        }
        allocations.push({ scenario, revision, sampledHeapBytes: samples.sort((a, b) => a - b)[2] });
      }
    }
    console.table(allocations);
  } else await runTimings(page);
} finally {
  await browser.close();
}

async function runTimings(page) {
  for (const content of scripts) await page.addScriptTag({ content });
  console.table(await page.evaluate(async () => {
    const results = {};
    async function measure(label, count, run, verify) {
      const samples = [[], []];
      for (let i = 0; i < 9; i++) {
        for (const j of [i % 2, 1 - i % 2]) {
          const api = j ? window.after : window.before;
          const start = performance.now();
          let value;
          for (let k = 0; k < count; k++) {
            value = run(api);
            if (value instanceof Promise) value = await value;
          }
          const elapsed = performance.now() - start;
          if (!await verify(value)) throw new Error(label);
          if (i >= 2) samples[j].push(elapsed / count);
        }
      }
      const [before, after] = samples.map(times => times.sort((a, b) => a - b)[3]);
      results[label] = { beforeMs: before.toFixed(4), afterMs: after.toFixed(4), speedup: (before / after).toFixed(2) };
    }
    const wire = new Uint8Array(4 + 4 * 1024 * 1024);
    const body = wire.subarray(4);
    new DataView(wire.buffer).setUint32(0, body.length);
    for (let i = 0; i < body.length; i++) body[i] = i & 255;
    const equal = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
    const bytes = body.subarray(0, 1024 * 1024);
    const text = window.before.bytesToBase64(bytes);
    await measure("Base64 encode 1 MiB", 8, a => a.bytesToBase64(bytes), v => v === text);
    await measure("Base64 decode 1 MiB", 8, a => a.base64ToBytes(text), v => equal(v, bytes));
    for (const size of [16384, 1024, 64]) {
      await measure(`4 MiB frame / ${size} B chunks`, size === 64 ? 1 : 8, a => {
        const assembler = new a.FrameAssembler(body.length);
        let frames;
        for (let i = 0; i < wire.length; i += size) frames = assembler.push(wire.subarray(i, i + size));
        return frames[0];
      }, v => equal(v, body));
    }
    const backup = { format: "awful.chat/backup", version: 5, messages: [],
      attachments: Array.from({ length: 4 }, () => ({ data: text })) };
    await measure("Encrypt 5.33 MiB JSON", 1, a => a.encryptBackup(backup, "fixture"),
      async envelope => (await window.before.decryptBackup(envelope, "fixture")).attachments[0].data === backup.attachments[0].data);
    const times = Array.from({ length: 200 }, (_, i) => Date.UTC(2026, 10, 1, 4) + i * 90000);
    const labels = times.map(window.before.formatTime);
    await measure("Revisit 200 timestamps", 20, a => times.map(a.formatTime), v => equal(v, labels));

    for (const api of [window.before, window.after]) {
      await api.initStorageCrypto(new Uint8Array(32).fill(7));
    }
    for (let start = 0; start < 10000; start += 500) {
      await window.before.bulkPutMessages(Array.from({ length: 500 }, (_, j) => {
        const i = start + j;
        return {
          id: `msg-${String(i).padStart(6, "0")}`, roomCode: "archive",
          senderId: i === 42 ? "former-member" : `regular-${i % 20}`,
          senderName: "Alice", timestamp: 1000 + i, lamport: i,
          type: "text", content: `message ${i}`, attachments: [],
        };
      }));
    }
    for (const sender of ["former-member", "unknown", "regular-1"]) {
      await measure(`10k archive: ${sender}`, 5, a => a.roomHasMessageFrom("archive", sender),
        found => found === (sender !== "unknown"));
    }
    return results;
  }));
}
