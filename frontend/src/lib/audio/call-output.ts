type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

export function canRouteCallAudio(): boolean {
  return (typeof AudioContext !== "undefined" &&
    typeof (AudioContext.prototype as SinkContext).setSinkId === "function") ||
    (typeof HTMLMediaElement !== "undefined" &&
      typeof HTMLMediaElement.prototype.setSinkId === "function");
}

/** Some browsers can route a media element but not a Web Audio context.
 * Route the mixed output, never the muted per-peer receiver elements. */
export class CallOutput {
  private player?: HTMLAudioElement;
  private pending?: HTMLAudioElement;
  private sink?: MediaStreamAudioDestinationNode;
  private disposed = false;
  private switching = false;
  // On Android keep the audible call on a media element even on the
  // system route. Muted receiver elements alone don't play the call.
  private readonly android = /Android/i.test(globalThis.navigator?.userAgent ?? "");

  constructor(private ctx: SinkContext, private bus: AudioNode) {
    bus.connect(ctx.destination);
  }

  start(preferred: string | null): Promise<void> {
    if (preferred) return this.select(preferred);
    if (!this.android) return Promise.resolve();
    // If autoplay is denied the original Web Audio path is still connected.
    return this.select("").catch(() => {});
  }

  async select(id: string): Promise<void> {
    if (this.switching || this.disposed) throw new Error("Audio output unavailable");
    this.switching = true;
    try {
      await this.route(id);
    } finally {
      this.switching = false;
    }
  }

  private async route(id: string): Promise<void> {
    const usePlayer = this.android &&
      (!id || typeof globalThis.HTMLMediaElement?.prototype.setSinkId === "function");
    if (!usePlayer && (this.ctx.setSinkId || !id)) {
      await this.ctx.setSinkId?.(id);
      if (this.sink && !this.disposed) {
        this.bus.connect(this.ctx.destination);
        this.releasePlayer();
      }
      return;
    }
    if (this.player) {
      if (!id && !this.player.sinkId) return;
      return this.player.setSinkId(id);
    }
    const player = new Audio();
    const sink = this.ctx.createMediaStreamDestination();
    player.srcObject = sink.stream;
    this.pending = player;
    try {
      if (id) await player.setSinkId(id);
      if (this.disposed) throw new Error("Call ended");
      await player.play();
      if (this.disposed) throw new Error("Call ended");
      this.bus.connect(sink);
      this.bus.disconnect(this.ctx.destination);
      this.player = player;
      this.sink = sink;
    } catch (err) {
      player.pause();
      player.srcObject = null;
      sink.stream.getTracks().forEach((track) => track.stop());
      throw err;
    } finally {
      this.pending = undefined;
    }
  }

  resume(): void {
    if (this.player?.paused) void this.player.play().catch(() => {});
  }

  private releasePlayer(): void {
    if (!this.player || !this.sink) return;
    this.bus.disconnect(this.sink);
    this.player.pause();
    this.player.srcObject = null;
    this.sink.stream.getTracks().forEach((track) => track.stop());
    this.player = undefined;
    this.sink = undefined;
  }

  dispose(): void {
    this.disposed = true;
    if (this.pending) {
      this.pending.pause();
      this.pending.srcObject = null;
    }
    this.releasePlayer();
  }
}
