import { describe, expect, it } from 'vitest';
import example from '../examples/pluck-garden.nodewaves.json';
import {
  createPatch,
  MAX_DEGREE,
  randomSteps,
  degreeOffset,
  degreeSemitones,
  formatParam,
  formatValue,
  makeNode,
  noteName,
  OUTPUT_ID,
  paramFraction,
  snapFraction,
  snapNote,
  snapParam,
  snapRate,
  SPECS,
  sweepValue,
  validatePatch,
  wouldCycle,
  type Patch,
  quantizable,
  nudgeValue,
} from '../src/model';

function chain(): Patch {
  const patch = createPatch();
  patch.nodes.push(makeNode('sine', 0, 0, 'a'), makeNode('sine', 0, 0, 'b'), makeNode('lowpass', 0, 0, 'f'));
  patch.wires.push(
    { id: 'w1', from: 'a', to: 'b', port: 'freq' },
    { id: 'w2', from: 'b', to: 'f', port: 'input' },
    { id: 'w3', from: 'f', to: OUTPUT_ID, port: 'input' },
  );
  return patch;
}

describe('wouldCycle', () => {
  it('allows a new forward connection', () => {
    expect(wouldCycle(chain(), 'a', 'f')).toBe(false);
  });
  it('refuses a direct loop back', () => {
    expect(wouldCycle(chain(), 'b', 'a')).toBe(true);
  });
  it('refuses a loop through several nodes, including modulation wires', () => {
    expect(wouldCycle(chain(), 'f', 'a')).toBe(true);
  });
  it('refuses a self connection', () => {
    expect(wouldCycle(chain(), 'a', 'a')).toBe(true);
  });
});

describe('formatValue', () => {
  it('shows three significant digits', () => {
    expect(formatValue(220)).toBe('220');
    expect(formatValue(0.5)).toBe('0.5');
    expect(formatValue(12.345)).toBe('12.3');
    expect(formatValue(0)).toBe('0');
  });
  it('shows thousands as k', () => {
    expect(formatValue(1030)).toBe('1.03k');
    expect(formatValue(999.9)).toBe('1k');
    expect(formatValue(20000)).toBe('20k');
  });
  it('keeps small values plain', () => {
    expect(formatValue(0.001)).toBe('0.001');
  });
});

describe('formatParam', () => {
  const freq = SPECS.sine.params.find((p) => p.key === 'freq')!;
  const decay = SPECS.pulse.params.find((p) => p.key === 'decay')!;
  it('names the note when a frequency sits on one', () => {
    expect(formatParam(freq, 220)).toBe('A3 · 220');
    expect(formatParam(freq, 231)).toBe('231');
  });
  it('does not name notes for slow movers or for other params', () => {
    expect(formatParam(freq, 2)).toBe('2');
    expect(formatParam(SPECS.lowpass.params[0], 440)).toBe('440');
  });
  it('adds units', () => {
    expect(formatParam(decay, 0.25)).toBe('0.25s');
  });
  it('shows a fourth digit for free pitch and rate, and only those', () => {
    const rate = SPECS.pulse.params.find((p) => p.key === 'rate')!;
    expect(formatParam(freq, 223.37, true)).toBe('223.4');
    expect(formatParam(freq, 1234.5, true)).toBe('1.235k');
    expect(formatParam(rate, 2.345, true)).toBe('2.345/s');
    expect(formatParam(decay, 0.2346, true)).toBe('0.235s');
  });
});

