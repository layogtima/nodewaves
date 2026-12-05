import { describe, expect, it } from 'vitest';
import {
  allVisible,
  bloomLayout,
  entities,
  fitCamera,
  foldInlets,
  foldOutlets,
  NODE_R,
  PORT_R,
  inspectorLayout,
  MAX_ZOOM,
  MIN_ZOOM,
  PETAL_R,
  petalAt,
  rowAt,
  toScreen,
  toWorld,
  zoomAt,
  stepAt,
  stepsGrid,
  wireGeom,
  wireGeoms,
} from '../src/layout';
import { PICKER_TYPES } from '../src/model';
import { createPatch, degreeSemitones, maxDegree, OUTPUT_ID, validatePatch } from '../src/model';
import { Store } from '../src/store';

function setup() {
  const store = new Store();
  const a = store.addNode('sine', -200, 0);
  const b = store.addNode('sine', -200, 100);
  const f = store.addNode('lowpass', -100, 0);
  return { store, a, b, f };
}

describe('Store connections', () => {
  it('connects, and refuses duplicates, loops and nonsense', () => {
    const { store, a, b, f } = setup();
    expect(store.connect(a.id, f.id, 'input')).toBe('ok');
    expect(store.connect(a.id, f.id, 'input')).toBe('duplicate');
    expect(store.connect(f.id, a.id, 'freq')).toBe('cycle');
    expect(store.connect(OUTPUT_ID, a.id, 'freq')).toBe('invalid');
    expect(store.connect(b.id, a.id, 'resonance')).toBe('invalid');
    expect(store.connect(b.id, a.id, 'freq')).toBe('ok');
    expect(store.patch.wires).toHaveLength(2);
  });

  it('deleting a node removes its wires; the output cannot be deleted', () => {
    const { store, a, f } = setup();
    store.connect(a.id, f.id, 'input');
    store.connect(f.id, OUTPUT_ID, 'input');
    expect(store.deleteNode(f.id)).toBe(true);
    expect(store.patch.wires).toHaveLength(0);
    expect(store.deleteNode(OUTPUT_ID)).toBe(false);
  });
});

describe('Store undo', () => {
  it('undoes and redoes one action at a time', () => {
    const { store, a, f } = setup();
    store.connect(a.id, f.id, 'input');
    store.cutWires([store.patch.wires[0].id]);
    expect(store.patch.wires).toHaveLength(0);
    expect(store.undo()).toBe(true);
    expect(store.patch.wires).toHaveLength(1);
    expect(store.redo()).toBe(true);
    expect(store.patch.wires).toHaveLength(0);
  });

  it('treats a whole drag as one step, including a delete at the end of it', () => {
    const { store, a } = setup();
    const before = store.patch.nodes.length;
    store.begin();
    store.moveEntity('node', a.id, 500, 500);
    store.moveEntity('node', a.id, 600, 600);
    store.deleteNode(a.id);
    store.end();
    expect(store.patch.nodes).toHaveLength(before - 1);
    store.undo();
    const restored = store.patch.nodes.find((n) => n.id === a.id);
    expect(restored).toMatchObject({ x: -200, y: 0 });
  });

  it('does not record a step when nothing changed', () => {
    const store = new Store();
    store.begin();
    store.end();
    expect(store.undo()).toBe(false);
  });

  it('notifies listeners on change, undo and redo', () => {
    const store = new Store();
    let calls = 0;
    store.onChange(() => calls++);
    store.addNode('sine', 0, 0);
    store.undo();
    store.redo();
    expect(calls).toBe(3);
  });

  it('clamps parameters', () => {
    const { store, a } = setup();
    expect(store.setParam(a.id, 'freq', 1e9)).toBe(20000);
    expect(store.setParam(a.id, 'nope', 1)).toBeNull();
  });
});

