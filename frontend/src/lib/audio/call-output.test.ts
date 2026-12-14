import { afterEach, describe, expect, it, vi } from "vitest";
import { CallOutput } from "./call-output";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const stop = vi.fn();
  const sink = { stream: { getTracks: () => [{ stop }] } };
  const ctx = { destination: {}, createMediaStreamDestination: () => sink };
  const bus = { connect: vi.fn(), disconnect: vi.fn() };
  const player = {
    setSinkId: vi.fn().mockResolvedValue(undefined),
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    srcObject: null,
  };
  vi.stubGlobal("Audio", class { constructor() { return player; } });
  const output = new CallOutput(ctx as unknown as AudioContext, bus as unknown as AudioNode);
  return { output, ctx, bus, player, stop, sink };
}

describe("routing the call mix on media-element-only browsers", () => {
  it("plays the Android system route without needing an output picker", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 9)" });
    const { output, player, sink, ctx, bus, stop } = setup();
    const start = output.start(null);
    expect(bus.disconnect).not.toHaveBeenCalled();
    await start;
    expect(player.setSinkId).not.toHaveBeenCalled();
    expect(player.play).toHaveBeenCalledOnce();
    expect(player.srcObject).toBe(sink.stream);
    expect(bus.connect).toHaveBeenLastCalledWith(sink);
    expect(bus.disconnect).toHaveBeenCalledWith(ctx.destination);
    Object.assign(player, { paused: true });
    output.resume();
    expect(player.play).toHaveBeenCalledTimes(2);
    output.dispose();
    expect(stop).toHaveBeenCalledOnce();
    expect(player.srcObject).toBeNull();
  });

  it("keeps direct playback when Android blocks the default media element", async () => {
    vi.stubGlobal("navigator", { userAgent: "Android" });
    const { output, player, bus, stop } = setup();
    player.play.mockRejectedValueOnce(new Error("autoplay blocked"));
    await output.start(null);
    expect(bus.disconnect).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("moves the mix once, then restores the default and releases the player", async () => {
    const { output, ctx, bus, player, stop, sink } = setup();
    await output.select("headphones");
    expect(player.setSinkId).toHaveBeenCalledWith("headphones");
    expect(bus.connect).toHaveBeenLastCalledWith(sink);
    expect(bus.disconnect).toHaveBeenCalledWith(ctx.destination);
    await output.select("earpiece");
    expect(player.setSinkId).toHaveBeenLastCalledWith("earpiece");
    expect(player.play).toHaveBeenCalledOnce();
    await output.select("");
    expect(bus.connect).toHaveBeenLastCalledWith(ctx.destination);
    expect(bus.disconnect).toHaveBeenCalledWith(sink);
    expect(stop).toHaveBeenCalledOnce();
    expect(player.srcObject).toBeNull();
  });

  it("keeps the working route if the phone refuses playback", async () => {
    const { output, bus, player, stop } = setup();
    player.play.mockRejectedValueOnce(new Error("blocked"));
    await expect(output.select("headphones")).rejects.toThrow("blocked");
    expect(bus.disconnect).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("does not attach a late output after leaving", async () => {
    const { output, bus, player, stop } = setup();
    const pending = output.select("speaker");
    output.dispose();
    await expect(pending).rejects.toThrow("Call ended");
    expect(player.play).not.toHaveBeenCalled();
    expect(bus.connect).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });
});
