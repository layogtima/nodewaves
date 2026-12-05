// Matching: how alike two sounds are, and a search that tunes a patch's knobs
// to make its sound more like a recording. All pure maths, so it can be tested
// without a browser; the rendering it needs lives in offline.ts and tune.ts.
//
// Alike here means alike to a listener, not sample for sample: the same
// spectrum, the same spread of loudness, the same swells and beats per second,
// the same brightness and the same mix of tone and noise. Gusts that come at
// different moments still count as the same wind. Only for rhythmic sounds does
// the timeline itself (what happens when) also count.

import { fft, peakShare, percussiveShare } from './dsp';
import { groupNodes, SPECS, type ParamSpec, type Patch } from './model';

/** Analysis rate for matching: enough for the character of a sound, half the work of full rate. */
export const MATCH_RATE = 22050;

const N = 1024;
const HOP = 512;
const BANDS = 32;
const MOD_BANDS = 8;
const LANES = 8;
const FLOOR_DB = -120;

export interface Fingerprint {
  /** Average power per band (32 log-spaced bands, 50 Hz to 10 kHz), in dB. */
  spectrum: Float64Array;
  /** Frame loudness at the 10th, 50th and 90th percentiles, in dB. */
  levels: [number, number, number];
  /** How much the loudness swells at each of 8 rates (0.2 to 16 per second), relative to its mean. */
  movement: Float64Array;
  /** Where the energy sits (power-weighted mean of log2 Hz) at the 10th, 50th and 90th percentiles. */
  brightness: [number, number, number];
  /** Typical share of energy in sharp peaks: near 1 for notes, about 0.1 for noise. */
  tonal: number;
  /** What happens when: 8 broad bands, about ten times a second, in dB. */
  timeline: Float64Array[];
  /** How much of each of the 8 broad bands is hits rather than held notes (0..1), and how loud each band is (dB). */
  percussive: Float64Array;
  laneLevels: Float64Array;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (xs: number[], q: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
};
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const db = (p: number): number => Math.max(FLOOR_DB, 10 * Math.log10(p + 1e-30));


/** Band edges in FFT bins, log-spaced from `from` to `to` Hz, each at least one bin wide. */
function bandEdges(count: number, from: number, to: number, binHz: number): number[] {
  const edges: number[] = [];
  for (let i = 0; i <= count; i++) {
    const k = Math.round((from * (to / from) ** (i / count)) / binHz);
    edges.push(Math.max(k, (edges[i - 1] ?? 0) + 1));
  }
  return edges;
}

/** Listens to a mono sound and notes what a listener would. */
export function fingerprint(x: Float32Array, sr: number = MATCH_RATE): Fingerprint {
  const frames = Math.max(1, Math.floor((x.length - N) / HOP) + 1);
  const binHz = sr / N;
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const edges = bandEdges(BANDS, 50, Math.min(10000, sr * 0.45), binHz);
  const lanes = bandEdges(LANES, 50, Math.min(10000, sr * 0.45), binHz);
  const lo = Math.max(9, Math.round(100 / binHz));
  const hi = Math.min(N / 2 - 9, Math.round(8000 / binHz));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const power = new Float64Array(N / 2);
  const bandSum = new Float64Array(BANDS);
  const level: number[] = [];
  const centroid: number[] = [];
  const tonal: number[] = [];
  const laneDb: Float64Array[] = [];
  const mags: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) {
      re[i] = (x[f * HOP + i] ?? 0) * win[i];
      im[i] = 0;
    }
    fft(re, im);
    let total = 0;
    let cw = 0;
    let cs = 0;
    for (let k = 1; k < N / 2; k++) {
      power[k] = (re[k] * re[k] + im[k] * im[k]) / (N * N);
      total += power[k];
      if (k >= lo && k < hi) {
        // Power-weighted, on an octave scale: where the energy is, as the ear spaces pitch.
        cw += power[k] * Math.log2(k * binHz);
        cs += power[k];
      }
    }
    for (let b = 0; b < BANDS; b++) for (let k = edges[b]; k < edges[b + 1] && k < N / 2; k++) bandSum[b] += power[k];
    mags.push(Float32Array.from(power, Math.sqrt));
    const lanesHere = new Float64Array(LANES);
    for (let b = 0; b < LANES; b++) {
      let s = 0;
      for (let k = lanes[b]; k < lanes[b + 1] && k < N / 2; k++) s += power[k];
      lanesHere[b] = s;
    }
    laneDb.push(lanesHere);
    level.push(db(total));
    centroid.push(cs > 0 ? cw / cs : Math.log2(100));
    tonal.push(peakShare(power, lo, hi));
  }

  const loudest = pct(level, 0.95);
  const loud = level.map((v, i) => (v > loudest - 30 ? i : -1)).filter((i) => i >= 0);

  // Swells: the loudness envelope's own spectrum, in log-spaced bands of rate.
  const frameRate = sr / HOP;
  const env = level.map((v) => 10 ** (v / 20));
  const mean = env.reduce((a, b) => a + b, 0) / env.length || 1;
  let size = 1;
  while (size < env.length * 2) size <<= 1;
  const er = new Float64Array(size);
  const ei = new Float64Array(size);
  for (let i = 0; i < env.length; i++) er[i] = ((env[i] - mean) / mean) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, env.length - 1)));
  fft(er, ei);
  const movement = new Float64Array(MOD_BANDS);
  const rateHz = size > 0 ? frameRate / size : 1;
  for (let b = 0; b < MOD_BANDS; b++) {
    const from = 0.2 * 80 ** (b / MOD_BANDS);
    const to = 0.2 * 80 ** ((b + 1) / MOD_BANDS);
    let s = 0;
    for (let k = Math.max(1, Math.floor(from / rateHz)); k < Math.min(size / 2, Math.ceil(to / rateHz)); k++) s += er[k] * er[k] + ei[k] * ei[k];
    // Scaled so a full-depth swell reads about 1 whatever the length.
    movement[b] = Math.sqrt(s) / (env.length * 0.25);
  }

  // Ten frames a second for the timeline: enough to place beats, coarse enough not to care about noise grain.
  const step = Math.max(1, Math.round(frameRate / 10));
  const timeline: Float64Array[] = [];
  for (let f = 0; f + step <= laneDb.length; f += step) {
    const row = new Float64Array(LANES);
    for (let b = 0; b < LANES; b++) {
      let s = 0;
      for (let j = f; j < f + step; j++) s += laneDb[j][b];
      row[b] = db(s / step);
    }
    timeline.push(row);
  }

  // Hits against held notes, band by band: the split a listener makes between drums and music.
  const share = percussiveShare(mags, N / 2);
  const percussive = new Float64Array(LANES);
  const laneLevels = new Float64Array(LANES);
  for (let b = 0; b < LANES; b++) {
    let hits = 0;
    let all = 0;
    for (let f = 0; f < frames; f++) {
      for (let k = lanes[b]; k < lanes[b + 1] && k < N / 2; k++) {
        const e = mags[f][k] * mags[f][k];
        hits += e * share[f][k];
        all += e;
      }
    }
    percussive[b] = all > 0 ? hits / all : 0;
    laneLevels[b] = db(all / frames);
  }

  return {
    percussive,
    laneLevels,
    spectrum: bandSum.map((s) => db(s / frames)),
    levels: [pct(level, 0.1), pct(level, 0.5), pct(level, 0.9)],
    movement,
    brightness: [pct(loud.map((i) => centroid[i]), 0.1), pct(loud.map((i) => centroid[i]), 0.5), pct(loud.map((i) => centroid[i]), 0.9)],
    tonal: median(loud.map((i) => tonal[i])),
    timeline,
  };
}

