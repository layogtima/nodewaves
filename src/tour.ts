// The first-run tour. It starts with a single oscillator and hands out the rest
// of the instrument one lesson at a time, each unlocked by doing the last thing
// it asked for. It can be skipped (everything unlocks) or restarted from settings.

import { nodeById, SPECS, type NodeKind, type NodeType, type Patch } from './model';
import type { StoreAction } from './store';

/** Anything the tour can hold back: a node type, a gesture, or a corner tool. */
export type Feature = NodeType | 'undo' | 'cut' | 'trash' | 'group' | 'library';

export type TourEvent = StoreAction | { kind: 'library' };

export interface Lesson {
  title: string;
  /** One or two short sentences: what to do, and why it is worth doing. */
  text: string;
  /** What finishing this lesson hands out. */
  unlocks: Feature[];
  done(event: TourEvent, patch: Patch): boolean;
}

/**
 * Available before the first lesson. Cutting and deleting are here because
 * they are how you fix a mistake; the tour still teaches them later on.
 */
export const START: Feature[] = ['sine', 'cut', 'trash'];

const typeOf = (patch: Patch, id: string): NodeType | null => nodeById(patch, id)?.type ?? null;
const kindOf = (patch: Patch, id: string): NodeKind | null => {
  const type = typeOf(patch, id);
  return type ? SPECS[type].kind : null;
};

/** True if a node of one of these kinds has sound going in and a wire coming out. */
function passesThrough(patch: Patch, kinds: NodeKind[]): boolean {
  return patch.nodes.some(
    (n) =>
      kinds.includes(SPECS[n.type].kind) &&
      patch.wires.some((w) => w.to === n.id && w.port === 'input') &&
      patch.wires.some((w) => w.from === n.id),
  );
}

/** A wire just made into or out of one of these kinds, completing a path through it. */
const wiredThrough =
  (kinds: NodeKind[]) =>
  (e: TourEvent, patch: Patch): boolean =>
    e.kind === 'connect' &&
    (kinds.includes(kindOf(patch, e.from)!) || kinds.includes(kindOf(patch, e.to)!)) &&
    passesThrough(patch, kinds);

const undoKey = (): string =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Cmd+Z' : 'Ctrl+Z';

export const LESSONS: Lesson[] = [
  {
    title: 'make a sound',
    text: 'Tap anywhere on the canvas, then pick the sine.',
    unlocks: [],
    done: (e) => e.kind === 'add',
  },
  {
    title: 'hear it',
    text: 'Drag from the edge of your sine onto the speaker in the middle.',
    unlocks: ['undo'],
    done: (e, patch) => e.kind === 'connect' && typeOf(patch, e.to) === 'output',
  },
  {
    title: 'change the pitch',
    text: 'Tap the sine, then drag its freq row left and right. Notes snap to a scale, so it always sounds right.',
    unlocks: ['triangle', 'saw', 'square'],
    done: (e, patch) => e.kind === 'param' && e.key === 'freq' && kindOf(patch, e.id) === 'osc',
  },
  {
    title: 'wobble',
    text: "Add a second oscillator and wire it into the first one's freq. Turn its gain up for more wobble.",
    unlocks: ['pulse'],
    done: (e, patch) =>
      e.kind === 'connect' && e.port === 'freq' && kindOf(patch, e.from) === 'osc' && kindOf(patch, e.to) === 'osc',
  },
  {
    title: 'pluck',
    text: "Wire a pulse into an oscillator's gain. It turns a steady drone into notes.",
    unlocks: ['lowpass', 'highpass', 'bandpass', 'noise'],
    done: (e, patch) => e.kind === 'connect' && e.port === 'gain' && typeOf(patch, e.from) === 'pulse',
  },
  {
    title: 'shape it',
    text: "Put a filter in the way: a sound into the filter's input, and the filter on to the speaker.",
    unlocks: ['steps', 'contour'],
    done: wiredThrough(['filter']),
  },
  {
    title: 'a melody',
    text: "Wire steps into an oscillator's freq. Tap steps and draw across its bars to write a tune.",
    unlocks: ['drive', 'echo', 'space'],
    done: (e, patch) => e.kind === 'connect' && e.port === 'freq' && typeOf(patch, e.from) === 'steps',
  },
  {
    title: 'make room',
    text: 'Send a sound through echo, space or drive on its way to the speaker.',
    unlocks: [],
    done: wiredThrough(['echo', 'space', 'drive']),
  },
  {
    title: 'cut',
    text: `Slash quickly across a wire to cut it. ${undoKey()} brings it back.`,
    unlocks: [],
    done: (e) => e.kind === 'cut',
  },
  {
    title: 'let go',
    text: 'Drag a node into the bottom-right corner and drop it on the X to delete it.',
    unlocks: ['group'],
    done: (e) => e.kind === 'delete',
  },
  {
    title: 'fold',
    text: 'Draw a loop around two or more nodes to fold them into one. Tap the fold to reach what is inside.',
    unlocks: ['library'],
    done: (e) => e.kind === 'group',
  },
  {
    title: 'keep it',
    text: 'Patches save themselves as you play. Open the menu at the top left to start a new one or revisit old ones.',
    unlocks: [],
    done: (e) => e.kind === 'library',
  },
];

const KEY = 'nodewaves.tour.v1';

export interface Advance {
  /** The lesson just finished. */
  lesson: Lesson;
  unlocked: Feature[];
  /** True when that was the last lesson. */
  finished: boolean;
}

export class Tour {
  step = 0;
  finished = false;
  private listeners = new Set<() => void>();

  /**
   * Reads saved progress. With none saved, someone who already has patches is
   * not a first-time visitor, so `returning` starts them with everything unlocked.
   */
  constructor(
    private storage: Storage | null,
    returning = false,
  ) {
    const saved = this.read();
    if (saved) {
      this.step = saved.step;
      this.finished = saved.finished;
    } else if (returning) {
      this.finished = true;
      this.write();
    }
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get lesson(): Lesson | null {
    return this.finished ? null : (LESSONS[this.step] ?? null);
  }

  can(feature: Feature): boolean {
    if (this.finished || START.includes(feature)) return true;
    return LESSONS.slice(0, this.step).some((l) => l.unlocks.includes(feature));
  }

  /** Checks an event against the current lesson; returns what was handed out if it completed. */
  handle(event: TourEvent, patch: Patch): Advance | null {
    const lesson = this.lesson;
    if (!lesson || !lesson.done(event, patch)) return null;
    this.step++;
    if (this.step >= LESSONS.length) this.finished = true;
    this.save();
    return { lesson, unlocked: lesson.unlocks, finished: this.finished };
  }

  /** Unlocks everything. */
  skip(): void {
    this.finished = true;
    this.save();
  }

  restart(): void {
    this.step = 0;
    this.finished = false;
    this.save();
  }

  private save(): void {
    this.write();
    for (const fn of this.listeners) fn();
  }

  private read(): { step: number; finished: boolean } | null {
    try {
      const raw = this.storage?.getItem(KEY);
      if (!raw) return null;
      const v = JSON.parse(raw) as { step?: unknown; finished?: unknown };
      const step = typeof v.step === 'number' && Number.isInteger(v.step) ? Math.min(Math.max(v.step, 0), LESSONS.length) : 0;
      return { step, finished: v.finished === true || step >= LESSONS.length };
    } catch {
      return null;
    }
  }

  private write(): void {
    try {
      this.storage?.setItem(KEY, JSON.stringify({ step: this.step, finished: this.finished }));
    } catch {
      // Storage blocked: progress lasts for this visit only.
    }
  }
}
