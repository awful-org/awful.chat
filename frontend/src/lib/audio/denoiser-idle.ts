// Keep the model warm across quick rejoins, device changes and mic tests.
// Suspending alone leaves the worklet's WASM heap resident indefinitely.
export const DENOISER_IDLE_MS = 120_000;

export class DenoiserIdle {
  private timer?: ReturnType<typeof setTimeout>;

  schedule(retire: () => void): void {
    this.cancel();
    this.timer = setTimeout(retire, DENOISER_IDLE_MS);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
