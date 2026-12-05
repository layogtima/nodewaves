// Hearing notes as notes: what starts at each onset (several pitches at once,
// when parts play together), which of them are only echoes of earlier ones,
// and which belong together as one part, each part keeping its own pace. Two
// melodies at 2 and 3 notes a second only line up once a second; heard as one
// line, they would be one slow, muddled tune.

import { fft } from './dsp';

export interface Note {
  /** When it starts, in seconds. */
  t: number;
  /** Its pitch, as a (fractional) MIDI note. */
  midi: number;
  /** How strongly it starts: the rise at its harmonics, as an amplitude. */
  level: number;
  /** Its harmonics' levels relative to its fundamental (1, 2, ... 8), for telling its waveform. */
  harmonics: number[];
  /**
   * Levels halfway between its harmonics (0.5, 1.5, ... 4.5 times its pitch), relative to its
   * fundamental. A plain waveform has nothing there; one oscillator bending another (FM) does.
   */
  halves: number[];
  /** A repeat of an earlier note by the echo, not a note of its own. */
  echo?: boolean;
}

/** An FFT long enough to tell a bass's harmonics apart (about 11 Hz a bin at 44.1 kHz). */
const NN = 4096;
const HARMONICS = 10;

const hzToMidi = (hz: number): number => 69 + 12 * Math.log2(hz / 440);
const midiToHz = (m: number): number => 440 * 2 ** ((m - 69) / 12);

function magnitudes(x: Float32Array, from: number, win: Float64Array, re: Float64Array, im: Float64Array): Float64Array {
  for (let i = 0; i < NN; i++) {
    const v = x[from + i] ?? 0;
    re[i] = from + i >= 0 ? v * win[i] : 0;
    im[i] = 0;
  }
  fft(re, im);
  const out = new Float64Array(NN / 2);
  for (let k = 0; k < NN / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

/** What started at a moment, and the strongest note in it within a range of pitches. */
interface Ear {
  /** The spectrum just after `t` minus the one just before: what is new (magnitudes). */
  rise(t: number): Float64Array | null;
  /** The strongest harmonic series in a rise between two pitches, if it stands in peaks as a note does. */
  strongest(rise: Float64Array, lowMidi: number, highMidi: number): { hz: number; score: number } | null;
  /** A rise's level at a frequency (its nearest bins), as an amplitude. */
  level(rise: Float64Array, hz: number): number;
  /** Takes a note's harmonics out of a rise. */
  remove(rise: Float64Array, hz: number): void;
}

function makeEar(x: Float32Array, sr: number): Ear {
  const win = new Float64Array(NN).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (NN - 1)));
  const re = new Float64Array(NN);
  const im = new Float64Array(NN);
  const binHz = sr / NN;
  const top = Math.min(NN / 2 - 2, Math.round(5000 / binHz));
  const at = (spec: Float64Array, hz: number): number => {
    const k = Math.round(hz / binHz);
    if (k < 1 || k > top) return 0;
    return Math.max(spec[k - 1], spec[k], spec[k + 1]);
  };
  return {
    rise(t) {
      const start = Math.round(t * sr);
      if (start + NN > x.length) return null;
      const after = magnitudes(x, start, win, re, im);
      const before = magnitudes(x, start - NN - Math.round(0.01 * sr), win, re, im);
      return after.map((v, k) => Math.max(0, v - before[k]));
    },
    strongest(rise, lowMidi, highMidi) {
      let best = -1;
      let score = 0;
      for (let m = lowMidi; m <= highMidi; m += 0.1) {
        const f0 = midiToHz(m);
        let s = 0;
        for (let h = 1; h <= HARMONICS && h * f0 < 5000; h++) s += at(rise, h * f0) / Math.sqrt(h);
        if (s > score) {
          score = s;
          best = m;
        }
      }
      if (best < 0) return null;
      const f0 = midiToHz(best);
      // A note stands in peaks: its strongest low harmonic well above the bins around it.
      let peakK = 0;
      let peakH = 1;
      for (let h = 1; h <= 3; h++) {
        const k0 = Math.round((h * f0) / binHz);
        for (let k = k0 - 1; k <= k0 + 1; k++) {
          if (k >= 1 && k <= top && rise[k] > rise[peakK]) {
            peakK = k;
            peakH = h;
          }
        }
      }
      if (!peakK) return null;
      const around: number[] = [];
      for (let d = 4; d <= 12; d++) around.push(rise[peakK - d] ?? 0, rise[peakK + d] ?? 0);
      around.sort((a, b) => a - b);
      if (rise[peakK] < 6 * around[around.length >> 1]) return null;
      // The pitch, finely, from where that harmonic's peak really sits.
      const a = rise[peakK - 1];
      const b = rise[peakK];
      const c = rise[peakK + 1];
      const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
      return { hz: ((peakK + shift) * binHz) / peakH, score };
    },
    // A sine of amplitude A peaks at A * NN / 4 through a Hann window.
    level: (rise, hz) => (at(rise, hz) * 4) / NN,
    remove(rise, hz) {
      for (let h = 1; h <= HARMONICS; h++) {
        const k0 = Math.round((h * hz) / binHz);
        for (let k = k0 - 2; k <= k0 + 2; k++) if (k >= 0 && k < rise.length) rise[k] = 0;
      }
    },
  };
}