/** The parts of a comparison, each about 1 when clearly different and 0 when alike. */
export interface Difference {
  shape: number;
  level: number;
  spread: number;
  movement: number;
  brightness: number;
  tonal: number;
  timeline: number;
  /** How differently the energy splits between hits and held notes, band by band. */
  hits: number;
  /** Everything, weighted. */
  total: number;
  /** How much louder the target is overall, in dB: what one master level change would fix. */
  louder: number;
}

/**
 * How unlike `sketch` is to `target`, as a listener would judge it. With
 * `aligned`, the moment-to-moment timeline counts too (for rhythmic sounds
 * whose beats should land together); without, only the character does.
 */
export function difference(target: Fingerprint, sketch: Fingerprint, aligned: boolean): Difference {
  // Spectrum: the shape (each relative to its own average) and the overall level, over the bands the target uses.
  const top = Math.max(...target.spectrum);
  let wSum = 0;
  let tMean = 0;
  let sMean = 0;
  const w = Array.from(target.spectrum, (v) => clamp((v - (top - 50)) / 50, 0, 1));
  for (let b = 0; b < BANDS; b++) {
    wSum += w[b];
    tMean += w[b] * target.spectrum[b];
    sMean += w[b] * sketch.spectrum[b];
  }
  wSum ||= 1;
  tMean /= wSum;
  sMean /= wSum;
  let shape = 0;
  // Anything 60 dB under the target's loudest band counts as silence on both sides, so a
  // sketch is not punished for leaving out what a recording only has as hiss.
  const quiet = top - 60 - tMean;
  const rel = (v: number, mean: number): number => Math.max(quiet, v - mean);
  for (let b = 0; b < BANDS; b++) shape += w[b] * Math.abs(rel(target.spectrum[b], tMean) - rel(sketch.spectrum[b], sMean));
  shape /= wSum * 6;
  const level = Math.min(10, Math.abs(tMean - sMean) / 6);
  const spread = Math.abs(target.levels[2] - target.levels[0] - (sketch.levels[2] - sketch.levels[0])) / 6;

  let movement = 0;
  for (let b = 0; b < MOD_BANDS; b++) movement += Math.abs(target.movement[b] - sketch.movement[b]);
  movement /= MOD_BANDS * 0.08;

  let brightness = 0;
  for (let i = 0; i < 3; i++) brightness += Math.abs(target.brightness[i] - sketch.brightness[i]);
  brightness /= 3 * 0.3;

  const tonal = Math.abs(target.tonal - sketch.tonal) / 0.15;

  let timeline = 0;
  if (aligned) {
    const rows = Math.min(target.timeline.length, sketch.timeline.length);
    const peak = Math.max(...target.timeline.flatMap((r) => Array.from(r)), FLOOR_DB);
    let n = 0;
    for (let r = 0; r < rows; r++) {
      for (let b = 0; b < LANES; b++) {
        const t = target.timeline[r][b];
        if (t < peak - 50) continue;
        // Each relative to its own overall level: the level term already judges loudness.
        timeline += Math.abs(rel(t, tMean) - rel(sketch.timeline[r][b], sMean));
        n++;
      }
    }
    timeline = n ? timeline / (n * 8) : 0;
  }

  // Hits against notes, in the bands the target uses: noise bursts can fake a song's movement and
  // brightness, but not this.
  const laneTop = Math.max(...target.laneLevels);
  let hits = 0;
  let hitWeight = 0;
  for (let b = 0; b < target.percussive.length; b++) {
    const w = clamp((target.laneLevels[b] - (laneTop - 40)) / 40, 0, 1);
    hits += w * Math.abs(target.percussive[b] - sketch.percussive[b]);
    hitWeight += w;
  }
  hits = hitWeight ? hits / (hitWeight * 0.1) : 0;

  const parts = { shape, level, spread, movement, brightness, tonal, timeline, hits };
  const weights = { shape: 3, level: 1, spread: 1, movement: 1.5, brightness: 1.5, tonal: 1.5, timeline: aligned ? 2.5 : 0, hits: 3 };
  let total = 0;
  let weightSum = 0;
  for (const k of Object.keys(parts) as (keyof typeof parts)[]) {
    total += parts[k] * weights[k];
    weightSum += weights[k];
  }
  return { ...parts, total: total / weightSum, louder: tMean - sMean };
}

