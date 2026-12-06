// Tracing: listening to a recorded sound and sketching it with nodewaves' own
// parts. The result is an impression, not a copy: melodies and a bass line,
// each at its own pace, chords, drums, a tone (waveform and filter), how notes
// fade, an echo, and a sense of space. Everything here is pure maths
// on raw samples, so it can be tested with synthetic sounds of known shape.

import { fft, peakShare } from './dsp';
import { candidateOnsets, dedupe, findEcho, listenNear, notesAt, splitVoices, type Echo, type Voice } from './notes';
import {
  createPatch,
  CURVE_MAX,
  DEFAULT_SCALE,
  CURVE_MIN,
  makeNode,
  nearestDegree,
  SCALES,
  type ScaleId,
  snapFraction,
  snapRate,
  STEP_SLOTS,
  uid,
  validatePatch,
  type NodeType,
  type Patch,
} from './model';

export { fft, nearestDegree };

export type Wave = 'sine' | 'triangle' | 'saw' | 'square';

export interface Line {
  /** The oscillator's waveform. */
  wave: Wave;
  /** Frequency of scale degree 0, in Hz. */
  base: number;
  /** One scale degree per step; always STEP_SLOTS long, the first `length` are the loop. */
  steps: number[];
  length: number;
  /** Pulse decay in seconds when notes are plucked; null for a held drone. */
  pluck: number | null;
  /** Lowpass cutoff when the tone is darker than its raw waveform; null for none. */
  cutoff: number | null;
  gain: number;
  /** The scale its steps walk: the smallest that holds every note it plays. */
  scale: ScaleId;
  /** Steps per second, when not the trace's own rate (chords move slower than a melody). */
  rate?: number;
  /**
   * A bell: the oscillator is a sine whose pitch a second sine bends (FM), `ratio` times its
   * pitch and `depth` deep, fading with each note. Gives the clang no plain waveform has.
   */
  fm?: { ratio: number; depth: number };
  /** Plucked in a pattern of its own (one or two pulses) rather than once per step; decays by `pluck`. */
  hits?: Hit[];
}

export interface TraceResult {
  /** When the first beat falls in the recording, in seconds: where the sketch's beat grid lines up. */
  start: number;
  /** Steps per second, on the shared beat grid. */
  rate: number;
  /** Pitch class of the key's root, 0 = C. */
  root: number;
  lead: Line | null;
  bass: Line | null;
  /** More melodies, each at its own pace (a counter-melody playing three notes to the lead's two). */
  voices: Line[];
  /** An echo on the melodies: each note again after `time` seconds, each repeat `feedback` of the last. */
  echo: Echo | null;
  /** Beats per second, when there is a steady beat. */
  beat: number | null;
  /** Drums, each as one or two pulses (a pattern) opening its voice: a sine kick, a noise snare and hats. */
  drums: { kick: Drum | null; snare: Drum | null; hats: Drum | null } | null;
  space: { size: number; mix: number } | null;
  /**
   * A noisy texture (wind, rain, surf, hiss) with no notes to follow, as a bank
   * of noise bands, each band's loudness following the recording's own over
   * time (a contour looping every `loop` seconds). Whistles it half-sings ride
   * on top, gliding with two slow wobbles (`rate` per second).
   */
  wash: {
    loop: number;
    rate: number;
    bands: { freq: number; Q: number; gain: number; depth: number; curve: number[] }[];
    /** Narrow bands of noise at the pitches it half-sings; `band` is the one whose loudness they follow. */
    whistles: { freq: number; Q: number; gain: number; depth: number; band: number }[];
  } | null;
  /**
   * Air: the top of a recording (cymbal wash, sparkle, the room) that no note
   * or drum hit holds, as a few noise bands above 2.5 kHz that swell with it.
   */
  air: Bank | null;
  /** Chords, as voices: each plays one note of every chord, moving to the nearest note of the next. */
  pads: Line[];
  /** The chords heard, in order, one loop's worth (for telling you what it heard). */
  chords: string[] | null;
  /** Share of beats where a melody note was heard clearly, 0..1. */
  confidence: number;
}

const MINOR_PENT = [0, 3, 5, 7, 10];
/** Most of a sound to analyse; past this a trace takes too long for too little. */
export const TRACE_SECONDS = 45;

// --- small signal tools ------------------------------------------------------

/** A two-pole filter (RBJ biquad) run over a whole signal. */
function biquad(x: Float32Array, sr: number, type: 'low' | 'high', fc: number, q = Math.SQRT1_2): Float32Array {
  const w = (2 * Math.PI * Math.min(fc, sr * 0.45)) / sr;
  const cs = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  const a0 = 1 + al;
  const b0 = (type === 'low' ? (1 - cs) / 2 : (1 + cs) / 2) / a0;
  const b1 = (type === 'low' ? 1 - cs : -(1 + cs)) / a0;
  const b2 = b0;
  const a1 = (-2 * cs) / a0;
  const a2 = (1 - al) / a0;
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

/** Low-passed twice (steeply), then every `factor`th sample: a cheaper signal for pitch tracking. */
function decimate(x: Float32Array, sr: number, factor: number, fc: number): Float32Array {
  const y = biquad(biquad(x, sr, 'low', fc), sr, 'low', fc);
  const out = new Float32Array(Math.floor(y.length / factor));
  for (let i = 0; i < out.length; i++) out[i] = y[i * factor];
  return out;
}


const median = (xs: number[]): number => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const hzToMidi = (hz: number): number => 69 + 12 * Math.log2(hz / 440);
const midiToHz = (m: number): number => 440 * 2 ** ((m - 69) / 12);

// --- spectra -------------------------------------------------------------------

const N = 2048;
const HOP = 512;

interface Spectra {
  /** Frames per second. */
  rate: number;
  /** Magnitude spectrum per frame (N/2 bins). */
  mags: Float32Array[];
  /** Spectral flux per frame: full band, and above 5 kHz. */
  flux: Float32Array;
  highFlux: Float32Array;
  /** Spectral flux in the kick's band (below 150 Hz) and the snare's (1 to 4 kHz). */
  lowFlux: Float32Array;
  midFlux: Float32Array;
  /** Spectral flux where most pitched instruments sit (200 Hz to 2 kHz): when chords and notes start. */
  toneFlux: Float32Array;
  /** Energy per frame in three bands, in dB. */
  lowDb: Float32Array;
  midDb: Float32Array;
  highDb: Float32Array;
  /** How noise-like the band above 5 kHz is, 0..1, per frame. */
  highFlat: Float32Array;
  /**
   * How much of the energy (100 Hz to 8 kHz) sits in sharp peaks, per frame:
   * near 1 for notes, about 0.1 for noise, whatever its colour.
   */
  tonal: Float32Array;
  /** Spectral centroid per frame (100 Hz to 8 kHz), in Hz. */
  centroid: Float32Array;
  binHz: number;
}

function spectra(x: Float32Array, sr: number): Spectra {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const binHz = sr / N;
  const lowTop = Math.round(250 / binHz);
  const highBottom = Math.round(5000 / binHz);
  const top = Math.min(N / 2, Math.round(16000 / binHz));
  const mags: Float32Array[] = [];
  const flux = new Float32Array(frames);
  const highFlux = new Float32Array(frames);
  const lowFlux = new Float32Array(frames);
  const midFlux = new Float32Array(frames);
  const toneFlux = new Float32Array(frames);
  const toneFrom = Math.round(200 / binHz);
  const toneTo = Math.round(2000 / binHz);
  const kickTop = Math.round(150 / binHz);
  const snareFrom = Math.round(1000 / binHz);
  const snareTo = Math.round(4000 / binHz);
  const lowDb = new Float32Array(frames);
  const midDb = new Float32Array(frames);
  const highDb = new Float32Array(frames);
  const highFlat = new Float32Array(frames);
  const tonal = new Float32Array(frames);
  const centroid = new Float32Array(frames);
  const gLo = Math.max(9, Math.round(100 / binHz));
  const gHi = Math.min(N / 2 - 9, Math.round(8000 / binHz));
  const power = new Float64Array(N / 2);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let prev: Float32Array | null = null;
  const db = (e: number): number => 10 * Math.log10(e + 1e-12);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) {
      re[i] = x[f * HOP + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float32Array(N / 2);
    let lo = 0;
    let mid = 0;
    let hi = 0;
    let logSum = 0;
    let linSum = 0;
    for (let k = 1; k < N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      power[k] = p;
      mag[k] = Math.sqrt(p);
      if (k < lowTop) lo += p;
      else if (k < highBottom) mid += p;
      else if (k < top) {
        hi += p;
        logSum += Math.log(p + 1e-12);
        linSum += p;
      }
    }
    const count = Math.max(1, top - highBottom);
    highFlat[f] = linSum > 0 ? Math.exp(logSum / count) / (linSum / count) : 0;
    lowDb[f] = db(lo);
    midDb[f] = db(mid);
    highDb[f] = db(hi);
    // A texture's peakiness is a long-run figure: every fourth frame is plenty, and a quarter of the work.
    tonal[f] = f % 4 === 0 ? peakShare(power, gLo, gHi) : tonal[f - (f % 4)];
    let cw = 0;
    let cs = 0;
    for (let k = gLo; k < gHi; k++) {
      cw += mag[k] * k * binHz;
      cs += mag[k];
    }
    centroid[f] = cs > 0 ? cw / cs : 0;
    if (prev) {
      let s = 0;
      let h = 0;
      let l = 0;
      let m = 0;
      let tn = 0;
      for (let k = 1; k < N / 2; k++) {
        const d = Math.log1p(mag[k]) - Math.log1p(prev[k]);
        if (d > 0) {
          s += d;
          if (k >= highBottom) h += d;
          if (k < kickTop) l += d;
          if (k >= snareFrom && k < snareTo) m += d;
          if (k >= toneFrom && k < toneTo) tn += d;
        }
      }
      flux[f] = s;
      highFlux[f] = h;
      lowFlux[f] = l;
      midFlux[f] = m;
      toneFlux[f] = tn;
    }
    prev = mag;
    mags.push(mag);
  }
  return { rate: sr / HOP, mags, flux, highFlux, lowFlux, midFlux, toneFlux, lowDb, midDb, highDb, highFlat, tonal, centroid, binHz };
}

/** Frames where something starts: peaks of an onset envelope that stand out from their surroundings. */
export function pickOnsets(env: Float32Array, rate: number): number[] {
  const out: number[] = [];
  let mean = 0;
  for (const v of env) mean += v;
  mean /= Math.max(1, env.length);
  const near = Math.max(1, Math.round(rate * 0.05));
  const wide = Math.round(rate * 0.25);
  const gap = Math.max(1, Math.round(rate * 0.06));
  for (let i = 1; i < env.length - 1; i++) {
    let isPeak = true;
    for (let j = Math.max(0, i - near); j <= Math.min(env.length - 1, i + near); j++) {
      if (env[j] > env[i]) {
        isPeak = false;
        break;
      }
    }
    if (!isPeak) continue;
    let local = 0;
    let n = 0;
    for (let j = Math.max(0, i - wide); j <= Math.min(env.length - 1, i + wide); j++) {
      local += env[j];
      n++;
    }
    if (env[i] > (local / n) * 1.4 + mean * 0.3 && (!out.length || i - out[out.length - 1] >= gap)) out.push(i);
  }
  return out;
}

/**
 * How often things happen, in events per second, from the autocorrelation of
 * an onset envelope, snapped to the beat grid. Prefers the quickest strong
 * period, so a melody's note rate wins over its bar length. Null if there is
 * no clear pulse.
 */
export function pulseRate(env: Float32Array, rate: number): number | null {
  const n = env.length;
  let mean = 0;
  for (const v of env) mean += v;
  mean /= Math.max(1, n);
  const x = Array.from(env, (v) => v - mean);
  const minLag = Math.max(2, Math.floor(rate / 12));
  const maxLag = Math.min(n - 2, Math.ceil(rate / 0.5));
  if (maxLag <= minLag) return null;
  let zero = 0;
  for (const v of x) zero += v * v;
  if (zero <= 0) return null;
  const acf: number[] = [];
  for (let lag = 0; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
    acf.push(s / zero);
  }
  let best = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) best = Math.max(best, acf[lag]);
  if (best < 0.1) return null;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (acf[lag] >= 0.8 * best && acf[lag] >= acf[lag - 1] && acf[lag] >= acf[lag + 1]) {
      // Refine the peak between frames, then put it on the grid.
      const a = acf[lag - 1];
      const b = acf[lag];
      const c = acf[lag + 1];
      const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
      // On the shared grid when close to it; otherwise the recording's own tempo, exactly.
      const heard = rate / (lag + shift);
      const grid = snapRate(heard);
      return Math.abs(Math.log(grid / heard)) < 0.03 ? grid : Math.round(heard * 1000) / 1000;
    }
  }
  return null;
}

