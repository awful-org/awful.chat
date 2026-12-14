import { describe, expect, it } from "vitest";
import { envelope, waveformPath } from "./waveform";

function audio(...channels: number[][]) {
  return {
    length: channels[0].length,
    numberOfChannels: channels.length,
    getChannelData: (index: number) => Float32Array.from(channels[index]),
  } as AudioBuffer;
}

describe("attachment waveform", () => {
  it("retains quiet passages, silence and opposite-polarity stereo", () => {
    const clip = audio([1, -1, 0, 0, 0.25, -0.25], [-1, 1, 0, 0, -0.25, 0.25]);
    expect([...envelope(clip, 3)]).toEqual([1, 0, 0.25]);
  });

  it("includes the final sample even when the bins do not divide evenly", () => {
    expect([...envelope(audio([0, 0, 0, 0, 1]), 2)]).toEqual([0, 1]);
  });

  it("keeps short silent recordings flat at narrow and wide sizes", () => {
    const silent = envelope(audio([0, 0, 0]));
    expect([...silent]).toEqual([0, 0, 0]);
    for (const width of [0, 68, 320]) {
      expect(waveformPath(silent, width)).not.toMatch(/NaN|Infinity/);
    }
  });
});