/** A difference as a friendly "how close", 0..100. */
export function closeness(total: number): number {
  return Math.round(100 * Math.exp(-total / 1.2));
}

// --- knobs ---------------------------------------------------------------------------

/** One number in a patch that tuning may move, and how far. */
export interface Knob {
  id: string;
  key: string;
  spec: ParamSpec;
  /** Range searched, in the knob's own units. */
  lo: number;
  hi: number;
  /** Log knobs search in octaves (as their dials sweep); linear ones evenly. */
  log: boolean;
  /** A whole fold's loudness: every sound source inside it turned up or down together. */
  fold?: boolean;
}

const LEVEL: ParamSpec = { key: 'level', min: 1 / 8, max: 8, def: 1 };

/**
 * One loudness knob per instrument (each top-level fold with sounds of its
 * own), like a mixer's faders: the balance between drums, bass and chords
 * comes first, before any fine detail. A fold whose sounds are all `levelled`
 * already (a texture's bank, matched band by band) is left out.
 */
export function foldKnobs(patch: Patch, levelled: Set<string> = new Set()): Knob[] {
  const knobs: Knob[] = [];
  for (const g of patch.groups.filter((x) => !x.group)) {
    const sources = groupNodes(patch, g.id).filter((n) => heardSource(patch, n.id));
    if (!sources.length || sources.every((n) => levelled.has(n.id))) continue;
    if (g.name === 'drums') {
      // A kit gets a fader per drum, as a drum mix has: hats can come up without the kick.
      for (const n of sources) {
        const spec = SPECS[n.type].params.find((p) => p.key === 'gain')!;
        const at = Math.max(n.params.gain ?? spec.def, 0.001);
        knobs.push({ id: n.id, key: 'gain', spec, lo: Math.max(0.001, at / 8), hi: Math.min(spec.max, at * 8), log: true });
      }
      continue;
    }
    // Air is measured from the noise between a recording's harmonics; louder would be noise standing
    // in for instruments' brightness (the cheapest way to fake a busy top), so it may only come down.
    const hi = g.name === 'air' ? Math.SQRT2 : LEVEL.max;
    knobs.push({ id: g.id, key: 'level', spec: LEVEL, lo: LEVEL.min, hi, log: true, fold: true });
  }
  return knobs;
}