describe('Store groups', () => {
  it('collapses nodes to their centroid and restores them on expand', () => {
    const { store, a, b } = setup();
    const group = store.groupNodes([a.id, b.id])!;
    expect(group).toMatchObject({ x: -200, y: 50 });
    expect(store.patch.nodes.find((n) => n.id === a.id)).toMatchObject({ group: group.id, x: 0, y: -50 });

    store.begin();
    store.moveEntity('group', group.id, 100, 100);
    store.end();
    store.expandGroup(group.id);
    expect(store.patch.groups).toHaveLength(0);
    expect(store.patch.nodes.find((n) => n.id === a.id)).toMatchObject({ x: 100, y: 50 });
    expect(store.patch.nodes.find((n) => n.id === a.id)?.group).toBeUndefined();
  });

  it('refuses to group fewer than two nodes, or the output', () => {
    const { store, a } = setup();
    expect(store.groupNodes([a.id])).toBeNull();
    expect(store.groupNodes([a.id, OUTPUT_ID])).toBeNull();
  });

  it('hides wires inside a group and re-anchors wires that cross its edge', () => {
    const { store, a, b, f } = setup();
    store.connect(a.id, b.id, 'freq');
    store.connect(b.id, f.id, 'input');
    const [inner, crossing] = store.patch.wires;
    const group = store.groupNodes([a.id, b.id])!;

    expect(wireGeom(store.patch, inner)).toBeNull();
    const geom = wireGeom(store.patch, crossing)!;
    // Starts on the rim of the group node, not at the hidden member.
    expect(Math.hypot(geom.a.x - group.x, geom.a.y - group.y)).toBeCloseTo(34, 5);
  });

  it('deleting a group deletes its members and their wires', () => {
    const { store, a, b, f } = setup();
    store.connect(b.id, f.id, 'input');
    const group = store.groupNodes([a.id, b.id])!;
    store.deleteGroup(group.id);
    expect(store.patch.nodes.map((n) => n.type).sort()).toEqual(['lowpass', 'output']);
    expect(store.patch.wires).toHaveLength(0);
  });
});

describe('picker bloom', () => {
  const view = { w: 1000, h: 700 };

  it('has one petal per node type, none overlapping', () => {
    const { petals } = bloomLayout({ x: 0, y: 0 }, view);
    expect(petals.map((p) => p.type)).toEqual(PICKER_TYPES);
    for (let i = 0; i < petals.length; i++) {
      const next = petals[(i + 1) % petals.length];
      expect(Math.hypot(petals[i].x - next.x, petals[i].y - next.y)).toBeGreaterThan(PETAL_R * 2);
    }
  });

  it('keeps every petal on screen when opened in a corner', () => {
    const { petals } = bloomLayout({ x: 495, y: -345 }, view);
    for (const p of petals) {
      expect(Math.abs(p.x) + PETAL_R).toBeLessThan(view.w / 2);
      expect(Math.abs(p.y) + PETAL_R).toBeLessThan(view.h / 2);
    }
  });

  it('draws a short list of petals closer in, still without overlap', () => {
    for (const types of [['sine'], ['sine', 'triangle', 'saw', 'square']] as const) {
      const { petals } = bloomLayout({ x: 0, y: 0 }, view, types);
      expect(petals.map((p) => p.type)).toEqual(types);
      for (const p of petals) expect(Math.hypot(p.x, p.y)).toBeLessThan(90);
      for (let i = 1; i < petals.length; i++) {
        expect(Math.hypot(petals[i].x - petals[i - 1].x, petals[i].y - petals[i - 1].y)).toBeGreaterThan(PETAL_R * 2);
      }
    }
  });

  it('hit-tests petals', () => {
    const layout = bloomLayout({ x: 0, y: 0 }, view);
    const first = layout.petals[0];
    expect(petalAt({ x: first.x + 5, y: first.y - 5 }, layout)?.type).toBe(first.type);
    expect(petalAt({ x: 0, y: 0 }, layout)).toBeUndefined();
  });
});

