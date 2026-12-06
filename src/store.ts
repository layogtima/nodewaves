import {
  createPatch,
  makeNode,
  nodeById,
  uid,
  wouldCycle,
  clamp,
  DEFAULT_KEY,
  DEFAULT_SCALE,
  patchKey,
  patchScale,
  degreeSemitones,
  maxDegree,
  nearestDegree,
  scaleOf,
  quantizable,
  snapParam,
  groupNodes,
  isInside,
  randomSteps,
  SPECS,
  type Group,
  type NodeType,
  type Patch,
  type PatchNode,
  type ScaleId,
} from './model';
import { placeSnippet, type Snippet } from './snippet';

export type ConnectResult = 'ok' | 'cycle' | 'duplicate' | 'invalid';

/** What a person just did to the patch, reported after it is done. The tour listens to these. */
export type StoreAction =
  | { kind: 'add'; id: string; type: NodeType }
  | { kind: 'connect'; from: string; to: string; port: string }
  | { kind: 'param'; id: string; key: string }
  | { kind: 'steps'; id: string }
  | { kind: 'curve'; id: string }
  | { kind: 'cut'; count: number }
  | { kind: 'delete' }
  | { kind: 'group' }
  | { kind: 'paste'; types: NodeType[] };

const UNDO_LIMIT = 200;

/**
 * Holds the current patch and every way of changing it. Changes are wrapped in
 * transactions: one transaction is one undo step and one change event.
 */
export class Store {
  patch: Patch;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private depth = 0;
  private listeners = new Set<() => void>();
  private actionListeners = new Set<(action: StoreAction) => void>();

