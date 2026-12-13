export type DownloadWire = {
  downloaded?: number;
  downloadSpeed?: (bytes?: number) => number;
};

// WebTorrent's scheduler requests 2 + ceil(speed / 16 KiB) blocks, capped
// by the peer's reqq. It probes with one block first. Give it one piece
// of runway after the probe, only until the speedometer has real samples.
// Keep the original meter receiving every byte, including the initial probe.
export function boostStartupWindow(wire: DownloadWire) {
  const meter = wire.downloadSpeed;
  if (typeof meter !== "function") return;
  let deadline: number | undefined;
  wire.downloadSpeed = function (bytes) {
    const speed = meter.call(this, bytes);
    if (!this.downloaded) return speed;
    const now = performance.now();
    deadline ??= now + 1500;
    const floor = 14 * 16384;
    if (now >= deadline || this.downloaded >= 1024 * 1024 || speed >= floor) {
      this.downloadSpeed = meter;
      return speed;
    }
    return bytes === undefined ? floor : speed;
  };
}