describe('wire ends', () => {
  it('fans apart wires that arrive at a node from nearly the same direction', () => {
    const store = new Store();
    const target = store.addNode('lowpass', 0, 0);
    // Three sources stacked to the left, straddling the 180 degree seam.
    const a = store.addNode('saw', -300, -12);
    const b = store.addNode('sine', -300, 0);
    const c = store.addNode('pulse', -300, 12);
    store.connect(a.id, target.id, 'input');
    store.connect(b.id, target.id, 'Q');
    store.connect(c.id, target.id, 'freq');

    const ends = [...wireGeoms(store.patch).values()];
    expect(ends).toHaveLength(3);
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        expect(Math.hypot(ends[i].b.x - ends[j].b.x, ends[i].b.y - ends[j].b.y)).toBeGreaterThan(14);
        expect(Math.hypot(ends[i].labelAt.x - ends[j].labelAt.x, ends[i].labelAt.y - ends[j].labelAt.y)).toBeGreaterThan(20);
      }
      // Still on the side facing the sources.
      expect(ends[i].b.x).toBeLessThan(0);
    }
  });

  it('leaves a lone wire pointing straight at its source', () => {
    const store = new Store();
    const a = store.addNode('sine', -200, 0);
    const f = store.addNode('lowpass', 0, 0);
    store.connect(a.id, f.id, 'freq');
    const g = wireGeom(store.patch, store.patch.wires[0])!;
    expect(g.b.y).toBeCloseTo(0, 6);
    expect(g.b.x).toBeCloseTo(-34, 6);
  });
});

describe('melody editing', () => {
  const view = { w: 1200, h: 800 };

  it('sets steps, clamps them, and undoes a whole stroke at once', () => {
    const store = new Store();
    const node = store.addNode('steps', 0, 0);
    const before = [...node.steps!];
    store.begin();
    expect(store.setStep(node.id, 0, 7)).toBe(true);
    expect(store.setStep(node.id, 0, 7)).toBe(false);
    expect(store.setStep(node.id, 1, 99)).toBe(true);
    expect(store.setStep(node.id, 40, 1)).toBe(false);
    store.end();
    expect(store.patch.nodes[1].steps!.slice(0, 2)).toEqual([7, 10]);
    store.undo();
    expect(store.patch.nodes[1].steps).toEqual(before);
  });

  it('maps a point in the editor to a step and a note, and back', () => {
    const store = new Store();
    store.addNode('steps', 0, 0);
    const entity = entities(store.patch)[1];
    const L = inspectorLayout(entity, view);
    const row = L.rows.find((r) => r.kind === 'steps')!;
    if (row.kind !== 'steps') throw new Error('no steps row');
    const g = stepsGrid(L, row);
    expect(stepAt({ x: g.x + 2.5 * g.cell, y: g.y + g.h * 0.5 }, L, row)).toEqual({ index: 2, degree: 5 });
    // Dragging past the edges clamps rather than failing.
    expect(stepAt({ x: g.x - 50, y: g.y - 50 }, L, row)).toEqual({ index: 0, degree: 10 });
    expect(stepAt({ x: g.x + g.w + 50, y: g.y + g.h + 50 }, L, row)).toEqual({ index: row.length - 1, degree: 0 });
  });
});

describe('group inspector', () => {
  const view = { w: 1200, h: 800 };
  function bigGroup(count: number) {
    const store = new Store();
    const ids = Array.from({ length: count }, (_, i) => store.addNode(i % 2 ? 'lowpass' : 'sine', i * 10, 0).id);
    store.groupNodes(ids);
    return { store, ids, group: entities(store.patch).find((e) => e.kind === 'group')! };
  }

  it('lists members one line each, with expand in the header', () => {
    const { group } = bigGroup(3);
    const L = inspectorLayout(group, view);
    expect(L.rows.map((r) => r.kind)).toEqual(['member', 'member', 'member']);
    expect(L.expand).not.toBeNull();
    expect(L.maxScroll).toBe(0);
  });

  it('folds one member open at a time, showing that member\'s controls', () => {
    const { group, ids } = bigGroup(3);
    const L = inspectorLayout(group, view, group, 1, { open: ids[1], scroll: 0 });
    expect(L.rows.map((r) => r.kind)).toEqual(['member', 'member', 'param', 'param', 'member']);
    const params = L.rows.filter((r) => r.kind === 'param');
    expect(params.every((r) => r.kind === 'param' && r.nodeId === ids[1])).toBe(true);
    for (let i = 1; i < L.rows.length; i++) expect(L.rows[i].y).toBe(L.rows[i - 1].y + L.rows[i - 1].h);
  });

  it('never grows taller than the window; a long list scrolls instead', () => {
    const { group } = bigGroup(60);
    const L = inspectorLayout(group, view);
    expect(L.h).toBeLessThanOrEqual(view.h);
    expect(L.y).toBeGreaterThanOrEqual(-view.h / 2);
    expect(L.y + L.h).toBeLessThanOrEqual(view.h / 2);
    expect(L.maxScroll).toBeGreaterThan(0);

    const scrolled = inspectorLayout(group, view, group, 1, { open: null, scroll: 100 });
    expect(scrolled.rows[0].y).toBe(L.rows[0].y - 100);
    // Rows scrolled out of the body cannot be hit; over-scroll is clamped.
    expect(rowAt(scrolled, { x: scrolled.x + 20, y: scrolled.body.y + 5 })?.index).toBeGreaterThan(0);
    const over = inspectorLayout(group, view, group, 1, { open: null, scroll: 1e6 });
    const last = over.rows[over.rows.length - 1];
    expect(last.y + last.h).toBeLessThanOrEqual(over.body.y + over.body.h);
  });
});

