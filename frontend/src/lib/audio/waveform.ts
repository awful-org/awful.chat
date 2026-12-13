// Keep only the envelope, never decoded audio, when a message scrolls away.
const cache = new Map<string, Float32Array>();
let queue = Promise.resolve();

/** RMS energy in equal time slices. Combine channel powers, not samples:
 * stereo signals of opposite polarity must not disappear. */
export function envelope(audio: AudioBuffer, count = 256): Float32Array {
  const bins = new Float32Array(Math.min(count, audio.length));
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const samples = audio.getChannelData(c);
    for (let i = 0; i < bins.length; i++) {
      const start = Math.floor(i * samples.length / bins.length);
      const end = Math.floor((i + 1) * samples.length / bins.length);
      let power = 0;
      for (let j = start; j < end; j++) power += samples[j] ** 2;
      bins[i] += power / (end - start);
    }
  }
  const max = Math.max(...bins);
  if (max > 0) {
    for (let i = 0; i < bins.length; i++) bins[i] = Math.sqrt(bins[i] / max);
  }
  return bins;
}

/** Serialize full-file decodes so opening a chat with many clips doesn't
 * decode all of them at once. Playback never depends on this preview. */
export function loadWaveform(url: string, seconds: number, signal: AbortSignal) {
  if (!url.startsWith("blob:") || !(seconds > 0 && seconds <= 600)) return;
  const task = queue.then(async () => {
    if (signal.aborted) return;
    const saved = cache.get(url);
    if (saved) return saved;
    const response = await fetch(url, { signal });
    const size = Number(response.headers.get("content-length"));
    if (!response.ok || !(size > 0 && size <= 16 * 1024 * 1024)) return;
    const bytes = await response.arrayBuffer();
    if (signal.aborted) return;
    const ctx = new OfflineAudioContext(1, 1, 8000);
    const decoded = await ctx.decodeAudioData(bytes);
    const peaks = envelope(decoded);
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(url, peaks);
    return peaks;
  }).catch(() => undefined);
  queue = task.then(() => {});
  return task;
}

/** Fit round-ended strokes to the actual seek area, retaining short peaks. */
export function waveformPath(bins: Float32Array, width: number): string {
  const bars = Math.min(bins.length, Math.floor(width / 4));
  let path = "";
  for (let i = 0; i < bars; i++) {
    const start = Math.floor(i * bins.length / bars);
    const end = Math.floor((i + 1) * bins.length / bars);
    const height = Math.max(0.25, 11 * Math.max(...bins.subarray(start, end)));
    path += `M${(i + 0.5) * width / bars},${12 - height}v${height * 2}`;
  }
  return path;
}
