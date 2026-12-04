// Transient interface state: everything on screen that is not part of the patch.

import { isInside, type NodeType, type Patch } from './model';
import type { Pt } from './gestures';
import type { Camera, InspectorState, View } from './layout';

export type Hover =
  | { kind: 'core'; entity: 'node' | 'group'; id: string }
  | { kind: 'ring'; id: string; angle: number }
  | { kind: 'tile'; type: NodeType }
  | { kind: 'row'; index: number }
  | { kind: 'expand' };

export interface UI {
  view: View;
  cam: Camera;
  /** True while the camera is being dragged. */
  panning: boolean;
  hover: Hover | null;
  /** The gesture stroke being drawn right now, in screen space. */
  ink: { pts: number[] } | null;
  /** Gesture strokes fading out after recognition. */
  fades: { pts: number[]; t0: number }[];
  /** Red slashes: cut wires and refused connections. */
  flashes: { a: Pt; b: Pt; t0: number; label?: string }[];
  /** The open picker, blooming out of this world point, offering `types`. */
  picker: { x: number; y: number; t0: number; types: NodeType[] } | null;
  /** A picker that was just closed, fading away. `picked` is the petal that was chosen. */
  pickerOut: { x: number; y: number; t0: number; types: NodeType[]; picked: NodeType | null } | null;
  /** Node types just unlocked by the tour, marked in the picker until first used. */
  fresh: Set<NodeType>;
  /** Show the canvas hints along the bottom. */
  hints: boolean;
  /** A freshly picked node gliding from its petal to where it belongs. */
  settle: { id: string; x: number; y: number; scale: number; t0: number } | null;
  /** The open inspector. `focus` is the row the keyboard is on, if any. */
  inspector: ({ kind: 'node' | 'group'; id: string; focus: number | null } & InspectorState) | null;
  /** All sound muted with M. */
  muted: boolean;
  wiring: {
    /** The node the wire comes from. */
    from: string;
    x: number;
    y: number;
    target: string | null;
    port: string | null;
    /** Pulling out of a fold: which fold, and whether the source member is settled yet. */
    outOf: { group: string; locked: boolean } | null;
    /** The fold being wired into, when the target is a node inside one. */
    into: string | null;
  } | null;
  dragging: { kind: 'node' | 'group'; id: string; overTrash: boolean } | null;
  sweep: { id: string; key: string } | null;
  toast: { text: string; t0: number } | null;
}

export function createUI(): UI {
  return {
    view: { w: 0, h: 0 },
    cam: { x: 0, y: 0, k: 1 },
    panning: false,
    hover: null,
    ink: null,
    fades: [],
    flashes: [],
    picker: null,
    pickerOut: null,
    fresh: new Set(),
    muted: false,
    hints: true,
    settle: null,
    inspector: null,
    wiring: null,
    dragging: null,
    sweep: null,
    toast: null,
  };
}

export function toast(ui: UI, text: string): void {
  ui.toast = { text, t0: performance.now() };
}

/** Drops references to things that no longer exist (after undo, delete, load). */
export function reconcileUI(ui: UI, patch: Patch): void {
  const sel = ui.inspector;
  if (sel) {
    const alive =
      sel.kind === 'node'
        ? patch.nodes.some((n) => n.id === sel.id && !n.group)
        : patch.groups.some((g) => g.id === sel.id && !g.group);
    if (!alive) ui.inspector = null;
    else if (sel.open && !patch.nodes.some((n) => n.id === sel.open && isInside(patch, n, sel.id))) sel.open = null;
  }
  ui.hover = null;
}

/** Closes the picker, letting its petals fade. Pass the chosen type, if any. */
export function closePicker(ui: UI, picked: NodeType | null = null): void {
  if (!ui.picker) return;
  ui.pickerOut = { ...ui.picker, t0: performance.now(), picked };
  ui.picker = null;
}
