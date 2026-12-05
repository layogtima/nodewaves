// The record button's brain: starts and stops the engine's tap, feeds the
// encoding worker, and saves the finished file.

import type { AudioEngine } from './audio';
import { fileStem, saveBlob } from './persist';
import type { FromWorker, RecordFormat, ToWorker } from './record-worker';

/** Recording stops itself after this long, so a forgotten take cannot fill memory. */
const LIMIT_MS = 20 * 60 * 1000;

export type RecordState = 'idle' | 'recording' | 'saving';

export class Recorder {
  state: RecordState = 'idle';
  private startedAt = 0;
  private worker: Worker | null = null;
  private limit = 0;

  constructor(
    private engine: AudioEngine,
    private opts: {
      format: () => RecordFormat;
      /** What to call the file: the open patch's name. */
      name: () => string;
      onChange: () => void;
      onSaved: (fileName: string, seconds: number) => void;
      onError: (message: string) => void;
      onLimit: () => void;
    },
  ) {}

  /** Seconds recorded so far. */
  get elapsed(): number {
    return this.state === 'recording' ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  toggle(): void {
    if (this.state === 'idle') this.start();
    else if (this.state === 'recording') void this.stop();
  }

  start(): boolean {
    if (this.state !== 'idle') return false;
    if (!this.engine.canRecord) {
      this.opts.onError('tap the canvas to wake the sound, then record');
      return false;
    }
    const format = this.opts.format();
    // The worker (and the MP3 encoder inside it) loads the first time it is needed.
    this.worker ??= new Worker(new URL('./record-worker.ts', import.meta.url), { type: 'module' });
    const worker = this.worker;
    const send = (m: ToWorker, transfer: Transferable[] = []): void => worker.postMessage(m, transfer);
    send({ type: 'start', format, sampleRate: this.engine.sampleRate });
    this.engine.startRecording((chunk) => send({ type: 'chunk', data: chunk }, [chunk.buffer]));
    this.format = format;
    this.state = 'recording';
    this.startedAt = performance.now();
    this.limit = window.setTimeout(() => {
      this.opts.onLimit();
      void this.stop();
    }, LIMIT_MS);
    this.opts.onChange();
    return true;
  }

  private format: RecordFormat = 'mp3';

  async stop(): Promise<void> {
    if (this.state !== 'recording' || !this.worker) return;
    window.clearTimeout(this.limit);
    this.state = 'saving';
    this.opts.onChange();
    await this.engine.stopRecording();
    const worker = this.worker;
    const done = await new Promise<FromWorker>((resolve) => {
      worker.onmessage = (e: MessageEvent<FromWorker>) => resolve(e.data);
      worker.postMessage({ type: 'stop' } satisfies ToWorker);
    });
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-');
    const fileName = `${fileStem(this.opts.name())}-${stamp}.${this.format}`;
    saveBlob(done.blob, fileName);
    this.state = 'idle';
    this.opts.onChange();
    this.opts.onSaved(fileName, done.seconds);
  }
}