function noteFrom(ear: Ear, rise: Float64Array, t: number, hz: number): Note {
  const fund = ear.level(rise, hz) || 1e-12;
  return {
    t,
    midi: hzToMidi(hz),
    level: fund,
    harmonics: Array.from({ length: 8 }, (_, h) => ear.level(rise, hz * (h + 1)) / fund),
    halves: Array.from({ length: 5 }, (_, h) => ear.level(rise, hz * (h + 0.5)) / fund),
  };
}

/**
 * The notes that start at each of `times` (seconds): the spectrum just after
 * minus the one just before leaves what is new, and the strongest harmonic
 * series in it is a note. Take its harmonics away and look again, for notes
 * starting together. Drum hits are new too, but spread across every bin
 * rather than standing in peaks, so they give no note.
 */
export function notesAt(x: Float32Array, sr: number, times: number[], lowMidi = 33, highMidi = 96): Note[] {
  const ear = makeEar(x, sr);
  const notes: Note[] = [];
  for (const t of times) {
    const risen = ear.rise(t);
    if (!risen) continue;
    const rise = risen.slice();
    let first = 0;
    for (let pass = 0; pass < 3; pass++) {
      const got = ear.strongest(rise, lowMidi, highMidi);
      if (!got || (first && got.score < first * 0.3)) break;
      first ||= got.score;
      // Its level and harmonics from the whole rise: a later note may share them.
      notes.push(noteFrom(ear, risen, t, got.hz));
      ear.remove(rise, got.hz);
    }
  }
  return notes;
}

/**
 * Listens again at a moment for a note near a pitch, harmonics shared with
 * louder notes and all: where two parts start together, the quieter one's
 * notes often sit on the louder one's harmonics.
 */
export function listenNear(x: Float32Array, sr: number): (t: number, midi: number, span: number) => Note | null {
  const ear = makeEar(x, sr);
  return (t, midi, span) => {
    const rise = ear.rise(t);
    const got = rise && ear.strongest(rise, midi - span, midi + span);
    return got ? noteFrom(ear, rise, t, got.hz) : null;
  };
}

export interface Echo {
  /** Seconds between a note and its repeat. */
  time: number;
  /** Each repeat's level over the one before. */
  feedback: number;
}

const samePitch = (a: Note, b: Note): boolean => Math.abs(a.midi - b.midi) < 0.6;

/**
 * An echo: most notes come back quieter, at the same pitch, after the same
 * time. Marks the repeats as echoes, so they are not taken for notes.
 */
