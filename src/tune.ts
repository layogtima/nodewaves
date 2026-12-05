// Tuning a sketch by ear: play it silently, hear how unlike the recording it
// is, nudge its knobs, keep what helps. The trace decides the parts and the
// wiring; this only moves the numbers.

import { Cmaes, difference, fingerprint, foldKnobs, knobPosition, knobsOf, MATCH_RATE, withKnobs, type Difference, type Fingerprint, type Knob } from './match';
import { fft } from './dsp';
import { renderPatch, resampleMono } from './offline';
import { SPECS, type Patch } from './model';

export interface TuneOptions {
  /** Line the beats up and count when things happen (rhythmic sounds), or only the character (textures). */
  aligned: boolean;
  /** Where in the recording the sketch's first beat falls, in seconds. */
  start: number;
  /** How long a stretch to compare: beats need a few bars, gusts need longer to show their pace. */
  seconds: number;
  /** Stop after about this long, in milliseconds. */
  budgetMs?: number;
  /** And after this many renders at most. */
  maxRenders?: number;
  /** Told how far along it is (0..1) and the best closeness score so far. */
  onProgress?: (done: number, best: number) => void;
  /** Stops early (the result so far is still returned). */
  signal?: { aborted: boolean };
}

export interface TuneResult {
  patch: Patch;
  /** Difference before and after (lower is closer). */
  before: number;
  after: number;
  /** The best sketch's difference, part by part, and how many renders it took. */
  detail: Difference;
  /** What the tuner heard of the target and of the best sketch, for seeing where they differ. */
  prints: { target: Fingerprint; sketch: Fingerprint };
  renders: number;
}

/** The recording as the tuner hears it: what a listener notes, and its long-run spectrum. */
export interface Target {
  print: Fingerprint;
  spectrum: Float64Array;
}

export async function listenTo(buffer: AudioBuffer, opts: { start: number; seconds: number }): Promise<Target> {
  const samples = await resampleMono(buffer, opts.start, opts.seconds, MATCH_RATE);
  return { print: fingerprint(samples), spectrum: averageSpectrum(samples) };
}

const AVG_N = 2048;

