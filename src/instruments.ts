// The shelf: ready-made instruments, each a fold of ordinary nodes that plays on
// its own (its own beat, and for pitched ones its own little tune), so it
// sounds the moment it is wired to the speaker. Open one to see how it is made,
// change its pattern or tune, or swap its beat for yours. Nothing here is a
// recording: every sound is built from the same parts as everything else.

import { groupNodes, makeNode, SPECS, STEP_SLOTS, type NodeType, type Patch, type PatchNode, type Wire } from './model';
import { cleanSnippet, type Snippet } from './snippet';

export interface Instrument {
  name: string;
  /** What it is, in a few words. */
  about: string;
  family: 'drums' | 'tones';
  build: () => Snippet;
}

/** A small builder: nodes laid out left to right, wired, folded under a name. */
function fold(name: string, make: (add: (type: NodeType, x: number, y: number, params?: Record<string, number>) => PatchNode, wire: (from: PatchNode, to: PatchNode, port?: string) => void) => void): Snippet {
  const nodes: PatchNode[] = [];
  const wires: Wire[] = [];
  let n = 0;
  const add = (type: NodeType, x: number, y: number, params: Record<string, number> = {}): PatchNode => {
    const node = makeNode(type, x, y, `${name}-${n++}`);
    Object.assign(node.params, params);
    node.group = 'fold';
    nodes.push(node);
    return node;
  };
  const wire = (from: PatchNode, to: PatchNode, port = 'input'): void => {
    wires.push({ id: `w${wires.length}`, from: from.id, to: to.id, port });
  };
  make(add, wire);
  // Centred on the fold.
  const cx = nodes.reduce((s, m) => s + m.x, 0) / nodes.length;
  const cy = nodes.reduce((s, m) => s + m.y, 0) / nodes.length;
  for (const m of nodes) {
    m.x -= cx;
    m.y -= cy;
  }
  return { kind: 'nodewaves-snippet', version: 1, nodes, wires, groups: [{ id: 'fold', x: 0, y: 0, name }] };
}

/** A steps node's sixteen slots from a shorter tune, repeated. */
const tune = (node: PatchNode, notes: number[]): void => {
  node.steps = Array.from({ length: STEP_SLOTS }, (_, i) => notes[i % notes.length]);
  node.params.length = notes.length;
};