// --- pitch ---------------------------------------------------------------------

interface PitchFrame {
  t: number;
  midi: number;
  conf: number;
}

/**
 * YIN pitch tracking over a (down-sampled) signal. Frames quieter than the
 * loudest by more than 40 dB, or without a clear period, are left out.
 */
export function trackPitch(x: Float32Array, sr: number, fMin: number, fMax: number, win: number, hop: number): PitchFrame[] {
  // Search an octave above the range kept: a note just above it must be found as itself
  // and dropped, not mistaken for the octave below, which would land inside the range.
  const tauMin = Math.max(2, Math.floor(sr / (fMax * 2)));
  const tauMax = Math.min(win - 1, Math.ceil(sr / fMin));
  const frames = Math.floor((x.length - win - tauMax) / hop);
  if (frames <= 0) return [];
  const rms: number[] = [];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = 0; i < win; i++) s += x[f * hop + i] ** 2;
    rms.push(Math.sqrt(s / win));
  }
  const loud = Math.max(...rms);
  const out: PitchFrame[] = [];
  const d = new Float64Array(tauMax + 2);
  for (let f = 0; f < frames; f++) {
    if (rms[f] < loud * 0.01) continue;
    const at = f * hop;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let s = 0;
      for (let j = 0; j < win; j++) {
        const v = x[at + j] - x[at + j + tau];
        s += v * v;
      }
      d[tau] = s;
    }
    // Cumulative mean normalised difference.
    let run = 0;
    const cmnd = new Float64Array(tauMax + 2);
    cmnd[0] = 1;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      run += d[tau];
      cmnd[tau] = run > 0 ? (d[tau] * tau) / run : 1;
    }
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (cmnd[t] < 0.15) {
        while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) {
      let min = Infinity;
      for (let t = tauMin; t <= tauMax; t++) {
        if (cmnd[t] < min) {
          min = cmnd[t];
          tau = t;
        }
      }
      if (min > 0.3) continue;
    }
    const a = cmnd[tau - 1];
    const b = cmnd[tau];
    const c = cmnd[tau + 1];
    const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
    const hz = sr / (tau + shift);
    if (hz < fMin || hz > fMax) continue;
    out.push({ t: (at + win / 2) / sr, midi: hzToMidi(hz), conf: 1 - b });
  }
  return out;
}

/**
 * How firmly pitches sit on a tuning grid, 0..1: notes cluster around
 * semitones (wherever the instrument is tuned), while wind, sirens and other
 * glides land anywhere in between. Weighted by confidence.
 */
export function inTune(pitches: PitchFrame[]): number {
  let c = 0;
  let s = 0;
  let w = 0;
  for (const p of pitches) {
    const a = 2 * Math.PI * p.midi;
    c += p.conf * Math.cos(a);
    s += p.conf * Math.sin(a);
    w += p.conf;
  }
  return w > 0 ? Math.hypot(c, s) / w : 0;
}

/** The root whose minor pentatonic scale best covers the notes heard. */
export function findRoot(midis: number[]): number {
  const hist = new Array(12).fill(0);
  for (const m of midis) hist[((Math.round(m) % 12) + 12) % 12]++;
  let best = 9;
  let bestScore = -Infinity;
  for (let r = 0; r < 12; r++) {
    let inside = 0;
    for (const s of MINOR_PENT) inside += hist[(r + s) % 12];
    // Landing on the root itself counts a little extra, so relative keys are told apart.
    const score = inside + hist[r] * 0.25;
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

/**
 * The smallest scale (pentatonic, then the seven-note ones, then chromatic)
 * that holds every one of these semitones above a root.
 */
export function fitScale(semis: number[]): ScaleId {
  const used = new Set(semis.map((v) => ((Math.round(v) % 12) + 12) % 12));
  for (const id of ['pentatonic', 'minor', 'harmonic', 'major'] as ScaleId[]) {
    if ([...used].every((pc) => (SCALES[id].notes as readonly number[]).includes(pc))) return id;
  }
  return 'chromatic';
}

/** Semitones above a root as a steps melody in the scale that fits them. */
export function writeSteps(semis: number[]): { scale: ScaleId; steps: number[] } {
  const clamped = semis.map((v) => clamp(Math.round(v), 0, 24));
  const scale = fitScale(clamped);
  return { scale, steps: clamped.map((v) => nearestDegree(v, scale)) };
}

/** The shortest loop (4, 8 or 16 steps) that the sequence keeps repeating; 16 if none. */
export function loopLength(seq: number[]): number {
  for (const len of [4, 8]) {
    if (seq.length < len * 2) break;
    let diff = 0;
    let n = 0;
    for (let i = 0; i + len < seq.length && i < len * 3; i++) {
      n++;
      if (seq[i] !== seq[i + len]) diff++;
    }
    if (n && diff / n <= 0.2) return len;
  }
  return Math.min(STEP_SLOTS, Math.max(2, seq.length));
}

/** One step per beat: the middle of each beat's confident pitches, in semitones above `base`. */
function lineSteps(pitches: PitchFrame[], start: number, beat: number, beats: number, baseMidi: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let b = 0; b < beats; b++) {
    const t0 = start + b * beat + beat * 0.15;
    const t1 = start + (b + 1) * beat - beat * 0.15;
    const inside = pitches.filter((p) => p.t >= t0 && p.t < t1).map((p) => p.midi);
    out.push(inside.length ? clamp(Math.round(median(inside) - baseMidi), 0, 24) : null);
  }
  return out;
}

/** Holds each note through any beats where nothing clear was heard. */
function fillGaps(seq: (number | null)[]): number[] {
  const first = seq.find((d) => d !== null) ?? 0;
  let last = first;
  return seq.map((d) => (d === null ? last : (last = d)));
}

/**
 * Builds a line from pitch frames: the base (the key's root just below most of
 * the notes), the looped steps, and a share of beats that were heard clearly.
 */
function buildLine(
  pitches: PitchFrame[],
  root: number,
  start: number,
  beat: number,
  beats: number,
): { baseMidi: number; steps: number[]; length: number; heard: number; scale: ScaleId } | null {
  if (pitches.length < 4) return null;
  const sorted = pitches.map((p) => p.midi).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.1)];
  // The root at or just below the low end of the line.
  let baseMidi = Math.floor(low) - ((((Math.floor(low) - root) % 12) + 12) % 12);
  if (low - baseMidi > 11.5) baseMidi += 12;
  const raw = lineSteps(pitches, start, beat, beats, baseMidi);
  const heard = raw.filter((d) => d !== null).length / Math.max(1, raw.length);
  const seq = fillGaps(raw);
  const length = loopLength(seq);
  const { scale, steps: loop } = writeSteps(seq.slice(0, length));
  const steps = Array.from({ length: STEP_SLOTS }, (_, i) => loop[i % loop.length] ?? 0);
  return { baseMidi, steps, length, heard, scale };
}

// --- tone and articulation -------------------------------------------------------

/**
 * The waveform whose harmonics best match what was heard: barely any
 * harmonics is a sine; odd ones only is a square (strong) or triangle (weak);
 * all of them is a saw.
 */
export function guessWave(harmonics: number[]): Wave {
  // harmonics[h] is the level of harmonic h+1 relative to the fundamental.
  const [, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = harmonics;
  const upper = h2 + h3 + h4 + h5 + h6 + h7;
  if (upper < 0.08) return 'sine';
  const even = (h2 + h4 + h6) / 3;
  const odd = (h3 + h5 + h7) / 3;
  if (even < odd * 0.35) return h3 > 0.2 ? 'square' : 'triangle';
  return 'saw';
}

/**
 * Typical harmonic levels (relative to the fundamental) across confident
 * frames: the median, so a frame caught mid-change cannot swamp the rest.
 * Frames where the fundamental is not a strong part of the spectrum (the pitch
 * tracker and the spectrum disagreeing about which note is playing) are skipped.
 */
function harmonicProfile(spec: Spectra, pitches: PitchFrame[]): number[] {
  const rows: number[][] = [];
  for (const p of pitches) {
    if (p.conf < 0.8) continue;
    const frame = Math.round((p.t * spec.rate * HOP - N / 2) / HOP);
    const mag = spec.mags[frame];
    if (!mag) continue;
    const f0 = midiToHz(p.midi);
    const level = (hz: number): number => {
      const k = Math.round(hz / spec.binHz);
      if (k < 1 || k + 1 >= mag.length) return 0;
      return Math.max(mag[k - 1], mag[k], mag[k + 1]);
    };
    const fund = level(f0);
    let peak = 0;
    for (let k = 1; k < Math.min(mag.length, Math.round((f0 * 9) / spec.binHz)); k++) peak = Math.max(peak, mag[k]);
    if (fund <= 0 || fund < peak * 0.3) continue;
    rows.push(Array.from({ length: 8 }, (_, h) => level(f0 * (h + 1)) / fund));
  }
  if (rows.length < 3) return [];
  return Array.from({ length: 8 }, (_, h) => median(rows.map((r) => r[h])));
}

/** Ideal harmonic levels of each waveform, to tell a darkened one from its raw shape. */
const IDEAL: Record<Wave, (h: number) => number> = {
  sine: (h) => (h === 1 ? 1 : 0),
  triangle: (h) => (h % 2 ? 1 / (h * h) : 0),
  square: (h) => (h % 2 ? 1 / h : 0),
  saw: (h) => 1 / h,
};

/** A lowpass cutoff when the upper harmonics are much weaker than the waveform's own; else null. */
function guessCutoff(wave: Wave, profile: number[], f0: number): number | null {
  if (wave === 'sine' || wave === 'triangle' || profile.length < 8) return null;
  for (let h = 3; h <= 8; h++) {
    const ideal = IDEAL[wave](h);
    if (ideal > 0 && profile[h - 1] < ideal * 0.4) return clamp(f0 * (h - 0.5), 120, 16000);
  }
  return null;
}

/**
 * How long notes take to fade 12 dB after they start, in seconds (median), in
 * one band. A held note reports at least a beat and a half.
 */
function fadeTime(levels: Float32Array, onsets: number[], rate: number, beat: number): number {
  const times: number[] = [];
  const reach = Math.ceil(beat * 1.5 * rate);
  for (const o of onsets) {
    let peak = o;
    for (let k = o; k < Math.min(levels.length, o + 3); k++) if (levels[k] > levels[peak]) peak = k;
    let k = peak;
    while (k < Math.min(levels.length - 1, peak + reach) && levels[k] > levels[peak] - 12) k++;
    times.push(levels[k] <= levels[peak] - 12 ? (k - peak) / rate : beat * 1.5);
  }
  return times.length ? median(times) : beat * 1.5;
}

/** A pulse decay (its time constant) for notes that fade 12 dB in `t` seconds, or null when they are held. */
function pluckFor(t: number, beat: number): number | null {
  if (t >= beat * 0.7) return null;
  return clamp(t / Math.log(4), 0.01, 2);
}

/**
 * Reverb from the tails: how fast the sound dies away in gaps between notes,
 * as a time to fall 60 dB. Null when the sound is dry.
 */
function guessSpace(levels: Float32Array, onsets: number[], rate: number): TraceResult['space'] {
  const slopes: number[] = [];
  const bounds = [...onsets, levels.length];
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i] + Math.round(rate * 0.08);
    const to = bounds[i + 1] - 1;
    if (to - from < rate * 0.25) continue;
    // Straight-line fit of level against time.
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let n = 0;
    for (let k = from; k <= to; k++) {
      const t = (k - from) / rate;
      sx += t;
      sy += levels[k];
      sxx += t * t;
      sxy += t * levels[k];
      n++;
    }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    if (slope < -1) slopes.push(slope);
  }
  if (!slopes.length) return null;
  const rt60 = 60 / -median(slopes);
  // Plucked notes fading on their own fall at well under a second; a room rings longer.
  if (rt60 < 1.2) return null;
  // Gently: the recording's parts carry its room already, and a big wet room on top sounds far away.
  return { size: clamp(rt60, 0.5, 4), mix: clamp(0.12 + rt60 / 16, 0.12, 0.35) };
}

