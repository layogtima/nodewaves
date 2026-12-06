import { DEFAULT_SCALE, degreeOffset, scaleOf, SPECS, type NodeType, type Patch, type PatchNode, type ScaleId } from './model';

const stepsKey = (steps: number[], scale: ScaleId): string => `${scale}:${steps.join()}`;

export type Setter = (value: number, time: number) => void;

export interface Voice {
  type: NodeType;
  /** What downstream wires connect from; null for the output node. */
  out: AudioNode | null;
  /** For drawing the node's wires; null where nothing draws (offline renders). */
  analyser: AnalyserNode | null;
  /** Wire destinations by port key. */
  ports: Record<string, AudioNode | AudioParam>;
  /** How to apply each sweepable parameter. */
  setters: Record<string, Setter>;
  values: Record<string, number>;
  /**
   * The amplifier a `gain` wire drives. It rests at 1; once something is wired
   * in it rests at 0, so the incoming signal alone decides the volume.
   */
  vca?: AudioParam;
  vcaOpen: boolean;
  /** Steps nodes only: replaces the melody. */
  setSteps?: (steps: number[], scale: ScaleId) => void;
  /** The melody and scale last sent, to spot changes. */
  stepsKey?: string;
  /** Contour nodes only: replaces the shape. */
  setCurve?: (curve: number[]) => void;
  curveKey?: string;
  buf: Float32Array<ArrayBuffer>;
  peak: number;
  stamp: number;
  dispose(): void;
}

interface Conn {
  from: string;
  to: string;
  port: string;
}

export interface Scope {
  data: Float32Array;
  peak: number;
}

const SCOPE_SIZE = 4096;
const SCOPE_TTL_MS = 4;
const SMOOTH = 0.015;
/** A wire into a filter's freq port moves the cutoff this many cents per unit: two octaves. */
const FILTER_SWEEP_CENTS = 2400;
/** The output saturates gently instead of clipping; signals up to this level stay smooth. */
const HEADROOM = 4;

// --- the speaker guard ------------------------------------------------------
//
// The last thing before the speakers. A digital signal cannot go past full
// scale, but full scale can still be very loud, and a patch can still hand the
// speakers things they should never get. The guard:
//
// - replaces any invalid sample (NaN, infinity) with silence, mutes, and asks
//   the engine to rebuild the patch, since an unstable filter stays broken;
// - removes rumble below about 20 Hz, which speakers cannot play but still
//   push their cones around trying to (a pulse or steps wired straight to the
//   speaker is exactly that);
// - caps loudness: over a third of a second, the output never gets louder than
//   GUARD_CEIL, about what a streamed song plays at. Louder patches are turned
//   down smoothly, with a few milliseconds' look-ahead so a sudden blast is
//   caught before it is heard;
// - holds peaks under GUARD_PEAK;
// - and if a patch keeps it turning down hard (GUARD_SLAM) for GUARD_SLAM_S
//   seconds, cuts the sound and asks before playing again.

/** Loudness cap, as RMS: -12 dBFS. */
const GUARD_CEIL = 0.25;
/** Peak cap: about -0.5 dBFS. */
const GUARD_PEAK = 0.94;
/** Gain reduction that counts as slammed: 9 dB. */
const GUARD_SLAM = 0.355;
const GUARD_SLAM_S = 15;

/**
 * A repeating decay envelope, 0..1. Beats are counted from time zero of the
 * audio clock, so every pulse node shares one grid and related rates lock.
 */