describe('camera', () => {
  const view = { w: 1000, h: 800 };
  it('converts between world and screen and back', () => {
    const cam = { x: 40, y: -20, k: 0.5 };
    const s = toScreen(cam, { x: 100, y: 60 });
    expect(s).toEqual({ x: 90, y: 10 });
    expect(toWorld(cam, s)).toEqual({ x: 100, y: 60 });
  });
  it('zooms about a point without moving what is under it, within limits', () => {
    const cam = { x: 40, y: -20, k: 1 };
    const at = { x: 200, y: 100 };
    const before = toWorld(cam, at);
    const zoomed = zoomAt(cam, at, 0.5);
    expect(zoomed.k).toBe(0.5);
    expect(toWorld(zoomed, at).x).toBeCloseTo(before.x, 9);
    expect(toWorld(zoomed, at).y).toBeCloseTo(before.y, 9);
    expect(zoomAt(cam, at, 1000).k).toBe(MAX_ZOOM);
    expect(zoomAt(cam, at, 0.0001).k).toBe(MIN_ZOOM);
  });
  it('frames a patch that is bigger than the window, and leaves a small one at life size', () => {
    const store = new Store();
    store.addNode('sine', 100, 50);
    expect(fitCamera(store.patch, view).k).toBe(1);
    store.addNode('sine', 3000, -2000);
    const cam = fitCamera(store.patch, view);
    expect(cam.k).toBeLessThan(0.4);
    expect(allVisible(store.patch, cam, view)).toBe(true);
    expect(allVisible(store.patch, { x: 0, y: 0, k: 1 }, view)).toBe(false);
  });
});

describe('quantize switch', () => {
  it('frees a node, then settles it back on a note and a beat when switched on', () => {
    const store = new Store();
    const osc = store.addNode('sine', 0, 0);
    expect(store.setQuantize(osc.id, false)).toBe(true);
    store.setParam(osc.id, 'freq', 227.3);
    expect(store.patch.nodes[1].free).toBe(true);
    expect(store.setQuantize(osc.id, true)).toBe(true);
    expect(store.patch.nodes[1].free).toBeUndefined();
    expect(store.patch.nodes[1].params.freq).toBeCloseTo(220, 6);
    store.undo();
    expect(store.patch.nodes[1].params.freq).toBe(227.3);
    expect(store.patch.nodes[1].free).toBe(true);
  });

  it('does nothing where there is nothing to quantize, or no change', () => {
    const store = new Store();
    const lp = store.addNode('lowpass', 0, 0);
    const osc = store.addNode('saw', 0, 0);
    expect(store.setQuantize(lp.id, false)).toBe(false);
    expect(store.setQuantize(osc.id, true)).toBe(false);
  });

  it('shows as a switch under the settings it governs', () => {
    const store = new Store();
    const steps = store.addNode('steps', 0, 0);
    const kinds = (id: string) => inspectorLayout(entities(store.patch).find((e) => e.id === id)!, { w: 1200, h: 800 }).rows.map((r) => r.kind);
    expect(kinds(steps.id)).toEqual(['param', 'param', 'toggle', 'scale', 'steps', 'action']);
    const lp = store.addNode('lowpass', 0, 0);
    expect(kinds(lp.id)).not.toContain('toggle');
  });
});