/** An oscillator or noise whose sound goes somewhere (not a wobble moving a knob). */
function heardSource(patch: Patch, id: string): boolean {
  const node = patch.nodes.find((n) => n.id === id);
  const kind = node && SPECS[node.type].kind;
  return (kind === 'osc' || kind === 'noise') && patch.wires.some((w) => w.from === id && w.port === 'input');
}

/** How far each kind of knob may wander from where the trace put it, in octaves (or share of range when linear). */
const REACH: Record<string, number> = { gain: 2, freq: 1.5, Q: 1.5, decay: 1.5, size: 1, drive: 1.5, time: 1 };
const LINEAR_REACH = 0.25;
/** The most a tuned room may be: seconds of tail, and share of wet. */
const ROOM_CEILING: Record<string, number> = { size: 4, mix: 0.4 };

/**
 * The knobs worth tuning in a patch. Rhythm, melody and contours stay as
 * traced (rates and steps sit on the beat grid and the scale; contours are
 * the recording's own loudness), and so do the pitches of
 * oscillators you hear; the wobble rate of an oscillator that only moves
 * another knob is fair game.
 */
export function knobsOf(patch: Patch): Knob[] {
  const knobs: Knob[] = [];
  for (const node of patch.nodes) {
    const spec = SPECS[node.type];
    // Steps and contours were written from the recording itself: the melody, the loudness over time.
    if (node.type === 'output' || node.type === 'steps' || node.type === 'contour') continue;
    // Oscillators feeding sound somewhere are heard; ones feeding only knobs are wobbles.
    const heard = patch.wires.some((w) => w.from === node.id && w.port === 'input');
    // A filter on a contour-driven noise is one band of a measured bank: where it sits and how
    // wide it is came from the recording. Its noise's level is what is worth tuning.
    if (spec.kind === 'filter' && measuredBand(patch, node.id)) continue;
    for (const p of spec.params) {
      // A pulse's rate and shift are its place in the rhythm, written from the recording.
      if (node.type === 'pulse' && (p.key === 'rate' || p.key === 'shift')) continue;
      // So is one that steps play: its pitch is the melody's (or, bending another, a set ratio above it).
      const played = patch.wires.some((w) => w.to === node.id && w.port === 'freq' && patch.nodes.find((n) => n.id === w.from)?.type === 'steps');
      if (spec.kind === 'osc' && p.key === 'freq' && (heard || played)) continue;
      const v = node.params[p.key] ?? p.def;
      // A room never gets big and wet: matching a recording's smoothness with reverb sounds far away.
      const ceiling = node.type === 'space' ? ROOM_CEILING[p.key] ?? p.max : p.max;
      if (p.linear) {
        const span = (p.max - p.min) * LINEAR_REACH;
        knobs.push({ id: node.id, key: p.key, spec: p, lo: Math.max(p.min, Math.min(v, ceiling) - span), hi: Math.min(ceiling, v + span), log: false });
      } else {
        const floor = p.min > 0 ? p.min : (p.floor ?? 0.001);
        const at = Math.min(Math.max(v, floor), ceiling);
        const reach = 2 ** (REACH[p.key] ?? 1.5);
        knobs.push({ id: node.id, key: p.key, spec: p, lo: Math.max(floor, at / reach), hi: Math.min(ceiling, at * reach), log: true });
      }
    }
  }
  return knobs.filter((k) => k.hi > k.lo);
}