export const WORKLETS = `
class NwPulse extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rate', defaultValue: 2, minValue: 0.01, maxValue: 64, automationRate: 'k-rate' },
      { name: 'decay', defaultValue: 0.25, minValue: 0.001, maxValue: 10, automationRate: 'k-rate' },
      { name: 'shift', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }
  constructor() {
    super();
    this.env = 0;
    this.beat = -1;
    this.rise = 0;
    this.attack = 0;
  }
  process(inputs, outputs, params) {
    const out = outputs[0][0];
    if (!out) return true;
    const rate = params.rate[0];
    const shift = params.shift[0];
    const fall = Math.exp(-1 / (Math.max(0.001, params.decay[0]) * sampleRate));
    const attackLen = Math.max(1, Math.round(0.003 * sampleRate));
    for (let i = 0; i < out.length; i++) {
      // Hits land \`shift\` of a period after each beat of the shared clock.
      const beat = Math.floor(((currentFrame + i) / sampleRate) * rate - shift);
      if (beat !== this.beat) {
        this.beat = beat;
        this.attack = attackLen;
        this.rise = (1 - this.env) / attackLen;
      }
      if (this.attack > 0) {
        this.env += this.rise;
        this.attack--;
      } else {
        this.env *= fall;
      }
      out[i] = this.env;
    }
    return true;
  }
}
registerProcessor('nw-pulse', NwPulse);

// Holds one value per beat, cycling through a list, on the same clock as the pulses.
class NwSteps extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'rate', defaultValue: 2, minValue: 0.01, maxValue: 64, automationRate: 'k-rate' }];
  }
  constructor(options) {
    super();
    const given = options && options.processorOptions && options.processorOptions.values;
    this.values = given && given.length ? given : [0];
    this.port.onmessage = (e) => {
      if (e.data.length) this.values = e.data;
    };
  }
  process(inputs, outputs, params) {
    const out = outputs[0][0];
    if (!out) return true;
    const rate = params.rate[0];
    const n = this.values.length;
    for (let i = 0; i < out.length; i++) {
      const beat = Math.floor(((currentFrame + i) / sampleRate) * rate);
      out[i] = this.values[((beat % n) + n) % n];
    }
    return true;
  }
}
registerProcessor('nw-steps', NwSteps);

class NwGuard extends AudioWorkletProcessor {
  constructor() {
    super();
    // A 20 Hz high-pass (two poles, Butterworth), to keep rumble and offset off the speakers.
    const w = (2 * Math.PI * 20) / sampleRate;
    const cs = Math.cos(w);
    const al = Math.sin(w) / (2 * Math.SQRT1_2);
    const a0 = 1 + al;
    this.b0 = (1 + cs) / 2 / a0;
    this.b1 = -(1 + cs) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cs) / a0;
    this.a2 = (1 - al) / a0;
    this.msA = 1 - Math.exp(-1 / (0.3 * sampleRate));
    this.relA = 1 - Math.exp(-1 / (1.5 * sampleRate));
    this.fadeIn = 1 / (0.05 * sampleRate);
    this.fadeOut = 1 / (0.3 * sampleRate);
    this.look = new Float32Array(Math.max(1, Math.round(0.005 * sampleRate)));
    this.on = true;
    this.ceil = ${GUARD_CEIL};
    this.peak = ${GUARD_PEAK};
    this.slamG = ${GUARD_SLAM};
    this.slamS = ${GUARD_SLAM_S};
    this.mute = 1;
    this.muteTarget = 1;
    this.blown = false;
    this.tripped = false;
    this.slam = 0;
    this.minG = 1;
    this.since = 0;
    this.reset();
    this.port.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'heal') {
        this.blown = false;
        this.reset();
        if (!this.tripped) this.muteTarget = 1;
      } else if (m.type === 'resume') {
        this.tripped = false;
        this.slam = 0;
        if (!this.blown) this.muteTarget = 1;
      } else if (m.type === 'config') {
        if (m.slamSeconds > 0) this.slamS = m.slamSeconds;
        if (typeof m.guard === 'boolean' && m.guard !== this.on) {
          this.on = m.guard;
          this.reset();
          this.slam = 0;
          if (!this.on && this.tripped) {
            this.tripped = false;
            if (!this.blown) this.muteTarget = 1;
          }
        }
      }
    };
  }
  reset() {
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
    this.ms = 0;
    this.g = 1;
    this.look.fill(0);
    this.pos = 0;
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    const inp = inputs[0] && inputs[0][0];
    let bad = false;
    for (let i = 0; i < out.length; i++) {
      let x = inp ? inp[i] : 0;
      if (!Number.isFinite(x)) {
        bad = true;
        x = 0;
      }
      let y = x;
      if (this.on) {
        y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
        this.x2 = this.x1;
        this.x1 = x;
        this.y2 = this.y1;
        this.y1 = y;
        this.ms += (y * y - this.ms) * this.msA;
        const rms = Math.sqrt(this.ms);
        const target = rms > this.ceil ? this.ceil / rms : 1;
        this.g = target < this.g ? target : this.g + (target - this.g) * this.relA;
      }
      if (this.g < this.minG) this.minG = this.g;
      const d = this.look[this.pos];
      this.look[this.pos] = y;
      this.pos = (this.pos + 1) % this.look.length;
      if (this.mute < this.muteTarget) this.mute = Math.min(this.muteTarget, this.mute + this.fadeIn);
      else if (this.mute > this.muteTarget) this.mute = Math.max(this.muteTarget, this.mute - this.fadeOut);
      const o = d * this.g * this.mute;
      // Off, only full scale holds: the speakers would clip there anyway.
      const lim = this.on ? this.peak : 1;
      out[i] = o > lim ? lim : o < -lim ? -lim : o;
    }
    if (bad && !this.blown) {
      this.blown = true;
      this.mute = 0;
      this.muteTarget = 0;
      this.reset();
      out.fill(0);
      this.port.postMessage({ type: 'blowup' });
    }
    const dt = out.length / sampleRate;
    this.slam = this.on && this.g < this.slamG && this.muteTarget > 0 ? this.slam + dt : Math.max(0, this.slam - dt);
    if (!this.tripped && this.slam >= this.slamS) {
      this.tripped = true;
      this.muteTarget = 0;
      this.port.postMessage({ type: 'trip' });
    }
    this.since += out.length;
    if (this.since >= sampleRate * 0.1) {
      this.port.postMessage({ type: 'meter', reduction: -20 * Math.log10(this.minG), slam: this.slam });
      this.since = 0;
      this.minG = 1;
    }
    return true;
  }
}
registerProcessor('nw-guard', NwGuard);

// The recorder's tap: what the patch makes, cleaned the same way the guard
// cleans it for the speakers (rumble out, peaks held under full scale), handed
// over in chunks while armed. Independent of the listener's volume and mute.
class NwRecord extends AudioWorkletProcessor {
  constructor() {
    super();
    const w = (2 * Math.PI * 20) / sampleRate;
    const cs = Math.cos(w);
    const al = Math.sin(w) / (2 * Math.SQRT1_2);
    const a0 = 1 + al;
    this.b0 = (1 + cs) / 2 / a0;
    this.b1 = -(1 + cs) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cs) / a0;
    this.a2 = (1 - al) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
    this.armed = false;
    this.buf = new Float32Array(4096);
    this.n = 0;
    this.port.onmessage = (e) => {
      const m = e.data || {};
      if (m.type !== 'arm') return;
      if (m.on && !this.armed) {
        this.x1 = this.x2 = this.y1 = this.y2 = 0;
        this.n = 0;
      }
      if (!m.on && this.armed) {
        this.flush();
        this.port.postMessage({ type: 'end' });
      }
      this.armed = !!m.on;
    };
  }
  flush() {
    if (!this.n) return;
    const chunk = this.buf.slice(0, this.n);
    this.port.postMessage({ type: 'chunk', data: chunk }, [chunk.buffer]);
    this.n = 0;
  }
  process(inputs) {
    if (!this.armed) return true;
    const inp = inputs[0] && inputs[0][0];
    const len = inp ? inp.length : 128;
    for (let i = 0; i < len; i++) {
      let x = inp ? inp[i] : 0;
      if (!Number.isFinite(x)) x = 0;
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = x;
      this.y2 = this.y1;
      this.y1 = y;
      this.buf[this.n++] = y > 0.98 ? 0.98 : y < -0.98 ? -0.98 : y;
      if (this.n === this.buf.length) this.flush();
    }
    return true;
  }
}
registerProcessor('nw-record', NwRecord);
`;

