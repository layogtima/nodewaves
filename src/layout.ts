// Shared geometry: where things are. Used by the renderer to draw and by the
// input layer to hit-test, so the two can never disagree.

import {
  foldDepth,
  groupNodes,
  maxDegree,
  scaleOf,
  type ScaleId,
  nodeById,
  outermost,
  PICKER_TYPES,
  quantizable,
  SPECS,
  type Group,
  type NodeType,
  type ParamSpec,
  type Patch,
  type PatchNode,
  type PortSpec,
  type Role,
  type Wire,
} from './model';
import type { Pt } from './gestures';

export interface View {
  w: number;
  h: number;
}

/**
 * Where the canvas is looking. World space is where nodes live; screen space
 * is pixels from the centre of the window. screen = world * k + (x, y).
 */
export interface Camera {
  x: number;
  y: number;
  k: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;

export function toScreen(cam: Camera, p: Pt): Pt {
  return { x: p.x * cam.k + cam.x, y: p.y * cam.k + cam.y };
}

export function toWorld(cam: Camera, p: Pt): Pt {
  return { x: (p.x - cam.x) / cam.k, y: (p.y - cam.y) / cam.k };
}

/** Zooms by `factor` while keeping the world point under `at` (a screen point) where it is. */
export function zoomAt(cam: Camera, at: Pt, factor: number): Camera {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cam.k * factor));
  const w = toWorld(cam, at);
  return { k, x: at.x - w.x * k, y: at.y - w.y * k };
}

/** A camera that shows the whole patch, never zoomed in past life size. */
export function fitCamera(patch: Patch, view: View): Camera {
  const all = entities(patch);
  if (!all.length || view.w <= 0 || view.h <= 0) return { x: 0, y: 0, k: 1 };
  const margin = NODE_R + 70;
  const x0 = Math.min(...all.map((e) => e.x)) - margin;
  const x1 = Math.max(...all.map((e) => e.x)) + margin;
  const y0 = Math.min(...all.map((e) => e.y)) - margin;
  const y1 = Math.max(...all.map((e) => e.y)) + margin;
  const k = Math.min(1, Math.max(MIN_ZOOM, Math.min(view.w / (x1 - x0), view.h / (y1 - y0))));
  return { k, x: (-(x0 + x1) / 2) * k, y: (-(y0 + y1) / 2) * k };
}

/** True if every node and group is on screen. */
export function allVisible(patch: Patch, cam: Camera, view: View): boolean {
  return entities(patch).every((e) => {
    const s = toScreen(cam, e);
    return Math.abs(s.x) < view.w / 2 - 10 && Math.abs(s.y) < view.h / 2 - 10;
  });
}

export const NODE_R = 30;
/** Inside this radius a drag moves the node; between it and RING_R it pulls a wire. */
export const CORE_R = 19;
export const RING_R = 44;
export const FAN_R = NODE_R + 42;
export const PORT_R = 17;
/** How close the pointer must be to a node's centre to target it while wiring. */
export const REACH = NODE_R + 78;

export type Entity =
  | { kind: 'node'; id: string; x: number; y: number; node: PatchNode }
  | {
      kind: 'group';
      id: string;
      x: number;
      y: number;
      group: Group;
      count: number;
      /** Every node inside, at any depth. */
      members: PatchNode[];
      /** 1 for a plain fold, more when folds sit inside it. */
      depth: number;
    };

/** Everything visible on the canvas: unfolded nodes, then outermost folds. */
export function entities(patch: Patch): Entity[] {
  const out: Entity[] = [];
  for (const node of patch.nodes) {
    if (!node.group) out.push({ kind: 'node', id: node.id, x: node.x, y: node.y, node });
  }
  for (const group of patch.groups) {
    if (group.group) continue;
    const members = groupNodes(patch, group.id);
    out.push({
      kind: 'group',
      id: group.id,
      x: group.x,
      y: group.y,
      group,
      count: members.length,
      members,
      depth: foldDepth(patch, group.id),
    });
  }
  return out;
}

export function findEntity(patch: Patch, kind: 'node' | 'group', id: string): Entity | undefined {
  return entities(patch).find((e) => e.kind === kind && e.id === id);
}

/** Where a node's wires attach: itself, or the outermost fold around it. */
export function anchor(patch: Patch, node: PatchNode): { id: string; x: number; y: number; grouped: boolean } {
  const g = outermost(patch, node);
  if (g) return { id: g.id, x: g.x, y: g.y, grouped: true };
  return { id: node.id, x: node.x, y: node.y, grouped: false };
}

