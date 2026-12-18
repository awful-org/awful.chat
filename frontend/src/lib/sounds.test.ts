import { expect, it, vi } from "vitest";
import { startRingtone, stopRingtone } from "./sounds";

it("never starts a dismissed ringtone after loading, and stops the fallback on answer", async () => {
  const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn() };
  const samples = new Float32Array(16000);
  vi.stubGlobal("AudioContext", class {
    currentTime = 0;
    sampleRate = 8000;
    createBuffer() { return { getChannelData: () => samples }; }
    createBufferSource() { return source; }
    createGain() { return { gain: {}, connect: vi.fn(), disconnect: vi.fn() }; }
    async decodeAudioData() { throw new Error("AAC unsupported"); }
  });
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array()));
  try {
    const loading = startRingtone();
    stopRingtone();
    await loading;
    expect(source.start).not.toHaveBeenCalled();
    await startRingtone();
    expect(samples.some((sample) => sample !== 0)).toBe(true);
    expect(source.start).toHaveBeenCalledOnce();
    expect(source.stop).toHaveBeenCalledWith(30);
    stopRingtone();
    expect(source.stop).toHaveBeenLastCalledWith();
    expect(source.disconnect).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
