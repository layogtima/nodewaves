import { describe, expect, it } from 'vitest';
import { Cmaes, closeness, compareBands, difference, fingerprint, foldKnobs, knobPosition, knobsOf, knobValue, MATCH_RATE, withKnobs } from '../src/match';
import { seeded } from '../src/offline';
import { buildTracePatch, type TraceResult } from '../src/trace';

const SR = MATCH_RATE;

function noise(seconds: number, seed: number): Float32Array {
  const r = seeded(seed);
  return new Float32Array(Math.floor(SR * seconds)).map(() => (r() * 2 - 1) * 0.3);
}

/** Noise through a one-pole lowpass at `fc`. */
function dark(seconds: number, seed: number, fc: number): Float32Array {
  const x = noise(seconds, seed);
  const a = 1 - Math.exp((-2 * Math.PI * fc) / SR);
  let y = 0;
  return x.map((v) => (y += a * (v * 4 - y)));
}

function tone(seconds: number, hz: number): Float32Array {
  return new Float32Array(Math.floor(SR * seconds)).map((_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / SR));
}

describe('hearing how alike two sounds are', () => {
  it('finds a sound identical to itself', () => {
    const f = fingerprint(dark(6, 1, 800));
    expect(difference(f, f, true).total).toBe(0);
    expect(closeness(0)).toBe(100);
  });

  it('hears two takes of the same noise as alike, whatever the grain', () => {
    const d = difference(fingerprint(noise(6, 1)), fingerprint(noise(6, 2)), false);
    expect(d.total).toBeLessThan(0.15);
  });

  it('hears a darker noise as a different shape', () => {
    const d = difference(fingerprint(noise(6, 1)), fingerprint(dark(6, 2, 400)), false);
    expect(d.shape).toBeGreaterThan(1);
    expect(d.brightness).toBeGreaterThan(1);
  });

  it('tells a tone from noise', () => {
    const d = difference(fingerprint(tone(6, 440)), fingerprint(dark(6, 1, 440)), false);
    expect(d.tonal).toBeGreaterThan(3);
  });

  it('hears swells, and how often they come, without caring when', () => {
    const swell = (rate: number, phase: number): Float32Array =>
      noise(10, 3).map((v, i) => v * (0.55 + 0.45 * Math.sin(2 * Math.PI * rate * (i / SR) + phase)));
    const a = fingerprint(swell(0.5, 0));
    const shifted = difference(a, fingerprint(swell(0.5, 2)), false);
    const faster = difference(a, fingerprint(swell(4, 0)), false);
    const steady = difference(a, fingerprint(noise(10, 4)), false);
    expect(shifted.movement).toBeLessThan(0.5);
    expect(faster.movement).toBeGreaterThan(shifted.movement * 3);
    expect(steady.movement).toBeGreaterThan(shifted.movement * 3);
  });

  it('counts when things happen only when asked to', () => {
    const beats = (offset: number): Float32Array =>
      noise(6, 5).map((v, i) => v * Math.exp(-(((i / SR + offset) % 0.5) / 0.03)));
    const a = fingerprint(beats(0));
    const b = fingerprint(beats(0.25));
    expect(difference(a, b, true).timeline).toBeGreaterThan(difference(a, a, true).timeline + 0.5);
    expect(difference(a, b, false).timeline).toBe(0);
  });

  it('grows less close the more unlike', () => {
    const f = fingerprint(noise(6, 1));
    const near = difference(f, fingerprint(dark(6, 2, 6000)), false).total;
    const far = difference(f, fingerprint(dark(6, 2, 200)), false).total;
    expect(closeness(near)).toBeGreaterThan(closeness(far));
  });
});

