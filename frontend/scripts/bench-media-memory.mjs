// Linux, from frontend/: node scripts/bench-media-memory.mjs
// PLAYWRIGHT_MODULE and CHROME_PATH can point to local installations.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const server = await createServer({
  configFile: false, logLevel: "error", appType: "custom",
  resolve: { alias: { $lib: resolve("src/lib") } },
  server: { host: "127.0.0.1", port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
server.middlewares.use("/bench", (_, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end("<!doctype html>");
});
await server.listen();
try {
  for (const model of process.argv.length > 2 ? process.argv.slice(2) : ["dtln", "dfn", "screen"]) {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH, chromiumSandbox: true,
      args: model === "screen" ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : [],
    });
    try {
      const page = await browser.newPage();
      page.on("pageerror", console.error);
      page.on("console", msg => { if (msg.type() === "error") console.error(msg.text()); });
      const cdp = await page.context().newCDPSession(page);
      const system = await browser.newBrowserCDPSession();
      const rows = [];
      async function measure(stage) {
        await cdp.send("HeapProfiler.collectGarbage");
        // Allow worker teardown and AudioContext.close to reach the OS.
        await page.waitForTimeout(1000);
        const { processInfo } = await system.send("SystemInfo.getProcessInfo");
        let kb = 0;
        for (const { id, type } of processInfo) {
          if (type !== "renderer") continue;
          const stats = readFileSync(`/proc/${id}/smaps_rollup`, "utf8");
          for (const [, n] of stats.matchAll(/^Private_(?:Dirty|Clean):\s+(\d+)/gm)) kb += Number(n);
        }
        if (!kb) throw new Error("No renderer memory measured");
        rows.push({ model, stage, privateMiB: (kb / 1024).toFixed(1), workers: page.workers().length });
      }
      await page.goto(server.resolvedUrls.local[0] + "bench");
      if (model === "screen") {
        await page.evaluate(setupLoopback);
        await measure("before");
        for (let round = 1; round <= 2; round++) {
          await page.evaluate(() => window.start());
          await measure(`playing ${round}`);
          await page.evaluate(() => window.leave());
          await measure(`left ${round}`);
          if (page.workers().length) throw new Error("Media worker still running");
        }
        console.table(rows);
        continue;
      }
      await page.clock.install();
      const delay = await page.evaluate(async model => {
        const { DENOISER_IDLE_MS } = await import("/src/lib/audio/denoiser-idle.ts");
        const Engine = model === "dtln"
          ? (await import("/src/lib/audio/dtln-processor.ts")).DtlnProcessor
          : (await import("/src/lib/audio/dfn-processor.ts")).DfnProcessor;
        const ctx = new AudioContext({ sampleRate: 48000 });
        const mic = ctx.createMediaStreamDestination();
        const source = ctx.createOscillator();
        source.connect(mic);
        source.start();
        await ctx.resume();
        const engine = new Engine();
        engine.onFatal(err => { window.failure = err.message; });
        window.start = async () => {
          const stream = await engine.processStream(mic.stream);
          if (stream.getAudioTracks()[0]?.readyState !== "live") throw new Error("Missing output");
        };
        window.leave = () => engine.releaseTransport();
        return DENOISER_IDLE_MS;
      }, model);
      await measure("before");
      await page.evaluate(() => window.start());
      await measure("active");
      await page.evaluate(() => window.leave());
      await measure("suspended");
      await page.clock.fastForward(delay + 1);
      await measure("retired");
      await page.evaluate(() => window.start());
      await measure("rejoined");
      const failure = await page.evaluate(() => window.failure);
      if (failure) throw new Error(failure);
      console.log("Chromium", browser.version());
      console.table(rows);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}

// Feed synthetic screen content through real VP8, RTP and both encrypted
// transforms. No camera permissions, remote peer or signaling server needed.
async function setupLoopback() {
  // Let ICE use local candidates even on hosts without mDNS resolution.
  const fake = await navigator.mediaDevices.getUserMedia({ audio: true });
  fake.getTracks().forEach(track => track.stop());
  const { MediaE2ee } = await import("/src/lib/transport/media-e2ee.ts");
  const manager = new MediaE2ee({
    onWorkerLost() { throw new Error("Media worker lost"); },
    onReceiveState(_peer, _kind, failing) { if (failing) console.error("Decrypt failed"); },
  });
  window.start = async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    await manager.setSendKey("screen", key.slice());
    await manager.setReceiveKey("self", "screen", crypto.randomUUID(), key);
    const a = new RTCPeerConnection(manager.transportSettings());
    const b = new RTCPeerConnection(manager.transportSettings());
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d");
    const paint = setInterval(() => {
      ctx.fillStyle = "green";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "white";
      ctx.fillText(String(performance.now()), 20, 20);
    }, 33);
    const track = canvas.captureStream(30).getVideoTracks()[0];
    const tx = a.addTransceiver(track, { direction: "sendonly" });
    tx.setCodecPreferences(RTCRtpSender.getCapabilities("video").codecs.filter(c => c.mimeType === "video/VP8"));
    manager.attachSender(tx.sender, "screen");
    const video = document.createElement("video");
    video.muted = true;
    video.autoplay = true;
    document.body.append(video);
    b.ontrack = event => {
      manager.attachReceiver(event.receiver, "self", "screen");
      video.srcObject = new MediaStream([event.track]);
    };
    const exchange = async (from, to) => {
      const done = new Promise(resolve => {
        from.onicecandidate = e => { if (!e.candidate) resolve(); };
      });
      await from.setLocalDescription();
      await done;
      if (!from.localDescription.sdp.includes("a=candidate:")) throw new Error("No local ICE candidates");
      await to.setRemoteDescription(from.localDescription);
    };
    await exchange(a, b);
    await exchange(b, a);
    await new Promise((resolve, reject) => {
      const limit = setTimeout(async () => {
        const counters = await manager.sendCounters();
        const stats = [...(await b.getStats()).values()].find(s => s.type === "inbound-rtp");
        reject(new Error(`No decoded video frame: ${JSON.stringify({
          connection: b.connectionState, counters, frames: stats?.framesReceived, decoded: stats?.framesDecoded,
        })}`));
      }, 10000);
      video.requestVideoFrameCallback(() => { clearTimeout(limit); resolve(); });
    });
    window.leave = () => {
      clearInterval(paint);
      track.stop();
      video.srcObject = null;
      video.remove();
      a.close();
      b.close();
      manager.reset();
      window.leave = null;
    };
  };
}
