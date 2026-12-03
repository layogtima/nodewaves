// Pure stroke geometry: decides what a freehand stroke means. No DOM, no state.

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Something a loop can enclose. */
export interface Target {
  id: string;
  x: number;
  y: number;
  /** Ungrouped, non-output nodes can be lassoed into a group. */
  groupable: boolean;
}

export interface Segment {
  id: string;
  a: Pt;
  b: Pt;
}

export type Gesture =
  | { kind: 'spawn'; x: number; y: number }
  | { kind: 'group'; ids: string[] }
  | { kind: 'cut'; ids: string[] }
  | { kind: 'none' };

export function pathLength(pts: number[]): number {
  let len = 0;
  for (let i = 2; i < pts.length; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return len;
}

export function bbox(pts: number[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]);
    x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]);
    y1 = Math.max(y1, pts[i + 1]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function polygonArea(pts: number[]): number {
  let a = 0;
  const n = pts.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1];
  }
  return Math.abs(a) / 2;
}

/**
 * A stroke is a loop when its tail comes back to its head and it encloses real
 * area. Forgiving about overshoot and about stopping a little short.
 */
export function isClosed(pts: number[]): boolean {
  const n = pts.length / 2;
  if (n < 8) return false;
  const len = pathLength(pts);
  if (len < 90) return false;
  const box = bbox(pts);
  if (box.w < 28 || box.h < 28) return false;

  // Smallest gap between the first fifth of the path and the last fifth.
  const head: number[] = [];
  const tail: number[] = [];
  let run = 0;
  for (let i = 0; i < pts.length; i += 2) {
    if (i > 0) run += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    if (run <= len * 0.2) head.push(i);
    else if (run >= len * 0.8) tail.push(i);
  }
  let gap = Infinity;
  for (const h of head) {
    for (const t of tail) gap = Math.min(gap, Math.hypot(pts[h] - pts[t], pts[h + 1] - pts[t + 1]));
  }
  if (gap > Math.max(18, len * 0.12)) return false;

  return polygonArea(pts) > 0.25 * box.w * box.h;
}

export function pointInPolygon(x: number, y: number, pts: number[]): boolean {
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = pts[i];
    const yi = pts[i + 1];
    const xj = pts[j];
    const yj = pts[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function orient(a: Pt, b: Pt, c: Pt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Proper crossing of segment ab with segment cd. */
export function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0;
}

export function strokeCrosses(pts: number[], seg: Segment): boolean {
  for (let i = 2; i < pts.length; i += 2) {
    const p = { x: pts[i - 2], y: pts[i - 1] };
    const q = { x: pts[i], y: pts[i + 1] };
    if (segmentsIntersect(p, q, seg.a, seg.b)) return true;
  }
  return false;
}

/**
 * - a loop around nothing spawns a node at its centre
 * - a loop around two or more groupable nodes collapses them
 * - an open stroke across wires cuts them
 * - anything else is just ink
 */
export function classifyStroke(pts: number[], targets: Target[], wires: Segment[]): Gesture {
  if (isClosed(pts)) {
    const inside = targets.filter((t) => pointInPolygon(t.x, t.y, pts));
    if (inside.length === 0) {
      const box = bbox(pts);
      return { kind: 'spawn', x: box.x + box.w / 2, y: box.y + box.h / 2 };
    }
    const groupable = inside.filter((t) => t.groupable);
    if (groupable.length >= 2) return { kind: 'group', ids: groupable.map((t) => t.id) };
    return { kind: 'none' };
  }
  const cut = wires.filter((w) => strokeCrosses(pts, w)).map((w) => w.id);
  return cut.length ? { kind: 'cut', ids: cut } : { kind: 'none' };
}