export interface WireGeom {
  a: Pt;
  b: Pt;
  role: Role;
  /** Port name, shown near the target end when the target has several ports. */
  label: string | null;
  labelAt: Pt;
}

/** Smallest angle between two wire ends on the same node, so their labels never collide. */
const END_GAP = 0.5;

/**
 * The drawn segment of every visible wire. Each wire heads straight for its
 * target, then ends that would crowd each other on the rim are fanned apart.
 * Wires hidden inside a group are left out.
 */
export function wireGeoms(patch: Patch): Map<string, WireGeom> {
  interface End {
    wire: Wire;
    s: Pt;
    d: Pt;
    ang: number;
    port: number;
    role: Role;
    label: string | null;
  }
  const byTarget = new Map<string, End[]>();
  for (const wire of patch.wires) {
    const from = nodeById(patch, wire.from);
    const to = nodeById(patch, wire.to);
    if (!from || !to) continue;
    const s = anchor(patch, from);
    const d = anchor(patch, to);
    if (s.id === d.id) continue;
    const ports = SPECS[to.type].ports;
    const port = Math.max(0, ports.findIndex((p) => p.key === wire.port));
    const end: End = {
      wire,
      s,
      d,
      ang: Math.atan2(s.y - d.y, s.x - d.x),
      port,
      role: ports[port]?.role ?? 'audio',
      label: !d.grouped && ports.length > 1 ? wire.port : null,
    };
    const list = byTarget.get(d.id);
    if (list) list.push(end);
    else byTarget.set(d.id, [end]);
  }

  const out = new Map<string, WireGeom>();
  for (const ends of byTarget.values()) {
    if (ends.length > 1) {
      // Work in offsets from the average direction, so ends either side of
      // the +/-180 degree seam still count as neighbours.
      const mean = Math.atan2(
        ends.reduce((sum, e) => sum + Math.sin(e.ang), 0),
        ends.reduce((sum, e) => sum + Math.cos(e.ang), 0),
      );
      const offset = new Map(ends.map((e) => [e, Math.atan2(Math.sin(e.ang - mean), Math.cos(e.ang - mean))]));
      ends.sort((x, y) => offset.get(x)! - offset.get(y)! || x.port - y.port);
      let drift = 0;
      let prev = -Infinity;
      for (const e of ends) {
        const natural = offset.get(e)!;
        const placed = Math.max(natural, prev + END_GAP);
        drift += placed - natural;
        offset.set(e, placed);
        prev = placed;
      }
      // Pushing only one way would skew the group; recentre it.
      for (const e of ends) e.ang = mean + offset.get(e)! - drift / ends.length;
    }

    for (const e of ends) {
      const r = NODE_R + 4;
      const b = { x: e.d.x + Math.cos(e.ang) * r, y: e.d.y + Math.sin(e.ang) * r };
      const dx = b.x - e.s.x;
      const dy = b.y - e.s.y;
      const len = Math.hypot(dx, dy) || 1;
      const a = { x: e.s.x + (dx / len) * r, y: e.s.y + (dy / len) * r };

      // The label sits just outside the rim, nudged off the wire toward the top
      // of the screen. Text is wider than tall, so steep wires need a bigger nudge.
      let px = -Math.sin(e.ang);
      let py = Math.cos(e.ang);
      if (py > 0) {
        px = -px;
        py = -py;
      }
      const lr = NODE_R + 22;
      const off = 10 + Math.abs(px) * 12;
      const labelAt = {
        x: e.d.x + Math.cos(e.ang) * lr + px * off,
        y: e.d.y + Math.sin(e.ang) * lr + py * off,
      };
      out.set(e.wire.id, { a, b, role: e.role, label: e.label, labelAt });
    }
  }
  return out;
}

/** One wire's drawn segment, or null when it is hidden inside a group. */
export function wireGeom(patch: Patch, wire: Wire): WireGeom | null {
  return wireGeoms(patch).get(wire.id) ?? null;
}

export interface FanPort {
  key: string;
  role: Role;
  x: number;
  y: number;
}

/** Input ports of a target node, fanned out on the side facing the wire's source. */
export function portFan(target: Pt, toward: Pt, ports: PortSpec[]): FanPort[] {
  const base = Math.atan2(toward.y - target.y, toward.x - target.x);
  return ports.map((p, i) => {
    const ang = base + (i - (ports.length - 1) / 2) * 0.62;
    return { key: p.key, role: p.role, x: target.x + Math.cos(ang) * FAN_R, y: target.y + Math.sin(ang) * FAN_R };
  });
}

