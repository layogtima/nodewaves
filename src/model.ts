// The patch document: the single source of truth for audio and rendering.

export type NodeType =
  | 'sine'
  | 'triangle'
  | 'saw'
  | 'square'
  | 'noise'
  | 'pulse'
  | 'steps'
  | 'contour'
  | 'lowpass'
  | 'highpass'
  | 'bandpass'
  | 'drive'
  | 'echo'
  | 'space'
  | 'output';

export type NodeKind = 'osc' | 'noise' | 'pulse' | 'steps' | 'contour' | 'filter' | 'drive' | 'echo' | 'space' | 'output';
/** What a node is for: makes sound, moves a setting, or shapes sound passing through. */
export type Family = 'source' | 'control' | 'process' | 'output';
export type Role = 'audio' | 'mod';

export interface ParamSpec {
  key: string;
  min: number;
  max: number;
  def: number;
  /** For log params whose minimum is 0: the smallest non-zero value a sweep can reach. */
  floor?: number;
  /** Sweeps additively across the range instead of multiplicatively. */
  linear?: boolean;
  /** Values a sweep settles on unless Shift is held. */
  snap?: 'note' | 'rate' | 'int' | 'fraction';
  unit?: string;
}

export interface PortSpec {
  key: string;
  role: Role;
}

export interface NodeSpec {
  kind: NodeKind;
  family: Family;
  label: string;
  short: string;
  params: ParamSpec[];
  ports: PortSpec[];
  hasOutput: boolean;
}

export interface PatchNode {
  id: string;
  type: NodeType;
  /** World position, or the offset from the group centre while grouped. */
  x: number;
  y: number;
  params: Record<string, number>;
  /**
   * A contour node's shape: levels 0..1, evenly spaced over one loop and joined
   * by straight lines. CURVE_MIN to CURVE_MAX points.
   */
  curve?: number[];
  /** A steps node's scale; absent means pentatonic. */
  scale?: ScaleId;
  /** A steps node's melody: one scale degree per step. Always STEP_SLOTS long. */
  steps?: number[];
  group?: string;
  /** Quantize off: pitch and rate sweep freely instead of settling on notes and beats. */
  free?: boolean;
}

export interface Wire {
  id: string;
  from: string;
  to: string;
  port: string;
}

export interface Group {
  id: string;
  /** World position, or the offset from the parent fold's centre when folded inside one. */
  x: number;
  y: number;
  /** The fold this fold sits inside, if any. */
  group?: string;
  /** What it is, when it has a name (a traced instrument: "drums", "chords"). */
  name?: string;
}

export interface Patch {
  version: 1;
  /** The key: the note the scale starts on, as a pitch class (C is 0). Absent means A. */
  key?: number;
  /** The scale swept pitches settle on, and new steps nodes start in. Absent means pentatonic. */
  scale?: ScaleId;
  nodes: PatchNode[];
  wires: Wire[];
  groups: Group[];
}

export const OUTPUT_ID = 'out';

/** A steps node stores this many steps; its `length` param says how many it plays. */
export const STEP_SLOTS = 16;
/** Highest scale degree a step can hold: two octaves above the root. */
export const MAX_DEGREE = 10;
/** A contour has this many points when drawn fresh; traced ones carry up to CURVE_MAX. */
export const CURVE_POINTS = 32;
export const CURVE_MIN = 2;
export const CURVE_MAX = 256;

/** A fresh contour: a slow swell up and back down, the shape of a breath. */
export function defaultCurve(): number[] {
  return Array.from({ length: CURVE_POINTS }, (_, i) => Math.round(100 * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / CURVE_POINTS))) / 100);
}
const DEFAULT_STEPS = [0, 2, 3, 5, 4, 3, 2, 3, 0, 2, 3, 5, 7, 5, 4, 3];

/**
 * A fresh melody: a wandering line that mostly moves by a step or two, so it
 * sounds like a tune rather than noise. `random` is injectable for tests.
 */