// --- texture ---------------------------------------------------------------------

/** What a sound's texture is like, from its loud frames. */
export interface Texture {
  /** Typical share of energy in sharp peaks: near 1 for notes, about 0.1 for wind, rain, hiss. */
  tonal: number;
  /** Where the energy lies: the frequencies below which 16%, 50% and 84% of it sits. */
  low: number;
  middle: number;
  high: number;
  /** How far the loudness swings (10th to 90th percentile), in dB. */
  swing: number;
  /** How often it swells and fades, per second. */
  gusts: number;
  /** Share of the time it is near full loudness: high for a steady bed, low for separate hits. */
  held: number;
}

function hearTexture(spec: Spectra): Texture {
  const n = spec.tonal.length;
  const level = new Float32Array(n);
  for (let i = 0; i < n; i++) level[i] = 10 * Math.log10(10 ** (spec.lowDb[i] / 10) + 10 ** (spec.midDb[i] / 10) + 10 ** (spec.highDb[i] / 10));
  const sorted = [...level].sort((a, b) => a - b);
  const pct = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  const loud: number[] = [];
  for (let i = 0; i < n; i++) if (level[i] > pct(0.95) - 30) loud.push(i);

  // The average spectrum up to 8 kHz, and where its energy lies.
  const top = Math.min(spec.mags[0]?.length ?? 0, Math.round(8000 / spec.binHz));
  const avg = new Float64Array(top);
  for (const i of loud) for (let k = 1; k < top; k++) avg[k] += spec.mags[i][k] ** 2;
  let total = 0;
  for (const v of avg) total += v;
  const below = (q: number): number => {
    let run = 0;
    for (let k = 1; k < top; k++) {
      run += avg[k];
      if (run >= total * q) return k * spec.binHz;
    }
    return top * spec.binHz;
  };

  // Swells: crossings of the loudness (smoothed over two seconds) through its middle.
  const span = Math.max(1, Math.round(spec.rate * 1));
  const smooth: number[] = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, i - span); j <= Math.min(n - 1, i + span); j++) {
      s += level[j];
      c++;
    }
    smooth.push(s / c);
  }
  const mid = median(smooth);
  let crossings = 0;
  for (let i = 1; i < n; i++) if (smooth[i - 1] < mid !== smooth[i] < mid) crossings++;
  const seconds = n / spec.rate;
  return {
    tonal: median(loud.map((i) => spec.tonal[i])),
    low: below(0.16),
    middle: below(0.5),
    high: below(0.84),
    swing: pct(0.9) - pct(0.1),
    gusts: seconds > 0 ? crossings / 2 / seconds : 0,
    held: n ? level.filter((v) => v > pct(0.95) - 15).length / n : 0,
  };
}

/**
 * The pitches a texture half-sings: wind's whistle, a kettle, a drone under
 * the hiss. The strongest one or two clusters of wavering pitch, each with how
 * far it wanders, in octaves either side.
 */
function howls(pitches: PitchFrame[]): { hz: number; wander: number }[] {
  if (pitches.length < 8) return [];
  const hist = new Array(128).fill(0);
  for (const p of pitches) hist[clamp(Math.round(p.midi), 0, 127)]++;
  const smooth = hist.map((_, i) => (hist[i - 1] ?? 0) + hist[i] * 2 + (hist[i + 1] ?? 0));
  const found: { hz: number; wander: number }[] = [];
  let first = 0;
  for (let round = 0; round < 2; round++) {
    let peak = 0;
    for (let i = 1; i < 128; i++) if (smooth[i] > smooth[peak]) peak = i;
    // A second whistle only if it is at least half as present as the first.
    if (!smooth[peak] || smooth[peak] < first * 0.5) break;
    first ||= smooth[peak];
    const near = pitches.filter((p) => Math.abs(p.midi - peak) <= 4).map((p) => p.midi).sort((x, y) => x - y);
    if (near.length < 6) break;
    const lo = near[Math.floor(near.length * 0.1)];
    const hi = near[Math.floor(near.length * 0.9)];
    found.push({ hz: midiToHz(median(near)), wander: clamp((hi - lo) / 24, 0.05, 1) });
    // Clear around this one so the next is a different whistle, not its edge.
    for (let i = Math.max(0, peak - 5); i <= Math.min(127, peak + 5); i++) smooth[i] = 0;
  }
  return found;
}

/** White noise (a noise node at gain 1) through a filter passing `hz` of bandwidth: its level, as RMS. */
const noiseThrough = (hz: number, sr: number): number => 0.577 * Math.sqrt(hz / (sr / 2));

/**
 * Texture as nodewaves parts, after a channel vocoder: the sound's range cut
 * into bands, each a noise through a bandpass whose loudness a contour drives,
 * drawn from that band's loudness in the recording. Gusts arrive when they
 * did, not on a loop. Whistles it half-sings ride on top, gliding with two slow
 * wobbles a little out of step.
 */
/** A measured bank of noise bands: each band's centre, width, level and loudness over one loop. */
interface Bank {
  loop: number;
  bands: { freq: number; Q: number; gain: number; depth: number; curve: number[] }[];
}

/**
 * Cuts `lo` to `hi` Hz into `count` bands and measures each one's loudness over
 * time (eight points a second, up to 32 seconds): the recipe for a bank of
 * noise bands, each opened by a contour, that swells when the recording did.
 */
function measureBank(spec: Spectra, sr: number, lo: number, hi: number, count: number, noiseOnly = false): Bank {
  const seconds = spec.mags.length / spec.rate;
  const loop = clamp(seconds, CURVE_MIN, 32);
  const points = clamp(Math.round(loop * 8), CURVE_MIN, CURVE_MAX);
  const framesPer = (loop * spec.rate) / points;
  const raw: { freq: number; Q: number; level: number; curve: number[] }[] = [];
  for (let b = 0; b < count; b++) {
    const f0 = lo * (hi / lo) ** (b / count);
    const f1 = lo * (hi / lo) ** ((b + 1) / count);
    const k0 = Math.max(1, Math.round(f0 / spec.binHz));
    const k1 = Math.max(k0 + 1, Math.round(f1 / spec.binHz));
    // Loudness over time, one point per slice: RMS from the windowed spectrum (Parseval, Hann).
    const amp: number[] = [];
    for (let p = 0; p < points; p++) {
      const from = Math.floor(p * framesPer);
      const to = Math.max(from + 1, Math.floor((p + 1) * framesPer));
      let sum = 0;
      let n = 0;
      for (let f = from; f < Math.min(to, spec.mags.length); f++) {
        const m = spec.mags[f];
        const end = Math.min(k1, m.length);
        if (noiseOnly && end - k0 >= 3) {
          // Only the noise between the peaks: the middle bin's power, which harmonics barely move,
          // over ln 2 (noise's mean against its median), across the band. Never more than all of it.
          const powers = Array.from(m.subarray(k0, end), (v) => v * v).sort((a, b) => a - b);
          const total = powers.reduce((a, b) => a + b, 0);
          sum += Math.min(total, (powers[powers.length >> 1] / Math.LN2) * powers.length);
        } else for (let k = k0; k < end; k++) sum += m[k] * m[k];
        n++;
      }
      amp.push(Math.sqrt((2 * sum) / Math.max(1, n) / (N * N * 0.375)));
    }
    const top = Math.max(...amp, 1e-9);
    raw.push({ freq: Math.sqrt(f0 * f1), Q: Math.sqrt(f0 * f1) / (f1 - f0), level: top, curve: amp.map((v) => Math.round((v / top) * 1000) / 1000) });
  }
  // Bands far quieter than the loudest add nothing you would hear.
  const loudest = Math.max(...raw.map((r) => r.level));
  const bands = raw
    .filter((r) => r.level > loudest * 0.01)
    .map((r) => {
      // Two two-pole bandpasses in a row let through about pi/4 times their nominal bandwidth of noise.
      const need = r.level / noiseThrough(((Math.PI / 4) * r.freq) / r.Q, sr);
      // Past what a noise node goes up to, the contour makes up the rest.
      return { freq: r.freq, Q: r.Q, gain: clamp(need, 0.001, 4), depth: clamp(need / 4, 1, 4), curve: r.curve };
    });
  return { loop, bands };
}

function washFor(tex: Texture, spec: Spectra, pitches: PitchFrame[], sr: number): NonNullable<TraceResult['wash']> {
  // Bands about half an octave wide, from well below where the energy starts to
  // well above where it stops. (Reaching further up for a faint top dilutes the
  // whistles' peaks more than it helps.)
  const lo = clamp(tex.low / 2, 40, 4000);
  const hi = clamp(tex.high * 2.5, lo * 4, Math.min(14000, sr * 0.45));
  const { loop, bands } = measureBank(spec, sr, lo, hi, clamp(Math.round(Math.log2(hi / lo) * 2), 4, 10));

  const sung = howls(pitches);
  const WQ = 9;
  const rate = clamp(tex.gusts, 0.04, 0.3);
  const whistles = sung.map((h) => {
    const band = bands.reduce((best, b, i) => (Math.abs(Math.log2(b.freq / h.hz)) < Math.abs(Math.log2(bands[best].freq / h.hz)) ? i : best), 0);
    // As loud as its band at most: the peaks stand out of the band they sit in.
    const level = (bands[band]?.gain ?? 1) * noiseThrough(((Math.PI / 4) * (bands[band]?.freq ?? h.hz)) / (bands[band]?.Q ?? 3), sr) * 0.7;
    return { freq: h.hz, Q: WQ, gain: clamp(level / noiseThrough(((Math.PI / 2) * h.hz) / WQ, sr), 0.05, 4), depth: clamp(h.wander, 0.08, 0.6) / 2, band };
  });
  return { loop, rate, bands, whistles };
}