export function findEcho(notes: Note[]): Echo | null {
  if (notes.length < 6) return null;
  // Delays in hundredths of a second; onset times wobble by a hundredth or two.
  const votes = new Float64Array(160);
  for (let i = 0; i < notes.length; i++) {
    for (let j = i + 1; j < notes.length; j++) {
      const dt = notes[j].t - notes[i].t;
      if (dt > 1.55) break;
      if (dt < 0.08 || !samePitch(notes[i], notes[j]) || notes[j].level > notes[i].level * 0.9) continue;
      votes[Math.round(dt * 100)]++;
    }
  }
  const around = (d: number): number => {
    let s = 0;
    for (let k = d - 3; k <= d + 3; k++) s += votes[k] ?? 0;
    return s;
  };
  let best = 0;
  for (let d = 9; d < votes.length - 3; d++) if (around(d) > around(best)) best = d;
  if (!best) return null;
  let sum = 0;
  let weight = 0;
  for (let k = best - 3; k <= best + 3; k++) {
    sum += (votes[k] ?? 0) * k;
    weight += votes[k] ?? 0;
  }
  const time = sum / weight / 100;
  const echoOf = (n: Note, delay: number): Note | undefined =>
    notes.find((m) => Math.abs(m.t - n.t - delay) < 0.04 && samePitch(m, n) && m.level < n.level * 0.9);
  // Most notes must come back, or it is only a tune repeating itself.
  const sources = notes.filter((n) => echoOf(n, time));
  if (sources.length < Math.max(4, notes.length * 0.25)) return null;
  const ratios: number[] = [];
  for (const n of sources) {
    const first = echoOf(n, time)!;
    const second = echoOf(first, time);
    if (second) ratios.push(second.level / first.level);
  }
  ratios.sort((a, b) => a - b);
  const feedback = ratios.length >= 3 ? Math.min(0.85, Math.max(0.1, ratios[ratios.length >> 1])) : 0.35;
  // Every repeat of a note, as far as it is heard, is an echo.
  for (const n of notes) {
    if (n.echo) continue;
    for (let r = 1; r <= 4; r++) {
      const again = notes.find((m) => m !== n && Math.abs(m.t - n.t - r * time) < 0.03 + 0.01 * r && samePitch(m, n) && m.level < n.level * 0.9);
      if (again) again.echo = true;
    }
  }
  return { time, feedback };
}

export interface Voice {
  /** Notes per second. */
  rate: number;
  /** When its first note falls, in seconds. */
  phase: number;
  /** The pitch at each step from `phase` on (null where it rests). */
  slots: (number | null)[];
  /** The notes it took from those heard. */
  notes: Note[];
  /** The note heard at each step, or null. */
  chosen: (Note | null)[];
}

/**
 * Splits notes into parts by pace: the rate (from `rates`) whose grid catches
 * the most notes while leaving few of its steps empty is a part. It takes the
 * notes on its grid near its own register; where none is (two parts starting
 * together, one hiding the other), `relisten` looks again near that register.
 * What is left is split again.
 */