export function randomSteps(random: () => number = Math.random, max: number = MAX_DEGREE): number[] {
  const out: number[] = [];
  // Steps scale with the scale: a wider scale takes wider strides to cover the same ground.
  const stride = max / MAX_DEGREE;
  let degree = Math.floor(random() * (max / 2 + 1));
  for (let i = 0; i < STEP_SLOTS; i++) {
    out.push(degree);
    const leap = random() < 0.15 ? 2 : 1;
    degree = clamp(degree + Math.round((random() * 4 - 2) * leap * stride), 0, max);
  }
  return out;
}

// Modulation is relative, so every gain lives in a small musical range:
//   into an oscillator's freq, 1 swings the pitch by its own frequency (FM index 1)
//   into a filter's freq, 1 opens the cutoff by two octaves
//   into gain, the incoming signal becomes the volume (a pulse makes plucks)
const OSC_PARAMS: ParamSpec[] = [
  { key: 'freq', min: 0.01, max: 20000, def: 220, snap: 'note' },
  { key: 'gain', min: 0, max: 8, def: 0.5, floor: 0.001 },
];
const OSC_PORTS: PortSpec[] = [
  { key: 'freq', role: 'mod' },
  { key: 'gain', role: 'mod' },
];
const FILTER_PARAMS: ParamSpec[] = [
  { key: 'freq', min: 20, max: 20000, def: 1000 },
  { key: 'Q', min: 0.05, max: 24, def: 1 },
];
const FILTER_PORTS: PortSpec[] = [
  { key: 'input', role: 'audio' },
  { key: 'freq', role: 'mod' },
  { key: 'Q', role: 'mod' },
];
const INPUT_ONLY: PortSpec[] = [{ key: 'input', role: 'audio' }];

function osc(label: string, short: string): NodeSpec {
  return { kind: 'osc', family: 'source', label, short, params: OSC_PARAMS, ports: OSC_PORTS, hasOutput: true };
}
function filter(label: string, short: string): NodeSpec {
  return { kind: 'filter', family: 'process', label, short, params: FILTER_PARAMS, ports: FILTER_PORTS, hasOutput: true };
}

export const SPECS: Record<NodeType, NodeSpec> = {
  sine: osc('SINE', 'sine'),
  triangle: osc('TRIANGLE', 'tri'),
  saw: osc('SAW', 'saw'),
  square: osc('SQUARE', 'sqr'),
  noise: {
    kind: 'noise',
    family: 'source',
    label: 'NOISE',
    short: 'noise',
    params: [{ key: 'gain', min: 0, max: 4, def: 0.3, floor: 0.001 }],
    ports: [{ key: 'gain', role: 'mod' }],
    hasOutput: true,
  },
  pulse: {
    kind: 'pulse',
    family: 'control',
    label: 'PULSE',
    short: 'pulse',
    params: [
      { key: 'rate', min: 0.05, max: 32, def: 2, snap: 'rate', unit: '/s' },
      { key: 'decay', min: 0.005, max: 4, def: 0.25, unit: 's' },
      // How far into each period the hit lands: 1/2 at half the beat rate is beats two and four.
      { key: 'shift', min: 0, max: 0.99, def: 0, linear: true, snap: 'fraction' },
    ],
    ports: [],
    hasOutput: true,
  },
  steps: {
    kind: 'steps',
    family: 'control',
    label: 'STEPS',
    short: 'steps',
    params: [
      { key: 'rate', min: 0.05, max: 32, def: 2, snap: 'rate', unit: '/s' },
      { key: 'length', min: 2, max: STEP_SLOTS, def: 8, linear: true, snap: 'int' },
    ],
    ports: [],
    hasOutput: true,
  },
  contour: {
    kind: 'contour',
    family: 'control',
    label: 'CONTOUR',
    short: 'contour',
    params: [
      { key: 'time', min: 0.25, max: 60, def: 4, unit: 's' },
      { key: 'gain', min: 0, max: 4, def: 1, floor: 0.001 },
    ],
    ports: [],
    hasOutput: true,
  },
  lowpass: filter('LOWPASS', 'lp'),
  highpass: filter('HIGHPASS', 'hp'),
  bandpass: filter('BANDPASS', 'bp'),
  drive: {
    kind: 'drive',
    family: 'process',
    label: 'DRIVE',
    short: 'drive',
    params: [{ key: 'drive', min: 1, max: 60, def: 5 }],
    ports: INPUT_ONLY,
    hasOutput: true,
  },
  echo: {
    kind: 'echo',
    family: 'process',
    label: 'ECHO',
    short: 'echo',
    params: [
      { key: 'time', min: 0.01, max: 2, def: 0.375, unit: 's' },
      { key: 'feedback', min: 0, max: 0.95, def: 0.45, linear: true },
    ],
    ports: INPUT_ONLY,
    hasOutput: true,
  },
  space: {
    kind: 'space',
    family: 'process',
    label: 'SPACE',
    short: 'space',
    params: [
      { key: 'size', min: 0.2, max: 10, def: 2.5, unit: 's' },
      { key: 'mix', min: 0, max: 1, def: 0.4, linear: true },
    ],
    ports: INPUT_ONLY,
    hasOutput: true,
  },
  output: {
    kind: 'output',
    family: 'output',
    label: 'OUTPUT',
    short: 'out',
    params: [{ key: 'gain', min: 0, max: 1, def: 0.5, linear: true }],
    ports: INPUT_ONLY,
    hasOutput: false,
  },
};