// --- chords ------------------------------------------------------------------------
//
// Most music is chords: three or more notes at once, changing every bar or
// two. Following one note at a time cannot hear them, so they are heard
// whole: which of the twelve notes sound, moment to moment (a chromagram),
// matched against the 24 major and minor triads, with the bass note as a
// tie-breaker for the root.

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CHROMA_N = 8192;
const CHROMA_HOP = 2048;

interface Chord {
  root: number;
  minor: boolean;
}

export const chordName = (c: Chord): string => NAMES[c.root] + (c.minor ? 'm' : '');
const chordTones = (c: Chord): number[] => [c.root, (c.root + (c.minor ? 3 : 4)) % 12, (c.root + 7) % 12];
const CHORDS: Chord[] = Array.from({ length: 24 }, (_, i) => ({ root: i % 12, minor: i >= 12 }));

interface Chroma {
  /** Frames per second. */
  rate: number;
  /** Per frame: the twelve notes above the bass (130 Hz to 2 kHz), unit length. */
  treble: Float64Array[];
  /** Per frame: the twelve notes in the bass (40 to 160 Hz), the loudest at 1. */
  bass: Float64Array[];
  /** Per frame: how loud the notes are, to tell music from near-silence. */
  energy: number[];
}

/**
 * Which notes sound in each frame. Each spectral peak is placed at its true
 * frequency (between bins) before it is named: low notes sit only a few hertz
 * apart, and a note between two bins would otherwise leak into its neighbour.
 */
export function chromagram(x: Float32Array, sr: number): Chroma {
  const frames = Math.max(0, Math.floor((x.length - CHROMA_N) / CHROMA_HOP) + 1);
  const win = new Float64Array(CHROMA_N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (CHROMA_N - 1)));
  const re = new Float64Array(CHROMA_N);
  const im = new Float64Array(CHROMA_N);
  const mag = new Float64Array(CHROMA_N / 2);
  const binHz = sr / CHROMA_N;
  const kLo = Math.max(2, Math.floor(40 / binHz));
  const kHi = Math.min(CHROMA_N / 2 - 2, Math.ceil(2000 / binHz));
  const treble: Float64Array[] = [];
  const bass: Float64Array[] = [];
  const energy: number[] = [];
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < CHROMA_N; i++) {
      re[i] = x[f * CHROMA_HOP + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = kLo - 1; k <= kHi + 1; k++) mag[k] = Math.hypot(re[k], im[k]);
    const t = new Float64Array(12);
    const b = new Float64Array(12);
    for (let k = kLo; k <= kHi; k++) {
      if (mag[k] <= mag[k - 1] || mag[k] < mag[k + 1]) continue;
      // Where the peak really is, from the shape of its top (parabola through log magnitudes).
      const l = Math.log(mag[k - 1] + 1e-12);
      const c = Math.log(mag[k] + 1e-12);
      const r = Math.log(mag[k + 1] + 1e-12);
      const shift = l - 2 * c + r !== 0 ? (0.5 * (l - r)) / (l - 2 * c + r) : 0;
      const hz = (k + shift) * binHz;
      if (hz < 40 || hz > 2000) continue;
      const pc = ((Math.round(69 + 12 * Math.log2(hz / 440)) % 12) + 12) % 12;
      if (hz < 160) b[pc] += mag[k];
      if (hz >= 130) t[pc] += mag[k];
    }
    let e = 0;
    for (const v of t) e += v * v;
    energy.push(Math.sqrt(e));
    const norm = Math.sqrt(e) || 1;
    treble.push(t.map((v) => v / norm));
    const top = Math.max(...b) || 1;
    bass.push(b.map((v) => v / top));
  }
  return { rate: sr / CHROMA_HOP, treble, bass, energy };
}

/** How well each of the 24 chords explains a moment's notes: the triad's share, plus a little for its root in the bass. */
function chordScores(treble: Float64Array, bass: Float64Array): number[] {
  return CHORDS.map((c) => {
    let s = 0;
    for (const pc of chordTones(c)) s += treble[pc];
    return s / Math.sqrt(3) + 0.25 * bass[c.root];
  });
}

/**
 * The likeliest chord at each frame, held steady unless a change is clearly
 * better (Viterbi with a cost for changing). Null where it is near-silent.
 */
function chordPath(raw: Chroma): (number | null)[] {
  const n = raw.treble.length;
  if (!n) return [];
  const loud = [...raw.energy].sort((a, b) => a - b)[Math.floor(n * 0.9)] || 1;
  // Over about a second, not one frame: arpeggios and melodies play a chord one note at a
  // time, so only a window long enough to hold several of them shows the whole chord.
  const span = Math.max(1, Math.round(raw.rate * 0.45));
  const smooth = (rows: Float64Array[], weight: (f: number) => number, unit: boolean): Float64Array[] =>
    rows.map((_, f) => {
      const sum = new Float64Array(12);
      for (let g = Math.max(0, f - span); g <= Math.min(n - 1, f + span); g++) for (let k = 0; k < 12; k++) sum[k] += rows[g][k] * weight(g);
      const norm = unit ? Math.hypot(...sum) || 1 : Math.max(...sum) || 1;
      return sum.map((v) => v / norm);
    });
  const ch = { ...raw, treble: smooth(raw.treble, (g) => raw.energy[g], true), bass: smooth(raw.bass, () => 1, false) };
  const CHANGE = 0.5;
  let cost = new Array(24).fill(0);
  const back: Int8Array[] = [];
  for (let f = 0; f < n; f++) {
    const scores = chordScores(ch.treble[f], ch.bass[f]);
    const next = new Array(24);
    const from = new Int8Array(24);
    let bestPrev = 0;
    for (let c = 1; c < 24; c++) if (cost[c] < cost[bestPrev]) bestPrev = c;
    for (let c = 0; c < 24; c++) {
      const stay = cost[c];
      const move = cost[bestPrev] + CHANGE;
      from[c] = stay <= move ? c : bestPrev;
      next[c] = Math.min(stay, move) - scores[c];
    }
    back.push(from);
    cost = next;
  }
  let c = 0;
  for (let i = 1; i < 24; i++) if (cost[i] < cost[c]) c = i;
  const path: (number | null)[] = new Array(n);
  for (let f = n - 1; f >= 0; f--) {
    path[f] = ch.energy[f] < loud * 0.05 ? null : c;
    c = back[f][c];
  }
  return path;
}

/**
 * How long a chord lasts before the next may come, in seconds: the longest
 * step that (nearly) every change lands on, and where that grid starts.
 */
export function chordGrid(changes: number[]): { slot: number; phase: number } | null {
  if (changes.length < 3) return null;
  const fit = (d: number): { score: number; phase: number } => {
    let c = 0;
    let s = 0;
    for (const t of changes) {
      c += Math.cos((2 * Math.PI * t) / d);
      s += Math.sin((2 * Math.PI * t) / d);
    }
    const phase = ((((Math.atan2(s, c) / (2 * Math.PI)) * d) % d) + d) % d;
    return { score: Math.hypot(c, s) / changes.length, phase };
  };
  // Longest first: a grid at half the true slot fits every change too, so the longest good one wins.
  for (let d = 6; d >= 0.3; d *= 0.99) {
    if (fit(d).score < 0.8) continue;
    // That is the first grid loose enough to pass; the true one fits best, close by.
    let best = d;
    for (let e = d * 0.9; e <= d * 1.1; e *= 1.002) if (fit(e).score > fit(best).score) best = e;
    return { slot: best, phase: fit(best).phase };
  }
  return null;
}

/**
 * The chords, if this is chordal music: a chord per slot from where the
 * changes land, the loop it repeats, and how sure (the triads' typical fit).
 */
function hearChords(
  x: Float32Array,
  sr: number,
): { slot: number; phase: number; chords: Chord[]; fit: number; balance: number; bassNotes: (number | null)[]; split: number } | null {
  const ch = chromagram(x, sr);
  const path = chordPath(ch);
  const changes: number[] = [];
  for (let f = 1; f < path.length; f++) {
    if (path[f] === null || path[f - 1] === null || path[f] === path[f - 1]) continue;
    const t = (f * CHROMA_HOP + CHROMA_N / 2) / sr;
    // A quick back-and-forth is one change, not two.
    if (!changes.length || t - changes[changes.length - 1] > 0.3) changes.push(t);
  }
  const grid = chordGrid(changes);
  if (!grid) return null;
  // A chord per slot: the notes summed over the slot, matched again as a whole.
  const chords: Chord[] = [];
  const fits: number[] = [];
  const balances: number[] = [];
  const at = (t: number): number => Math.round((t * sr - CHROMA_N / 2) / CHROMA_HOP);
  for (let t = grid.phase; t + grid.slot <= x.length / sr; t += grid.slot) {
    const tr = new Float64Array(12);
    const bs = new Float64Array(12);
    for (let f = Math.max(0, at(t)); f < Math.min(ch.treble.length, at(t + grid.slot)); f++) {
      for (let k = 0; k < 12; k++) {
        tr[k] += ch.treble[f][k] * ch.energy[f];
        bs[k] += ch.bass[f][k];
      }
    }
    const tn = Math.hypot(...tr) || 1;
    const bn = Math.max(...bs) || 1;
    const scores = chordScores(tr.map((v) => v / tn), bs.map((v) => v / bn));
    let best = 0;
    for (let c = 1; c < 24; c++) if (scores[c] > scores[best]) best = c;
    chords.push(CHORDS[best]);
    // The triad's own share of the notes, without the bass bonus: 1 is a pure triad, ~0.58 one lone note.
    let share = 0;
    for (const pc of chordTones(CHORDS[best])) share += tr[pc] / tn;
    fits.push(share / Math.sqrt(3));
    // How evenly the three notes sound. A real chord's are close; one note's overtones
    // also land on a root, fifth and major third, but the third (the fifth harmonic) is faint.
    const levels = chordTones(CHORDS[best]).map((pc) => tr[pc]);
    balances.push(Math.min(...levels) / (Math.max(...levels) || 1));
  }
  if (chords.length < 4) return null;
  // The bass moves more often than the chords, often twice a chord: its loudest note per part-slot.
  const split = grid.slot >= 1.5 ? 2 : 1;
  const part = grid.slot / split;
  const bassNotes: (number | null)[] = [];
  const bassLevel = ch.bass.map((b) => Math.max(...b));
  for (let i = 0; i < chords.length * split; i++) {
    const t = grid.phase + i * part;
    const sum = new Float64Array(12);
    for (let f = Math.max(0, at(t)); f < Math.min(ch.bass.length, at(t + part)); f++) for (let k = 0; k < 12; k++) sum[k] += ch.bass[f][k] * ch.energy[f];
    let pc = 0;
    for (let k = 1; k < 12; k++) if (sum[k] > sum[pc]) pc = k;
    bassNotes.push(sum[pc] > 0 && bassLevel.length ? pc : null);
  }
  return { ...grid, chords, fit: median(fits), balance: median(balances), bassNotes, split };
}

/** The shortest period (up to 16) the sequence repeats at, if it repeats well; else up to 16 of it. */
export function chordLoop(seq: string[]): number {
  for (let p = 2; p <= Math.min(16, Math.floor(seq.length / 2)); p++) {
    let same = 0;
    let n = 0;
    for (let i = 0; i + p < seq.length; i++) {
      n++;
      if (seq[i] === seq[i + p]) same++;
    }
    if (n && same / n >= 0.8) return p;
  }
  return Math.min(16, seq.length);
}