export const INSTRUMENTS: Instrument[] = [
  {
    name: 'kick',
    about: 'a sine that drops in pitch as it fades, on every beat',
    family: 'drums',
    build: () =>
      fold('kick', (add, wire) => {
        const beat = add('pulse', -150, 0, { rate: 2, decay: 0.12, shift: 0 });
        const body = add('sine', 0, 0, { freq: 55, gain: 0.9 });
        // The same pulse opens it and bends its pitch up, so each hit falls from about an octave above.
        wire(beat, body, 'gain');
        wire(beat, body, 'freq');
      }),
  },
  {
    name: 'snare',
    about: 'noise through a bandpass, on two and four',
    family: 'drums',
    build: () =>
      fold('snare', (add, wire) => {
        const beat = add('pulse', -150, 0, { rate: 1, decay: 0.12, shift: 0.5 });
        const noise = add('noise', 0, 0, { gain: 1.2 });
        const band = add('bandpass', 150, 0, { freq: 1800, Q: 1.2 });
        wire(beat, noise, 'gain');
        wire(noise, band);
      }),
  },
  {
    name: 'clap',
    about: 'two quick bursts of narrow noise, in a small room',
    family: 'drums',
    build: () =>
      fold('clap', (add, wire) => {
        // Hands never land at once: a second burst a hair later smears it into a clap.
        const first = add('pulse', -150, -50, { rate: 1, decay: 0.03, shift: 0.5 });
        const second = add('pulse', -150, 50, { rate: 1, decay: 0.06, shift: 0.52 });
        second.free = true;
        const noise = add('noise', 0, 0, { gain: 1.4 });
        const band = add('bandpass', 150, 0, { freq: 1200, Q: 2.5 });
        const room = add('space', 300, 0, { size: 0.6, mix: 0.25 });
        wire(first, noise, 'gain');
        wire(second, noise, 'gain');
        wire(noise, band);
        wire(band, room);
      }),
  },
  {
    name: 'closed hat',
    about: 'a tick of high noise, four to a beat',
    family: 'drums',
    build: () =>
      fold('closed hat', (add, wire) => {
        const beat = add('pulse', -150, 0, { rate: 8, decay: 0.03, shift: 0 });
        const noise = add('noise', 0, 0, { gain: 0.8 });
        const high = add('highpass', 150, 0, { freq: 7500, Q: 0.8 });
        wire(beat, noise, 'gain');
        wire(noise, high);
      }),
  },
  {
    name: 'open hat',
    about: 'a longer hiss on the off-beats',
    family: 'drums',
    build: () =>
      fold('open hat', (add, wire) => {
        const beat = add('pulse', -150, 0, { rate: 2, decay: 0.22, shift: 0.5 });
        const noise = add('noise', 0, 0, { gain: 0.6 });
        const high = add('highpass', 150, 0, { freq: 6000, Q: 0.7 });
        wire(beat, noise, 'gain');
        wire(noise, high);
      }),
  },
  {
    name: 'pluck',
    about: 'a plucked triangle running up and down the scale',
    family: 'tones',
    build: () =>
      fold('pluck', (add, wire) => {
        const notes = add('steps', -150, -60, { rate: 4 });
        tune(notes, [0, 2, 4, 5, 7, 5, 4, 2]);
        const beat = add('pulse', -150, 60, { rate: 4, decay: 0.15, shift: 0 });
        const osc = add('triangle', 0, 0, { freq: 440, gain: 0.5 });
        wire(notes, osc, 'freq');
        wire(beat, osc, 'gain');
      }),
  },
  {
    name: 'bell',
    about: 'one sine bending another (FM), a ringing, glassy tone',
    family: 'tones',
    build: () =>
      fold('bell', (add, wire) => {
        const notes = add('steps', -300, -60, { rate: 2 });
        tune(notes, [5, 3, 7, 4]);
        const beat = add('pulse', -300, 60, { rate: 2, decay: 0.5, shift: 0 });
        // A modulator at three and a half times the note gives the bell its clang; it fades as the note does.
        const mod = add('sine', -150, -40, { freq: 770, gain: 0.6 });
        mod.free = true;
        const carrier = add('sine', 0, 0, { freq: 220, gain: 0.5 });
        wire(notes, mod, 'freq');
        wire(notes, carrier, 'freq');
        wire(beat, mod, 'gain');
        wire(beat, carrier, 'gain');
        wire(mod, carrier, 'freq');
      }),
  },
  {
    name: 'bass',
    about: 'a saw through a lowpass that opens on every note',
    family: 'tones',
    build: () =>
      fold('bass', (add, wire) => {
        const notes = add('steps', -300, -60, { rate: 2 });
        tune(notes, [0, 0, 3, 0, 2, 0, 4, 3]);
        const beat = add('pulse', -300, 60, { rate: 2, decay: 0.25, shift: 0 });
        const osc = add('saw', -150, 0, { freq: 55, gain: 0.8 });
        const low = add('lowpass', 0, 0, { freq: 400, Q: 3 });
        wire(notes, osc, 'freq');
        wire(beat, osc, 'gain');
        wire(beat, low, 'freq');
        wire(osc, low);
      }),
  },
  {
    name: 'pad',
    about: 'two saws a little out of tune, softened, slowly breathing',
    family: 'tones',
    build: () =>
      fold('pad', (add, wire) => {
        const notes = add('steps', -300, 0, { rate: 0.25 });
        tune(notes, [0, 3, 2, 4]);
        const a = add('saw', -150, -60, { freq: 220, gain: 0.25 });
        const b = add('saw', -150, 60, { freq: 221.3, gain: 0.25 });
        b.free = true;
        const breath = add('sine', -150, 160, { freq: 0.15, gain: 0.5 });
        const low = add('lowpass', 0, 0, { freq: 900, Q: 0.8 });
        const room = add('space', 150, 0, { size: 3, mix: 0.35 });
        wire(notes, a, 'freq');
        wire(notes, b, 'freq');
        wire(a, low);
        wire(b, low);
        wire(breath, low, 'freq');
        wire(low, room);
      }),
  },
  {
    name: 'organ',
    about: 'a square and a sine an octave up, held',
    family: 'tones',
    build: () =>
      fold('organ', (add, wire) => {
        const notes = add('steps', -300, 0, { rate: 1 });
        tune(notes, [0, 2, 3, 2]);
        const low = add('square', -150, -60, { freq: 220, gain: 0.2 });
        const high = add('sine', -150, 60, { freq: 440, gain: 0.3 });
        const soft = add('lowpass', 0, 0, { freq: 2200, Q: 0.7 });
        wire(notes, low, 'freq');
        wire(notes, high, 'freq');
        wire(low, soft);
        wire(high, soft);
      }),
  },
  {
    name: 'lead',
    about: 'a square with a little vibrato, bright enough to sing over things',
    family: 'tones',
    build: () =>
      fold('lead', (add, wire) => {
        const notes = add('steps', -300, -60, { rate: 2 });
        tune(notes, [5, 7, 8, 7, 5, 4, 2, 4]);
        const vibrato = add('sine', -300, 60, { freq: 5.5, gain: 0.006 });
        const osc = add('square', -150, 0, { freq: 440, gain: 0.25 });
        const soft = add('lowpass', 0, 0, { freq: 2600, Q: 1 });
        const echo = add('echo', 150, 0, { time: 0.375, feedback: 0.3 });
        wire(notes, osc, 'freq');
        wire(vibrato, osc, 'freq');
        wire(osc, soft);
        wire(soft, echo);
      }),
  },
  {
    name: 'wind',
    about: 'noise through a narrow band that slowly drifts',
    family: 'tones',
    build: () =>
      fold('wind', (add, wire) => {
        const drift = add('triangle', -150, 60, { freq: 0.1, gain: 0.7 });
        const noise = add('noise', -150, -40, { gain: 0.9 });
        const band = add('bandpass', 0, 0, { freq: 900, Q: 8 });
        const room = add('space', 150, 0, { size: 4, mix: 0.6 });
        wire(noise, band);
        wire(drift, band, 'freq');
        wire(band, room);
      }),
  },
];