/** The node types offered by the picker, clockwise from the top. */
export const PICKER_TYPES: NodeType[] = [
  'sine',
  'triangle',
  'saw',
  'square',
  'noise',
  'pulse',
  'steps',
  'contour',
  'lowpass',
  'highpass',
  'bandpass',
  'drive',
  'echo',
  'space',
];

export function uid(): string {
  return Math.random().toString(36).slice(2, 9);
}

export function defaultParams(type: NodeType): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of SPECS[type].params) out[p.key] = p.def;
  return out;
}

export function makeNode(type: NodeType, x: number, y: number, id: string = uid()): PatchNode {
  const node: PatchNode = { id, type, x, y, params: defaultParams(type) };
  if (type === 'steps') node.steps = [...DEFAULT_STEPS];
  if (type === 'contour') node.curve = defaultCurve();
  return node;
}

export function createPatch(): Patch {
  return {
    version: 1,
    nodes: [makeNode('output', 0, 0, OUTPUT_ID)],
    wires: [],
    groups: [],
  };
}

export function nodeById(patch: Patch, id: string): PatchNode | undefined {
  return patch.nodes.find((n) => n.id === id);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** True if adding a wire from -> to would close a delay-free feedback loop. */
export function wouldCycle(patch: Patch, from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>();
  const stack = [to];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === from) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const w of patch.wires) if (w.from === cur) stack.push(w.to);
  }
  return false;
}

/**
 * One drag step of `d` pixels (right and up are positive). Log params sweep
 * multiplicatively so one drag crosses several decades; linear ones add.
 */
export function sweepValue(spec: ParamSpec, v: number, d: number, fine: boolean): number {
  if (spec.linear) return clamp(v + (d * (spec.max - spec.min)) / (fine ? 1800 : 280), spec.min, spec.max);
  const k = fine ? 0.0015 : 0.011;
  const floor = spec.min > 0 ? spec.min : (spec.floor ?? 0.001);
  if (v <= 0 && d <= 0) return Math.max(0, spec.min);
  const next = Math.max(v, floor) * Math.exp(d * k);
  if (spec.min <= 0 && next < floor) return 0;
  return clamp(next, spec.min, spec.max);
}

/** Position of a value on its sweep range, 0..1. */
export function paramFraction(spec: ParamSpec, v: number): number {
  if (spec.linear) return clamp((v - spec.min) / (spec.max - spec.min), 0, 1);
  const floor = spec.min > 0 ? spec.min : (spec.floor ?? 0.001);
  if (v <= floor) return 0;
  return clamp(Math.log(v / floor) / Math.log(spec.max / floor), 0, 1);
}

// --- musical snapping ------------------------------------------------------

/**
 * The scales a patch can be in and a steps node can walk, as semitones above
 * the root. Minor pentatonic is the default: any two of its notes sound good
 * together, so drawing anywhere is safe. The others hold more of real music:
 * minor and major keys, harmonic minor's raised seventh (the pull back home),
 * the brighter major pentatonic, dorian, the blues scale, and every semitone.
 */