/** One input port of one node inside a fold, as offered when a wire arrives at the fold. */
export interface Inlet {
  nodeId: string;
  type: NodeType;
  key: string;
  role: Role;
  x: number;
  y: number;
}

/** Where a fold's member sits in its inlet fan: its glyph, outside its cluster of ports. */
export interface InletMember {
  nodeId: string;
  type: NodeType;
  x: number;
  y: number;
}

const INLET_STEP = PORT_R * 2 + 5;
const INLET_GAP = 18;

/**
 * Every input of every node inside a fold, fanned around it on the side facing
 * the incoming wire. Ports are clustered by the node they belong to, with that
 * node's glyph just outside its cluster, so a fold can be wired into without
 * opening it. Bigger folds fan wider, then further out.
 */
export function foldInlets(members: PatchNode[], at: Pt, toward: Pt): { inlets: Inlet[]; members: InletMember[]; r: number } {
  const open = members.filter((m) => SPECS[m.type].ports.length > 0);
  const slots: { node: PatchNode; port: number; pos: number }[] = [];
  let len = 0;
  open.forEach((node, i) => {
    if (i > 0) len += INLET_STEP + INLET_GAP;
    SPECS[node.type].ports.forEach((_, p) => {
      if (p > 0) len += INLET_STEP;
      slots.push({ node, port: p, pos: len });
    });
  });
  // Keep the fan within about two thirds of a turn; past that, push it outward.
  const r = Math.max(FAN_R + 14, len / (Math.PI * 1.3));
  const span = len / r;
  const base = Math.atan2(toward.y - at.y, toward.x - at.x);
  const angleAt = (pos: number): number => base - span / 2 + pos / r;
  const inlets = slots.map(({ node, port, pos }) => {
    const spec = SPECS[node.type].ports[port];
    const a = angleAt(pos);
    return { nodeId: node.id, type: node.type, key: spec.key, role: spec.role, x: at.x + Math.cos(a) * r, y: at.y + Math.sin(a) * r };
  });
  const placed = open.map((node) => {
    const mine = slots.filter((s) => s.node === node);
    const a = angleAt((mine[0].pos + mine[mine.length - 1].pos) / 2);
    const gr = r + PORT_R + 16;
    return { nodeId: node.id, type: node.type, x: at.x + Math.cos(a) * gr, y: at.y + Math.sin(a) * gr };
  });
  return { inlets, members: placed, r };
}

/** One node inside a fold that a wire can come out of. */
export interface Outlet {
  nodeId: string;
  type: NodeType;
  x: number;
  y: number;
}

/** The nodes inside a fold that have an output, in a ring around it. Pulling a wire out through one picks it. */
export function foldOutlets(members: PatchNode[], at: Pt): { outlets: Outlet[]; r: number } {
  const out = members.filter((m) => SPECS[m.type].hasOutput);
  const r = Math.max(RING_R + 26, (out.length * INLET_STEP) / (Math.PI * 2));
  return {
    r,
    outlets: out.map((m, i) => {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / out.length;
      return { nodeId: m.id, type: m.type, x: at.x + Math.cos(a) * r, y: at.y + Math.sin(a) * r };
    }),
  };
}

export const PETAL_R = 23;
const BLOOM_R = 106;

export interface Petal {
  type: NodeType;
  x: number;
  y: number;
  /** Direction from the bloom's centre, for placing the label outside the ring. */
  angle: number;
}

export interface BloomLayout {
  cx: number;
  cy: number;
  petals: Petal[];
}

/**
 * The picker, in screen space: one petal per node type in a ring around the
 * point that was tapped. Near a screen edge the ring slides inward so every
 * petal stays reachable; the node still lands on the tapped point.
 */
