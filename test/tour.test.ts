import { describe, expect, it } from 'vitest';
import { OUTPUT_ID, PICKER_TYPES } from '../src/model';
import { Store } from '../src/store';
import { LESSONS, Tour, type Advance } from '../src/tour';
import { MemoryStorage } from './memory-storage';

/** A store whose actions feed a tour, collecting every advance. */
function rig(storage = new MemoryStorage()) {
  const store = new Store();
  const tour = new Tour(storage);
  const advances: Advance[] = [];
  store.onAction((a) => {
    const adv = tour.handle(a, store.patch);
    if (adv) advances.push(adv);
  });
  return { store, tour, advances, storage };
}

describe('tour', () => {
  it('starts with only the sine, plus cutting and deleting to fix mistakes', () => {
    const { tour } = rig();
    expect(PICKER_TYPES.filter((t) => tour.can(t))).toEqual(['sine']);
    expect(tour.can('cut')).toBe(true);
    expect(tour.can('trash')).toBe(true);
    for (const f of ['undo', 'group', 'library'] as const) expect(tour.can(f)).toBe(false);
    expect(tour.lesson?.title).toBe(LESSONS[0].title);
  });

  it('walks through every lesson, unlocking the whole instrument', () => {
    const { store, tour, advances } = rig();
    const sine = store.addNode('sine', -200, 0);
    store.connect(sine.id, OUTPUT_ID, 'input');
    expect(tour.can('undo')).toBe(true);
    expect(tour.can('saw')).toBe(false);

    store.setParam(sine.id, 'freq', 330);
    expect(['triangle', 'saw', 'square'].every((t) => tour.can(t as 'saw'))).toBe(true);

    const saw = store.addNode('saw', -200, -150);
    store.connect(saw.id, sine.id, 'freq');
    const pulse = store.addNode('pulse', -300, 100);
    store.connect(pulse.id, sine.id, 'gain');
    expect(tour.can('lowpass')).toBe(true);

    // A filter only counts once sound goes in and comes out.
    const lp = store.addNode('lowpass', -100, 0);
    store.connect(sine.id, lp.id, 'input');
    expect(tour.step).toBe(5);
    store.connect(lp.id, OUTPUT_ID, 'input');
    expect(tour.step).toBe(6);

    const steps = store.addNode('steps', -300, 200);
    store.connect(steps.id, sine.id, 'freq');
    const echo = store.addNode('echo', 100, 0);
    store.connect(lp.id, echo.id, 'input');
    store.connect(echo.id, OUTPUT_ID, 'input');
    expect(tour.can('cut')).toBe(true);

    store.cutWires([store.patch.wires[0].id]);
    expect(tour.can('trash')).toBe(true);
    store.deleteNode(steps.id);
    expect(tour.can('group')).toBe(true);
    store.groupNodes([saw.id, pulse.id]);
    expect(tour.can('library')).toBe(true);
    expect(tour.finished).toBe(false);

    const last = tour.handle({ kind: 'library' }, store.patch);
    expect(last?.finished).toBe(true);
    expect(tour.finished).toBe(true);
    expect(tour.lesson).toBeNull();
    expect(advances.length + 1).toBe(LESSONS.length);
    expect(PICKER_TYPES.every((t) => tour.can(t))).toBe(true);
  });

  it('only listens for the current lesson', () => {
    const { store, tour } = rig();
    const sine = store.addNode('sine', 0, 100);
    // Sweeping pitch is lesson 3; doing it during lesson 2 does not skip ahead.
    store.setParam(sine.id, 'freq', 330);
    expect(tour.step).toBe(1);
    // A wire somewhere other than the speaker is not lesson 2 either.
    const other = store.addNode('sine', 0, -100);
    store.connect(other.id, sine.id, 'freq');
    expect(tour.step).toBe(1);
    store.connect(sine.id, OUTPUT_ID, 'input');
    expect(tour.step).toBe(2);
  });

  it('remembers progress, and can be skipped or restarted', () => {
    const storage = new MemoryStorage();
    const { store } = rig(storage);
    store.addNode('sine', 0, 0);
    const again = new Tour(storage);
    expect(again.step).toBe(1);
    again.skip();
    expect(new Tour(storage).finished).toBe(true);
    again.restart();
    const fresh = new Tour(storage);
    expect(fresh.step).toBe(0);
    expect(fresh.finished).toBe(false);
  });

  it('lets returning visitors skip it, but only when nothing was saved', () => {
    expect(new Tour(new MemoryStorage(), true).finished).toBe(true);
    const storage = new MemoryStorage();
    new Tour(storage).restart();
    expect(new Tour(storage, true).finished).toBe(false);
  });

  it('survives damaged progress', () => {
    const storage = new MemoryStorage();
    storage.setItem('nodewaves.tour.v1', '{nope');
    expect(new Tour(storage).step).toBe(0);
    storage.setItem('nodewaves.tour.v1', JSON.stringify({ step: 999 }));
    expect(new Tour(storage).finished).toBe(true);
  });
});