/** True if a filter is fed (through other filters) by a noise whose gain a contour drives. */
function measuredBand(patch: Patch, filterId: string): boolean {
  let at = filterId;
  for (let hop = 0; hop < 8; hop++) {
    const into = patch.wires.find((w) => w.to === at && w.port === 'input');
    const from = into && patch.nodes.find((n) => n.id === into.from);
    if (!from) return false;
    if (from.type === 'noise') {
      return patch.wires.some((w) => w.to === from.id && w.port === 'gain' && patch.nodes.find((n) => n.id === w.from)?.type === 'contour');
    }
    if (SPECS[from.type].kind !== 'filter') return false;
    at = from.id;
  }
  return false;
}

/** A knob's value at position `u` (0..1) of its range. */
export function knobValue(k: Knob, u: number): number {
  const t = clamp(u, 0, 1);
  return k.log ? k.lo * (k.hi / k.lo) ** t : k.lo + (k.hi - k.lo) * t;
}

/** Where a value sits in a knob's range, 0..1. */
export function knobPosition(k: Knob, v: number): number {
  if (k.log) return clamp(Math.log(Math.max(v, k.lo) / k.lo) / Math.log(k.hi / k.lo), 0, 1);
  return clamp((v - k.lo) / (k.hi - k.lo), 0, 1);
}

/** A copy of the patch with the knobs set to positions `u`. */
export function withKnobs(patch: Patch, knobs: Knob[], u: ArrayLike<number>): Patch {
  const copy = structuredClone(patch);
  knobs.forEach((k, i) => {
    if (k.fold) {
      const by = knobValue(k, u[i]);
      for (const n of groupNodes(copy, k.id)) {
        if (!heardSource(copy, n.id)) continue;
        const max = SPECS[n.type].params.find((p) => p.key === 'gain')!.max;
        n.params.gain = Math.min(max, (n.params.gain ?? 0) * by);
      }
      return;
    }
    const node = copy.nodes.find((n) => n.id === k.id);
    if (node) node.params[k.key] = knobValue(k, u[i]);
  });
  return copy;
}

// --- the search: CMA-ES ------------------------------------------------------------------
//
// Covariance matrix adaptation (Hansen): a cloud of guesses around the best so
// far that learns which directions pay off and stretches itself along them. It
// needs no gradients, shrugs off a noisy score, and does well with tens of
// knobs and a few hundred tries, which is exactly this problem.