export function splitVoices(
  all: Note[],
  rates: number[],
  opts: { most?: number; relisten?: (t: number, midi: number, span: number) => Note | null } = {},
): Voice[] {
  // Only notes that are clearly played: faint ones are overtones, the room, or a bell's undertone.
  const levels = all.filter((n) => !n.echo).map((n) => n.level).sort((a, b) => a - b);
  const loud = levels[Math.floor(levels.length * 0.9)] ?? 0;
  const heard = all.filter((n) => !n.echo && n.level >= loud * 0.25);
  let left = heard;
  const voices: Voice[] = [];
  let firstScore = 0;
  /** Within this much of a grid step counts as on it. */
  const tolFor = (period: number): number => Math.min(0.05, period * 0.1);
  // Each round makes or merges a part; merges hand notes back, so the rounds are capped too.
  for (let round = 0; round < (opts.most ?? 4) * 2 && voices.length < (opts.most ?? 4) && left.length >= 4; round++) {
    let pick: { score: number; rate: number; phase: number; slots: Note[][] } | null = null;
    const first = Math.min(...left.map((n) => n.t));
    const last = Math.max(...left.map((n) => n.t));
    for (const rate of rates) {
      const period = 1 / rate;
      const tol = tolFor(period);
      const on = (t: number, phase: number): boolean => Math.abs((t - phase) / period - Math.round((t - phase) / period)) * period < tol;
      // The phase that catches the most notes still to place.
      let phase = 0;
      let caught = -1;
      for (const n of left) {
        const c = left.filter((m) => on(m.t, n.t)).length;
        if (c > caught) {
          caught = c;
          phase = n.t;
        }
      }
      // Then centred on the notes it caught, as onset times wobble.
      const offs = left.filter((m) => on(m.t, phase)).map((m) => (m.t - phase) / period - Math.round((m.t - phase) / period)).sort((a, b) => a - b);
      phase += (offs[offs.length >> 1] ?? 0) * period;
      const k0 = Math.ceil((first - tol - phase) / period);
      const k1 = Math.floor((last + tol - phase) / period);
      if (k1 - k0 < 3) continue;
      const slots: Note[][] = [];
      let filled = 0;
      for (let k = k0; k <= k1; k++) {
        const when = phase + k * period;
        const mine = left.filter((n) => Math.abs(n.t - when) < tol);
        slots.push(mine);
        // A step another part already took a note on may hide this part's own.
        if (mine.length || heard.some((n) => Math.abs(n.t - when) < tol)) filled++;
      }
      // One part keeps to one register: count only the notes near the middle of what it caught.
      const caughtMidis = slots.flat().map((n) => n.midi).sort((a, b) => a - b);
      const middle = caughtMidis[caughtMidis.length >> 1];
      let own = 0;
      for (const slot of slots) {
        const near = slot.filter((n) => Math.abs(n.midi - middle) <= 10);
        if (!near.length) continue;
        own++;
      }
      const fill = filled / slots.length;
      // Mostly notes of its own: a grid filled from other parts' notes is no part.
      if (fill < 0.6 || own < 4 || own < slots.length * 0.4) continue;
      // Notes of its own each second, by how full it keeps its steps.
      const score = (own / Math.max(period, last - first)) * fill ** 1.2;
      if (!pick || score > pick.score * 1.02) pick = { score, rate, phase: phase + k0 * period, slots };
    }
    if (!pick || (voices.length && pick.score < firstScore * 0.1)) break;
    if (!voices.length) firstScore = pick.score;
    // Its register: where its lone notes sit.
    const lone = pick.slots.filter((s) => s.length === 1).map((s) => s[0].midi);
    const pool = lone.length >= 3 ? lone : pick.slots.flat().map((n) => n.midi);
    const register = pool.sort((a, b) => a - b)[pool.length >> 1];
    const period = 1 / pick.rate;
    const chosen: (Note | null)[] = pick.slots.map((s, i) => {
      const near = s.filter((n) => Math.abs(n.midi - register) <= 10);
      if (near.length) return near.reduce((b, m) => (Math.abs(m.midi - register) < Math.abs(b.midi - register) ? m : b));
      return opts.relisten?.(pick!.phase + i * period - 0.01, register, 9) ?? null;
    });
    const levels = chosen.filter((n): n is Note => !!n).map((n) => n.level).sort((a, b) => a - b);
    const typical = levels[levels.length >> 1] ?? 0;
    const taken = new Set<Note>();
    pick.slots.forEach((s, i) => {
      const n = chosen[i];
      if (!n) return;
      for (const m of s) {
        // The octave next to it is the same sound (a bell rings an octave below as well as on its note).
        const octave = Math.abs(Math.abs(m.midi - n.midi) - 12) < 0.6;
        // A note much louder than this part's own belongs to a louder part starting at the same time: leave it for that part.
        if ((m === n || (octave && m.level <= n.level * 1.2)) && m.level <= typical * 2) taken.add(m);
      }
    });
    // A shadow octave rings with most notes, at much the same level; a few octave notes, or one much
    // louder than the rest, are another part landing on the same note.
    const partners = [...taken].filter((m) => !chosen.includes(m));
    const partnerLevel = partners.map((m) => m.level).sort((a, b) => a - b)[partners.length >> 1] ?? 0;
    for (const m of partners) if (partners.length < pick.slots.length * 0.3 || m.level > partnerLevel * 2) taken.delete(m);
    left = left.filter((n) => !taken.has(n));
    const voice: Voice = { rate: pick.rate, phase: pick.phase, slots: chosen.map((n) => (n ? n.midi : null)), notes: [...taken], chosen };
    // The same part again an octave away (a bell rings below its note too): one part, in the louder octave.
    const twin = voices.find((v) => v.rate === voice.rate && onGrid(v.phase - voice.phase, period));
    if (twin && octaveTwins(twin, voice)) {
      const merged = mergeTwins(twin, voice);
      voices[voices.indexOf(twin)] = merged.voice;
      left.push(...merged.released);
      left.sort((a, b) => a.t - b.t);
    } else voices.push(voice);
  }
  return voices;
}

const sameClass = (a: number, b: number): boolean => Math.abs(((((a - b + 6) % 12) + 12) % 12) - 6) < 0.6;
const onGrid = (dt: number, period: number): boolean => Math.abs(dt / period - Math.round(dt / period)) * period < Math.min(0.05, period * 0.1);
const typicalLevel = (v: Voice): number => {
  const ls = v.chosen.filter((n): n is Note => !!n).map((n) => n.level).sort((a, b) => a - b);
  return ls[ls.length >> 1] ?? 0;
};

