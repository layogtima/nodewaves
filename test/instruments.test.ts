import { describe, expect, it } from 'vitest';
import { createPatch } from '../src/model';
import { INSTRUMENTS, soundOut } from '../src/instruments';
import { cleanSnippet } from '../src/snippet';
import { Store } from '../src/store';

describe('the instrument shelf', () => {
  it.each(INSTRUMENTS.map((i) => [i.name, i] as const))('%s is a valid fold that survives checking untouched', (_, inst) => {
    const s = inst.build();
    const clean = cleanSnippet(JSON.parse(JSON.stringify(s)))!;
    expect(clean.nodes).toHaveLength(s.nodes.length);
    expect(clean.wires).toHaveLength(s.wires.length);
    // No setting was out of range (checking clamps those).
    for (const n of s.nodes) expect(clean.nodes.find((m) => m.id === n.id)!.params).toEqual(n.params);
    expect(clean.groups.find((g) => !g.group)?.name).toBe(inst.name);
  });

  it.each(INSTRUMENTS.map((i) => [i.name, i] as const))('%s has one obvious place its sound comes out', (_, inst) => {
    const store = new Store(createPatch());
    const top = store.insertSnippet(inst.build(), 0, 0)!;
    expect(top.kind).toBe('group');
    const out = soundOut(store.patch, top.id);
    expect(out).not.toBeNull();
    expect(store.connect(out!.id, 'out', 'input')).toBe('ok');
  });

  it('has distinct names', () => {
    expect(new Set(INSTRUMENTS.map((i) => i.name)).size).toBe(INSTRUMENTS.length);
  });
});