describe('nudgeValue', () => {
  const freq = SPECS.sine.params.find((p) => p.key === 'freq')!;
  const rate = SPECS.pulse.params.find((p) => p.key === 'rate')!;
  const length = SPECS.steps.params.find((p) => p.key === 'length')!;
  const fb = SPECS.echo.params.find((p) => p.key === 'feedback')!;
  const gain = SPECS.sine.params.find((p) => p.key === 'gain')!;
  it('walks quantized pitch along the scale', () => {
    expect(noteName(nudgeValue(freq, 220, 1, false, false))).toBe('C4');
    expect(noteName(nudgeValue(freq, 220, -1, false, false))).toBe('G3');
  });
  it('moves free pitch by a semitone, or a tenth of one', () => {
    expect(nudgeValue(freq, 220, 1, false, true)).toBeCloseTo(233.08, 1);
    expect(12 * Math.log2(nudgeValue(freq, 220, 1, true, false) / 220)).toBeCloseTo(0.1, 6);
  });
  it('walks quantized rate along the beat grid', () => {
    expect(nudgeValue(rate, 2, 1, false, false)).toBe(3);
    expect(nudgeValue(rate, 2, -1, false, false)).toBe(1.5);
  });
  it('steps whole numbers by one and linear settings by a fortieth', () => {
    expect(nudgeValue(length, 8, 1, false, false)).toBe(9);
    expect(nudgeValue(fb, 0.45, 1, false, false)).toBeCloseTo(0.45 + 0.95 / 40, 9);
  });
  it('can bring a gain down to nothing and back', () => {
    let g = 0.002;
    for (let i = 0; i < 10; i++) g = nudgeValue(gain, g, -1, false, false);
    expect(g).toBe(0);
    expect(nudgeValue(gain, 0, 1, false, false)).toBeGreaterThan(0);
  });
  it('stays in range', () => {
    expect(nudgeValue(freq, 20000, 1, false, true)).toBe(20000);
    expect(nudgeValue(length, 16, 1, false, false)).toBe(16);
  });
});

describe('quantize', () => {
  it('applies to anything with pitch or rate', () => {
    expect(['sine', 'saw', 'pulse', 'steps'].every((t) => quantizable(t as 'sine'))).toBe(true);
    expect(['lowpass', 'noise', 'echo', 'output'].some((t) => quantizable(t as 'sine'))).toBe(false);
  });
  it('survives saving and loading, but only where it means something', () => {
    const patch = validatePatch({
      nodes: [
        { id: 'a', type: 'sine', x: 0, y: 0, params: { freq: 223.4 }, free: true },
        { id: 'b', type: 'lowpass', x: 0, y: 0, params: {}, free: true },
        { id: 'c', type: 'pulse', x: 0, y: 0, params: {}, free: 'yes' },
      ],
    });
    expect(patch.nodes.map((n) => n.free)).toEqual([undefined, true, undefined, undefined]);
    expect(patch.nodes[1].params.freq).toBe(223.4);
  });
});

describe('snapping', () => {
  const freq = SPECS.sine.params.find((p) => p.key === 'freq')!;
  it('pulls a frequency to the nearest note of the scale', () => {
    expect(snapNote(225)).toBeCloseTo(220, 6); // A3
    expect(snapNote(250)).toBeCloseTo(261.626, 2); // B3 is not in the scale; C4 is
    expect(noteName(snapNote(250))).toBe('C4');
  });
  it('only ever lands on A, C, D, E or G', () => {
    for (let hz = 30; hz < 8000; hz *= 1.037) expect(noteName(snapNote(hz))).toMatch(/^[ACDEG]-?\d$/);
  });
  it('leaves sub-audio rates alone', () => {
    expect(snapNote(3.3)).toBe(3.3);
  });
  it('pulls pulse rates onto values that divide into each other', () => {
    expect(snapRate(2.2)).toBe(2);
    expect(snapRate(4.6)).toBe(4);
    expect(snapRate(5.2)).toBe(6);
    expect(snapRate(0.07)).toBe(0.07);
  });
  it('is bypassed when sweeping free', () => {
    expect(snapParam(freq, 225, true)).toBe(225);
    expect(snapParam(freq, 225, false)).toBeCloseTo(220, 6);
    expect(snapParam(SPECS.lowpass.params[0], 225, false)).toBe(225);
  });
});

