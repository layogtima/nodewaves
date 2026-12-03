import { degreeOffset, SPECS, type NodeType, type Patch, type PatchNode } from './model';

type Setter = (value: number, time: number) => void;

interface Voice {
  type: NodeType;
  /** What downstream wires connect from; null for the output node. */
  out: AudioNode | null;
  analyser: AnalyserNode;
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
  setSteps?: (steps: number[]) => void;
  stepsKey?: string;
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

/**
 * A repeating decay envelope, 0..1. Beats are counted from time zero of the
 * audio clock, so every pulse node shares one grid and related rates lock.
 */
const PULSE_WORKLET = `
class NwPulse extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rate', defaultValue: 2, minValue: 0.01, maxValue: 64, automationRate: 'k-rate' },
      { name: 'decay', defaultValue: 0.25, minValue: 0.001, maxValue: 10, automationRate: 'k-rate' },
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
    const fall = Math.exp(-1 / (Math.max(0.001, params.decay[0]) * sampleRate));
    const attackLen = Math.max(1, Math.round(0.003 * sampleRate));
    for (let i = 0; i < out.length; i++) {
      const beat = Math.floor(((currentFrame + i) / sampleRate) * rate);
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
  constructor() {
    super();
    this.values = [0];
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
`;

/**
 * Mirrors the patch as a Web Audio graph. `sync` is a diff, so undo, load and
 * ordinary edits all go through the same path and only touch what changed.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private sink: GainNode | null = null;
  private voices = new Map<string, Voice>();
  private conns = new Map<string, Conn>();
  private pending: Patch | null = null;
  /** False until the pulse worklet has loaded (or failed to). */
  private ready = false;
  private pulseOk = false;

  /** Must be called from a user gesture: browsers block audio until then. */
  start(): void {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      // Analysers hang off a silent sink so every browser keeps pulling them.
      this.sink = ctx.createGain();
      this.sink.gain.value = 0;
      this.sink.connect(ctx.destination);

      const begin = (): void => {
        this.ready = true;
        if (this.pending) this.sync(this.pending);
      };
      if (ctx.audioWorklet) {
        const url = URL.createObjectURL(new Blob([PULSE_WORKLET], { type: 'application/javascript' }));
        ctx.audioWorklet
          .addModule(url)
          .then(() => {
            this.pulseOk = true;
          })
          .catch(() => {
            // No worklets here: pulse nodes stay silent, everything else works.
          })
          .finally(begin);
      } else begin();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get running(): boolean {
    return this.ready && this.ctx?.state === 'running';
  }

  /** The audio clock in seconds. Pulses and steps count their beats from its zero. */
  get time(): number {
    return this.ctx?.currentTime ?? 0;
  }

  /** Replaces a steps node's melody, live. */
  setSteps(id: string, steps: number[]): void {
    const voice = this.voices.get(id);
    if (!voice?.setSteps) return;
    voice.stepsKey = steps.join();
    voice.setSteps(steps);
  }

  sync(patch: Patch): void {
    this.pending = patch;
    const ctx = this.ctx;
    if (!ctx || !this.ready) return;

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
      if (node.steps && node.steps.join() !== voice.stepsKey) this.setSteps(node.id, node.steps);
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
    if (!voice || !this.running) return null;
    const now = performance.now();
    if (now - voice.stamp > SCOPE_TTL_MS) {
      voice.analyser.getFloatTimeDomainData(voice.buf);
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
    const spec = SPECS[node.type];
    const analyser = ctx.createAnalyser();
    analyser.fftSize = SCOPE_SIZE;
    analyser.connect(this.sink!);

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
    const all: AudioNode[] = [analyser];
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
        vca.connect(analyser);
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
          noise.buffer = noiseBuffer(ctx);
          noise.loop = true;
          noise.connect(amp);
          noise.start();
        }
        return { ...base, out: vca, ports, setters, vca: vca.gain, dispose };
      }

      case 'pulse': {
        if (!this.pulseOk) {
          const silent = track(ctx.createGain());
          silent.connect(analyser);
          return { ...base, out: silent, ports: {}, setters: {}, dispose };
        }
        const pulse = track(
          new AudioWorkletNode(ctx, 'nw-pulse', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] }),
        );
        const rate = pulse.parameters.get('rate')!;
        const decay = pulse.parameters.get('decay')!;
        rate.value = val('rate');
        decay.value = val('decay');
        pulse.connect(analyser);
        return {
          ...base,
          out: pulse,
          ports: {},
          // Unsmoothed: a gliding rate would fire a burst of beats on the way.
          setters: { rate: (v, t) => rate.setValueAtTime(v, t), decay: (v, t) => decay.setValueAtTime(v, t) },
          dispose,
        };
      }

      case 'steps': {
        if (!this.pulseOk) {
          const silent = track(ctx.createGain());
          silent.connect(analyser);
          return { ...base, out: silent, ports: {}, setters: {}, dispose };
        }
        const seq = track(
          new AudioWorkletNode(ctx, 'nw-steps', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] }),
        );
        const rate = seq.parameters.get('rate')!;
        rate.value = val('rate');
        seq.connect(analyser);
        let steps = node.steps ?? [0];
        let length = val('length');
        const send = (): void => seq.port.postMessage(steps.slice(0, Math.max(1, Math.round(length))).map(degreeOffset));
        send();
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
          setSteps: (next) => {
            steps = [...next];
            send();
          },
          stepsKey: steps.join(),
          dispose,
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
        biquad.connect(analyser);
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
        post.connect(analyser);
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
        out.connect(analyser);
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
        reverb.buffer = impulse(ctx, val('size'));
        wet.gain.value = val('mix');
        input.connect(out);
        input.connect(reverb);
        reverb.connect(wet);
        wet.connect(out);
        out.connect(analyser);
        let timer = 0;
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
        shaper.connect(ctx.destination);
        shaper.connect(analyser);
        return { ...base, out: null, ports: { input: master }, setters: { gain: smooth(master.gain) }, dispose };
      }
    }
  }
}

let cachedNoise: { ctx: AudioContext; buffer: AudioBuffer } | null = null;

function noiseBuffer(ctx: AudioContext): AudioBuffer {
  if (cachedNoise?.ctx === ctx) return cachedNoise.buffer;
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  cachedNoise = { ctx, buffer };
  return buffer;
}

/** A synthetic room: stereo noise fading by 60 dB over `seconds`. */
function impulse(ctx: AudioContext, seconds: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp((-6.9 * i) / length);
  }
  return buffer;
}
