// Runs a trace off the main thread, so the canvas keeps moving while a sound is analysed.

import { traceAudio, type TraceResult } from './trace';

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => void) | null;
  postMessage(message: { result: TraceResult } | { error: string }): void;
};

scope.onmessage = (e) => {
  try {
    scope.postMessage({ result: traceAudio(e.data.samples, e.data.sampleRate) });
  } catch (err) {
    scope.postMessage({ error: String(err) });
  }
};
