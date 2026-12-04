// Every patch someone has made, kept in the browser. The open patch saves
// itself as it changes, so "new patch" never loses anything: the old one
// stays in the list. Each patch is stored under its own key, with a small
// index of names and dates alongside.

import { createPatch, uid, validatePatch, type Patch } from './model';

export interface PatchMeta {
  id: string;
  name: string;
  created: number;
  updated: number;
  /** Nodes besides the output, for the list. */
  size: number;
}

interface Index {
  version: 1;
  current: string | null;
  patches: PatchMeta[];
}

const INDEX_KEY = 'nodewaves.library.v1';
const LEGACY_KEY = 'nodewaves.patch.v1';
const patchKey = (id: string): string => `nodewaves.patch.${id}`;

/** A patch with nothing in it but the speaker. Not worth keeping in the list. */
export function isBlank(patch: Patch): boolean {
  return patch.nodes.length <= 1 && patch.wires.length === 0;
}

const sizeOf = (patch: Patch): number => patch.nodes.filter((n) => n.type !== 'output').length;

const ADJECTIVES = [
  'amber', 'quiet', 'velvet', 'hollow', 'drifting', 'bright', 'dusky', 'tidal', 'lunar', 'woven',
  'little', 'slow', 'glass', 'warm', 'distant', 'golden', 'restless', 'gentle', 'violet', 'rusty',
];
const NOUNS = [
  'orbit', 'tide', 'garden', 'engine', 'lantern', 'echo', 'meadow', 'signal', 'harbor', 'comet',
  'loom', 'river', 'moth', 'chorus', 'static', 'ember', 'canyon', 'pulse', 'reef', 'bloom',
];

/** A two-word name, different from every name already taken if it can be. */
export function freshName(taken: string[], random: () => number = Math.random): string {
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];
  let name = '';
  for (let i = 0; i < 40; i++) {
    name = `${pick(ADJECTIVES)} ${pick(NOUNS)}`;
    if (!taken.includes(name)) return name;
  }
  return `${name} ${taken.length + 1}`;
}

export class Library {
  private index: Index = { version: 1, current: null, patches: [] };
  /** True if this visitor already had a patch from before the library existed. */
  readonly hadLegacy: boolean = false;

  constructor(private storage: Storage | null) {
    const index = this.readIndex();
    if (index) {
      this.index = index;
      return;
    }
    // First visit since patches became a list: bring the single saved patch along.
    const legacy = this.readLegacy();
    if (legacy && !isBlank(legacy)) {
      this.hadLegacy = true;
      this.create(legacy, 'first sketch');
    }
  }

  /** Most recently changed first. */
  list(): PatchMeta[] {
    return [...this.index.patches].sort((a, b) => b.updated - a.updated);
  }

  get currentId(): string | null {
    return this.index.current;
  }

  get current(): PatchMeta | null {
    return this.index.patches.find((p) => p.id === this.index.current) ?? null;
  }

  /** Reads a patch; null if it is missing or unreadable. */
  read(id: string): Patch | null {
    try {
      const raw = this.storage?.getItem(patchKey(id));
      return raw ? validatePatch(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  }

  /** Opens the current patch, or a new blank one if there is none. */
  openCurrent(): Patch {
    const id = this.index.current;
    const patch = id ? this.read(id) : null;
    if (patch) return patch;
    if (id) this.forget(id);
    const blank = createPatch();
    this.create(blank);
    return blank;
  }

  /** Adds a patch to the list and makes it the current one. */
  create(patch: Patch, name?: string): PatchMeta {
    const now = Date.now();
    const meta: PatchMeta = {
      id: uid(),
      name: name?.trim() || freshName(this.index.patches.map((p) => p.name)),
      created: now,
      updated: now,
      size: sizeOf(patch),
    };
    this.index.patches.push(meta);
    this.index.current = meta.id;
    this.writePatch(meta.id, patch);
    this.writeIndex();
    return meta;
  }

  /** Saves the current patch's contents. */
  save(patch: Patch): void {
    const meta = this.current;
    if (!meta) return;
    meta.updated = Date.now();
    meta.size = sizeOf(patch);
    this.writePatch(meta.id, patch);
    this.writeIndex();
  }

  /** Switches to another saved patch and returns it. */
  open(id: string): Patch | null {
    const patch = this.read(id);
    if (!patch) {
      this.forget(id);
      return null;
    }
    this.index.current = id;
    this.writeIndex();
    return patch;
  }

  rename(id: string, name: string): boolean {
    const meta = this.index.patches.find((p) => p.id === id);
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!meta || !clean) return false;
    meta.name = clean;
    this.writeIndex();
    return true;
  }

  /** Deletes a patch for good. The current patch cannot be deleted while it is open. */
  remove(id: string): boolean {
    if (id === this.index.current) return false;
    if (!this.index.patches.some((p) => p.id === id)) return false;
    this.forget(id);
    return true;
  }

  /** Drops the current patch from the list if nothing was ever put in it. */
  dropIfBlank(patch: Patch): void {
    const id = this.index.current;
    if (!id || !isBlank(patch)) return;
    this.forget(id);
  }

  private forget(id: string): void {
    this.index.patches = this.index.patches.filter((p) => p.id !== id);
    if (this.index.current === id) this.index.current = null;
    try {
      this.storage?.removeItem(patchKey(id));
    } catch {
      // Nothing to do.
    }
    this.writeIndex();
  }

  private readIndex(): Index | null {
    try {
      const raw = this.storage?.getItem(INDEX_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw) as Partial<Index>;
      if (!Array.isArray(v.patches)) return null;
      const patches = v.patches.filter(
        (p): p is PatchMeta =>
          typeof p === 'object' && p !== null && typeof p.id === 'string' && typeof p.name === 'string',
      );
      for (const p of patches) {
        p.created = Number.isFinite(p.created) ? p.created : 0;
        p.updated = Number.isFinite(p.updated) ? p.updated : p.created;
        p.size = Number.isFinite(p.size) ? p.size : 0;
      }
      const current = typeof v.current === 'string' && patches.some((p) => p.id === v.current) ? v.current : null;
      return { version: 1, current, patches };
    } catch {
      return null;
    }
  }

  private readLegacy(): Patch | null {
    try {
      const raw = this.storage?.getItem(LEGACY_KEY);
      return raw ? validatePatch(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  }

  private writeIndex(): void {
    try {
      this.storage?.setItem(INDEX_KEY, JSON.stringify(this.index));
    } catch {
      // Storage full or blocked (private mode): the patch still lives in memory.
    }
  }

  private writePatch(id: string, patch: Patch): void {
    try {
      this.storage?.setItem(patchKey(id), JSON.stringify(patch));
    } catch {
      // As above.
    }
  }
}

/** localStorage, or null where the browser refuses it. */
export function browserStorage(): Storage | null {
  try {
    const s = window.localStorage;
    s.getItem(INDEX_KEY);
    return s;
  } catch {
    return null;
  }
}