describe('scales', () => {
  it('moves a melody to another scale, each note as near its pitch as the scale allows', () => {
    const store = new Store();
    const steps = store.addNode('steps', 0, 0);
    const before = steps.steps!.map((d) => degreeSemitones(d));
    expect(store.setScale(steps.id, 'chromatic')).toBe(true);
    const node = store.patch.nodes.find((n) => n.id === steps.id)!;
    expect(node.scale).toBe('chromatic');
    // Every pentatonic note is in the chromatic scale: the tune is unchanged.
    expect(node.steps!.map((d) => degreeSemitones(d, 'chromatic'))).toEqual(before);
    store.setStep(steps.id, 0, maxDegree('chromatic'));
    expect(node.steps![0]).toBe(24);
    // Back to pentatonic, out-of-scale notes move to their nearest neighbour, and the default is not written out.
    expect(store.setScale(steps.id, 'pentatonic')).toBe(true);
    expect(node.scale).toBeUndefined();
    expect(node.steps!.every((d) => d >= 0 && d <= maxDegree('pentatonic'))).toBe(true);
    // One undo per change of scale.
    store.undo();
    expect(store.patch.nodes.find((n) => n.id === steps.id)!.scale).toBe('chromatic');
  });

  it('keeps a scale through saving and loading', () => {
    const store = new Store();
    const steps = store.addNode('steps', 0, 0);
    store.setScale(steps.id, 'harmonic');
    const back = validatePatch(JSON.parse(JSON.stringify(store.patch)));
    expect(back.nodes.find((n) => n.id === steps.id)!.scale).toBe('harmonic');
  });
});

describe('actions', () => {
  it('reports deliberate changes, and nothing for undo or loading', () => {
    const store = new Store();
    const seen: string[] = [];
    store.onAction((a) => seen.push(a.kind));
    const a = store.addNode('sine', 0, 0);
    const b = store.addNode('sine', 0, 100);
    store.connect(a.id, b.id, 'freq');
    store.connect(a.id, b.id, 'freq'); // duplicate: refused, not reported
    store.setParam(a.id, 'freq', 330);
    store.setParam(a.id, 'freq', 330); // no change
    store.cutWires(['nothing']);
    store.cutWires([store.patch.wires[0].id]);
    store.groupNodes([a.id, b.id]);
    store.undo();
    store.deleteNode(a.id);
    store.load(createPatch());
    expect(seen).toEqual(['add', 'add', 'connect', 'param', 'cut', 'group', 'delete']);
  });

  it('load starts a fresh history', () => {
    const store = new Store();
    store.addNode('sine', 0, 0);
    expect(store.canUndo).toBe(true);
    store.load(createPatch());
    expect(store.canUndo).toBe(false);
    expect(store.undo()).toBe(false);
    expect(store.patch.nodes).toHaveLength(1);
  });
});