  constructor(patch: Patch = createPatch()) {
    this.patch = patch;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Called after each deliberate change, never for undo, redo or loading. */
  onAction(fn: (action: StoreAction) => void): () => void {
    this.actionListeners.add(fn);
    return () => this.actionListeners.delete(fn);
  }

  private act(action: StoreAction): void {
    for (const fn of this.actionListeners) fn(action);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0 && !this.busy;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0 && !this.busy;
  }

  /** True while a transaction (for example a drag) is open. */
  get busy(): boolean {
    return this.depth > 0;
  }

  /** Opens a transaction. Nested calls join the outer one. */
  begin(): void {
    if (this.depth++ === 0) this.undoStack.push(JSON.stringify(this.patch));
  }

  end(): void {
    if (this.depth === 0) return;
    if (--this.depth > 0) return;
    const top = this.undoStack[this.undoStack.length - 1];
    if (top === JSON.stringify(this.patch)) {
      this.undoStack.pop(); // nothing actually changed
      return;
    }
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit();
  }

  private tx<T>(fn: () => T): T {
    this.begin();
    try {
      return fn();
    } finally {
      this.end();
    }
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  undo(): boolean {
    if (this.busy) return false;
    const prev = this.undoStack.pop();
    if (prev === undefined) return false;
    this.redoStack.push(JSON.stringify(this.patch));
    this.patch = JSON.parse(prev) as Patch;
    this.emit();
    return true;
  }

  redo(): boolean {
    if (this.busy) return false;
    const next = this.redoStack.pop();
    if (next === undefined) return false;
    this.undoStack.push(JSON.stringify(this.patch));
    this.patch = JSON.parse(next) as Patch;
    this.emit();
    return true;
  }

  /** Opens a different patch. It starts with a fresh history: undo never crosses into another patch. */
  load(patch: Patch): void {
    this.depth = 0;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.patch = patch;
    this.emit();
  }

  addNode(type: NodeType, x: number, y: number): PatchNode {
    const node = this.tx(() => {
      const node = makeNode(type, x, y);
      // A new melody starts in the patch's scale.
      if (type === 'steps' && patchScale(this.patch) !== DEFAULT_SCALE) node.scale = patchScale(this.patch);
      this.patch.nodes.push(node);
      return node;
    });
    this.act({ kind: 'add', id: node.id, type });
    return node;
  }

  /** A new node with the same settings as `source` (not its wires), at x, y. */
  addCopy(source: PatchNode, x: number, y: number): PatchNode | null {
    if (source.type === 'output') return null;
    const node = this.tx(() => {
      const node = makeNode(source.type, x, y);
      node.params = { ...source.params };
      if (source.steps) node.steps = [...source.steps];
      if (source.scale) node.scale = source.scale;
      if (source.curve) node.curve = [...source.curve];
      if (source.free) node.free = true;
      this.patch.nodes.push(node);
      return node;
    });
    this.act({ kind: 'add', id: node.id, type: node.type });
    return node;
  }

  /**
   * A fresh copy of a snippet (a node, or a fold with its inside), its top
   * level around x, y. Returns what landed at the top: the fold, or the node.
   */
  insertSnippet(snippet: Snippet, x: number, y: number): { kind: 'node' | 'group'; id: string } | null {
    if (!snippet.nodes.length) return null;
    const placed = placeSnippet(snippet, x, y, uid);
    this.tx(() => {
      this.patch.groups.push(...placed.groups);
      this.patch.nodes.push(...placed.nodes);
      this.patch.wires.push(...placed.wires);
    });
    this.act({ kind: 'paste', types: placed.nodes.map((n) => n.type) });
    const fold = placed.groups.find((g) => !g.group);
    if (fold) return { kind: 'group', id: fold.id };
    const node = placed.nodes.find((n) => !n.group);
    return node ? { kind: 'node', id: node.id } : null;
  }

  /** Continuous: wrap a drag in begin()/end() so it is a single undo step. */
  moveEntity(kind: 'node' | 'group', id: string, x: number, y: number): void {
    const target = kind === 'node' ? nodeById(this.patch, id) : this.patch.groups.find((g) => g.id === id);
    if (!target) return;
    target.x = x;
    target.y = y;
  }

  /** Continuous: wrap a sweep in begin()/end(). Returns the clamped value. */
  setParam(id: string, key: string, value: number): number | null {
    const node = nodeById(this.patch, id);
    const spec = node && SPECS[node.type].params.find((p) => p.key === key);
    if (!node || !spec) return null;
    const v = clamp(value, spec.min, spec.max);
    if (node.params[key] === v) return v;
    node.params[key] = v;
    this.act({ kind: 'param', id, key });
    return v;
  }

  /** Continuous: wrap painting a melody in begin()/end(). Returns true if the step changed. */
  setStep(id: string, index: number, degree: number): boolean {
    const steps = nodeById(this.patch, id)?.steps;
    if (!steps || index < 0 || index >= steps.length) return false;
    const d = clamp(Math.round(degree), 0, maxDegree(scaleOf(nodeById(this.patch, id)!)));
    if (steps[index] === d) return false;
    steps[index] = d;
    this.act({ kind: 'steps', id });
    return true;
  }

  /** Continuous: wrap drawing a contour in begin()/end(). Returns true if the point changed. */
  setCurvePoint(id: string, index: number, value: number): boolean {
    const curve = nodeById(this.patch, id)?.curve;
    if (!curve || index < 0 || index >= curve.length) return false;
    const v = Math.round(clamp(value, 0, 1) * 1000) / 1000;
    if (curve[index] === v) return false;
    curve[index] = v;
    this.act({ kind: 'curve', id });
    return true;
  }

  connect(from: string, to: string, port: string): ConnectResult {
    const a = nodeById(this.patch, from);
    const b = nodeById(this.patch, to);
    if (!a || !b || from === to) return 'invalid';
    if (!SPECS[a.type].hasOutput) return 'invalid';
    if (!SPECS[b.type].ports.some((p) => p.key === port)) return 'invalid';
    if (this.patch.wires.some((w) => w.from === from && w.to === to && w.port === port)) return 'duplicate';
    if (wouldCycle(this.patch, from, to)) return 'cycle';
    this.tx(() => {
      this.patch.wires.push({ id: uid(), from, to, port });
    });
    this.act({ kind: 'connect', from, to, port });
    return 'ok';
  }

  cutWires(ids: string[]): void {
    const kill = new Set(ids);
    const before = this.patch.wires.length;
    this.tx(() => {
      this.patch.wires = this.patch.wires.filter((w) => !kill.has(w.id));
    });
    const count = before - this.patch.wires.length;
    if (count > 0) this.act({ kind: 'cut', count });
  }

  private removeNodes(ids: Set<string>): void {
    this.patch.nodes = this.patch.nodes.filter((n) => !ids.has(n.id));
    this.patch.wires = this.patch.wires.filter((w) => !ids.has(w.from) && !ids.has(w.to));
  }

  /** The output node cannot be deleted. */
  deleteNode(id: string): boolean {
    const node = nodeById(this.patch, id);
    if (!node || node.type === 'output') return false;
    this.tx(() => this.removeNodes(new Set([id])));
    this.act({ kind: 'delete' });
    return true;
  }

  /** Deletes a fold and everything in it, folds inside it included. */
  deleteGroup(id: string): boolean {
    if (!this.patch.groups.some((g) => g.id === id)) return false;
    this.tx(() => {
      this.removeNodes(new Set(groupNodes(this.patch, id).map((n) => n.id)));
      this.patch.groups = this.patch.groups.filter((g) => g.id !== id && !isInside(this.patch, g, id));
    });
    this.act({ kind: 'delete' });
    return true;
  }

  /**
   * Folds two or more things on the canvas into one, at their centroid. Nodes
   * and folds can both go in, so folds can hold folds. The output stays out.
   */
  groupNodes(ids: string[]): Group | null {
    const nodes = this.patch.nodes.filter((n) => ids.includes(n.id) && !n.group && n.type !== 'output');
    const folds = this.patch.groups.filter((g) => ids.includes(g.id) && !g.group);
    const members: { x: number; y: number; group?: string }[] = [...nodes, ...folds];
    if (members.length < 2) return null;
    const made = this.tx(() => {
      const cx = members.reduce((s, n) => s + n.x, 0) / members.length;
      const cy = members.reduce((s, n) => s + n.y, 0) / members.length;
      const group: Group = { id: uid(), x: cx, y: cy };
      for (const m of members) {
        m.group = group.id;
        m.x -= cx;
        m.y -= cy;
      }
      this.patch.groups.push(group);
      return group;
    });
    this.act({ kind: 'group' });
    return made;
  }

  /** Names a fold (shown under it), or clears its name. */
  setGroupName(id: string, name: string): boolean {
    const group = this.patch.groups.find((g) => g.id === id);
    const next = name.trim().slice(0, 24);
    if (!group || (group.name ?? '') === next) return false;
    this.tx(() => {
      if (next) group.name = next;
      else delete group.name;
    });
    return true;
  }

  /** Unfolds one level: what was directly inside moves out to where the fold was. */
  expandGroup(id: string): boolean {
    const group = this.patch.groups.find((g) => g.id === id);
    if (!group) return false;
    this.tx(() => {
      const children: { x: number; y: number; group?: string }[] = [
        ...this.patch.nodes.filter((n) => n.group === id),
        ...this.patch.groups.filter((g) => g.group === id),
      ];
      for (const c of children) {
        c.x += group.x;
        c.y += group.y;
        if (group.group) c.group = group.group;
        else delete c.group;
      }
      this.patch.groups = this.patch.groups.filter((g) => g.id !== id);
    });
    return true;
  }

  /**
   * Turns quantize on or off for a node. Turning it on settles pitch and rate
   * on the nearest note and beat straight away, so what you hear matches the switch.
   */
  setQuantize(id: string, on: boolean): boolean {
    const node = nodeById(this.patch, id);
    if (!node || !quantizable(node.type) || on === !node.free) return false;
    this.tx(() => {
      if (!on) {
        node.free = true;
        return;
      }
      delete node.free;
      for (const spec of SPECS[node.type].params) {
        if (spec.snap === 'note' || spec.snap === 'rate' || spec.snap === 'fraction') node.params[spec.key] = snapParam(spec, node.params[spec.key], false, patchKey(this.patch), patchScale(this.patch));
      }
    });
    return true;
  }

  /**
   * Moves a steps node to another scale. Each step keeps as near its pitch as
   * the new scale allows, so the tune stays recognisable.
   */
  setScale(id: string, scale: ScaleId): boolean {
    const node = nodeById(this.patch, id);
    if (!node?.steps || scaleOf(node) === scale) return false;
    const from = scaleOf(node);
    this.tx(() => {
      node.steps = node.steps!.map((d) => nearestDegree(degreeSemitones(d, from), scale));
      if (scale === DEFAULT_SCALE) delete node.scale;
      else node.scale = scale;
    });
    this.act({ kind: 'steps', id });
    return true;
  }

  /** Every setting of every quantized node that settles on notes. */
  private pitched(): { node: PatchNode; key: string }[] {
    const out: { node: PatchNode; key: string }[] = [];
    for (const node of this.patch.nodes) {
      if (node.free) continue;
      for (const spec of SPECS[node.type].params) if (spec.snap === 'note') out.push({ node, key: spec.key });
    }
    return out;
  }

  /**
   * The patch's scale. Quantized pitches settle on the nearest note of the new
   * one, and melodies that were in the old one move with it, each step as near
   * its pitch as the new scale allows. A melody set to some other scale by
   * hand stays as it is.
   */
  setPatchScale(scale: ScaleId): boolean {
    const from = patchScale(this.patch);
    if (from === scale) return false;
    this.tx(() => {
      if (scale === DEFAULT_SCALE) delete this.patch.scale;
      else this.patch.scale = scale;
      for (const { node, key } of this.pitched()) {
        const spec = SPECS[node.type].params.find((p) => p.key === key)!;
        node.params[key] = snapParam(spec, node.params[key], false, patchKey(this.patch), scale);
      }
      for (const node of this.patch.nodes) {
        if (!node.steps || scaleOf(node) !== from) continue;
        node.steps = node.steps.map((d) => nearestDegree(degreeSemitones(d, from), scale));
        if (scale === DEFAULT_SCALE) delete node.scale;
        else node.scale = scale;
      }
    });
    return true;
  }

  /**
   * The patch's key (a pitch class, C is 0). Every quantized pitch moves by the
   * same interval, the shorter way round, so tunes keep their shape and the
   * whole patch moves together; melodies ride on their oscillators, so they follow.
   */
  setPatchKey(key: number): boolean {
    const next = ((Math.round(key) % 12) + 12) % 12;
    const from = patchKey(this.patch);
    if (from === next) return false;
    const shift = ((next - from + 18) % 12) - 6;
    this.tx(() => {
      if (next === DEFAULT_KEY) delete this.patch.key;
      else this.patch.key = next;
      for (const { node, key: param } of this.pitched()) {
        const spec = SPECS[node.type].params.find((p) => p.key === param)!;
        // Slow movers (wobbles under 20 Hz) are not notes; snapping leaves them alone, and so does this.
        if (node.params[param] < 20) continue;
        node.params[param] = snapParam(spec, node.params[param] * 2 ** (shift / 12), false, next, patchScale(this.patch));
      }
    });
    return true;
  }

  /** Replaces a steps node's melody with a new random one. */
  shuffleSteps(id: string): number[] | null {
    const node = nodeById(this.patch, id);
    if (!node?.steps) return null;
    const steps = this.tx(() => {
      node.steps = randomSteps(Math.random, maxDegree(scaleOf(node)));
      return node.steps;
    });
    this.act({ kind: 'steps', id });
    return steps;
  }
}