/** Where a fold's sound comes out: the sounding node inside it whose output goes nowhere yet. */
export function soundOut(patch: Patch, foldId: string): PatchNode | null {
  const inside = groupNodes(patch, foldId);
  const loose = inside.filter((n) => {
    const kind = SPECS[n.type].kind;
    return kind !== 'pulse' && kind !== 'steps' && kind !== 'contour' && SPECS[n.type].hasOutput && !patch.wires.some((w) => w.from === n.id);
  });
  return loose[loose.length - 1] ?? null;
}

/** An instrument opened out as a little patch of its own, wired to a speaker: for its picture on the shelf. */
export function shelfPreview(s: Snippet): Patch {
  const nodes = s.nodes.map((n) => {
    const copy = structuredClone(n);
    delete copy.group;
    return copy;
  });
  const out = makeNode('output', Math.max(...nodes.map((n) => n.x)) + 150, 0, 'out');
  const patch: Patch = { version: 1, nodes: [out, ...nodes], wires: structuredClone(s.wires), groups: [] };
  const fold = s.groups[0];
  const from = fold ? soundOut({ ...patch, groups: [fold], nodes: s.nodes }, fold.id) : null;
  if (from) patch.wires.push({ id: 'w-out', from: from.id, to: out.id, port: 'input' });
  return patch;
}

/** A fold of your own, kept on the shelf. */
export interface Kept {
  name: string;
  snippet: Snippet;
}

const KEPT_KEY = 'nodewaves.shelf';

/** Your own shelf, as saved in the browser; anything unreadable is left out. */
export function loadKept(storage: Pick<Storage, 'getItem'> | null): Kept[] {
  try {
    const raw = JSON.parse(storage?.getItem(KEPT_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const out: Kept[] = [];
    for (const k of raw) {
      const snippet = k && typeof k.name === 'string' ? cleanSnippet(k.snippet) : null;
      if (snippet) out.push({ name: k.name.trim().slice(0, 24) || 'mine', snippet });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveKept(storage: Pick<Storage, 'setItem'> | null, kept: Kept[]): boolean {
  try {
    storage?.setItem(KEPT_KEY, JSON.stringify(kept));
    return !!storage;
  } catch {
    return false;
  }
}