describe('folds inside folds', () => {
  function three() {
    const store = new Store();
    const a = store.addNode('sine', -100, 0);
    const b = store.addNode('saw', 100, 0);
    const c = store.addNode('lowpass', 0, 200);
    return { store, a, b, c };
  }

  it('folds a fold together with a node', () => {
    const { store, a, b, c } = three();
    const inner = store.groupNodes([a.id, b.id])!;
    const outer = store.groupNodes([inner.id, c.id])!;
    expect(store.patch.groups.find((g) => g.id === inner.id)?.group).toBe(outer.id);
    const ents = entities(store.patch);
    const fold = ents.find((e) => e.id === outer.id);
    expect(ents.map((e) => e.id)).toEqual(['out', outer.id]);
    expect(fold?.kind === 'group' && fold.count).toBe(3);
    expect(fold?.kind === 'group' && fold.depth).toBe(2);
  });

  it('wires to anything inside attach to the outermost fold', () => {
    const { store, a, b, c } = three();
    store.connect(a.id, 'out', 'input');
    const inner = store.groupNodes([a.id, b.id])!;
    const outer = store.groupNodes([inner.id, c.id])!;
    const g = wireGeom(store.patch, store.patch.wires[0])!;
    const o = store.patch.groups.find((x) => x.id === outer.id)!;
    expect(Math.hypot(g.a.x - o.x, g.a.y - o.y)).toBeCloseTo(NODE_R + 4, 0);
  });

  it('unfolds one level at a time, putting everything back where it was', () => {
    const { store, a, b, c } = three();
    const inner = store.groupNodes([a.id, b.id])!;
    const outer = store.groupNodes([inner.id, c.id])!;
    // The inner fold sits at (0, 0), so the outer one starts at (0, 100); moving it shifts everything.
    store.moveEntity('group', outer.id, 500, 500);
    const shift = { x: 500, y: 400 };
    store.expandGroup(outer.id);
    expect(entities(store.patch).map((e) => e.id).sort()).toEqual(['out', c.id, inner.id].sort());
    store.expandGroup(inner.id);
    const at = (id: string) => store.patch.nodes.find((n) => n.id === id)!;
    expect(store.patch.groups).toHaveLength(0);
    expect(at(a.id).x).toBeCloseTo(-100 + shift.x, 6);
    expect(at(c.id).y).toBeCloseTo(200 + shift.y, 6);
  });

  it('deleting a fold deletes everything in it, at every depth', () => {
    const { store, a, b, c } = three();
    const inner = store.groupNodes([a.id, b.id])!;
    const outer = store.groupNodes([inner.id, c.id])!;
    store.deleteGroup(outer.id);
    expect(store.patch.nodes.map((n) => n.id)).toEqual(['out']);
    expect(store.patch.groups).toHaveLength(0);
  });

  it('survives saving and loading, and refuses loops', () => {
    const { store, a, b, c } = three();
    const inner = store.groupNodes([a.id, b.id])!;
    store.groupNodes([inner.id, c.id]);
    const again = validatePatch(JSON.parse(JSON.stringify(store.patch)));
    expect(again.groups.find((g) => g.id === inner.id)?.group).toBeDefined();
    const looped = JSON.parse(JSON.stringify(store.patch));
    looped.groups[1].group = looped.groups[0].id; // outer inside inner, inner inside outer
    const fixed = validatePatch(looped);
    expect(fixed.groups.filter((g) => !g.group).length).toBeGreaterThan(0);
  });
});

describe('wiring folds', () => {
  it('offers every input inside a fold, clustered by node, without overlap', () => {
    const store = new Store();
    const a = store.addNode('sine', -60, 0);
    const b = store.addNode('lowpass', 60, 0);
    const n = store.addNode('noise', 0, 80);
    const fold = store.groupNodes([a.id, b.id, n.id])!;
    const ent = entities(store.patch).find((e) => e.id === fold.id)!;
    if (ent.kind !== 'group') throw new Error('not a fold');
    const { inlets, members } = foldInlets(ent.members, ent, { x: ent.x - 400, y: ent.y });
    expect(inlets.map((i) => `${i.type}.${i.key}`)).toEqual(['sine.freq', 'sine.gain', 'lowpass.input', 'lowpass.freq', 'lowpass.Q', 'noise.gain']);
    expect(members).toHaveLength(3);
    for (let i = 1; i < inlets.length; i++) {
      expect(Math.hypot(inlets[i].x - inlets[i - 1].x, inlets[i].y - inlets[i - 1].y)).toBeGreaterThan(PORT_R * 2);
    }
    // They face the incoming wire.
    const mid = inlets[Math.floor(inlets.length / 2)];
    expect(mid.x).toBeLessThan(ent.x);
  });

  it('offers what inside a fold can be wired out of', () => {
    const store = new Store();
    const a = store.addNode('sine', -60, 0);
    const p = store.addNode('pulse', 60, 0);
    const fold = store.groupNodes([a.id, p.id])!;
    const ent = entities(store.patch).find((e) => e.id === fold.id)!;
    if (ent.kind !== 'group') throw new Error('not a fold');
    expect(foldOutlets(ent.members, ent).outlets.map((o) => o.type)).toEqual(['sine', 'pulse']);
  });
});