/** Symmetric eigen-decomposition by Jacobi rotations: C = V diag(d) V^T. */
function eigen(c: number[][]): { d: number[]; v: number[][] } {
  const n = c.length;
  const a = c.map((r) => [...r]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const cs = 1 / Math.sqrt(t * t + 1);
        const sn = t * cs;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = cs * akp - sn * akq;
          a[k][q] = sn * akp + cs * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = cs * apk - sn * aqk;
          a[q][k] = sn * apk + cs * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = cs * vkp - sn * vkq;
          v[k][q] = sn * vkp + cs * vkq;
        }
      }
    }
  }
  return { d: a.map((r, i) => Math.max(1e-20, r[i])), v };
}

export class Cmaes {
  readonly lambda: number;
  sigma: number;
  mean: number[];
  private n: number;
  private mu: number;
  private weights: number[];
  private mueff: number;
  private cc: number;
  private cs: number;
  private c1: number;
  private cmu: number;
  private damps: number;
  private chiN: number;
  private pc: number[];
  private ps: number[];
  private C: number[][];
  private B: number[][];
  private D: number[];
  private random: () => number;
  private spare: number | null = null;
  private gen = 0;

  constructor(start: number[], sigma: number, random: () => number = Math.random) {
    const n = start.length;
    this.n = n;
    this.mean = [...start];
    this.sigma = sigma;
    this.random = random;
    this.lambda = 4 + Math.floor(3 * Math.log(n));
    this.mu = Math.floor(this.lambda / 2);
    const raw = Array.from({ length: this.mu }, (_, i) => Math.log(this.mu + 0.5) - Math.log(i + 1));
    const sum = raw.reduce((a, b) => a + b, 0);
    this.weights = raw.map((w) => w / sum);
    this.mueff = 1 / this.weights.reduce((a, w) => a + w * w, 0);
    this.cc = (4 + this.mueff / n) / (n + 4 + (2 * this.mueff) / n);
    this.cs = (this.mueff + 2) / (n + this.mueff + 5);
    this.c1 = 2 / ((n + 1.3) ** 2 + this.mueff);
    this.cmu = Math.min(1 - this.c1, (2 * (this.mueff - 2 + 1 / this.mueff)) / ((n + 2) ** 2 + this.mueff));
    this.damps = 1 + 2 * Math.max(0, Math.sqrt((this.mueff - 1) / (n + 1)) - 1) + this.cs;
    this.chiN = Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n));
    this.pc = new Array(n).fill(0);
    this.ps = new Array(n).fill(0);
    this.C = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0) as number));
    this.B = this.C.map((r) => [...r]);
    this.D = new Array(n).fill(1);
  }

  private normal(): number {
    if (this.spare !== null) {
      const s = this.spare;
      this.spare = null;
      return s;
    }
    let u = 0;
    while (u === 0) u = this.random();
    const v = this.random();
    const r = Math.sqrt(-2 * Math.log(u));
    this.spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  }

  /** A new generation of guesses. */
  ask(): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < this.lambda; k++) {
      const z = Array.from({ length: this.n }, () => this.normal());
      const x = this.mean.map((m, i) => {
        let y = 0;
        for (let j = 0; j < this.n; j++) y += this.B[i][j] * this.D[j] * z[j];
        return m + this.sigma * y;
      });
      out.push(x);
    }
    return out;
  }

  /** Learns from how each guess scored (lower is better). */
  tell(xs: number[][], scores: number[]): void {
    const n = this.n;
    const order = scores.map((s, i) => [s, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const old = this.mean;
    this.mean = new Array(n).fill(0);
    for (let k = 0; k < this.mu; k++) for (let i = 0; i < n; i++) this.mean[i] += this.weights[k] * xs[order[k]][i];
    const yw = this.mean.map((m, i) => (m - old[i]) / this.sigma);
    // C^-1/2 * yw = B D^-1 B^T yw
    const bt = Array.from({ length: n }, (_, j) => {
      let s = 0;
      for (let i = 0; i < n; i++) s += this.B[i][j] * yw[i];
      return s / this.D[j];
    });
    const invSqrt = Array.from({ length: n }, (_, i) => {
      let s = 0;
      for (let j = 0; j < n; j++) s += this.B[i][j] * bt[j];
      return s;
    });
    const csn = Math.sqrt(this.cs * (2 - this.cs) * this.mueff);
    this.ps = this.ps.map((p, i) => (1 - this.cs) * p + csn * invSqrt[i]);
    const psNorm = Math.hypot(...this.ps);
    this.gen++;
    const hsig = psNorm / Math.sqrt(1 - (1 - this.cs) ** (2 * this.gen)) / this.chiN < 1.4 + 2 / (n + 1) ? 1 : 0;
    const ccn = Math.sqrt(this.cc * (2 - this.cc) * this.mueff);
    this.pc = this.pc.map((p, i) => (1 - this.cc) * p + hsig * ccn * yw[i]);
    const ys = order.slice(0, this.mu).map((k) => xs[k].map((x, i) => (x - old[i]) / this.sigma));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let rank = 0;
        for (let k = 0; k < this.mu; k++) rank += this.weights[k] * ys[k][i] * ys[k][j];
        const v =
          (1 - this.c1 - this.cmu) * this.C[i][j] +
          this.c1 * (this.pc[i] * this.pc[j] + (1 - hsig) * this.cc * (2 - this.cc) * this.C[i][j]) +
          this.cmu * rank;
        this.C[i][j] = v;
        this.C[j][i] = v;
      }
    }
    this.sigma *= Math.exp((this.cs / this.damps) * (psNorm / this.chiN - 1));
    const { d, v } = eigen(this.C);
    this.B = v;
    this.D = d.map(Math.sqrt);
  }
}