/**
 * Chords as voices: a bass on the roots, and three pad voices that each take
 * one note of every chord, moving to whichever note of the next chord is
 * nearest (as a player's hands would). Semitones above `tonic` in each voice's
 * own octave.
 */
export function voiceChords(chords: Chord[], tonic: number): { bass: number[]; pads: number[][] } {
  const rel = (pc: number): number => (((pc - tonic) % 12) + 12) % 12;
  const bass = chords.map((c) => rel(c.root));
  // Start in close position around a fifth above the base, then lead each voice to its nearest chord note.
  let voices = chordTones(chords[0]).map((pc) => rel(pc) + (rel(pc) < 5 ? 12 : 0)).sort((a, b) => a - b);
  const pads: number[][] = [[], [], []];
  for (const c of chords) {
    const tones = chordTones(c).map(rel);
    // Try every way of handing the three notes to the three voices; keep the least movement.
    let best: number[] = voices;
    let bestMove = Infinity;
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const next = order.map((o, v) => {
        const pc = tones[o];
        // The octave of this note nearest the voice's last one, kept inside two octaves.
        let n = pc + 12 * Math.round((voices[v] - pc) / 12);
        if (n < 0) n += 12;
        if (n > 24) n -= 12;
        return n;
      });
      const move = next.reduce((m, n, v) => m + Math.abs(n - voices[v]), 0);
      if (move < bestMove) {
        bestMove = move;
        best = next;
      }
    }
    voices = best;
    best.forEach((n, v) => pads[v].push(n));
  }
  return { bass, pads };
}

// --- drums ---------------------------------------------------------------------------
//
// Drums are heard band by band (kick low, snare in the middle, hats up top),
// folded onto one bar of sixteen steps and averaged over every bar, so the
// pattern shows through the noise of any one bar. Each pattern is then written
// as one or two pulses: a rate and a shift into its period (a kick on one and
// three is one pulse at half the beat rate; a snare on two and four is the same
// pulse shifted by half).

/** One pulse of a drum pattern. */
export interface Hit {
  rate: number;
  shift: number;
}

export interface Drum {
  hits: Hit[];
  decay: number;
  gain: number;
  /** The kick's pitch, the snare's band, the hats' cutoff. */
  hz: number;
}

/**
 * The beat (beats per second) and where one falls, from an onset envelope:
 * its strongest regular period between 60 and 180 per minute, leaning toward
 * the 100 to 130 that most music sits in. Null when nothing repeats.
 */
export function findBeat(env: Float32Array, frameRate: number): { bps: number; phase: number } | null {
  const n = env.length;
  let mean = 0;
  for (const v of env) mean += v;
  mean /= Math.max(1, n);
  const x = Array.from(env, (v) => v - mean);
  const lag0 = x.reduce((a, v) => a + v * v, 0);
  if (lag0 <= 0) return null;
  const acf = (lag: number): number => {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
    return s / lag0;
  };
  const lo = Math.floor((frameRate * 60) / 180);
  const hi = Math.min(n - 2, Math.ceil((frameRate * 60) / 60));
  let best = -1;
  let bestScore = -Infinity;
  const values: number[] = [];
  for (let lag = lo - 1; lag <= hi + 1; lag++) values[lag] = acf(lag);
  for (let lag = lo; lag <= hi; lag++) {
    const bpm = (60 * frameRate) / lag;
    const lean = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.7) ** 2);
    const score = values[lag] * lean;
    if (values[lag] >= values[lag - 1] && values[lag] >= values[lag + 1] && score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  if (best < 0 || values[best] < 0.08) return null;
  const a = values[best - 1];
  const b = values[best];
  const c = values[best + 1];
  const lag = best + (a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0);
  // Where the beats fall: the offset whose comb of beats collects the most onset.
  let phase = 0;
  let most = -Infinity;
  for (let p = 0; p < lag; p++) {
    let sum = 0;
    for (let t = p; t < n; t += lag) sum += env[Math.round(t)] ?? 0;
    if (sum > most) {
      most = sum;
      phase = p;
    }
  }
  return { bps: frameRate / lag, phase: phase / frameRate };
}

/** How strongly a band hits at each sixteenth of a bar, averaged over every bar from `start`. 0..1. */
export function foldBar(env: Float32Array, toFrame: (t: number) => number, start: number, bps: number, seconds: number): number[] {
  const step = 1 / (4 * bps);
  const sums = new Array(16).fill(0);
  const counts = new Array(16).fill(0);
  for (let i = 0; start + i * step < seconds; i++) {
    const f = toFrame(start + i * step);
    if (f < 1 || f + 1 >= env.length) continue;
    sums[i % 16] += Math.max(env[f - 1], env[f], env[f + 1]);
    counts[i % 16]++;
  }
  const avg = sums.map((v, i) => (counts[i] ? v / counts[i] : 0));
  const top = Math.max(...avg) || 1;
  return avg.map((v) => v / top);
}

/**
 * A bar pattern as one or two pulses: each the period (in sixteenths: a bar,
 * half, a beat, an eighth, a sixteenth) and offset that land on the most
 * strong steps and fewest weak ones.
 */
export function pulsesFor(strength: number[], bps: number, most = 2): Hit[] {
  // Strong: well above the quietest steps, or every step when they all hit alike (straight sixteenths).
  const sorted = [...strength].sort((a, b) => a - b);
  const floor = sorted[3];
  const strong = strength.map((v) => v >= 0.55 && (v - floor >= 0.25 || floor >= 0.55));
  const covered = new Array(16).fill(false);
  const hits: Hit[] = [];
  for (let round = 0; round < most; round++) {
    let best: { period: number; offset: number; score: number } | null = null;
    for (const period of [16, 8, 4, 2, 1]) {
      for (let offset = 0; offset < period; offset++) {
        let score = 0;
        let good = 0;
        let count = 0;
        for (let i = offset; i < 16; i += period) {
          count++;
          if (strong[i]) {
            good++;
            if (!covered[i]) score += 1;
          } else score -= 1.2;
        }
        // Every hit of a pulse sounds, so most of them must be real.
        if (good / count < 0.75 || score <= 0) continue;
        if (!best || score > best.score || (score === best.score && period > best.period)) best = { period, offset, score };
      }
    }
    if (!best) break;
    for (let i = best.offset; i < 16; i += best.period) covered[i] = true;
    hits.push({ rate: (4 * bps) / best.period, shift: best.offset / best.period });
  }
  return hits;
}

// --- the whole trace ---------------------------------------------------------------

/** Listens to a mono signal and describes it in nodewaves terms. */
/** The shortest loop (1 to 16 steps) a sequence keeps repeating, nearly note for note; null if none. */
export function repeatLength(seq: (number | null)[]): number | null {
  for (let len = 1; len <= STEP_SLOTS; len++) {
    if (seq.length < len * 1.5 + 1) break;
    let same = 0;
    let n = 0;
    for (let i = 0; i + len < seq.length; i++) {
      const a = seq[i];
      const b = seq[i + len];
      if (a === null || b === null) continue;
      n++;
      if (Math.abs(a - b) < 0.6) same++;
    }
    if (n >= len && same / n >= 0.85) return len;
  }
  return null;
}

/** One loop of a part: each step the note heard there most often, round after round. */
function loopOf(seq: (number | null)[], len: number): (number | null)[] {
  return Array.from({ length: len }, (_, p) => {
    const heard: number[] = [];
    for (let i = p; i < seq.length; i += len) if (seq[i] !== null) heard.push(Math.round(seq[i]!));
    if (!heard.length) return null;
    const counts = new Map<number, number>();
    for (const m of heard) counts.set(m, (counts.get(m) ?? 0) + 1);
    return [...counts.entries()].reduce((b, e) => (e[1] > b[1] ? e : b))[0];
  });
}

/** A sine's share of each waveform's peak that sits in its fundamental. */
const FUNDAMENTAL: Record<Wave, number> = { sine: 1, triangle: 8 / Math.PI ** 2, square: 4 / Math.PI, saw: 2 / Math.PI };

/**
 * A part heard note by note, as a line: its loop on its own pace, lined up so
 * its first step falls at `start` (a part starting between steps gets its pulse
 * shifted), its waveform from its harmonics, and how fast its notes fade.
 */
function lineFromVoice(v: Voice, root: number, start: number, spec: Spectra): Line {
  const period = 1 / v.rate;
  const seq = v.slots.map((m) => (m === null ? null : Math.round(m)));
  const len = repeatLength(seq) ?? Math.min(STEP_SLOTS, seq.length);
  const loop = fillGaps(loopOf(seq, len));
  const notes = v.chosen.filter((n): n is NonNullable<typeof n> => !!n);
  const profile = Array.from({ length: 8 }, (_, h) => median(notes.map((n) => n.harmonics[h] ?? 0)));
  // Tones between the harmonics (half way from one to the next) mean one oscillator bending another:
  // a modulator at 1.5, 2.5 or 3.5 times the pitch puts them one ratio either side of the note.
  const halves = Array.from({ length: 5 }, (_, h) => median(notes.map((n) => n.halves[h] ?? 0)));
  let fm: Line['fm'];
  if (notes.length >= 4) {
    // Each ratio's first pair of side tones, as slots in `halves` (0.5, 1.5, 2.5, 3.5, 4.5).
    const pairs: [number, number, number][] = [
      [1.5, 0, 2],
      [2.5, 1, 3],
      [3.5, 2, 4],
    ];
    const best = pairs.map(([ratio, lo, hi]) => ({ ratio, side: (halves[lo] + halves[hi]) / 2, both: Math.min(halves[lo], halves[hi]) })).reduce((b, c) => (c.side > b.side ? c : b));
    // Both side tones clearly there. Their level over the note's own is about half the bend, in the
    // modulator's own terms; the bend is set as a share of the note's pitch.
    if (best.both > 0.08 && best.side > 0.15) fm = { ratio: best.ratio, depth: clamp(2 * best.side * best.ratio, 0.2, 3) };
  }
  // Heard alone, such a bell is often taken an octave low, as its lower side tone (half the note) passes
  // for the fundamental. The giveaway: the true note (2nd harmonic) is the strongest, the 3rd and 6th
  // are missing, and the upper side tone (the 5th) is there. Read it an octave up, as a 1.5 bell.
  let lift = 0;
  const [, h2 = 0, h3 = 0, , h5 = 0, h6 = 0] = profile;
  if (!fm && notes.length >= 4 && h2 >= 1 && h3 < 0.2 * h2 && h6 < 0.2 * h2 && h5 > 0.08 * h2) {
    lift = 12;
    fm = { ratio: 1.5, depth: clamp((2 * 1.5 * (1 + h5)) / 2 / h2, 0.2, 3) };
  }
  const wave = fm ? 'sine' : notes.length >= 3 ? guessWave(profile) : 'triangle';
  // How fast each note fades at its fundamental, until the part's next note.
  const taus: number[] = [];
  const reach = Math.max(3, Math.round(Math.min(period * 0.9, 0.5) * spec.rate));
  for (const n of notes) {
    const hz = midiToHz(n.midi);
    const f0 = Math.round((n.t * spec.rate * HOP - N / 2) / HOP) + 1;
    if (hz / spec.binHz < 2 || f0 < 0 || f0 + reach >= spec.mags.length) continue;
    // Its first few harmonics together: a bell's tone moves between them as it fades.
    const db: number[] = [];
    for (let f = f0; f <= f0 + reach; f++) {
      let e = 0;
      for (let h = 1; h <= 6; h++) {
        const k = Math.round((h * hz) / spec.binHz);
        if (k >= 1 && k < N / 2 - 1) e += Math.max(spec.mags[f][k - 1], spec.mags[f][k], spec.mags[f][k + 1]) ** 2;
      }
      db.push(10 * Math.log10(e + 1e-12));
    }
    let peak = 0;
    for (let i = 1; i < Math.min(4, db.length); i++) if (db[i] > db[peak]) peak = i;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let c = 0;
    // The first fall only: later, the room's tail and the echo hold the level up.
    for (let i = peak; i < Math.min(db.length, peak + Math.round(0.15 * spec.rate)); i++) {
      const t = (i - peak) / spec.rate;
      sx += t;
      sy += db[i];
      sxx += t * t;
      sxy += t * db[i];
      c++;
    }
    const slope = c > 2 ? (c * sxy - sx * sy) / (c * sxx - sx * sx) : 0;
    // Amplitude falls as e^(-t / tau): 8.69 dB per time constant.
    taus.push(slope < -1 ? 8.686 / -slope : Infinity);
  }
  const tau = taus.length ? median(taus) : Infinity;
  const pluck = tau < period * 1.5 ? clamp(tau, 0.01, 2) : null;
  // Where its notes fall against the shared grid: whole steps rotate the loop, and a plucked
  // part's pulse shifts by the rest; a held part's notes change on the nearest step instead.
  const d = (v.phase - start) * v.rate;
  const whole = pluck !== null ? Math.floor(d + 1e-6) : Math.round(d);
  const shift = clamp(d - whole, 0, 0.99);
  const low = Math.min(...loop) + lift;
  let baseMidi = Math.floor(low) - ((((Math.floor(low) - root) % 12) + 12) % 12);
  if (low - baseMidi > 11.5) baseMidi += 12;
  const rotated = Array.from({ length: len }, (_, k) => loop[(((k - whole) % len) + len) % len] + lift - baseMidi);
  const { scale, steps: written } = writeSteps(rotated);
  // Its loudness: the fundamental's amplitude, back to the waveform's peak; a plucked note had faded some by the time it was measured.
  const window = 4096 / 44100;
  const held = pluck === null ? 1 : (pluck / window) * (1 - Math.exp(-window / pluck));
  // Read an octave up, its loudness is the true note's, not the side tone's it was first taken for.
  const level = median(notes.map((n) => n.level)) * (lift ? h2 : 1);
  return {
    wave,
    base: midiToHz(baseMidi),
    steps: Array.from({ length: STEP_SLOTS }, (_, i) => written[i % len] ?? 0),
    length: len,
    pluck,
    cutoff: !fm && profile.length ? guessCutoff(wave, profile, midiToHz(baseMidi) * 2) : null,
    ...(fm ? { fm } : {}),
    gain: clamp(level / FUNDAMENTAL[wave] / held, 0.02, 1),
    scale,
    rate: v.rate,
    hits: pluck !== null ? [{ rate: v.rate, shift }] : undefined,
  };
}