/** Two parts on one grid playing the same notes an octave apart, most of the time. */
function octaveTwins(a: Voice, b: Voice): boolean {
  const shift = Math.round((b.phase - a.phase) * a.rate);
  let both = 0;
  let same = 0;
  b.chosen.forEach((n, j) => {
    const m = a.chosen[j + shift];
    if (!n || !m) return;
    both++;
    // One octave apart exactly: a bass two octaves under a tune on the same notes is its own part.
    if (Math.abs(Math.abs(n.midi - m.midi) - 12) < 0.6) same++;
  });
  return both >= 4 && same / both >= 0.6;
}

/**
 * Twins as one part, in the louder one's octave. Where they disagree, the
 * louder one's note stands, and the quieter one's goes back to be heard as
 * part of something else (a bass starting with the bell, say).
 */
function mergeTwins(a: Voice, b: Voice): { voice: Voice; released: Note[] } {
  const [loud, quiet] = typicalLevel(a) >= typicalLevel(b) ? [a, b] : [b, a];
  const period = 1 / a.rate;
  const from = Math.min(a.phase, b.phase);
  const count = Math.round((Math.max(a.phase + (a.chosen.length - 1) * period, b.phase + (b.chosen.length - 1) * period) - from) / period) + 1;
  const at = (v: Voice, i: number): Note | null => v.chosen[Math.round((from + i * period - v.phase) / period)] ?? null;
  const register = loud.chosen.filter((n): n is Note => !!n).map((n) => n.midi).sort((x, y) => x - y);
  const centre = register[register.length >> 1] ?? 60;
  const released: Note[] = [];
  const quietLevel = typicalLevel(quiet);
  const chosen: (Note | null)[] = [];
  const slots: (number | null)[] = [];
  for (let i = 0; i < count; i++) {
    const l = at(loud, i);
    const q = at(quiet, i);
    if (l) {
      chosen.push(l);
      slots.push(l.midi);
      if (q && (!sameClass(l.midi, q.midi) || q.level > quietLevel * 2) && quiet.notes.includes(q)) released.push(q);
    } else if (q) {
      chosen.push(q);
      // Moved into the louder one's octave.
      slots.push(q.midi + 12 * Math.round((centre - q.midi) / 12));
    } else {
      chosen.push(null);
      slots.push(null);
    }
  }
  // The quieter octave rings softly all along; a note there much louder than the rest of it is another part's.
  const shadows = [...a.notes, ...b.notes].filter((n) => !chosen.includes(n) && !released.includes(n));
  const shadowLevel = shadows.map((n) => n.level).sort((x, y) => x - y)[shadows.length >> 1] ?? 0;
  for (const n of shadows) if (n.level > shadowLevel * 2) released.push(n);
  const notes = [...a.notes, ...b.notes].filter((n) => !released.includes(n));
  return { voice: { rate: a.rate, phase: from, slots, notes, chosen }, released };
}

/**
 * Every moment something might start, in seconds: each peak of an onset
 * envelope above its surroundings, however close to the last. Looser than the
 * onsets used for tempo, as two parts often start notes a few hundredths
 * apart; a peak where nothing tonal starts simply gives no note.
 */
export function candidateOnsets(env: Float32Array, frameRate: number, toTime: (frame: number) => number): number[] {
  const out: number[] = [];
  const wide = Math.round(frameRate * 0.15);
  let mean = 0;
  for (const v of env) mean += v;
  mean /= Math.max(1, env.length);
  for (let i = 1; i < env.length - 1; i++) {
    if (env[i] < env[i - 1] || env[i] < env[i + 1]) continue;
    let local = 0;
    let n = 0;
    for (let j = Math.max(0, i - wide); j <= Math.min(env.length - 1, i + wide); j++) {
      local += env[j];
      n++;
    }
    if (env[i] > (local / n) * 1.15 && env[i] > mean * 0.5) out.push(toTime(i));
  }
  return out;
}

/**
 * One note per pitch per moment (of notes at the same pitch a few hundredths
 * apart, the stronger), leaving out faint ones: overtones and room.
 */
export function dedupe(notes: Note[]): Note[] {
  const levels = notes.map((n) => n.level).sort((a, b) => a - b);
  const strong = levels[Math.floor(levels.length * 0.9)] ?? 0;
  const out: Note[] = [];
  for (const n of [...notes].sort((a, b) => b.level - a.level)) {
    if (n.level < strong * 0.15) break;
    if (!out.some((m) => Math.abs(m.t - n.t) < 0.07 && Math.abs(m.midi - n.midi) < 0.6)) out.push(n);
  }
  return out.sort((a, b) => a.t - b.t);
}