export type GuardEvent = 'blowup' | 'trip' | 'state';

/** What the guard is doing, for the interface. */
export interface GuardState {
  /** How far it is turning the patch down right now, in dB. */
  reduction: number;
  /** Seconds spent slammed, counting toward a cut-off. */
  slam: number;
  /** Cut off for being too loud for too long; waiting for resume(). */
  tripped: boolean;
  /** Times an invalid signal was caught and the patch rebuilt, this visit. */
  blowups: number;
  /** True when the system suspended audio after it had been playing. */
  systemPaused: boolean;
}

/**
 * Mirrors the patch as a Web Audio graph. `sync` is a diff, so undo, load and
 * ordinary edits all go through the same path and only touch what changed.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private sink: GainNode | null = null;
  /** The listener's volume control, after the output node's saturator. */
  private volume: GainNode | null = null;
  /** Between the patch and the volume: closes while the original of a traced sound plays instead. */
  private patchGate: GainNode | null = null;
  /** The patch's output for recording, before volume and mute. */
  private recordBus: GainNode | null = null;
  private recorder: AudioWorkletNode | null = null;
  private onRecordChunk: ((chunk: Float32Array) => void) | null = null;
  private onRecordEnd: (() => void) | null = null;
  /** The original of a traced sound, looping, while it is being compared. */
  private reference: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  private volumeLevel = 1;
  private muted = false;
  private voices = new Map<string, Voice>();
  private conns = new Map<string, Conn>();
  private pending: Patch | null = null;
  /** False until the pulse worklet has loaded (or failed to). */
  private ready = false;
  private pulseOk = false;
  private guardNode: AudioWorkletNode | null = null;
  /** After the guard: what actually reaches the speakers. */
  private final: AnalyserNode | null = null;
  private finalBuf = new Float32Array(2048);
  private guardListeners = new Set<(e: GuardEvent) => void>();
  private healTimer = 0;
  private lastHeal = -Infinity;
  private everRan = false;
  guard: GuardState = { reduction: 0, slam: 0, tripped: false, blowups: 0, systemPaused: false };
  /** The loudness cap, rumble filter and cut-off. Invalid signals are caught either way. */
  guardOn = true;
  private fallback: { rumble: AudioNode; limit: AudioNode } | null = null;
  /** True while a patch swap is ducked: the graph waits until the sound is down. */
  private holding = false;
  private holdTimer = 0;

  /** Must be called from a user gesture: browsers block audio until then. */
  start(): void {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      // Analysers hang off a silent sink so every browser keeps pulling them.
      this.sink = ctx.createGain();
      this.sink.gain.value = 0;
      this.sink.connect(ctx.destination);
      this.volume = ctx.createGain();
      this.volume.gain.value = this.muted ? 0 : this.volumeLevel;
      this.patchGate = ctx.createGain();
      this.patchGate.connect(this.volume);
      this.recordBus = ctx.createGain();
      this.final = ctx.createAnalyser();
      this.final.fftSize = this.finalBuf.length;
      this.final.connect(this.sink);
      ctx.addEventListener('statechange', () => {
        if (ctx.state === 'running') this.everRan = true;
        const paused = this.everRan && ctx.state !== 'running' && ctx.state !== 'closed';
        if (paused === this.guard.systemPaused) return;
        this.guard.systemPaused = paused;
        this.emitGuard('state');
      });

      const begin = (): void => {
        this.ready = true;
        if (this.pending) this.sync(this.pending);
      };
      if (ctx.audioWorklet) {
        const url = URL.createObjectURL(new Blob([WORKLETS], { type: 'application/javascript' }));
        ctx.audioWorklet
          .addModule(url)
          .then(() => {
            this.pulseOk = true;
            this.installGuard(ctx);
            this.installRecorder(ctx);
          })
          .catch(() => {
            // No worklets here: pulse nodes stay silent, everything else works.
            this.installFallbackGuard(ctx);
          })
          .finally(begin);
      } else {
        this.installFallbackGuard(ctx);
        begin();
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private installGuard(ctx: AudioContext): void {
    const guard = new AudioWorkletNode(ctx, 'nw-guard', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    guard.port.onmessage = (e: MessageEvent<{ type: string; reduction?: number; slam?: number }>) => {
      const m = e.data;
      if (m.type === 'meter') {
        this.guard.reduction = m.reduction ?? 0;
        this.guard.slam = m.slam ?? 0;
      } else if (m.type === 'blowup') {
        this.guard.blowups++;
        this.emitGuard('blowup');
        this.heal();
      } else if (m.type === 'trip') {
        this.guard.tripped = true;
        this.emitGuard('trip');
      }
    };
    this.volume!.connect(guard);
    guard.connect(ctx.destination);
    guard.connect(this.final!);
    this.guardNode = guard;
    guard.port.postMessage({ type: 'config', guard: this.guardOn });
  }

  /** Without worklets: native parts that do most of the same job. */
  private installFallbackGuard(ctx: AudioContext): void {
    const rumble = ctx.createBiquadFilter();
    rumble.type = 'highpass';
    rumble.frequency.value = 20;
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -12;
    limit.knee.value = 6;
    limit.ratio.value = 20;
    limit.attack.value = 0.003;
    limit.release.value = 0.4;
    rumble.connect(limit);
    limit.connect(ctx.destination);
    limit.connect(this.final!);
    this.fallback = { rumble, limit };
    this.routeFallback();
  }

  private routeFallback(): void {
    const ctx = this.ctx;
    if (!ctx || !this.volume || !this.fallback) return;
    this.volume.disconnect();
    if (this.guardOn) this.volume.connect(this.fallback.rumble);
    else {
      this.volume.connect(ctx.destination);
      this.volume.connect(this.final!);
    }
  }

  private installRecorder(ctx: AudioContext): void {
    const rec = new AudioWorkletNode(ctx, 'nw-record', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    rec.port.onmessage = (e: MessageEvent<{ type: string; data?: Float32Array }>) => {
      if (e.data.type === 'chunk' && e.data.data) this.onRecordChunk?.(e.data.data);
      else if (e.data.type === 'end') {
        const done = this.onRecordEnd;
        this.onRecordChunk = null;
        this.onRecordEnd = null;
        done?.();
      }
    };
    this.recordBus!.connect(rec);
    // Silent, but connected, so the browser keeps running it.
    rec.connect(this.sink!);
    this.recorder = rec;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 44100;
  }

  /** True once the audio is running with the recorder available. */
  get canRecord(): boolean {
    return this.recorder !== null && this.running;
  }

  /** Starts handing over what the patch makes, in chunks, until stopRecording(). */
  startRecording(onChunk: (chunk: Float32Array) => void): boolean {
    if (!this.recorder) return false;
    this.onRecordChunk = onChunk;
    this.recorder.port.postMessage({ type: 'arm', on: true });
    return true;
  }

  /** Stops recording; resolves once the last chunk has been handed over. */
  stopRecording(): Promise<void> {
    const rec = this.recorder;
    if (!rec || !this.onRecordChunk) return Promise.resolve();
    return new Promise((resolve) => {
      this.onRecordEnd = resolve;
      rec.port.postMessage({ type: 'arm', on: false });
    });
  }

  /**
   * Plays the original of a traced sound in place of the patch, looping, through
   * the same volume and guard. The patch fades out underneath and back in on stop.
   */
  playReference(buffer: AudioBuffer): void {
    const ctx = this.ctx;
    if (!ctx || !this.volume || !this.patchGate) return;
    this.stopReference();
    const t = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.setTargetAtTime(1, t, 0.04);
    gain.connect(this.volume);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(gain);
    source.start();
    this.reference = { source, gain };
    this.patchGate.gain.cancelScheduledValues(t);
    this.patchGate.gain.setTargetAtTime(0, t, 0.04);
  }

  stopReference(): void {
    const ctx = this.ctx;
    const ref = this.reference;
    this.reference = null;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (ref) {
      ref.gain.gain.cancelScheduledValues(t);
      ref.gain.gain.setTargetAtTime(0, t, 0.04);
      ref.source.stop(t + 0.3);
      window.setTimeout(() => ref.gain.disconnect(), 400);
    }
    if (this.patchGate) {
      this.patchGate.gain.cancelScheduledValues(t);
      this.patchGate.gain.setTargetAtTime(1, t, 0.04);
    }
  }

  get referencePlaying(): boolean {
    return this.reference !== null;
  }

  /** Decodes a sound file with the browser's own decoders (mp3, wav, ogg, and more). */
  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.ctx ?? new OfflineAudioContext(1, 1, 44100);
    return ctx.decodeAudioData(data);
  }

  /** Turns the speaker guard's protection on or off. */
  setGuard(on: boolean): void {
    this.guardOn = on;
    if (!on && this.guard.tripped) {
      this.guard.tripped = false;
      this.emitGuard('state');
    }
    this.guardNode?.port.postMessage({ type: 'config', guard: on });
    this.routeFallback();
  }

  /**
   * Swapping one patch for another: duck the sound for a moment, rebuild the
   * graph while it is down, then bring it back up, so the change never clicks.
   */
  crossfade(): void {
    const ctx = this.ctx;
    const vol = this.volume;
    if (!ctx || !vol || !this.ready) return;
    const t = ctx.currentTime;
    vol.gain.cancelScheduledValues(t);
    vol.gain.setValueAtTime(vol.gain.value, t);
    vol.gain.linearRampToValueAtTime(0, t + 0.06);
    this.holding = true;
    window.clearTimeout(this.holdTimer);
    this.holdTimer = window.setTimeout(() => {
      this.holding = false;
      if (this.pending) this.sync(this.pending);
      const now = ctx.currentTime;
      vol.gain.cancelScheduledValues(now);
      vol.gain.setValueAtTime(0, now);
      vol.gain.setTargetAtTime(this.muted ? 0 : this.volumeLevel, now + 0.02, 0.15);
    }, 80);
  }

  /**
   * Something produced an invalid signal: most likely a filter pushed past
   * stability, which then stays broken. Rebuild every voice from the patch,
   * then let the guard fade the sound back in.
   */
  private heal(): void {
    window.clearTimeout(this.healTimer);
    const wait = Math.max(0, 300 - (performance.now() - this.lastHeal));
    this.healTimer = window.setTimeout(() => {
      this.lastHeal = performance.now();
      for (const voice of this.voices.values()) voice.dispose();
      this.voices.clear();
      this.conns.clear();
      if (this.pending) this.sync(this.pending);
      this.guardNode?.port.postMessage({ type: 'heal' });
    }, wait);
  }

  onGuard(fn: (e: GuardEvent) => void): () => void {
    this.guardListeners.add(fn);
    return () => this.guardListeners.delete(fn);
  }

  private emitGuard(e: GuardEvent): void {
    for (const fn of this.guardListeners) fn(e);
  }

  /** Plays again after a cut-off. */
  resumeGuard(): void {
    this.guard.tripped = false;
    this.guard.slam = 0;
    this.guardNode?.port.postMessage({ type: 'resume' });
    this.emitGuard('state');
  }

  /** For tests: how long a slam lasts before the cut-off. */
  tuneGuard(slamSeconds: number): void {
    this.guardNode?.port.postMessage({ type: 'config', slamSeconds });
  }

  /** Peak and RMS of what is actually reaching the speakers. */
  finalLevel(): { peak: number; rms: number; mean: number } {
    if (!this.final || !this.running) return { peak: 0, rms: 0, mean: 0 };
    this.final.getFloatTimeDomainData(this.finalBuf);
    let peak = 0;
    let sum = 0;
    let sq = 0;
    for (const v of this.finalBuf) {
      peak = Math.max(peak, Math.abs(v));
      sum += v;
      sq += v * v;
    }
    return { peak, rms: Math.sqrt(sq / this.finalBuf.length), mean: sum / this.finalBuf.length };
  }

  /** The wave actually reaching the speakers, after volume, mute and the guard: every part summed. */
  finalScope(): { data: Float32Array; peak: number } | null {
    if (!this.final || !this.running) return null;
    this.final.getFloatTimeDomainData(this.finalBuf);
    let peak = 0;
    for (const v of this.finalBuf) peak = Math.max(peak, Math.abs(v));
    return { data: this.finalBuf, peak };
  }

  /** Overall loudness, 0..1. Heard on a curve, so the middle of the range is usefully quiet. */
  setVolume(level: number): void {
    this.volumeLevel = Math.min(1, Math.max(0, level)) ** 2;
    this.applyVolume();
  }

  /** Silences everything without touching the patch. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyVolume();
  }

  private applyVolume(): void {
    if (this.volume && this.ctx) this.volume.gain.setTargetAtTime(this.muted ? 0 : this.volumeLevel, this.ctx.currentTime, 0.03);
  }

  get running(): boolean {
    return this.ready && this.ctx?.state === 'running';
  }

  /** The audio clock in seconds. Pulses and steps count their beats from its zero. */
  get time(): number {
    return this.ctx?.currentTime ?? 0;
  }

  /** Replaces a steps node's melody, live. */
  setSteps(id: string, steps: number[], scale: ScaleId = DEFAULT_SCALE): void {
    const voice = this.voices.get(id);
    if (!voice?.setSteps) return;
    voice.stepsKey = stepsKey(steps, scale);
    voice.setSteps(steps, scale);
  }

  /** Replaces a contour node's shape, live. */
  setCurve(id: string, curve: number[]): void {
    const voice = this.voices.get(id);
    if (!voice?.setCurve) return;
    voice.curveKey = curve.join();
    voice.setCurve(curve);
  }

  sync(patch: Patch): void {
    this.pending = patch;
    const ctx = this.ctx;
    if (!ctx || !this.ready || this.holding) return;

    const nodes = new Map(patch.nodes.map((n) => [n.id, n]));
    const wires = new Map(patch.wires.map((w) => [w.id, w]));

    for (const [id, c] of this.conns) {
      const w = wires.get(id);
      if (w && w.from === c.from && w.to === c.to && w.port === c.port) continue;
      this.disconnect(c);
      this.conns.delete(id);
    }

    for (const [id, voice] of this.voices) {
      if (nodes.get(id)?.type === voice.type) continue;
      voice.dispose();
      this.voices.delete(id);
      for (const [wid, c] of this.conns) if (c.from === id || c.to === id) this.conns.delete(wid);
    }

    for (const node of patch.nodes) {
      const voice = this.voices.get(node.id);
      if (!voice) {
        this.voices.set(node.id, this.build(ctx, node));
        continue;
      }
      for (const key of Object.keys(voice.setters)) {
        const v = node.params[key];
        if (v !== undefined && v !== voice.values[key]) this.setParam(node.id, key, v);
      }
      if (node.steps && stepsKey(node.steps, scaleOf(node)) !== voice.stepsKey) this.setSteps(node.id, node.steps, scaleOf(node));
      if (node.curve && node.curve.join() !== voice.curveKey) this.setCurve(node.id, node.curve);
    }

    for (const [id, w] of wires) {
      if (this.conns.has(id)) continue;
      const src = this.voices.get(w.from)?.out;
      const dest = this.voices.get(w.to)?.ports[w.port];
      if (!src || !dest) continue;
      if (dest instanceof AudioParam) src.connect(dest);
      else src.connect(dest);
      this.conns.set(id, { from: w.from, to: w.to, port: w.port });
    }

    // A node whose gain port is driven is silent until the driver says otherwise.
    const driven = new Set(patch.wires.filter((w) => w.port === 'gain').map((w) => w.to));
    for (const [id, voice] of this.voices) {
      if (!voice.vca) continue;
      const open = !driven.has(id);
      if (open === voice.vcaOpen) continue;
      voice.vcaOpen = open;
      voice.vca.setTargetAtTime(open ? 1 : 0, ctx.currentTime, 0.005);
    }
  }

  /** Live parameter change, smoothed to avoid zipper noise. */
  setParam(id: string, key: string, value: number): void {
    const voice = this.voices.get(id);
    const set = voice?.setters[key];
    if (!voice || !set || !this.ctx) return;
    voice.values[key] = value;
    set(value, this.ctx.currentTime);
  }

  /**
   * The most recent output waveform of a node, for drawing on its wires. Reads
   * within a few milliseconds share one capture, so several wires from the
   * same source cost one analyser read per frame.
   */
  scope(id: string): Scope | null {
    const voice = this.voices.get(id);
    if (!voice?.analyser || !this.running) return null;
    const now = performance.now();
    if (now - voice.stamp > SCOPE_TTL_MS) {
      voice.analyser!.getFloatTimeDomainData(voice.buf);
      let peak = 0;
      for (let i = 0; i < voice.buf.length; i++) {
        const a = Math.abs(voice.buf[i]);
        if (a > peak) peak = a;
      }
      voice.peak = peak;
      voice.stamp = now;
    }
    return { data: voice.buf, peak: voice.peak };
  }

  /** Current peak level of a node's output (0 when silent or not running). */
  level(id: string): number {
    return this.scope(id)?.peak ?? 0;
  }

  private disconnect(c: Conn): void {
    const src = this.voices.get(c.from)?.out;
    const dest = this.voices.get(c.to)?.ports[c.port];
    if (!src || !dest) return;
    try {
      if (dest instanceof AudioParam) src.disconnect(dest);
      else src.disconnect(dest);
    } catch {
      // Already disconnected; nothing to undo.
    }
  }

  private build(ctx: AudioContext, node: PatchNode): Voice {
    return buildVoice(ctx, node, {
      sink: this.sink!,
      main: this.patchGate ?? this.volume ?? ctx.destination,
      record: this.recordBus,
      worklets: this.pulseOk,
    });
  }
}

/** Where a voice's sound goes, and what the context it lives in can do. */
export interface VoiceEnv {
  /** Silent sink that keeps analysers pulled; null for no analysers. */
  sink: AudioNode | null;
  /** Where the output node plays to. */
  main: AudioNode;
  /** A second tap of the output, for recording; null for none. */
  record: AudioNode | null;
  /** True once the worklets (pulse, steps) are loaded. */
  worklets: boolean;
  /** Randomness for noise and rooms; seeded for repeatable offline renders. */
  random?: () => number;
}

/** Builds the Web Audio nodes for one patch node. */
export function buildVoice(ctx: BaseAudioContext, node: PatchNode, env: VoiceEnv): Voice {
  const spec = SPECS[node.type];
  // Every voice ends in a tap: an analyser for drawing its wires, or, where
  // nothing draws, a gain going nowhere, which costs nothing because nothing pulls it.
  let analyser: AnalyserNode | null = null;
  if (env.sink) {
    analyser = ctx.createAnalyser();
    analyser.fftSize = SCOPE_SIZE;
    analyser.connect(env.sink);
  }
  const tap: AudioNode = analyser ?? ctx.createGain();

  const val = (key: string): number => node.params[key] ?? spec.params.find((p) => p.key === key)!.def;
  const smooth =
    (...params: AudioParam[]): Setter =>
    (v, t) => {
      for (const p of params) p.setTargetAtTime(v, t, SMOOTH);
    };
  const base = {
    type: node.type,
    analyser,
    values: { ...node.params },
    vcaOpen: true,
    buf: new Float32Array(SCOPE_SIZE),
    peak: 0,
    stamp: -Infinity,
  };
  const all: AudioNode[] = [tap];
  const track = <T extends AudioNode>(n: T): T => {
    all.push(n);
    return n;
  };
  const dispose = (): void => {
    for (const n of all) {
      if ('stop' in n) (n as AudioScheduledSourceNode).stop();
      n.disconnect();
    }
  };

  switch (spec.kind) {
    case 'osc':
    case 'noise': {
      // source -> amp (the gain setting) -> vca (the gain port) -> out
      const amp = track(ctx.createGain());
      amp.gain.value = val('gain');
      const vca = track(ctx.createGain());
      amp.connect(vca);
      vca.connect(tap);
      const ports: Voice['ports'] = { gain: vca.gain };
      const setters: Voice['setters'] = { gain: smooth(amp.gain) };
      if (spec.kind === 'osc') {
        const osc = track(ctx.createOscillator());
        osc.type = node.type === 'saw' ? 'sawtooth' : (node.type as OscillatorType);
        osc.frequency.value = val('freq');
        // Incoming modulation is scaled by the oscillator's own frequency, so
        // FM keeps its character when the pitch changes.
        const fm = track(ctx.createGain());
        fm.gain.value = val('freq');
        fm.connect(osc.frequency);
        ports.freq = fm;
        setters.freq = smooth(osc.frequency, fm.gain);
        osc.connect(amp);
        osc.start();
      } else {
        const noise = track(ctx.createBufferSource());
        noise.buffer = noiseBuffer(ctx, env.random);
        noise.loop = true;
        noise.connect(amp);
        noise.start();
      }
      return { ...base, out: vca, ports, setters, vca: vca.gain, dispose };
    }

    case 'pulse': {
      if (!env.worklets) {
        const silent = track(ctx.createGain());
        silent.connect(tap);
        return { ...base, out: silent, ports: {}, setters: {}, dispose };
      }
      const pulse = track(
        new AudioWorkletNode(ctx, 'nw-pulse', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] }),
      );
      const rate = pulse.parameters.get('rate')!;
      const decay = pulse.parameters.get('decay')!;
      const shift = pulse.parameters.get('shift')!;
      rate.value = val('rate');
      decay.value = val('decay');
      shift.value = val('shift');
      pulse.connect(tap);
      return {
        ...base,
        out: pulse,
        ports: {},
        // Unsmoothed: a gliding rate (or shift) would fire a burst of beats on the way.
        setters: {
          rate: (v, t) => rate.setValueAtTime(v, t),
          decay: (v, t) => decay.setValueAtTime(v, t),
          shift: (v, t) => shift.setValueAtTime(v, t),
        },
        dispose,
      };
    }

    case 'steps': {
      if (!env.worklets) {
        const silent = track(ctx.createGain());
        silent.connect(tap);
        return { ...base, out: silent, ports: {}, setters: {}, dispose };
      }
      let steps = node.steps ?? [0];
      let scale = scaleOf(node);
      let length = val('length');
      const offsets = (): number[] => steps.slice(0, Math.max(1, Math.round(length))).map((d) => degreeOffset(d, scale));
      const seq = track(
        new AudioWorkletNode(ctx, 'nw-steps', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          // Handed over at birth, so even the first instant of an offline render has the melody.
          processorOptions: { values: offsets() },
        }),
      );
      const rate = seq.parameters.get('rate')!;
      rate.value = val('rate');
      seq.connect(tap);
      const send = (): void => seq.port.postMessage(offsets());
      return {
        ...base,
        out: seq,
        ports: {},
        setters: {
          rate: (v, t) => rate.setValueAtTime(v, t),
          length: (v) => {
            length = v;
            send();
          },
        },
        setSteps: (next, nextScale) => {
          steps = [...next];
          scale = nextScale;
          send();
        },
        stepsKey: stepsKey(steps, scale),
        dispose,
      };
    }

    case 'contour': {
      // shape (a looping buffer holding one loop of the curve) -> amp (the gain setting) -> out.
      // Native playback, no worklet: a dozen contours cost next to nothing, even offline.
      const amp = track(ctx.createGain());
      amp.gain.value = val('gain');
      amp.connect(tap);
      let curve = node.curve ?? [0, 1];
      let time = val('time');
      let source: AudioBufferSourceNode | null = null;
      // Starts the loop where the shared clock says it should be, so loops line up with everything else.
      const play = (): void => {
        source?.stop();
        source?.disconnect();
        source = ctx.createBufferSource();
        source.buffer = contourBuffer(ctx, curve, time);
        source.loop = true;
        source.connect(amp);
        source.start(ctx.currentTime, ctx.currentTime % time);
      };
      play();
      return {
        ...base,
        out: amp,
        ports: {},
        setters: {
          time: (v) => {
            time = v;
            play();
          },
          gain: smooth(amp.gain),
        },
        setCurve: (next) => {
          curve = [...next];
          play();
        },
        curveKey: curve.join(),
        dispose() {
          source?.stop();
          source?.disconnect();
          dispose();
        },
      };
    }

    case 'filter': {
      const biquad = track(ctx.createBiquadFilter());
      biquad.type = node.type as BiquadFilterType;
      biquad.frequency.value = val('freq');
      biquad.Q.value = val('Q');
      const sweep = track(ctx.createGain());
      sweep.gain.value = FILTER_SWEEP_CENTS;
      sweep.connect(biquad.detune);
      biquad.connect(tap);
      return {
        ...base,
        out: biquad,
        ports: { input: biquad, freq: sweep, Q: biquad.Q },
        setters: { freq: smooth(biquad.frequency), Q: smooth(biquad.Q) },
        dispose,
      };
    }

    case 'drive': {
      // Push the signal into a soft clipper: more drive, more grit.
      const pre = track(ctx.createGain());
      pre.gain.value = val('drive');
      const shaper = track(ctx.createWaveShaper());
      const curve = new Float32Array(2049);
      for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * 3);
      shaper.curve = curve;
      shaper.oversample = '4x';
      const post = track(ctx.createGain());
      post.gain.value = 0.5;
      pre.connect(shaper);
      shaper.connect(post);
      post.connect(tap);
      return { ...base, out: post, ports: { input: pre }, setters: { drive: smooth(pre.gain) }, dispose };
    }

    case 'echo': {
      const input = track(ctx.createGain());
      const out = track(ctx.createGain());
      const delay = track(ctx.createDelay(2.5));
      const feedback = track(ctx.createGain());
      const wet = track(ctx.createGain());
      delay.delayTime.value = val('time');
      feedback.gain.value = val('feedback');
      wet.gain.value = 0.7;
      input.connect(out);
      input.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wet);
      wet.connect(out);
      out.connect(tap);
      return {
        ...base,
        out,
        ports: { input },
        setters: {
          time: (v, t) => delay.delayTime.setTargetAtTime(v, t, 0.06),
          feedback: smooth(feedback.gain),
        },
        dispose,
      };
    }

    case 'space': {
      const input = track(ctx.createGain());
      const out = track(ctx.createGain());
      const reverb = track(ctx.createConvolver());
      const wet = track(ctx.createGain());
      reverb.buffer = impulse(ctx, val('size'), env.random);
      wet.gain.value = val('mix');
      input.connect(out);
      input.connect(reverb);
      reverb.connect(wet);
      wet.connect(out);
      out.connect(tap);
      let timer: number | undefined;
      return {
        ...base,
        out,
        ports: { input },
        setters: {
          // Rebuilding the room is not free, so wait for the sweep to settle.
          size: (v) => {
            clearTimeout(timer);
            timer = window.setTimeout(() => {
              reverb.buffer = impulse(ctx, v);
            }, 120);
          },
          mix: smooth(wet.gain),
        },
        dispose() {
          clearTimeout(timer);
          dispose();
        },
      };
    }

    case 'output': {
      // Master gain into a soft saturator: loud patches round off, they do not crackle or pump.
      const master = track(ctx.createGain());
      master.gain.value = val('gain');
      const pre = track(ctx.createGain());
      pre.gain.value = 1 / HEADROOM;
      const shaper = track(ctx.createWaveShaper());
      const curve = new Float32Array(4097);
      for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * HEADROOM);
      shaper.curve = curve;
      shaper.oversample = '2x';
      master.connect(pre);
      pre.connect(shaper);
      shaper.connect(env.main);
      if (env.record) shaper.connect(env.record);
      shaper.connect(tap);
      return { ...base, out: null, ports: { input: master }, setters: { gain: smooth(master.gain) }, dispose };
    }
  }
}

