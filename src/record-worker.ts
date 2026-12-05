// Encodes a recording as it arrives, off the main thread, so the canvas never
// stutters and memory holds only the finished file. Loaded the first time
// someone records, which is also when the MP3 encoder is fetched.

import { Mp3Encoder } from '@breezystack/lamejs';
import { toInt16, wavHeader } from './encode';

export type RecordFormat = 'mp3' | 'wav';

export type ToWorker =
  | { type: 'start'; format: RecordFormat; sampleRate: number }
  | { type: 'chunk'; data: Float32Array }
  | { type: 'stop' };

export type FromWorker = { type: 'done'; blob: Blob; seconds: number };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker): void;
};

let format: RecordFormat = 'mp3';
let rate = 44100;
let mp3: Mp3Encoder | null = null;
let parts: BlobPart[] = [];
let frames = 0;

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') {
    format = m.format;
    rate = m.sampleRate;
    parts = [];
    frames = 0;
    mp3 = format === 'mp3' ? new Mp3Encoder(1, rate, 192) : null;
  } else if (m.type === 'chunk') {
    const pcm = toInt16(m.data);
    frames += pcm.length;
    if (mp3) {
      const bytes = mp3.encodeBuffer(pcm);
      if (bytes.length) parts.push(new Uint8Array(bytes));
    } else parts.push(pcm);
  } else if (m.type === 'stop') {
    let blob: Blob;
    if (mp3) {
      const tail = mp3.flush();
      if (tail.length) parts.push(new Uint8Array(tail));
      blob = new Blob(parts, { type: 'audio/mpeg' });
    } else blob = new Blob([wavHeader(frames, rate), ...parts], { type: 'audio/wav' });
    scope.postMessage({ type: 'done', blob, seconds: frames / rate });
    parts = [];
    mp3 = null;
  }
};
