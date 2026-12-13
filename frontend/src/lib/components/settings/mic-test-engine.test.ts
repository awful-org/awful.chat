import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MicDenoiser } from "$lib/audio/dtln-processor";
import { connectMicTestMonitor, pickMicTestEngine } from "./mic-test-engine";

/** Only waitUntilReady matters here: it resolves, or rejects with `error`. */
function model(error?: string) {
  const waitUntilReady = vi.fn(async () => {
    if (error) throw new TypeError(error);
  });
  return { waitUntilReady } as unknown as MicDenoiser & { waitUntilReady: typeof waitUntilReady };
}

describe("mic test engine", () => {
  beforeEach(() => {
    // dfnUnsupportedReason() wants AudioWorklet (and SIMD, which Node has).
    vi.stubGlobal("AudioWorkletNode", class {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("runs what was wanted, silently, when it gets ready", async () => {
    const dfn3 = model();
    const dtln = model();
    expect(await pickMicTestEngine("dfn3", { dfn3, dtln })).toEqual({
      engine: "dfn3",
      notice: null,
    });
    expect(dtln.waitUntilReady).not.toHaveBeenCalled();
  });

  it.each(["input", "output"])("retries on the same mic if DFN's %s stream is rejected", async (side) => {
    const mic = {} as MediaStream;
    const monitor = () => ({
      ...model(),
      disconnectFromTransport: vi.fn(),
      reconnectToTransport: vi.fn(),
      monitorStream: vi.fn(async () => ({ processedStream: {} as MediaStream, cleanup: vi.fn() })),
    });
    const dfn3 = monitor();
    const dtln = monitor();
    const cleanup = vi.fn();
    const createMediaStreamSource = vi.fn(() => ({}));
    const error = new Error("Cannot resample audio");
    if (side === "input") {
      dfn3.monitorStream.mockRejectedValueOnce(error);
    } else {
      dfn3.monitorStream.mockResolvedValueOnce({ processedStream: {} as MediaStream, cleanup });
      createMediaStreamSource.mockImplementationOnce(() => { throw error; });
    }
    const ctx = { createMediaStreamSource } as unknown as AudioContext;
    const result = await connectMicTestMonitor("dfn3", { dfn3, dtln }, mic, ctx);
    expect(result.engine).toBe("dtln");
    expect(result.notice).toMatch(/DeepFilterNet couldn't connect.*DTLN/);
    expect(cleanup).toHaveBeenCalledTimes(side === "input" ? 0 : 1);
    expect(dfn3.reconnectToTransport).toHaveBeenCalledOnce();
    expect(dtln.monitorStream).toHaveBeenCalledWith(mic);
  });

  it("falls back to DTLN when DeepFilterNet3 cannot load, and says so", async () => {
    const picked = await pickMicTestEngine("dfn3", {
      dfn3: model("Failed to fetch"),
      dtln: model(),
    });
    expect(picked).toEqual({
      engine: "dtln",
      notice: "DeepFilterNet couldn't start, so this test uses DTLN.",
    });
  });

  it("skips DeepFilterNet3 where it cannot run, naming why, without loading it", async () => {
    const dfn3 = model();
    vi.stubGlobal("AudioWorkletNode", undefined);
    const picked = await pickMicTestEngine("dfn3", { dfn3, dtln: model() });
    expect(picked.engine).toBe("dtln");
    expect(picked.notice).toMatch(/DeepFilterNet can't run on this device \(.*AudioWorklet.*\), so this test uses DTLN/);
    expect(dfn3.waitUntilReady).not.toHaveBeenCalled();
  });

  it("ends on the browser's own suppression when no model gets ready", async () => {
    const picked = await pickMicTestEngine("dfn3", {
      dfn3: model("Failed to fetch"),
      dtln: model("DTLN ready timeout"),
    });
    expect(picked).toEqual({
      engine: null,
      notice:
        "DeepFilterNet couldn't start and DTLN couldn't start, so this test uses browser noise suppression.",
    });
  });

  it("leaves DeepFilterNet3 alone when DTLN, or nothing, is what is in use", async () => {
    const dfn3 = model();
    expect((await pickMicTestEngine("dtln", { dfn3, dtln: model() })).engine).toBe("dtln");
    expect(await pickMicTestEngine("browser", { dfn3, dtln: model() })).toEqual({
      engine: null,
      notice: null,
    });
    expect(dfn3.waitUntilReady).not.toHaveBeenCalled();
  });
});