// --- telling you what is different ---------------------------------------------------------

/** The eight broad bands, named by what you hear there. */
export const BAND_NAMES = ['sub', 'boom', 'warmth', 'body', 'middle', 'presence', 'bite', 'air'];
const BAND_SHORT = ['sub', 'boom', 'warm', 'body', 'mid', 'pres', 'bite', 'air'];

export interface Comparison {
  /** Per band: its short name, and each sound's level relative to its own loudest band (dB, 0 at the top). */
  bands: { name: string; original: number; sketch: number }[];
  /** The biggest differences, in words, most important first. */
  notes: string[];
}

/**
 * Where a sketch differs from its original, for people rather than the
 * tuner: band by band, as balance (each sound against its own loudness, so a
 * quieter sketch is not "too quiet everywhere"), and as hits against held notes.
 */
export function compareBands(target: Fingerprint, sketch: Fingerprint): Comparison {
  const tTop = Math.max(...target.laneLevels);
  const sTop = Math.max(...sketch.laneLevels);
  const bands = BAND_SHORT.map((name, b) => ({ name, original: target.laneLevels[b] - tTop, sketch: sketch.laneLevels[b] - sTop }));
  // Balance against balance: the typical gap across the bands that matter is just loudness.
  const used = bands.map((band, b) => ({ band, b })).filter(({ band }) => band.original > -40);
  const gaps = used.map(({ band }) => band.sketch - band.original).sort((a, b) => a - b);
  const typical = gaps.length ? gaps[gaps.length >> 1] : 0;
  const found: { weight: number; text: string }[] = [];
  for (const { band, b } of used) {
    const d = band.sketch - band.original - typical;
    if (d > 6) found.push({ weight: d / 6, text: `too much ${BAND_NAMES[b]}` });
    if (d < -6) found.push({ weight: -d / 6, text: `not enough ${BAND_NAMES[b]}` });
    const h = target.percussive[b] - sketch.percussive[b];
    if (h > 0.3) found.push({ weight: h / 0.3, text: `the original's ${BAND_NAMES[b]} is mostly hits; the sketch's is steady` });
    if (h < -0.3) found.push({ weight: -h / 0.3, text: `the sketch's ${BAND_NAMES[b]} is hits; the original's is steady` });
  }
  found.sort((a, b) => b.weight - a.weight);
  return { bands, notes: found.slice(0, 3).map((f) => f.text) };
}