export const SCALES = {
  pentatonic: { label: 'pentatonic', notes: [0, 3, 5, 7, 10] },
  minor: { label: 'minor', notes: [0, 2, 3, 5, 7, 8, 10] },
  harmonic: { label: 'harmonic minor', notes: [0, 2, 3, 5, 7, 8, 11] },
  major: { label: 'major', notes: [0, 2, 4, 5, 7, 9, 11] },
  majorPent: { label: 'major pentatonic', notes: [0, 2, 4, 7, 9] },
  dorian: { label: 'dorian', notes: [0, 2, 3, 5, 7, 9, 10] },
  blues: { label: 'blues', notes: [0, 3, 5, 6, 7, 10] },
  chromatic: { label: 'chromatic', notes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
} as const;
export type ScaleId = keyof typeof SCALES;
export const SCALE_IDS = Object.keys(SCALES) as ScaleId[];
export const DEFAULT_SCALE: ScaleId = 'pentatonic';

/** The highest degree in a scale: two octaves above the root. */
export function maxDegree(scale: ScaleId = DEFAULT_SCALE): number {
  return SCALES[scale].notes.length * 2;
}

/** Semitones above the root for a scale degree; one scale's length up is the octave. */
export function degreeSemitones(degree: number, scale: ScaleId = DEFAULT_SCALE): number {
  const notes = SCALES[scale].notes;
  return 12 * Math.floor(degree / notes.length) + notes[((degree % notes.length) + notes.length) % notes.length];
}

/** The degree of a scale nearest to `semis` semitones above its root, within its two octaves. */
export function nearestDegree(semis: number, scale: ScaleId = DEFAULT_SCALE): number {
  let best = 0;
  for (let d = 1; d <= maxDegree(scale); d++) {
    if (Math.abs(degreeSemitones(d, scale) - semis) < Math.abs(degreeSemitones(best, scale) - semis)) best = d;
  }
  return best;
}

/**
 * What a steps node sends for a degree: how far above the root, as a fraction
 * of the root. Wired into an oscillator's freq (which is relative), degree 0
 * leaves the pitch alone and the octave doubles it.
 */
export function degreeOffset(degree: number, scale: ScaleId = DEFAULT_SCALE): number {
  return 2 ** (degreeSemitones(degree, scale) / 12) - 1;
}

/** A steps node's scale (pentatonic unless it says otherwise). */
export function scaleOf(node: { scale?: ScaleId }): ScaleId {
  return node.scale ?? DEFAULT_SCALE;
}
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Below this an oscillator is a slow mover, not a pitch, so it is left alone. */
const LOWEST_NOTE_HZ = 20;
/** Where in a period a shifted pulse may land: straight eighths and swung thirds. */
const FRACTIONS = [0, 1 / 8, 1 / 6, 1 / 4, 1 / 3, 3 / 8, 1 / 2, 5 / 8, 2 / 3, 3 / 4, 5 / 6, 7 / 8];
const FRACTION_NAMES = ['0', '1/8', '1/6', '1/4', '1/3', '3/8', '1/2', '5/8', '2/3', '3/4', '5/6', '7/8'];

/** The nearest musical fraction of a period (a shift past the last wraps round to 0). */
export function snapFraction(v: number): number {
  if (v > 15 / 16) return 0;
  return FRACTIONS.reduce((best, f) => (Math.abs(f - v) < Math.abs(best - v) ? f : best), 0);
}

/** Pulses per second that divide evenly into one another, so rhythms lock together. */
const RATES = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];

/** A patch's key when it names none: A, as a pitch class (C is 0). */
export const DEFAULT_KEY = 9;
export const KEY_NAMES: readonly string[] = NOTE_NAMES;

/** A patch's key: the note its scale starts on, as a pitch class (C is 0). */
export function patchKey(patch: { key?: number }): number {
  return patch.key ?? DEFAULT_KEY;
}

/** A patch's scale: what swept pitches settle on, and what new steps nodes start in. */
export function patchScale(patch: { scale?: ScaleId }): ScaleId {
  return patch.scale ?? DEFAULT_SCALE;
}