describe('sweepValue', () => {
  const freq = SPECS.sine.params.find((p) => p.key === 'freq')!;
  const gain = SPECS.sine.params.find((p) => p.key === 'gain')!;

  it('is multiplicative: equal travel scales by equal ratios', () => {
    const up = sweepValue(freq, 100, 50, false);
    const upAgain = sweepValue(freq, up, 50, false);
    expect(upAgain / up).toBeCloseTo(up / 100, 6);
    expect(sweepValue(freq, up, -50, false)).toBeCloseTo(100, 6);
  });
  it('crosses more than a decade in a 300px drag', () => {
    expect(sweepValue(freq, 100, 300, false)).toBeGreaterThan(1000);
  });
  it('moves less with fine control', () => {
    expect(sweepValue(freq, 100, 50, true)).toBeLessThan(sweepValue(freq, 100, 50, false));
  });
  it('clamps to the range', () => {
    expect(sweepValue(freq, 15000, 5000, false)).toBe(20000);
    expect(sweepValue(freq, 0.02, -5000, false)).toBe(0.01);
  });
  it('sweeps linear params by addition, across the whole range in one drag', () => {
    const mix = SPECS.space.params.find((p) => p.key === 'mix')!;
    expect(sweepValue(mix, 0.4, 28, false)).toBeCloseTo(0.5, 6);
    expect(sweepValue(mix, 0.4, -500, false)).toBe(0);
    expect(sweepValue(mix, 0.4, 500, false)).toBe(1);
  });
  it('can reach zero and leave it again', () => {
    expect(sweepValue(gain, 0.001, -10, false)).toBe(0);
    expect(sweepValue(gain, 0, -10, false)).toBe(0);
    expect(sweepValue(gain, 0, 10, false)).toBeGreaterThan(0);
  });
});

describe('paramFraction', () => {
  const freq = SPECS.sine.params.find((p) => p.key === 'freq')!;
  it('maps the range onto 0..1', () => {
    expect(paramFraction(freq, freq.min)).toBe(0);
    expect(paramFraction(freq, freq.max)).toBe(1);
    expect(paramFraction(freq, 220)).toBeGreaterThan(0.5);
  });
});

describe('validatePatch', () => {
  it('ignores marker strokes saved by older versions', () => {
    const patch = validatePatch({ nodes: [], strokes: [{ id: 's', pts: [0, 0, 10, 10] }] });
    expect('strokes' in patch).toBe(false);
  });
  it('round-trips a valid patch through JSON', () => {
    const patch = chain();
    expect(validatePatch(JSON.parse(JSON.stringify(patch)))).toEqual(patch);
  });
  it('rejects things that are not patches', () => {
    expect(() => validatePatch(null)).toThrow();
    expect(() => validatePatch({ hello: 'world' })).toThrow();
  });
  it('adds an output node if one is missing', () => {
    const patch = validatePatch({ nodes: [{ id: 'a', type: 'sine', x: 1, y: 2, params: {} }] });
    expect(patch.nodes.filter((n) => n.type === 'output')).toHaveLength(1);
    expect(patch.nodes.find((n) => n.id === 'a')?.params).toEqual({ freq: 220, gain: 0.5 });
  });
  it('clamps parameters and drops unknown node types', () => {
    const patch = validatePatch({
      nodes: [
        { id: 'a', type: 'sine', x: 0, y: 0, params: { freq: 1e9, gain: -4 } },
        { id: 'b', type: 'theremin', x: 0, y: 0 },
      ],
    });
    expect(patch.nodes.find((n) => n.id === 'a')?.params).toEqual({ freq: 20000, gain: 0 });
    expect(patch.nodes.some((n) => n.id === 'b')).toBe(false);
  });
  it('pulls gains from older patches into the current range', () => {
    const patch = validatePatch({ nodes: [{ id: 'a', type: 'square', x: 0, y: 0, params: { freq: 315, gain: 2195 } }] });
    expect(patch.nodes.find((n) => n.id === 'a')?.params.gain).toBe(8);
  });
  it('drops wires that dangle, name a missing port, or close a loop', () => {
    const raw = JSON.parse(JSON.stringify(chain()));
    raw.wires.push(
      { id: 'x1', from: 'a', to: 'ghost', port: 'freq' },
      { id: 'x2', from: 'a', to: 'f', port: 'resonance' },
      { id: 'x3', from: 'f', to: 'a', port: 'freq' },
      { id: 'x4', from: OUTPUT_ID, to: 'a', port: 'freq' },
    );
    expect(validatePatch(raw).wires.map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);
  });
  it('drops group references to groups that do not exist', () => {
    const patch = validatePatch({ nodes: [{ id: 'a', type: 'sine', x: 0, y: 0, group: 'nope' }] });
    expect(patch.nodes.find((n) => n.id === 'a')?.group).toBeUndefined();
  });
});