export function traceAudio(input: Float32Array, sr: number): TraceResult {
  const x = input.length > sr * TRACE_SECONDS ? input.subarray(0, Math.floor(sr * TRACE_SECONDS)) : input;
  const spec = spectra(x, sr);
  const onsets = pickOnsets(spec.flux, spec.rate);
  // How often notes come: the melody's step rate, before it is locked to the beat.
  const heardRate = pulseRate(spec.flux, spec.rate) ?? 2;

  // Melody above the bass, and bass on its own, each on a lighter signal.
  const leadFactor = Math.max(1, Math.floor(sr / 11025));
  const leadSr = sr / leadFactor;
  // Steeply above the bass, so its overtones do not muddle the melody.
  const leadSig = decimate(biquad(biquad(x, sr, 'high', 190), sr, 'high', 190), sr, leadFactor, 2200);
  const leadAll = trackPitch(leadSig, leadSr, 190, 1800, 1024, 256);
  const lead = leadAll.filter((p) => p.conf > 0.6);
  const bassFactor = Math.max(1, Math.floor(sr / 2756));
  const bassSr = sr / bassFactor;
  // Bass register only (up to about F#3), so a melody's low notes are not heard as a second part.
  const bassSig = decimate(x, sr, bassFactor, 200);
  const bassAll = trackPitch(bassSig, bassSr, 30, 180, 256, 64);
  const bass = bassAll.filter((p) => p.conf > 0.6);

  // Wind, rain, surf: a steady bed rather than separate hits, and whatever
  // pitch it seems to have glides through every point between notes instead
  // of sitting on a tuning grid. Notes would be a wrong guess here (wind's
  // whistle heard as a tune), so it becomes a texture.
  const tex = hearTexture(spec);
  const tuned = (ps: PitchFrame[]): number => (ps.length >= 8 ? inTune(ps) : 0);
  const textured = tex.held > 0.6 && tuned(lead) < 0.3 && tuned(bass) < 0.3;

  // Chords: when the notes heard at each moment are mostly triads, and they change.
  const heardChords = textured ? null : hearChords(x, sr);
  const chordal =
    heardChords && heardChords.fit >= 0.72 && heardChords.balance >= 0.3 && new Set(heardChords.chords.map(chordName)).size >= 2 ? heardChords : null;
  const chordLoopLength = chordal ? chordLoop(chordal.chords.map(chordName)) : 0;
  const loopChords = chordal ? chordal.chords.slice(0, chordLoopLength) : [];
  // The key's home: the chord the music comes back to most. On a tie, a minor chord: a minor
  // chord beside the major chord a fifth above it (A minor and E) is a minor key's home and its pull.
  const tonic = chordal
    ? (() => {
        const weight = (c: Chord): number => loopChords.filter((x) => x.root === c.root && x.minor === c.minor).length + (c.minor ? 0.5 : 0);
        return loopChords.reduce((best, c) => (weight(c) > weight(best) ? c : best), loopChords[0]).root;
      })()
    : null;

  const root = tonic ?? findRoot([...lead, ...bass].map((p) => p.midi));
  // Line the beats up with the first thing heard. A frame's flux peaks when its window is centred on the change.
  // With chords, with the first chord change instead, so chords land on the sketch's grid.
  const onsetTime = (f: number): number => (f * HOP + N / 2) / sr;
  const toFrame = (t: number): number => Math.round((t * sr - N / 2) / HOP);
  const seconds = x.length / sr;

  // How loud each band is, for balancing the layers.
  const avgDb = (a: Float32Array): number => {
    let s = 0;
    for (const v of a) s += 10 ** (v / 10);
    return 10 * Math.log10(s / Math.max(1, a.length) + 1e-12);
  };
  const lowLevel = avgDb(spec.lowDb);
  const midLevel = avgDb(spec.midDb);
  const highLevel = avgDb(spec.highDb);
  const loudest = Math.max(lowLevel, midLevel, highLevel);
  /**
   * How loud a band is, as the RMS of the waveform it would be on its own (Parseval, Hann),
   * at some frames, or over the louder half of the sound when none are given. Starting
   * levels for each part come from here, so the parts begin balanced as the recording is.
   */
  const bandRms = (from: number, to: number, frames?: number[]): number => {
    const k0 = Math.max(1, Math.round(from / spec.binHz));
    const k1 = Math.min(N / 2, Math.round(to / spec.binHz));
    const at =
      frames ??
      (() => {
        const all = spec.midDb.map((m, i) => 10 * Math.log10(10 ** (spec.lowDb[i] / 10) + 10 ** (m / 10) + 10 ** (spec.highDb[i] / 10)));
        const mid = [...all].sort((a, b) => a - b)[all.length >> 1];
        return Array.from(all.keys()).filter((i) => all[i] >= mid);
      })();
    let sum = 0;
    for (const f of at) for (let k = k0; k < k1; k++) sum += spec.mags[f][k] ** 2;
    return Math.sqrt((2 * sum) / Math.max(1, at.length) / (N * N * 0.375));
  };

  // The beat, from every onset; locked to the chords' grid when the two agree on a
  // whole power of two of beats per chord. The melody's steps then sit on the beat
  // too (a half, one, two or four to a beat) when they are close to it.
  const found = textured ? null : findBeat(spec.flux, spec.rate);
  let bps = found ? (Math.abs(Math.log(snapRate(found.bps) / found.bps)) < 0.03 ? snapRate(found.bps) : found.bps) : null;
  let chordSlot = chordal?.slot ?? 0;
  if (bps && chordal) {
    const per = chordal.slot * bps;
    const whole = 2 ** Math.round(Math.log2(per));
    if (Math.abs(per / whole - 1) < 0.12) {
      bps = whole / chordal.slot;
      chordSlot = chordal.slot;
    }
  }
  const lockTo = (r: number, b: number): number => {
    const near = [0.5, 1, 2, 4, 8].map((k) => b * k).reduce((best, c) => (Math.abs(Math.log(c / r)) < Math.abs(Math.log(best / r)) ? c : best));
    return Math.abs(Math.log(near / heardRate)) < 0.08 ? near : r;
  };
  const rate = bps ? lockTo(heardRate, bps) : heardRate;
  const beat = 1 / rate;

  let start = chordal
    ? chordal.phase
    : found
      ? found.phase + N / 2 / sr
      : onsets.length
        ? Math.max(0, onsetTime(onsets[0]) - 0.01)
        : (lead[0]?.t ?? bass[0]?.t ?? 0);

  // Drums: each band's hits folded onto a bar, written as pulses. A band counts as a
  // drum only where its hits are its own: at a kick, most of the jump in energy is
  // down low; at a snare, in the middle more than up top; at hats, up top.
  const drums: NonNullable<TraceResult['drums']> = { kick: null, snare: null, hats: null };
  if (bps) {
    const fold = (env: Float32Array): number[] => foldBar(env, toFrame, start, bps!, seconds);
    let kickFold = fold(spec.lowFlux);
    const strongFrames = (strength: number[], skip: Set<number> = new Set()): number[] => {
      const out: number[] = [];
      for (let i = 0; start + i / (4 * bps!) < seconds; i++) if (strength[i % 16] >= 0.55 && !skip.has(i % 16)) out.push(toFrame(start + i / (4 * bps!)));
      return out.filter((f) => f >= 2 && f < spec.mags.length);
    };
    // Share of the rise in energy at these frames that falls between two frequencies.
    const jumpShare = (frames: number[], from: number, to: number): number => {
      let band = 0;
      let all = 0;
      const k0 = Math.round(from / spec.binHz);
      const k1 = Math.round(to / spec.binHz);
      for (const f of frames) {
        const now = spec.mags[f];
        const before = spec.mags[f - 2];
        for (let k = 1; k < now.length; k++) {
          const rise = Math.max(0, now[k] * now[k] - before[k] * before[k]);
          all += rise;
          if (k >= k0 && k < k1) band += rise;
        }
      }
      return all > 0 ? band / all : 0;
    };
    const decayOf = (levels: Float32Array, frames: number[], longest: number): number =>
      clamp(fadeTime(levels, frames, spec.rate, longest / 1.5) / Math.log(4), 0.01, longest);

    let kickHits = pulsesFor(kickFold, bps);
    let kickFrames = strongFrames(kickFold);
    const isKick = kickHits.length > 0 && kickFrames.length >= 4 && jumpShare(kickFrames, 20, 150) >= 0.3;
    // Without chords to mark the bar, a real kick does: the bar starts where it lands hardest.
    if (isKick && !chordal) {
      const rot = [0, 4, 8, 12].reduce((b, r) => (kickFold[r] > kickFold[b] ? r : b), 0);
      if (rot) {
        start += rot / (4 * bps);
        kickFold = fold(spec.lowFlux);
        kickHits = pulsesFor(kickFold, bps);
        kickFrames = strongFrames(kickFold);
      }
    }
    if (isKick && kickHits.length) {
      // Its pitch: the strongest low bin at its hits.
      const sum = new Float64Array(Math.round(150 / spec.binHz));
      for (const f of kickFrames) for (let k = 1; k < sum.length; k++) sum[k] += spec.mags[f][k];
      let peak = Math.max(1, Math.round(40 / spec.binHz));
      for (let k = peak; k < sum.length; k++) if (sum[k] > sum[peak]) peak = k;
      // A kick is short: its band also holds the bass's held notes, which would make it ring.
      // As loud as the low band is at its hits (a sine's peak is its RMS times root two).
      drums.kick = {
        hits: kickHits,
        decay: Math.min(0.12, decayOf(spec.lowDb, kickFrames, 0.4)),
        gain: clamp(bandRms(20, 150, kickFrames) * Math.SQRT2, 0.02, 2),
        hz: clamp(peak * spec.binHz, 40, 120),
      };
    }
    const snareFold = fold(spec.midFlux);
    const snareHits = pulsesFor(snareFold, bps);
    const snareFrames = strongFrames(snareFold);
    // A third of the jump in the middle: well above white noise (a fifth), as a snare's body puts it,
    // even though its wires reach high too.
    if (snareHits.length && snareFrames.length >= 4 && jumpShare(snareFrames, 200, 5000) >= 0.35) {
      // As loud as the rise in its band at its hits, through a bandpass passing about 3 kHz of noise.
      const rise = Math.max(0, bandRms(200, 5000, snareFrames) - bandRms(200, 5000));
      drums.snare = { hits: snareHits, decay: decayOf(spec.midDb, snareFrames, 0.3), gain: clamp(rise / noiseThrough(3100, sr), 0.02, 4), hz: 1800 };
    }
    // Up top, a snare (or kick) drowns the hats where they coincide: judge those steps by their
    // neighbours an eighth either side instead, then scale again.
    const claimed = new Set<number>();
    if (drums.kick) kickFold.forEach((v, i) => v >= 0.55 && claimed.add(i));
    if (drums.snare) snareFold.forEach((v, i) => v >= 0.55 && claimed.add(i));
    const rawHats = fold(spec.highFlux);
    const cleared = rawHats.map((v, i) => (claimed.has(i) ? (rawHats[(i + 14) % 16] + rawHats[(i + 2) % 16]) / 2 : v));
    const hatTop = Math.max(...cleared) || 1;
    const hatFold = cleared.map((v) => v / hatTop);
    const hatHits = pulsesFor(hatFold, bps);
    const hatFrames = strongFrames(hatFold, claimed);
    if (hatHits.length && hatFrames.length >= 4 && jumpShare(hatFrames, 5000, 20000) >= 0.2 && highLevel > loudest - 30) {
      const rise = Math.max(0, bandRms(5000, 16000, hatFrames) - bandRms(5000, 16000));
      drums.hats = { hits: hatHits, decay: decayOf(spec.highDb, hatFrames, 0.2), gain: clamp(rise / noiseThrough(sr / 2 - 7000, sr), 0.02, 4), hz: 7000 };
    }
  }
  const beats = Math.min(STEP_SLOTS * 3, Math.floor((x.length / sr - start) / beat));

  const leadFade = fadeTime(spec.midDb, onsets, spec.rate, beat);
  const bassFade = fadeTime(spec.lowDb, onsets, spec.rate, beat);


  // Parts heard note by note: several melodies, each at its own pace, and an echo heard as one.
  let parts: { lead: Line | null; bass: Line | null; voices: Line[]; echo: Echo | null; rate: number; root: number; starts: number[] } | null = null;
  if (!textured && !chordal) {
    const notes = dedupe(notesAt(x, sr, candidateOnsets(spec.flux, spec.rate, (f) => onsetTime(f) - 0.02)));
    const echo = findEcho(notes);
    const rates = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12];
    // Off the shared grid, the recording's own beat and its halves and doubles too.
    if (bps && snapRate(bps) !== bps) rates.push(...[0.5, 1, 2, 4].map((k) => bps! * k));
    const split = splitVoices(notes, rates, { relisten: listenNear(x, sr) });
    const heardNotes = notes.filter((n) => !n.echo).length;
    const placed = split.reduce((sum, v) => sum + v.notes.length, 0);
    if (split.length && placed >= heardNotes * 0.5) {
      const register = (v: Voice): number => median(v.slots.filter((m): m is number => m !== null));
      const lowest = split.reduce((b, v) => (register(v) < register(b) ? v : b));
      const bassVoice = split.length > 1 && register(lowest) < 52 ? lowest : null;
      const rest = split.filter((v) => v !== bassVoice);
      // The key from the notes themselves, which hear past what a single-line tracker misses.
      const key = findRoot(split.flatMap((v) => v.notes.map((n) => n.midi)));
      const lines = rest.map((v) => lineFromVoice(v, key, start, spec));
      const bassPart = bassVoice ? lineFromVoice(bassVoice, key, start, spec) : null;
      if (bassPart && bassPart.wave !== 'sine') bassPart.cutoff ??= clamp(bassPart.base * 6, 150, 900);
      parts = { lead: lines[0] ?? null, bass: bassPart, voices: lines.slice(1), echo, rate: rest[0]?.rate ?? bassVoice!.rate, root: key, starts: notes.map((n) => n.t) };
    }
  }

  let leadLine: Line | null = null;
  const leadBuilt = buildLine(lead, root, start, beat, beats);
  // Among chords, a single-note tracker mostly catches the top of each chord: keep a melody
  // only if it was heard clearly and actually moves.
  const leadMoves = leadBuilt && new Set(leadBuilt.steps.slice(0, leadBuilt.length)).size >= 3;
  if (leadBuilt && leadBuilt.heard > (chordal ? 0.5 : 0.25) && !textured && (!chordal || leadMoves)) {
    const profile = harmonicProfile(spec, lead);
    const wave = profile.length ? guessWave(profile) : 'triangle';
    const base = midiToHz(leadBuilt.baseMidi);
    leadLine = {
      wave,
      base,
      steps: leadBuilt.steps,
      length: leadBuilt.length,
      pluck: pluckFor(leadFade, beat),
      cutoff: profile.length ? guessCutoff(wave, profile, base * 2) : null,
      // Its share of the middle of the sound (a saw's RMS is its peak over root three).
      gain: clamp(bandRms(250, 2000) * Math.sqrt(3) * (chordal ? 0.6 : 1), 0.02, 1),
      scale: leadBuilt.scale,
    };
  }

  let bassLine: Line | null = null;
  const bassBuilt = buildLine(bass, root, start, beat, beats);
  // Keep the bass only if it is its own part, not the melody heard again lower down.
  const echoesLead = leadBuilt && bassBuilt && Math.abs(leadBuilt.baseMidi - bassBuilt.baseMidi) < 1 && leadBuilt.steps.join() === bassBuilt.steps.join();
  if (bassBuilt && bassBuilt.heard > 0.25 && !textured && !chordal && lowLevel > loudest - 18 && !echoesLead) {
    bassLine = {
      wave: 'saw',
      base: midiToHz(bassBuilt.baseMidi),
      steps: bassBuilt.steps,
      length: bassBuilt.length,
      pluck: pluckFor(bassFade, beat),
      cutoff: clamp(midiToHz(bassBuilt.baseMidi) * 6, 150, 900),
      gain: clamp(0.6 * 10 ** ((lowLevel - loudest) / 20), 0.15, 0.8),
      scale: bassBuilt.scale,
    };
  }

  // Chords as voices: a bass on the roots, three pads on the chord notes, a chord per slot.
  const pads: Line[] = [];
  if (chordal && tonic !== null) {
    // A chord per slot, on the beat's grid when it was locked to it.
    const chordRate = 1 / (chordSlot || chordal.slot);
    const voiced = voiceChords(loopChords, tonic);
    const fill = (loop: number[]): number[] => Array.from({ length: STEP_SLOTS }, (_, i) => loop[i % loop.length] ?? 0);
    // The bass: the note heard in the bass each part-slot (the chord's root where none is clear),
    // each in the octave nearest the last, so it walks rather than leaps.
    const heardBass = chordal.bassNotes.map((pc, i) => pc ?? chordal.chords[Math.floor(i / chordal.split)].root);
    const bassLoop = chordLoop(heardBass.map(String));
    let lastBass = (((heardBass[0] - tonic) % 12) + 12) % 12;
    const bassSemis = heardBass.slice(0, bassLoop).map((pc) => {
      const rel = (((pc - tonic) % 12) + 12) % 12;
      let n = rel + 12 * Math.round((lastBass - rel) / 12);
      while (n < 0) n += 12;
      while (n > 17) n -= 12;
      lastBass = n;
      return n;
    });
    const bassWritten = writeSteps(bassSemis);
    // The tonic in the octave from E1 up, and again from A2 up for the pads.
    const bassBase = midiToHz(28 + ((((tonic - 4) % 12) + 12) % 12));
    const padBase = midiToHz(45 + ((((tonic - 9) % 12) + 12) % 12));
    bassLine = {
      wave: 'saw',
      base: bassBase,
      steps: fill(bassWritten.steps),
      length: bassLoop,
      pluck: null,
      cutoff: clamp(bassBase * 5, 150, 700),
      // The low band's held notes, through a lowpass that keeps about half a saw's energy.
      gain: clamp(bandRms(40, 250) * Math.sqrt(3) * 1.4, 0.02, 1.5),
      scale: bassWritten.scale,
      rate: chordRate * chordal.split,
    };
    // The chords' own rhythm: when their notes start in a pattern across the bar, the voices play
    // that pattern; otherwise they hold.
    let padHits: Hit[] = [];
    let padDecay: number | null = null;
    if (bps) {
      const fold = foldBar(spec.toneFlux, toFrame, start, bps, seconds);
      padHits = pulsesFor(fold, bps);
      const frames: number[] = [];
      for (let i = 0; start + i / (4 * bps) < seconds; i++) if (fold[i % 16] >= 0.55) frames.push(toFrame(start + i / (4 * bps)));
      const fade = fadeTime(spec.midDb, frames.filter((f) => f >= 0 && f < spec.midDb.length), spec.rate, 1 / bps);
      // Plucked whenever the chords hit in a pattern; notes that ring on get a longer fade, up to a beat and a half.
      padDecay = padHits.length ? clamp(Math.min(fade, 1.5 / bps) / Math.log(4), 0.03, 1) : null;
    }
    for (const voice of voiced.pads) {
      const written = writeSteps(voice);
      // Saws through a lowpass the tuner can open: as bright as the record turns out to be.
      pads.push({
        wave: 'saw',
        base: padBase,
        steps: fill(written.steps),
        length: chordLoopLength,
        pluck: padDecay,
        hits: padDecay !== null ? padHits : undefined,
        cutoff: 2000,
        // Three voices share the middle of the sound between them.
        gain: clamp((bandRms(250, 2000) * Math.sqrt(3)) / Math.sqrt(3), 0.02, 1),
        scale: written.scale,
        rate: chordRate,
      });
    }
  }

  const all = new Float32Array(spec.midDb.length);
  for (let i = 0; i < all.length; i++) all[i] = 10 * Math.log10(10 ** (spec.lowDb[i] / 10) + 10 ** (spec.midDb[i] / 10) + 10 ** (spec.highDb[i] / 10));
  // A texture's own swells fool the tail measure, and its bands carry the room it was
  // recorded in already; give it a little air instead.
  const space = textured ? { size: 2, mix: 0.15 } : guessSpace(all, onsets, spec.rate);

  // A snare or hats whose every hit falls where a note starts (its echoes too) is only those notes' attacks heard again.
  if (parts) {
    const starts = parts.starts;
    const attacks = (d: Drum | null): boolean => {
      if (!d) return false;
      const times = d.hits.flatMap((h) => {
        const out: number[] = [];
        for (let k = 0; start + (k + h.shift) / h.rate < seconds - 0.1; k++) out.push(start + (k + h.shift) / h.rate);
        return out;
      });
      const onNote = times.filter((t) => starts.some((n) => Math.abs(n + 0.02 - t) < 0.05)).length;
      return times.length >= 4 && onNote >= times.length * 0.8;
    };
    if (attacks(drums.snare)) drums.snare = null;
    if (attacks(drums.hats)) drums.hats = null;
    const apart = (a: number, b: number): number => Math.min(Math.abs(a - b), 1 - Math.abs(a - b));
    // And the other way: a low part mostly on one note, plucked only with the kick, is the kick's own thump.
    const kick = drums.kick;
    const oneNote = (l: Line): boolean => {
      const loop = l.steps.slice(0, l.length);
      return Math.max(...loop.map((d) => loop.filter((e) => e === d).length)) >= loop.length * 0.7;
    };
    const thump = (l: Line | null): boolean =>
      !!l && !!kick && l.base < 200 && oneNote(l) && kick.hits.some((h) => Math.abs((l.rate ?? rate) - h.rate) < 1e-6 && apart(l.hits?.[0]?.shift ?? 0, h.shift) < 0.15);
    if (thump(parts.bass)) parts.bass = null;
    parts.voices = parts.voices.filter((l) => !thump(l));
    if (thump(parts.lead)) parts.lead = parts.voices.shift() ?? null;
  }
  return {
    start,
    rate: parts?.rate ?? rate,
    root: parts?.root ?? root,
    lead: parts ? parts.lead : leadLine,
    bass: parts ? parts.bass : bassLine,
    voices: parts?.voices ?? [],
    echo: parts?.echo ?? null,
    beat: bps,
    drums: drums.kick || drums.snare || drums.hats ? drums : null,
    space,
    wash: textured ? washFor(tex, spec, leadAll.filter((p) => p.conf > 0.5), sr) : null,
    pads,
    air: !textured && highLevel > loudest - 30 ? measureBank(spec, sr, 2500, Math.min(14000, sr * 0.45), 4, true) : null,
    chords: chordal ? loopChords.map(chordName) : null,
    confidence: textured ? 0 : (leadBuilt?.heard ?? bassBuilt?.heard ?? 0),
  };
}

