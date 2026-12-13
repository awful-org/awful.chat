import { dfnUnsupportedReason } from "$lib/audio/dfn-processor";
import type { MicDenoiser } from "$lib/audio/dtln-processor";
import {
  NOISE_ENGINE_LABELS,
  noiseEngineOrder,
  type NoiseEngine,
} from "$lib/transport/audio-prefs";

/**
 * The model a mic test plays through, picked the way a call picks one (see
 * LibP2PVoice.startMic): `wanted` first, then DTLN, skipping DeepFilterNet3
 * where it cannot run and any model that does not get ready. A null engine
 * is the browser's own suppression. `notice` says what the test fell back
 * from and why, or is null when it runs what was wanted.
 */
export async function pickMicTestEngine(
  wanted: NoiseEngine | "browser",
  denoisers: Record<NoiseEngine, MicDenoiser>
): Promise<{ engine: NoiseEngine | null; notice: string | null }> {
  const missed: string[] = [];
  const picked = (engine: NoiseEngine | null) => ({
    engine,
    notice: missed.length
      ? `${missed.join(" and ")}, so this test uses ${
          engine ? NOISE_ENGINE_LABELS[engine] : "browser noise suppression"
        }.`
      : null,
  });
  for (const engine of wanted === "browser" ? [] : noiseEngineOrder(wanted)) {
    const label = NOISE_ENGINE_LABELS[engine];
    const unsupported = engine === "dfn3" ? dfnUnsupportedReason() : null;
    if (unsupported) {
      missed.push(`${label} can't run on this device (${unsupported})`);
      continue;
    }
    try {
      await denoisers[engine].waitUntilReady();
      return picked(engine);
    } catch (err) {
      console.error(`[mic test] ${label} failed:`, err);
      missed.push(`${label} couldn't start`);
    }
  }
  return picked(null);
}

/** A ready model can still fail to accept the mic or feed the playback
 * context. Release both sides before trying DTLN on the same capture. */
export async function connectMicTestMonitor(
  engine: NoiseEngine,
  denoisers: Record<NoiseEngine, MicDenoiser>,
  stream: MediaStream,
  ctx: AudioContext
) {
  async function connect(model: MicDenoiser) {
    model.disconnectFromTransport();
    let monitor;
    try {
      monitor = await model.monitorStream(stream);
      const source = ctx.createMediaStreamSource(monitor.processedStream);
      return { model, source, cleanup: monitor.cleanup };
    } catch (err) {
      monitor?.cleanup();
      model.reconnectToTransport();
      throw err;
    }
  }
  const closed = () => ctx.state === "closed";
  try {
    return { ...(await connect(denoisers[engine])), engine, notice: null };
  } catch (err) {
    if (engine !== "dfn3" || closed()) throw err;
    console.error("[mic test] DeepFilterNet connection failed:", err);
    await denoisers.dtln.waitUntilReady();
    if (closed()) throw err;
    return {
      ...(await connect(denoisers.dtln)),
      engine: "dtln" as const,
      notice: "DeepFilterNet couldn't connect to the audio stream, so this test uses DTLN.",
    };
  }
}
