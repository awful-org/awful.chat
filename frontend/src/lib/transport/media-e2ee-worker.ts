/**
 * The media encryption worker: seals the encoded frames this client sends
 * through the SFU and opens the ones it receives (docs/design/video-e2ee.md).
 * Loaded on demand for the current call by media-e2ee.ts. The logic is in
 * media-e2ee-worker-core.ts; this file only connects it to the worker scope.
 *
 * Frames arrive two ways, one per browser API: as an `rtctransform` event
 * for RTCRtpScriptTransform, or as streams posted by the main thread for
 * Chrome's older createEncodedStreams.
 */
import {
  MediaE2eeWorkerCore,
  type EncodedFrame,
  type MainToWorker,
  type MediaTransformOptions,
  type WorkerToMain,
} from "./media-e2ee-worker-core";

interface RtcTransformEvent {
  transformer: {
    options: MediaTransformOptions;
    readable: ReadableStream<EncodedFrame>;
    writable: WritableStream<EncodedFrame>;
  };
}

const scope = globalThis as unknown as {
  postMessage(message: WorkerToMain): void;
  addEventListener(type: "message", listener: (event: MessageEvent<MainToWorker>) => void): void;
  addEventListener(type: "rtctransform", listener: (event: RtcTransformEvent) => void): void;
};

const core = new MediaE2eeWorkerCore((message) => scope.postMessage(message));

scope.addEventListener("message", (event) => core.handleMessage(event.data));
scope.addEventListener("rtctransform", (event) => {
  const { options, readable, writable } = event.transformer;
  void core.attach(options, readable, writable);
});

// Lets the main thread tell a worker that runs from one that failed to load.
scope.postMessage({ op: "ready" });