describe('steps', () => {
  it('maps scale degrees to semitones of the pentatonic scale', () => {
    expect([0, 1, 2, 3, 4, 5, 10].map((d) => degreeSemitones(d))).toEqual([0, 3, 5, 7, 10, 12, 24]);
  });
  it('sends pitch as a fraction of the root, so an oscillator tracks it', () => {
    expect(degreeOffset(0)).toBe(0); // root: pitch unchanged
    expect(degreeOffset(5)).toBeCloseTo(1, 10); // octave: pitch doubled
    expect(220 * (1 + degreeOffset(3))).toBeCloseTo(329.63, 1); // A3 up to E4
  });
  it('gives a new steps node a melody, and length is always whole', () => {
    const node = makeNode('steps', 0, 0);
    expect(node.steps).toHaveLength(16);
    const length = SPECS.steps.params.find((p) => p.key === 'length')!;
    expect(snapParam(length, 5.4, false)).toBe(5);
    expect(snapParam(length, 5.6, true)).toBe(6);
  });
  it('repairs a melody loaded from a file', () => {
    const patch = validatePatch({
      nodes: [{ id: 's', type: 'steps', x: 0, y: 0, params: { rate: 2, length: 4.4 }, steps: [3, 99, -2, 1.6, 'x'] }],
    });
    const node = patch.nodes.find((n) => n.id === 's')!;
    expect(node.steps).toHaveLength(16);
    expect(node.steps!.slice(0, 4)).toEqual([3, 10, 0, 2]);
    expect(node.params.length).toBe(4);
  });
});

describe('pulse shift', () => {
  const shift = SPECS.pulse.params.find((p) => p.key === 'shift')!;
  it('snaps to eighths and thirds of a beat, wrapping past the last', () => {
    expect(snapFraction(0.48)).toBe(0.5);
    expect(snapFraction(0.3)).toBeCloseTo(1 / 3, 9);
    expect(snapFraction(0.97)).toBe(0);
    expect(snapParam(shift, 0.26, false)).toBe(0.25);
    expect(snapParam(shift, 0.26, true)).toBe(0.26);
  });
  it('steps through the fractions with the keyboard, and reads as one', () => {
    expect(nudgeValue(shift, 0, 1, false, false)).toBe(1 / 8);
    expect(nudgeValue(shift, 0, -1, false, false)).toBe(7 / 8);
    expect(formatParam(shift, 0.5)).toBe('1/2');
    expect(formatParam(shift, 2 / 3)).toBe('2/3');
  });
});

describe('example patch', () => {
  it('loads without anything being dropped or repaired', () => {
    const patch = validatePatch(example);
    expect(patch.nodes).toHaveLength(example.nodes.length);
    expect(patch.wires).toHaveLength(example.wires.length);
    expect(patch.nodes.map((n) => n.params)).toEqual(example.nodes.map((n) => n.params));
  });
  it('fits a laptop window without panning', () => {
    for (const n of example.nodes) {
      expect(Math.abs(n.x)).toBeLessThanOrEqual(450);
      expect(Math.abs(n.y)).toBeLessThanOrEqual(300);
    }
  });
});

describe('randomSteps', () => {
  it('writes a full melody of valid notes that mostly moves by small steps', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const steps = randomSteps(random);
    expect(steps).toHaveLength(16);
    for (const d of steps) {
      expect(Number.isInteger(d)).toBe(true);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(MAX_DEGREE);
    }
    const jumps = steps.slice(1).map((d, i) => Math.abs(d - steps[i]));
    expect(Math.max(...jumps)).toBeLessThanOrEqual(4);
    expect(new Set(steps).size).toBeGreaterThan(2);
  });
});