/** Average power per FFT bin (AVG_N points at MATCH_RATE), over the whole sound. */
function averageSpectrum(x: Float32Array): Float64Array {
  const out = new Float64Array(AVG_N / 2);
  const re = new Float64Array(AVG_N);
  const im = new Float64Array(AVG_N);
  let frames = 0;
  for (let at = 0; at + AVG_N <= x.length; at += AVG_N / 2) {
    for (let i = 0; i < AVG_N; i++) {
      re[i] = x[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (AVG_N - 1)));
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < AVG_N / 2; k++) out[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  return out.map((v) => v / Math.max(1, frames));
}

/** A band of a measured bank: the noise that sets its level, and the range it covers. */
interface Band {
  noise: string;
  lo: number;
  hi: number;
}

/**
 * The bands of every contour-driven noise bank in a patch, from their first
 * filter's centre and width. Not air: a song's top is mostly the harmonics of
 * its instruments, and air is only the noise between them, so levelling it to
 * the whole band would swap shimmer for hiss. Air gets a fader like the rest.
 */
function measuredBands(patch: Patch): Band[] {
  const bands: Band[] = [];
  const airy = new Set(patch.groups.filter((g) => g.name === 'air').map((g) => g.id));
  for (const node of patch.nodes) {
    if (node.type !== 'noise' || (node.group && airy.has(node.group))) continue;
    if (!patch.wires.some((w) => w.to === node.id && w.port === 'gain' && patch.nodes.find((n) => n.id === w.from)?.type === 'contour')) continue;
    const into = patch.wires.find((w) => w.from === node.id && w.port === 'input');
    const filter = into && patch.nodes.find((n) => n.id === into.to);
    if (!filter || SPECS[filter.type].kind !== 'filter') continue;
    const f = filter.params.freq;
    const width = f / filter.params.Q;
    // Edges either side of the centre, on a log scale: f0 * f1 = f^2 and f1 - f0 = width.
    const hi = (width + Math.sqrt(width * width + 4 * f * f)) / 2;
    bands.push({ noise: node.id, lo: hi - width, hi });
  }
  return bands;
}

/**
 * Levels a bank band by band: renders, compares each band's share of the
 * spectrum with the recording's in the same range, and turns each noise up or
 * down by the difference, a few times over. Overlapping neighbours settle as
 * they go. Cheaper and surer than searching blind, as the answer is measurable.
 */
async function levelBands(patch: Patch, target: Target, seconds: number, rounds: number, stop: () => boolean): Promise<Patch> {
  const bands = measuredBands(patch);
  if (!bands.length) return patch;
  const binHz = MATCH_RATE / AVG_N;
  const energy = (spec: Float64Array, b: Band): number => {
    let s = 0;
    for (let k = Math.max(1, Math.floor(b.lo / binHz)); k <= Math.min(spec.length - 1, Math.ceil(b.hi / binHz)); k++) s += spec[k];
    return s;
  };
  let current = patch;
  for (let r = 0; r < rounds && !stop(); r++) {
    const heard = averageSpectrum(await renderPatch(current, seconds, MATCH_RATE));
    const next = structuredClone(current);
    for (const b of bands) {
      const want = energy(target.spectrum, b);
      const got = energy(heard, b);
      if (!(want > 0) || !(got > 0)) continue;
      // Amplitude goes as the square root of energy; move most of the way, as neighbours move too.
      const step = Math.min(4, Math.max(0.25, Math.sqrt(want / got) ** 0.8));
      const node = next.nodes.find((n) => n.id === b.noise)!;
      node.params.gain = Math.min(4, Math.max(0.001, node.params.gain * step));
    }
    current = next;
  }
  return current;
}

/** Nudges a patch's knobs until its sound is as like `target` as the budget allows. */
export async function tunePatch(patch: Patch, target: Target, opts: TuneOptions): Promise<TuneResult> {
  const length = opts.seconds;
  let detail: Difference | null = null;
  let heardBest: Fingerprint | null = null;
  const hear = async (p: Patch): Promise<Difference> => {
    const print = fingerprint(await renderPatch(p, length, MATCH_RATE));
    const d = difference(target.print, print, opts.aligned);
    if (!detail || d.total < detail.total) {
      detail = d;
      heardBest = print;
    }
    return d;
  };
  const score = async (p: Patch): Promise<number> => (await hear(p)).total;
  const first = await hear(patch);
  let before = first.total;
  let renders = 1;
  // First the easy part: one turn of the output level, so the search starts at the right loudness.
  const out = patch.nodes.find((n) => n.type === 'output');
  if (out && Math.abs(first.louder) > 1.5) {
    const leveled = structuredClone(patch);
    const node = leveled.nodes.find((n) => n.id === out.id)!;
    node.params.gain = Math.min(1, Math.max(0.02, (node.params.gain ?? 0.5) * 10 ** (first.louder / 20)));
    const s = await score(leveled);
    renders++;
    if (s < before) {
      patch = leveled;
      before = s;
    }
  }
  const began = performance.now();
  const budget = opts.budgetMs ?? 25000;
  // Then each band of a measured bank to the recording's level in its range.
  const leveled = await levelBands(patch, target, length, 4, () => !!opts.signal?.aborted);
  if (leveled !== patch) {
    renders += 4;
    const s = await score(leveled);
    renders++;
    if (s < before) {
      patch = leveled;
      before = s;
    }
    opts.onProgress?.(0.3, before);
  }
  const maxRenders = opts.maxRenders ?? 240;
  let best = { patch, score: before };
  const outOfTime = (until: number): boolean => !!opts.signal?.aborted || renders >= maxRenders || performance.now() - began > until;

  /** A blind search (CMA-ES) over some knobs of the best patch so far, until a time. */
  const search = async (knobs: Knob[], startAt: number[], until: number): Promise<void> => {
    if (!knobs.length) return;
    const from = best.patch;
    const es = new Cmaes(startAt, 0.2);
    while (!outOfTime(until) && es.sigma > 0.004) {
      const xs = es.ask();
      // Guesses past the ends of a knob's range are played at the end, and pay for straying.
      const clamped = xs.map((x) => x.map((v) => Math.min(1, Math.max(0, v))));
      const scores: number[] = [];
      // A few at once: each offline render runs on its own audio thread.
      for (let i = 0; i < clamped.length; i += 4) {
        const batch = clamped.slice(i, i + 4).map((u) => withKnobs(from, knobs, u));
        const got = await Promise.all(batch.map(score));
        got.forEach((s, j) => {
          const k = i + j;
          const stray = xs[k].reduce((sum, v, d) => sum + (v - clamped[k][d]) ** 2, 0);
          scores.push(s + stray);
          if (s < best.score) best = { patch: batch[j], score: s };
        });
        renders += batch.length;
        opts.onProgress?.(Math.min(1, Math.max(renders / maxRenders, (performance.now() - began) / budget)), best.score);
        if (opts.signal?.aborted) break;
      }
      if (scores.length < xs.length) break;
      es.tell(xs, scores);
    }
  };

  // The mix first: one loudness per instrument, for a third of the time.
  const faders = foldKnobs(best.patch, new Set(measuredBands(best.patch).map((b) => b.noise)));
  await search(
    faders,
    faders.map((k) => knobPosition(k, k.fold ? 1 : best.patch.nodes.find((n) => n.id === k.id)!.params[k.key])),
    began + budget * 0.35,
  );
  // Then the detail, over what is left (band levels are settled already).
  const knobs = knobsOf(best.patch).filter((k) => !measuredBands(best.patch).some((b) => b.noise === k.id));
  await search(
    knobs,
    knobs.map((k) => knobPosition(k, best.patch.nodes.find((n) => n.id === k.id)!.params[k.key] ?? k.lo)),
    began + budget,
  );
  return { patch: best.patch, before: first.total, after: best.score, detail: detail!, renders, prints: { target: target.print, sketch: heardBest! } };
}
