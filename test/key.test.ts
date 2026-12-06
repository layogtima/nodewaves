import { describe, expect, it } from 'vitest';
import { inspectorLayout, entities } from '../src/layout';
import { createPatch, degreeSemitones, SCALE_IDS, SCALES, snapNote, validatePatch } from '../src/model';
import { Store } from '../src/store';

const pc = (hz: number): number => (((Math.round(69 + 12 * Math.log2(hz / 440)) % 12) + 12) % 12);
const onNote = (hz: number): boolean => Math.abs(12 * Math.log2(hz / 440) - Math.round(12 * Math.log2(hz / 440))) < 1e-6;

describe('key and scale', () => {
  it('snaps to A minor pentatonic unless told otherwise, as it always has', () => {
    for (let hz = 60; hz < 2000; hz *= 1.037) expect([9, 0, 2, 4, 7]).toContain(pc(snapNote(hz)));
  });

  it('snaps to the notes of any key and scale', () => {
    // C major: the white keys.
    for (let hz = 60; hz < 2000; hz *= 1.037) {
      const s = snapNote(hz, 0, 'major');
      expect(onNote(s)).toBe(true);
      expect([0, 2, 4, 5, 7, 9, 11]).toContain(pc(s));
      // Never further than the widest gap in the scale allows.
      expect(Math.abs(12 * Math.log2(s / hz))).toBeLessThanOrEqual(1.01);
    }
    // D dorian is the white keys too, from D.
    for (let hz = 60; hz < 2000; hz *= 1.037) expect([0, 2, 4, 5, 7, 9, 11]).toContain(pc(snapNote(hz, 2, 'dorian')));
  });

  it('every scale starts on its root, rises, and stays inside an octave', () => {
    for (const id of SCALE_IDS) {
      const notes = SCALES[id].notes as readonly number[];
      expect(notes[0], id).toBe(0);
      expect([...notes].sort((a, b) => a - b), id).toEqual([...notes]);
      expect(notes[notes.length - 1], id).toBeLessThan(12);
    }
  });

  it("changing the patch's scale settles quantized pitches and moves the melodies that were following it", () => {
    const store = new Store(createPatch());
    const osc = store.addNode('saw', 0, 0);
    store.setParam(osc.id, 'freq', 261.6255653005986); // C4: in A minor pentatonic, not in A major
    const loose = store.addNode('sine', 0, 100);
    store.setQuantize(loose.id, false);
    store.setParam(loose.id, 'freq', 261.6255653005986);
    const follows = store.addNode('steps', -100, 0);
    const own = store.addNode('steps', -100, 100);
    store.setScale(own.id, 'chromatic');
    const tune = [...store.patch.nodes.find((n) => n.id === follows.id)!.steps!];
    const before = tune.map((d) => degreeSemitones(d, 'pentatonic'));

    expect(store.setPatchScale('major')).toBe(true);
    const at = (id: string) => store.patch.nodes.find((n) => n.id === id)!;
    expect([9, 11, 1, 2, 4, 6, 8]).toContain(pc(at(osc.id).params.freq));
    expect(pc(at(osc.id).params.freq)).not.toBe(0);
    // Unquantized: left exactly where it was.
    expect(at(loose.id).params.freq).toBeCloseTo(261.6255653005986, 6);
    expect(at(follows.id).scale).toBe('major');
    at(follows.id).steps!.forEach((d, i) => expect(Math.abs(degreeSemitones(d, 'major') - before[i])).toBeLessThanOrEqual(1));
    // Set by hand to another scale: not the patch's to move.
    expect(at(own.id).scale).toBe('chromatic');
    // A new melody starts in the patch's scale.
    expect(store.addNode('steps', 0, 200).scale).toBe('major');

    store.undo(); // the new steps node
    store.undo(); // the scale change, all of it
    expect(store.patch.scale).toBeUndefined();
    expect(at(follows.id).scale).toBeUndefined();
    expect(at(follows.id).steps).toEqual(tune);
    expect(pc(at(osc.id).params.freq)).toBe(0);
  });

  it("changing the key moves every quantized pitch by the same interval, the shorter way", () => {
    const store = new Store(createPatch());
    const a = store.addNode('saw', 0, 0); // A3, 220 Hz
    const e = store.addNode('sine', 0, 100);
    store.setParam(e.id, 'freq', 329.6275569128699); // E4
    const loose = store.addNode('sine', 0, 200);
    store.setQuantize(loose.id, false);
    const wobble = store.addNode('sine', 0, 300);
    store.setParam(wobble.id, 'freq', 5);
    const at = (id: string) => store.patch.nodes.find((n) => n.id === id)!.params.freq;

    expect(store.setPatchKey(0)).toBe(true); // A to C: up three semitones
    expect(at(a.id)).toBeCloseTo(220 * 2 ** (3 / 12), 6);
    expect(at(e.id)).toBeCloseTo(329.6275569128699 * 2 ** (3 / 12), 6);
    expect(at(loose.id)).toBe(220);
    expect(at(wobble.id)).toBe(5);
    expect(store.setPatchKey(7)).toBe(true); // C to G: down five, not up seven
    expect(at(a.id)).toBeCloseTo(220 * 2 ** (-2 / 12), 6);
    expect(store.setPatchKey(7)).toBe(false);
    store.undo();
    store.undo();
    expect(store.patch.key).toBeUndefined();
    expect(at(a.id)).toBeCloseTo(220, 6);
  });

  it('is saved with the patch, and bad values are dropped', () => {
    const store = new Store(createPatch());
    store.setPatchKey(2);
    store.setPatchScale('dorian');
    const back = validatePatch(JSON.parse(JSON.stringify(store.patch)));
    expect([back.key, back.scale]).toEqual([2, 'dorian']);
    const bad = validatePatch({ ...createPatch(), key: 14, scale: 'wobbly' });
    expect([bad.key, bad.scale]).toEqual([undefined, undefined]);
    expect(validatePatch(createPatch()).key).toBeUndefined();
  });

  it('shows on the speaker, and only there', () => {
    const store = new Store(createPatch());
    const osc = store.addNode('sine', -200, 0);
    const view = { w: 1280, h: 800 };
    const kinds = (id: string): string[] =>
      inspectorLayout(entities(store.patch).find((e) => e.id === id)!, view, undefined, 1, undefined, { key: 9, scale: 'pentatonic' }).rows.map((r) => r.kind);
    expect(kinds('out')).toEqual(['param', 'key', 'scale']);
    expect(kinds(osc.id)).toEqual(['param', 'param', 'toggle']);
  });
});