let cachedNoise: { ctx: BaseAudioContext; buffer: AudioBuffer } | null = null;

function noiseBuffer(ctx: BaseAudioContext, random: () => number = Math.random): AudioBuffer {
  if (cachedNoise?.ctx === ctx) return cachedNoise.buffer;
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1;
  cachedNoise = { ctx, buffer };
  return buffer;
}

/** Lowest rate a buffer may have; plenty for a shape that moves over seconds. */
const CONTOUR_RATE = 3000;

/** One loop of a contour as a buffer: the points joined by straight lines, wrapping to the first. */
function contourBuffer(ctx: BaseAudioContext, curve: number[], seconds: number): AudioBuffer {
  const length = Math.max(2, Math.round(seconds * CONTOUR_RATE));
  const buffer = ctx.createBuffer(1, length, CONTOUR_RATE);
  const data = buffer.getChannelData(0);
  const n = curve.length;
  for (let i = 0; i < length; i++) {
    const at = (i / length) * n;
    const k = Math.floor(at);
    const f = at - k;
    data[i] = curve[k % n] * (1 - f) + curve[(k + 1) % n] * f;
  }
  return buffer;
}

/** A synthetic room: stereo noise fading by 60 dB over `seconds`. */
function impulse(ctx: BaseAudioContext, seconds: number, random: () => number = Math.random): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) data[i] = (random() * 2 - 1) * Math.exp((-6.9 * i) / length);
  }
  return buffer;
}
