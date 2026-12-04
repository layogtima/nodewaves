import { describe, expect, it } from 'vitest';
import { freshName, isBlank, Library } from '../src/library';
import { createPatch, makeNode } from '../src/model';
import { MemoryStorage } from './memory-storage';

const withSine = () => {
  const p = createPatch();
  p.nodes.push(makeNode('sine', -100, 0));
  return p;
};

describe('library', () => {
  it('opens a blank patch on a first visit, and keeps it current', () => {
    const storage = new MemoryStorage();
    const lib = new Library(storage);
    const patch = lib.openCurrent();
    expect(isBlank(patch)).toBe(true);
    expect(lib.list()).toHaveLength(1);
    expect(new Library(storage).currentId).toBe(lib.currentId);
  });

  it('saves the current patch and reads it back', () => {
    const storage = new MemoryStorage();
    const lib = new Library(storage);
    lib.openCurrent();
    lib.save(withSine());
    const again = new Library(storage);
    expect(again.openCurrent().nodes.map((n) => n.type)).toEqual(['output', 'sine']);
    expect(again.current?.size).toBe(1);
  });

  it('keeps every patch: a new one leaves the old one in the list', () => {
    const lib = new Library(new MemoryStorage());
    lib.openCurrent();
    lib.save(withSine());
    const first = lib.currentId!;
    const second = lib.create(createPatch());
    expect(lib.currentId).toBe(second.id);
    expect(lib.list().map((p) => p.id)).toContain(first);
    expect(lib.open(first)?.nodes).toHaveLength(2);
    expect(lib.currentId).toBe(first);
  });

  it('drops a patch that was never used when leaving it', () => {
    const lib = new Library(new MemoryStorage());
    const blank = lib.openCurrent();
    lib.dropIfBlank(blank);
    expect(lib.list()).toHaveLength(0);
    const used = withSine();
    lib.create(used);
    lib.dropIfBlank(used);
    expect(lib.list()).toHaveLength(1);
  });

  it('renames, trimming and refusing empty names', () => {
    const lib = new Library(new MemoryStorage());
    lib.openCurrent();
    const id = lib.currentId!;
    expect(lib.rename(id, '  night   drive ')).toBe(true);
    expect(lib.current?.name).toBe('night drive');
    expect(lib.rename(id, '   ')).toBe(false);
    expect(lib.current?.name).toBe('night drive');
  });

  it('deletes other patches but never the open one', () => {
    const storage = new MemoryStorage();
    const lib = new Library(storage);
    lib.openCurrent();
    const old = lib.currentId!;
    lib.create(withSine());
    expect(lib.remove(lib.currentId!)).toBe(false);
    expect(lib.remove(old)).toBe(true);
    expect(lib.list()).toHaveLength(1);
    expect(storage.keys().some((k) => k.endsWith(old))).toBe(false);
  });

  it('brings along the single patch saved before the library existed', () => {
    const storage = new MemoryStorage();
    storage.setItem('nodewaves.patch.v1', JSON.stringify(withSine()));
    const lib = new Library(storage);
    expect(lib.hadLegacy).toBe(true);
    expect(lib.current?.name).toBe('first sketch');
    expect(lib.openCurrent().nodes).toHaveLength(2);
    // Only once.
    expect(new Library(storage).list()).toHaveLength(1);
  });

  it('recovers from a damaged index or patch', () => {
    const storage = new MemoryStorage();
    storage.setItem('nodewaves.library.v1', '{broken');
    const lib = new Library(storage);
    expect(lib.list()).toHaveLength(0);
    lib.openCurrent();
    const id = lib.currentId!;
    storage.setItem(`nodewaves.patch.${id}`, 'garbage');
    const again = new Library(storage);
    const patch = again.openCurrent();
    expect(isBlank(patch)).toBe(true);
    expect(again.currentId).not.toBe(id);
  });

  it('works with no storage at all', () => {
    const lib = new Library(null);
    lib.save(lib.openCurrent());
    expect(lib.list()).toHaveLength(1);
  });

  it('names patches without repeating', () => {
    let i = 0;
    const seq = [0, 0, 0, 0, 0.5, 0.5];
    const random = () => seq[i++ % seq.length];
    const a = freshName([], random);
    const b = freshName([a], random);
    expect(b).not.toBe(a);
  });
});