describe('telling you what is different', () => {
  it('names the bands that are out of balance, ignoring overall loudness', () => {
    const original = fingerprint(noise(6, 1));
    // The same noise, quieter overall and darker: not "too quiet everywhere", but "not enough" up top.
    const sketch = fingerprint(dark(6, 2, 1200).map((v) => v * 0.3));
    const c = compareBands(original, sketch);
    expect(c.bands).toHaveLength(8);
    expect(c.bands.map((b) => b.name)).toEqual(['sub', 'boom', 'warm', 'body', 'mid', 'pres', 'bite', 'air']);
    expect(c.notes.some((n) => n.startsWith('not enough') && /(bite|air|presence)/.test(n))).toBe(true);
    expect(c.notes.some((n) => n.includes('too much') && /(bite|air)/.test(n))).toBe(false);
  });

  it('notices when one sound is hits and the other held', () => {
    const steady = fingerprint(noise(6, 3));
    const hits = fingerprint(noise(6, 4).map((v, i) => v * Math.exp(-((i / SR) % 0.25) / 0.01)));
    expect(compareBands(hits, steady).notes.join(' ')).toMatch(/mostly hits; the sketch's is steady/);
  });
});

describe('the search', () => {
  it('finds the bottom of a stretched, tilted bowl', () => {
    const target = [0.3, 0.7, 0.5, 0.2, 0.9, 0.4];
    const f = (x: number[]): number => x.reduce((s, v, i) => s + 10 ** (i / 2) * (v - target[i]) ** 2, 0) + 0.5 * (x[0] - target[0]) * (x[1] - target[1]);
    const es = new Cmaes(new Array(6).fill(0.5), 0.3, seeded(9));
    let best = Infinity;
    for (let g = 0; g < 150; g++) {
      const xs = es.ask();
      const scores = xs.map(f);
      best = Math.min(best, ...scores);
      es.tell(xs, scores);
    }
    expect(best).toBeLessThan(1e-8);
  });
});

describe('knobs', () => {
  const trace: TraceResult = {
    start: 0,
    rate: 2,
    root: 9,
    lead: { wave: 'saw', base: 220, steps: new Array(16).fill(0), length: 4, pluck: 0.1, cutoff: 1200, gain: 0.5, scale: 'pentatonic' },
    bass: null,
    voices: [],
    echo: null,
    beat: null,
    drums: null,
    space: { size: 2, mix: 0.3 },
    wash: {
      loop: 4,
      rate: 0.2,
      bands: [{ freq: 500, Q: 3, gain: 1.5, depth: 1, curve: [0, 1, 0.5] }],
      whistles: [{ freq: 300, Q: 9, gain: 1, depth: 0.1, band: 0 }],
    },
    pads: [],
    air: null,
    chords: null,
    confidence: 1,
  };
  const patch = buildTracePatch(trace);
  const knobs = knobsOf(patch);
  const find = (type: string, key: string) => knobs.find((k) => k.key === key && patch.nodes.find((n) => n.id === k.id)?.type === type);

  it('leaves rhythm, melody and heard pitches as traced', () => {
    expect(knobs.some((k) => patch.nodes.find((n) => n.id === k.id)?.type === 'steps')).toBe(false);
    expect(find('pulse', 'rate')).toBeUndefined();
    expect(find('saw', 'freq')).toBeUndefined();
    expect(find('pulse', 'decay')).toBeDefined();
    expect(find('lowpass', 'freq')).toBeDefined();
  });

  it("leaves contours as drawn: they are the recording's own loudness", () => {
    expect(knobs.some((k) => patch.nodes.find((n) => n.id === k.id)?.type === 'contour')).toBe(false);
  });

  it('may retune a wobble, which is felt rather than heard as a pitch', () => {
    expect(find('triangle', 'freq')).toBeDefined();
    expect(find('sine', 'freq')).toBeDefined();
  });

  it('has a fader per instrument fold, turning every sound in it up together', () => {
    // The bank's noises are levelled band by band by the tuner, so its fold gets no fader.
    const bandsFold = patch.groups.find((g) => g.name === 'bands')!.id;
    const levelled = new Set(patch.nodes.filter((n) => n.type === 'noise' && n.group === bandsFold).map((n) => n.id));
    const faders = foldKnobs(patch, levelled);
    expect(faders.length).toBe(patch.groups.filter((g) => g.name !== 'bands').length);
    const fader = faders[0];
    const inside = (p: typeof patch) => p.nodes.filter((n) => n.group === fader.id && (n.type === 'saw' || n.type === 'noise'));
    const louder = withKnobs(patch, [fader], [knobPosition(fader, 2)]);
    inside(patch).forEach((n, i) => expect(inside(louder)[i].params.gain).toBeCloseTo(n.params.gain * 2, 6));
  });

  it('puts knobs back where they were', () => {
    const at = knobs.map((k) => knobPosition(k, patch.nodes.find((n) => n.id === k.id)!.params[k.key]));
    const same = withKnobs(patch, knobs, at);
    for (const k of knobs) {
      const before = patch.nodes.find((n) => n.id === k.id)!.params[k.key];
      expect(same.nodes.find((n) => n.id === k.id)!.params[k.key]).toBeCloseTo(before, 6);
    }
    for (const k of knobs) {
      expect(knobValue(k, 0)).toBeCloseTo(k.lo, 9);
      expect(knobValue(k, 1)).toBeCloseTo(k.hi, 9);
    }
  });
});