// --- the patch -------------------------------------------------------------------

/**
 * A patch made from a trace: each part only if it was heard, laid out in tidy
 * rows that read left to right toward the speaker.
 */
export function buildTracePatch(trace: TraceResult): Patch {
  const patch = createPatch();
  const out = patch.nodes[0];
  out.x = 330;
  out.y = 0;
  const add = (type: NodeType, x: number, y: number, params: Record<string, number> = {}): string => {
    const node = makeNode(type, x, y);
    Object.assign(node.params, params);
    patch.nodes.push(node);
    return node.id;
  };
  const wire = (from: string, to: string, port: string): void => {
    patch.wires.push({ id: uid(), from, to, port });
  };
  const room = trace.space ? add('space', 170, -60, { size: trace.space.size, mix: trace.space.mix }) : out.id;
  if (trace.space) wire(room, out.id, 'input');
  // The melodies' echo, before the room, as a delay pedal would sit.
  const toOut = trace.echo ? add('echo', 20, -160, { time: trace.echo.time, feedback: trace.echo.feedback }) : room;
  if (trace.echo) wire(toOut, room, 'input');
  /** Folds nodes laid out where they are into one, sitting at their middle: one instrument, one circle. */
  const foldAs = (ids: string[], name: string): void => {
    const members = patch.nodes.filter((n) => ids.includes(n.id));
    if (members.length < 2) return;
    const x = members.reduce((sum, n) => sum + n.x, 0) / members.length;
    const y = members.reduce((sum, n) => sum + n.y, 0) / members.length;
    const group = { id: uid(), x, y, name };
    patch.groups.push(group);
    for (const n of members) {
      n.group = group.id;
      n.x -= x;
      n.y -= y;
    }
  };

  /** A line: steps playing an oscillator, maybe plucked, maybe darkened. Returns its nodes. */
  const line = (l: Line, y: number): string[] => {
    const rate = l.rate ?? trace.rate;
    const osc = add(l.wave, -270, y, { freq: l.base, gain: l.gain });
    const steps = add('steps', -420, y - 70, { rate, length: l.length });
    const made = [osc, steps];
    const node = patch.nodes.find((n) => n.id === steps)!;
    node.steps = [...l.steps];
    if (l.scale !== DEFAULT_SCALE) node.scale = l.scale;
    wire(steps, osc, 'freq');
    // A bell's second sine: it follows the same notes, a set ratio above, and bends the first.
    let bender: string | null = null;
    if (l.fm) {
      bender = add('sine', -270, y - 90, { freq: l.base * l.fm.ratio, gain: l.fm.depth });
      wire(steps, bender, 'freq');
      wire(bender, osc, 'freq');
      made.push(bender);
    }
    if (l.pluck !== null) {
      const hits = l.hits ?? [{ rate, shift: 0 }];
      hits.forEach((h, i) => {
        const pulse = add('pulse', -420 - i * 60, y + 50, { rate: h.rate, decay: l.pluck!, shift: h.shift });
        wire(pulse, osc, 'gain');
        // The clang fades with the note, as a struck bell's does.
        if (bender) wire(pulse, bender, 'gain');
        made.push(pulse);
      });
    }
    let last = osc;
    if (l.cutoff !== null) {
      last = add('lowpass', -120, y, { freq: l.cutoff, Q: 1 });
      wire(osc, last, 'input');
      made.push(last);
    }
    wire(last, y < 0 ? toOut : out.id, 'input');
    return made;
  };
  // Each instrument folds into one circle (open one to see how it is made): the melody,
  // the bass, the chords' three voices together, the drum kit, a texture's bank.
  // Named for what it is where that is known (the shelf's bell is built the same way), else for its role.
  if (trace.lead) foldAs(line(trace.lead, -120), trace.lead.fm ? 'bell' : 'melody');
  trace.voices.forEach((v, i) => foldAs(line(v, -320 - i * 200), v.fm ? (trace.lead?.fm ? `bell ${i + 2}` : 'bell') : i ? `melody ${i + 2}` : 'counter-melody'));
  if (trace.bass) foldAs(line(trace.bass, 110), 'bass');
  foldAs(trace.pads.flatMap((pad, i) => line(pad, -620 + i * 160)), 'chords');
  if (trace.drums) {
    // The kit, folded: a row per drum, its pulses on the left opening its voice.
    const kit = { id: uid(), x: -270, y: 400, name: 'drums' };
    patch.groups.push(kit);
    const inKit = (...ids: string[]): void => {
      for (const id of ids) patch.nodes.find((n) => n.id === id)!.group = kit.id;
    };
    const pulses = (d: Drum, y: number, into: string, ports: string[]): void => {
      d.hits.forEach((h, i) => {
        const p = add('pulse', -150, y + (i - (d.hits.length - 1) / 2) * 60, { rate: h.rate, decay: d.decay, shift: h.shift });
        inKit(p);
        for (const port of ports) wire(p, into, port);
      });
    };
    const { kick, snare, hats } = trace.drums;
    if (kick) {
      // A sine thump, its pitch dropping from an octave up as each hit fades.
      const body = add('sine', 0, -140, { freq: kick.hz, gain: kick.gain });
      inKit(body);
      pulses(kick, -140, body, ['gain', 'freq']);
      wire(body, out.id, 'input');
    }
    if (snare) {
      const noise = add('noise', 0, 0, { gain: snare.gain });
      const band = add('bandpass', 150, 0, { freq: snare.hz, Q: 0.9 });
      inKit(noise, band);
      pulses(snare, 0, noise, ['gain']);
      wire(noise, band, 'input');
      wire(band, out.id, 'input');
    }
    if (hats) {
      const noise = add('noise', 0, 140, { gain: hats.gain });
      const hp = add('highpass', 150, 140, { freq: hats.hz, Q: 0.8 });
      inKit(noise, hp);
      pulses(hats, 140, noise, ['gain']);
      wire(noise, hp, 'input');
      wire(hp, out.id, 'input');
    }
  }
  /**
   * A measured bank, folded away: a row per band, its contour driving the noise
   * that feeds its bandpasses. Two in a row fall away twice as steeply, so a
   * loud band does not spill into quiet neighbours. Returns the contours.
   */
  const bank = (b: Bank, name: string, x: number, y: number): string[] => {
    const fold = { id: uid(), x, y, name };
    patch.groups.push(fold);
    const drivers: string[] = [];
    b.bands.forEach((band, i) => {
      const row = (i - (b.bands.length - 1) / 2) * 90;
      const contour = add('contour', -150, row, { time: b.loop, gain: band.depth });
      const noise = add('noise', 0, row, { gain: band.gain });
      const filter = add('bandpass', 150, row, { freq: band.freq, Q: band.Q });
      const again = add('bandpass', 300, row, { freq: band.freq, Q: band.Q });
      patch.nodes.find((n) => n.id === contour)!.curve = [...band.curve];
      for (const id of [contour, noise, filter, again]) patch.nodes.find((n) => n.id === id)!.group = fold.id;
      wire(contour, noise, 'gain');
      wire(noise, filter, 'input');
      wire(filter, again, 'input');
      wire(again, room, 'input');
      drivers.push(contour);
    });
    return drivers;
  };
  if (trace.air && trace.air.bands.length) bank(trace.air, 'air', 150, -380);
  if (trace.wash) {
    const w = trace.wash;
    const drivers = bank(w, 'bands', -270, -260);
    // Whistles: a narrow band each, following its band's loudness, its pitch gliding on two slow wobbles a little out of step.
    w.whistles.forEach((h, i) => {
      const y = -60 + i * 150;
      const noise = add('noise', -270, y, { gain: h.gain });
      const filter = add('bandpass', -120, y, { freq: h.freq, Q: h.Q });
      const slow = add('triangle', -420, y - 50, { freq: w.rate, gain: h.depth * 0.6 });
      const slower = add('sine', -420, y + 50, { freq: w.rate * 0.41, gain: h.depth * 0.4 });
      if (drivers[h.band]) wire(drivers[h.band], noise, 'gain');
      wire(noise, filter, 'input');
      wire(slow, filter, 'freq');
      wire(slower, filter, 'freq');
      wire(filter, room, 'input');
    });
  }
  // Pitches and tempo come from the recording, not the canvas's grids: free them so sweeping does not snap them away.
  for (const n of patch.nodes) {
    if (n.type === 'sine' || n.type === 'triangle' || n.type === 'saw' || n.type === 'square') n.free = true;
    if ((n.type === 'steps' || n.type === 'pulse') && snapRate(n.params.rate) !== n.params.rate) n.free = true;
    if (n.type === 'pulse' && snapFraction(n.params.shift ?? 0) !== (n.params.shift ?? 0)) n.free = true;
  }
  // The key heard, so sweeping a traced part by hand lands on the song's notes.
  if (!trace.wash) patch.key = ((trace.root % 12) + 12) % 12;
  return validatePatch(patch);
}