export function bloomLayout(at: Pt, view: View, types: readonly NodeType[] = PICKER_TYPES): BloomLayout {
  const n = types.length;
  // A few petals sit closer in; a full ring needs the room.
  const r = n <= 1 ? 64 : n <= 4 ? 76 : n <= 8 ? 90 : BLOOM_R;
  const cx = fitCentre(at.x, r + PETAL_R + 46, view.w);
  const cy = fitCentre(at.y, r + PETAL_R + 24, view.h);
  const petals = types.map((type, i) => {
    const angle = -Math.PI / 2 + (i * Math.PI * 2) / n;
    return { type, angle, x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
  });
  return { cx, cy, petals };
}

export function petalAt(p: Pt, layout: BloomLayout): Petal | undefined {
  return layout.petals.find((petal) => Math.hypot(p.x - petal.x, p.y - petal.y) <= PETAL_R + 4);
}

function fitCentre(pos: number, reach: number, extent: number): number {
  const limit = extent / 2 - reach;
  return limit <= 0 ? 0 : Math.min(Math.max(pos, -limit), limit);
}

export type InspectorRow =
  | { kind: 'param'; y: number; h: number; nodeId: string; spec: ParamSpec; value: number }
  | { kind: 'steps'; y: number; h: number; nodeId: string; steps: number[]; length: number; rate: number; scale: ScaleId; max: number }
  /** A steps node's scale. Tapping it moves to the next. */
  | { kind: 'scale'; y: number; h: number; nodeId: string; scale: ScaleId }
  /** The patch's key, on the speaker: a pitch class (C is 0). Tapping it moves to the next. */
  | { kind: 'key'; y: number; h: number; nodeId: string; key: number }
  | { kind: 'curve'; y: number; h: number; nodeId: string; curve: number[]; time: number }
  | { kind: 'action'; y: number; h: number; action: 'shuffle'; nodeId: string; label: string }
  /** Quantize on or off for a node with pitch or rate. */
  | { kind: 'toggle'; y: number; h: number; nodeId: string; label: string; on: boolean }
  /** One member of a group. Tapping it folds its controls open or shut. */
  | { kind: 'member'; y: number; h: number; nodeId: string; type: NodeType; label: string; open: boolean };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InspectorLayout extends Rect {
  title: string;
  headH: number;
  /** The "expand" button in a group's header. */
  expand: Rect | null;
  /** The scrolling area below the header. Rows outside it are clipped. */
  body: Rect;
  /** How far the rows can be scrolled; 0 when everything fits. */
  maxScroll: number;
  rows: InspectorRow[];
}

/** What the inspector remembers between frames. */
export interface InspectorState {
  /** The group member whose controls are folded open. */
  open: string | null;
  scroll: number;
}

const HEAD_H = 30;
const ROW_H = 32;
const MEMBER_H = 28;
const STEPS_H = 84;
const TOGGLE_H = 28;
const PAD_X = 12;

/** The rows one node contributes: its parameters, and its melody if it has one. */
function nodeRows(node: PatchNode): InspectorRow[] {
  const rows: InspectorRow[] = SPECS[node.type].params.map((spec) => ({
    kind: 'param',
    y: 0,
    h: ROW_H,
    nodeId: node.id,
    spec,
    value: node.params[spec.key] ?? spec.def,
  }));
  if (quantizable(node.type)) rows.push({ kind: 'toggle', y: 0, h: TOGGLE_H, nodeId: node.id, label: 'quantize', on: !node.free });
  if (node.steps) {
    rows.push(
      { kind: 'scale', y: 0, h: TOGGLE_H, nodeId: node.id, scale: scaleOf(node) },
      {
        kind: 'steps',
        y: 0,
        h: STEPS_H,
        nodeId: node.id,
        steps: node.steps,
        length: Math.round(node.params.length ?? node.steps.length),
        rate: node.params.rate ?? 1,
        scale: scaleOf(node),
        max: maxDegree(scaleOf(node)),
      },
      { kind: 'action', y: 0, h: ROW_H, action: 'shuffle', nodeId: node.id, label: 'shuffle' },
    );
  }
  if (node.curve) rows.push({ kind: 'curve', y: 0, h: STEPS_H, nodeId: node.id, curve: node.curve, time: node.params.time ?? 4 });
  return rows;
}

/**
 * The inspector box, in screen space, beside an entity drawn at `at` with zoom
 * `k`. It flips to the left near the right edge. A group lists its members one
 * line each; one at a time folds open to show its controls, and a long list
 * scrolls rather than running off the screen.
 */
export function inspectorLayout(
  entity: Entity,
  view: View,
  at: Pt = entity,
  k = 1,
  state: InspectorState = { open: null, scroll: 0 },
  /** The patch's key and scale, shown on the speaker, which stands for the whole patch. */
  music?: { key: number; scale: ScaleId },
): InspectorLayout {
  let rows: InspectorRow[];
  if (entity.kind === 'node') {
    rows = nodeRows(entity.node);
    if (music && entity.node.type === 'output') {
      rows.push(
        { kind: 'key', y: 0, h: TOGGLE_H, nodeId: entity.node.id, key: music.key },
        { kind: 'scale', y: 0, h: TOGGLE_H, nodeId: entity.node.id, scale: music.scale },
      );
    }
  } else {
    rows = [];
    for (const m of entity.members) {
      const open = state.open === m.id;
      rows.push({ kind: 'member', y: 0, h: MEMBER_H, nodeId: m.id, type: m.type, label: SPECS[m.type].label, open });
      if (open) rows.push(...nodeRows(m));
    }
  }
  const title = entity.kind === 'node' ? SPECS[entity.node.type].label : `${entity.group.name?.toUpperCase() ?? 'GROUP'} · ${entity.count}`;

  const w = rows.some((r) => r.kind === 'steps' || r.kind === 'curve') ? 236 : 172;
  const contentH = rows.reduce((sum, r) => sum + r.h, 0) + 6;
  const h = Math.min(HEAD_H + contentH, Math.max(HEAD_H + 80, view.h - 16));
  const reach = NODE_R * k + 20;
  let x = at.x + reach;
  if (x + w > view.w / 2 - 8) x = at.x - reach - w;
  x = fit(x, w, view.w);
  const y = fit(at.y - h / 2, h, view.h);

  const body = { x, y: y + HEAD_H, w, h: h - HEAD_H };
  const maxScroll = Math.max(0, contentH - body.h);
  let top = body.y - Math.min(Math.max(0, state.scroll), maxScroll);
  for (const row of rows) {
    row.y = top;
    top += row.h;
  }
  const expand = entity.kind === 'group' ? { x: x + w - 68, y, w: 68, h: HEAD_H } : null;
  return { x, y, w, h, title, headH: HEAD_H, expand, body, maxScroll, rows };
}

/** The row under a screen point, ignoring rows scrolled out of view. */
export function rowAt(L: InspectorLayout, p: Pt): { row: InspectorRow; index: number } | null {
  if (!inRect(p, L.body)) return null;
  const index = L.rows.findIndex((r) => p.y >= r.y && p.y < r.y + r.h);
  return index < 0 ? null : { row: L.rows[index], index };
}

export interface StepsGrid {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Width of one step. */
  cell: number;
}

/** The drawable area of a steps row: one column per step, height is scale degree. */
export function stepsGrid(L: InspectorLayout, row: Extract<InspectorRow, { kind: 'steps' }>): StepsGrid {
  const w = L.w - PAD_X * 2;
  return { x: L.x + PAD_X, y: row.y + 8, w, h: row.h - 18, cell: w / row.length };
}

/** Which step and scale degree a point in a steps row means. Clamped, so a drag can overshoot. */
export function stepAt(
  p: Pt,
  L: InspectorLayout,
  row: Extract<InspectorRow, { kind: 'steps' }>,
): { index: number; degree: number } {
  const g = stepsGrid(L, row);
  const index = Math.min(row.length - 1, Math.max(0, Math.floor((p.x - g.x) / g.cell)));
  const degree = Math.min(row.max, Math.max(0, Math.round((1 - (p.y - g.y) / g.h) * row.max)));
  return { index, degree };
}

/** The drawable area of a contour row: time across, level up. */
export function curveGrid(L: InspectorLayout, row: Extract<InspectorRow, { kind: 'curve' }>): Rect {
  return { x: L.x + PAD_X, y: row.y + 8, w: L.w - PAD_X * 2, h: row.h - 18 };
}

/** Which point of a contour, and what level, a point in its row means. Clamped, so a drag can overshoot. */
export function curvePointAt(
  p: Pt,
  L: InspectorLayout,
  row: Extract<InspectorRow, { kind: 'curve' }>,
): { index: number; value: number } {
  const g = curveGrid(L, row);
  const n = row.curve.length;
  const index = Math.min(n - 1, Math.max(0, Math.round(((p.x - g.x) / g.w) * n - 0.5)));
  const value = Math.min(1, Math.max(0, 1 - (p.y - g.y) / g.h));
  return { index, value };
}

export function inRect(p: Pt, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** Clamps a box's leading edge so it stays inside a centred viewport axis. */
function fit(pos: number, size: number, extent: number): number {
  const lo = -extent / 2 + 8;
  const hi = extent / 2 - 8 - size;
  return hi < lo ? lo : Math.min(Math.max(pos, lo), hi);
}