/** The nearest pitch to a frequency in a key and scale (A minor pentatonic unless told otherwise). */
export function snapNote(hz: number, key: number = DEFAULT_KEY, scale: ScaleId = DEFAULT_SCALE): number {
  if (hz < LOWEST_NOTE_HZ) return hz;
  // Semitones above A4, so scale notes above the key are these, moved by the key's distance from A.
  const SCALE = (SCALES[scale].notes as readonly number[]).map((n) => (((n + key - 9) % 12) + 12) % 12);
  const semis = 12 * Math.log2(hz / 440);
  let best = Math.round(semis);
  let bestD = Infinity;
  for (let n = Math.floor(semis) - 2; n <= Math.ceil(semis) + 2; n++) {
    if (!SCALE.includes(((n % 12) + 12) % 12)) continue;
    const d = Math.abs(n - semis);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return 440 * 2 ** (best / 12);
}

/** "A3" for a frequency that sits on a note, otherwise null. */
export function noteName(hz: number): string | null {
  if (hz < LOWEST_NOTE_HZ) return null;
  const midi = 69 + 12 * Math.log2(hz / 440);
  const m = Math.round(midi);
  if (Math.abs(midi - m) > 0.03) return null;
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

export function snapRate(rate: number): number {
  if (rate < RATES[0] * 0.75 || rate > RATES[RATES.length - 1] * 1.3) return rate;
  let best = RATES[0];
  for (const r of RATES) if (Math.abs(Math.log(r / rate)) < Math.abs(Math.log(best / rate))) best = r;
  return best;
}

/**
 * One keyboard step of a setting, up (dir 1) or down (-1). Quantized pitch
 * moves to the next note of the scale and quantized rate to the next beat;
 * unquantized pitch moves a semitone (fine: a tenth of one). Whole numbers
 * move by one, linear settings by a fortieth of their range, and the rest by
 * about 10% (fine: 1%).
 */
export function nudgeValue(spec: ParamSpec, v: number, dir: 1 | -1, fine: boolean, free: boolean, key: number = DEFAULT_KEY, scale: ScaleId = DEFAULT_SCALE): number {
  const { min, max } = spec;
  if (spec.snap === 'int') return clamp(Math.round(v) + dir, min, max);
  if (spec.linear && spec.snap !== 'fraction') return clamp(v + (dir * (max - min)) / (fine ? 400 : 40), min, max);
  if (spec.linear && (free || fine)) return clamp(v + (dir * (max - min)) / (fine ? 400 : 40), min, max);
  const snapped = !free && !fine;
  if (spec.snap === 'fraction' && snapped) {
    const at = FRACTIONS.findIndex((f) => Math.abs(f - v) < 1e-6);
    if (at >= 0) return FRACTIONS[(at + dir + FRACTIONS.length) % FRACTIONS.length];
    return snapFraction(v);
  }
  if (spec.snap === 'note' && snapped && v >= LOWEST_NOTE_HZ) {
    let c = v;
    for (let i = 0; i < 6; i++) {
      c *= 2 ** (dir / 12);
      const s = snapNote(c, key, scale);
      if (Math.abs(Math.log2(s / v)) > 1e-4) return clamp(s, min, max);
    }
    return v;
  }
  if (spec.snap === 'rate' && snapped) {
    const next = dir > 0 ? RATES.find((r) => r > v * 1.0001) : [...RATES].reverse().find((r) => r < v * 0.9999);
    if (next !== undefined) return clamp(next, min, max);
  }
  const factor = spec.snap === 'note' ? 2 ** ((fine ? 0.1 : 1) / 12) : fine ? 1.01 : 1.1;
  const floor = min > 0 ? min : (spec.floor ?? 0.001);
  if (v <= 0) return dir > 0 ? clamp(floor, min, max) : clamp(0, min, max);
  const next = v * factor ** dir;
  if (min <= 0 && next < floor) return 0;
  return clamp(next, min, max);
}

/** True if a node type has a setting that settles on notes or beats, so quantize means something. */
export function quantizable(type: NodeType): boolean {
  return SPECS[type].params.some((p) => p.snap === 'note' || p.snap === 'rate');
}

/** Applies a param's snapping, unless `free` (quantize off, or Shift held). */
export function snapParam(spec: ParamSpec, v: number, free: boolean, key: number = DEFAULT_KEY, scale: ScaleId = DEFAULT_SCALE): number {
  if (spec.snap === 'int') return clamp(Math.round(v), spec.min, spec.max); // never fractional
  if (free || !spec.snap) return v;
  if (spec.snap === 'fraction') return snapFraction(v);
  return clamp(spec.snap === 'note' ? snapNote(v, key, scale) : snapRate(v), spec.min, spec.max);
}

// --- display ---------------------------------------------------------------

/** Three significant digits; thousands as 1.03k. */
export function formatValue(v: number): string {
  if (v === 0) return '0';
  const rounded = Number(v.toPrecision(3));
  if (Math.abs(rounded) >= 1000) return `${Number((rounded / 1000).toPrecision(3))}k`;
  return String(rounded);
}

/** Four significant digits; thousands as 1.234k. */
function formatFine(v: number): string {
  if (v === 0) return '0';
  const rounded = Number(v.toPrecision(4));
  if (Math.abs(rounded) >= 1000) return `${Number((rounded / 1000).toPrecision(4))}k`;
  return String(rounded);
}

/**
 * A value as the inspector shows it: with its unit, and its note name if it has one.
 * Unquantized, pitch and rate get a fourth digit, since the fine detail is the point.
 */
export function formatParam(spec: ParamSpec, v: number, free = false): string {
  if (spec.snap === 'fraction') {
    const at = FRACTIONS.findIndex((f) => Math.abs(f - v) < 1e-6);
    return at >= 0 ? FRACTION_NAMES[at] : formatValue(v);
  }
  const fine = free && (spec.snap === 'note' || spec.snap === 'rate');
  const text = (fine ? formatFine(v) : formatValue(v)) + (spec.unit ?? '');
  const note = spec.snap === 'note' ? noteName(v) : null;
  return note ? `${note} · ${text}` : text;
}

// --- loading ---------------------------------------------------------------

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// --- folds -------------------------------------------------------------------

export function groupById(patch: Patch, id: string): Group | undefined {
  return patch.groups.find((g) => g.id === id);
}

/** The outermost fold around something folded, or null if it is not folded. */
export function outermost(patch: Patch, item: { group?: string }): Group | null {
  let g = item.group ? groupById(patch, item.group) : undefined;
  if (!g) return null;
  const seen = new Set<string>();
  while (g.group && !seen.has(g.id)) {
    seen.add(g.id);
    const up = groupById(patch, g.group);
    if (!up) break;
    g = up;
  }
  return g;
}

/** True if a node or fold sits inside fold `id`, at any depth. */
export function isInside(patch: Patch, item: { group?: string }, id: string): boolean {
  const seen = new Set<string>();
  let at = item.group;
  while (at && !seen.has(at)) {
    if (at === id) return true;
    seen.add(at);
    at = groupById(patch, at)?.group;
  }
  return false;
}

/** Every node inside a fold, at any depth. */
export function groupNodes(patch: Patch, id: string): PatchNode[] {
  return patch.nodes.filter((n) => isInside(patch, n, id));
}

/** How many folds deep the deepest thing inside fold `id` sits (1 for a plain fold). */
export function foldDepth(patch: Patch, id: string): number {
  let depth = 1;
  for (const g of patch.groups) if (g.group === id) depth = Math.max(depth, 1 + foldDepth(patch, g.id));
  return depth;
}

/**
 * Builds a well-formed patch from untrusted data (a dropped file, old
 * localStorage). Throws if it is not a patch at all; repairs anything smaller.
 */
export function validatePatch(raw: unknown): Patch {
  if (!isObj(raw) || !Array.isArray(raw.nodes)) throw new Error('Not a nodewaves patch');
  const patch: Patch = { version: 1, nodes: [], wires: [], groups: [] };
  if (typeof raw.key === 'number' && Number.isInteger(raw.key) && raw.key >= 0 && raw.key < 12 && raw.key !== DEFAULT_KEY) patch.key = raw.key;
  if (typeof raw.scale === 'string' && raw.scale in SCALES && raw.scale !== DEFAULT_SCALE) patch.scale = raw.scale as ScaleId;

  const groupIds = new Set<string>();
  const parents = new Map<string, string>();
  if (Array.isArray(raw.groups)) {
    for (const g of raw.groups) {
      if (!isObj(g) || typeof g.id !== 'string' || groupIds.has(g.id)) continue;
      groupIds.add(g.id);
      const name = typeof g.name === 'string' ? g.name.trim().slice(0, 24) : '';
      patch.groups.push({ id: g.id, x: num(g.x, 0), y: num(g.y, 0), ...(name ? { name } : {}) });
      if (typeof g.group === 'string') parents.set(g.id, g.group);
    }
  }
  // Folds inside folds: keep a parent link only if it exists and does not lead back round in a loop.
  for (const g of patch.groups) {
    const parent = parents.get(g.id);
    if (!parent || !groupIds.has(parent)) continue;
    const seen = new Set([g.id]);
    let at: string | undefined = parent;
    while (at && !seen.has(at)) {
      seen.add(at);
      at = patch.groups.find((x) => x.id === at)?.group;
    }
    if (!at) g.group = parent;
  }

  const ids = new Set<string>();
  let hasOutput = false;
  for (const n of raw.nodes) {
    if (!isObj(n) || typeof n.id !== 'string' || ids.has(n.id)) continue;
    if (typeof n.type !== 'string' || !(n.type in SPECS)) continue;
    const type = n.type as NodeType;
    if (type === 'output') {
      if (hasOutput) continue;
      hasOutput = true;
    }
    const src = isObj(n.params) ? n.params : {};
    const params: Record<string, number> = {};
    for (const p of SPECS[type].params) params[p.key] = clamp(num(src[p.key], p.def), p.min, p.max);
    const node: PatchNode = { id: n.id, type, x: num(n.x, 0), y: num(n.y, 0), params };
    if (type === 'steps') {
      params.length = Math.round(params.length);
      const given = Array.isArray(n.steps) ? n.steps : [];
      const scale = typeof n.scale === 'string' && n.scale in SCALES && n.scale !== DEFAULT_SCALE ? (n.scale as ScaleId) : undefined;
      if (scale) node.scale = scale;
      node.steps = DEFAULT_STEPS.map((def, i) => clamp(Math.round(num(given[i], def)), 0, maxDegree(scale)));
    }
    if (type === 'contour') {
      const given = Array.isArray(n.curve) ? n.curve.slice(0, CURVE_MAX).map((v) => clamp(num(v, 0), 0, 1)) : [];
      node.curve = given.length >= CURVE_MIN ? given : defaultCurve();
    }
    if (type !== 'output' && typeof n.group === 'string' && groupIds.has(n.group)) node.group = n.group;
    if (n.free === true && quantizable(type)) node.free = true;
    ids.add(n.id);
    patch.nodes.push(node);
  }
  if (!hasOutput) patch.nodes.unshift(makeNode('output', 0, 0, ids.has(OUTPUT_ID) ? uid() : OUTPUT_ID));

  // A fold with nothing in it, however deep, is dropped; its sub-folds move up a level.
  for (;;) {
    const empty = patch.groups.find((g) => groupNodes(patch, g.id).length === 0);
    if (!empty) break;
    patch.groups = patch.groups.filter((g) => g !== empty);
    for (const g of patch.groups) if (g.group === empty.id) g.group = empty.group;
  }

  if (Array.isArray(raw.wires)) {
    const wireIds = new Set<string>();
    for (const w of raw.wires) {
      if (!isObj(w) || typeof w.from !== 'string' || typeof w.to !== 'string' || typeof w.port !== 'string') continue;
      const from = nodeById(patch, w.from);
      const to = nodeById(patch, w.to);
      if (!from || !to || !SPECS[from.type].hasOutput) continue;
      if (!SPECS[to.type].ports.some((p) => p.key === w.port)) continue;
      if (patch.wires.some((x) => x.from === w.from && x.to === w.to && x.port === w.port)) continue;
      if (wouldCycle(patch, w.from, w.to)) continue;
      const id = typeof w.id === 'string' && !wireIds.has(w.id) ? w.id : uid();
      wireIds.add(id);
      patch.wires.push({ id, from: w.from, to: w.to, port: w.port });
    }
  }

  return patch;
}
