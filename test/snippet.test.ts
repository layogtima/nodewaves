import { describe, expect, it } from 'vitest';
import { createPatch, groupNodes, validatePatch } from '../src/model';
import { parseSnippet, snippetOf } from '../src/snippet';
import { Store } from '../src/store';

/** A patch with a fold (a pulse plucking a saw through a lowpass, with a fold inside it) wired to the speaker. */
function folded(): { store: Store; fold: string } {
  const store = new Store(createPatch());
  const pulse = store.addNode('pulse', -100, 0);
  const saw = store.addNode('saw', 0, 0);
  const filter = store.addNode('lowpass', 100, 0);
  const steps = store.addNode('steps', 0, -100);
  store.connect(pulse.id, saw.id, 'gain');
  store.connect(saw.id, filter.id, 'input');
  store.connect(steps.id, saw.id, 'freq');
  store.connect(filter.id, 'out', 'input');
  const inner = store.groupNodes([pulse.id, steps.id])!;
  const fold = store.groupNodes([inner.id, saw.id, filter.id])!;
  return { store, fold: fold.id };
}

describe('snippets', () => {
  it('lifts a fold out with everything inside it and only the wires between them', () => {
    const { store, fold } = folded();
    const s = snippetOf(store.patch, 'group', fold)!;
    expect(s.nodes.map((n) => n.type).sort()).toEqual(['lowpass', 'pulse', 'saw', 'steps']);
    expect(s.groups).toHaveLength(2);
    // The wire to the speaker stays behind.
    expect(s.wires).toHaveLength(3);
    expect(s.nodes.some((n) => n.type === 'output')).toBe(false);
    const top = s.groups.find((g) => !g.group)!;
    expect([top.x, top.y]).toEqual([0, 0]);
  });

  it('pastes a fresh copy each time, wired the same inside, as one undo step', () => {
    const { store, fold } = folded();
    const s = snippetOf(store.patch, 'group', fold)!;
    const before = store.patch.nodes.length;
    const a = store.insertSnippet(s, 500, 200)!;
    const b = store.insertSnippet(s, -500, 200)!;
    expect(a.kind).toBe('group');
    expect(a.id).not.toBe(b.id);
    expect(store.patch.nodes).toHaveLength(before + 8);
    expect(new Set(store.patch.nodes.map((n) => n.id)).size).toBe(store.patch.nodes.length);
    const pasted = store.patch.groups.find((g) => g.id === a.id)!;
    expect([pasted.x, pasted.y]).toEqual([500, 200]);
    const inside = new Set(groupNodes(store.patch, a.id).map((n) => n.id));
    expect(inside.size).toBe(4);
    expect(store.patch.wires.filter((w) => inside.has(w.from) && inside.has(w.to))).toHaveLength(3);
    // Still a valid patch, nothing dropped.
    expect(validatePatch(JSON.parse(JSON.stringify(store.patch))).nodes).toHaveLength(store.patch.nodes.length);
    store.undo();
    expect(store.patch.nodes).toHaveLength(before + 4);
  });

  it('travels as text, and pastes into another patch', () => {
    const { store, fold } = folded();
    const text = JSON.stringify(snippetOf(store.patch, 'group', fold));
    const other = new Store(createPatch());
    const got = parseSnippet(text)!;
    expect(other.insertSnippet(got, 0, 0)?.kind).toBe('group');
    expect(other.patch.nodes).toHaveLength(5);
    expect(parseSnippet('{"nodes":[]}')).toBeNull();
    expect(parseSnippet('not json')).toBeNull();
  });

  it('copies a single node too, with its settings, never the speaker', () => {
    const { store } = folded();
    const saw = store.patch.nodes.find((n) => n.type === 'saw')!;
    expect(snippetOf(store.patch, 'node', 'out')).toBeNull();
    const s = snippetOf(store.patch, 'node', saw.id)!;
    expect(s.nodes).toHaveLength(1);
    expect(s.nodes[0].group).toBeUndefined();
    const top = store.insertSnippet(s, 40, 40)!;
    const copy = store.patch.nodes.find((n) => n.id === top.id)!;
    expect([copy.x, copy.y, copy.group]).toEqual([40, 40, undefined]);
    expect(copy.params).toEqual(saw.params);
  });
});
