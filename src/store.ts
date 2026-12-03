import {
  createPatch,
  makeNode,
  nodeById,
  uid,
  wouldCycle,
  clamp,
  MAX_DEGREE,
  randomSteps,
  SPECS,
  type Group,
  type NodeType,
  type Patch,
  type PatchNode,
} from './model';

export type ConnectResult = 'ok' | 'cycle' | 'duplicate' | 'invalid';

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

  constructor(patch: Patch = createPatch()) {
    this.patch = patch;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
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

  /** Swaps in a whole new patch (file load). Undoable. */
  replace(patch: Patch): void {
    this.tx(() => {
      this.patch = patch;
    });
  }

  addNode(type: NodeType, x: number, y: number): PatchNode {
    return this.tx(() => {
      const node = makeNode(type, x, y);
      this.patch.nodes.push(node);
      return node;
    });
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
    node.params[key] = v;
    return v;
  }

  /** Continuous: wrap painting a melody in begin()/end(). Returns true if the step changed. */
  setStep(id: string, index: number, degree: number): boolean {
    const steps = nodeById(this.patch, id)?.steps;
    if (!steps || index < 0 || index >= steps.length) return false;
    const d = clamp(Math.round(degree), 0, MAX_DEGREE);
    if (steps[index] === d) return false;
    steps[index] = d;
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
    return 'ok';
  }

  cutWires(ids: string[]): void {
    const kill = new Set(ids);
    this.tx(() => {
      this.patch.wires = this.patch.wires.filter((w) => !kill.has(w.id));
    });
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
    return true;
  }

  deleteGroup(id: string): boolean {
    if (!this.patch.groups.some((g) => g.id === id)) return false;
    this.tx(() => {
      this.removeNodes(new Set(this.patch.nodes.filter((n) => n.group === id).map((n) => n.id)));
      this.patch.groups = this.patch.groups.filter((g) => g.id !== id);
    });
    return true;
  }

  /** Collapses ungrouped, non-output nodes into one group at their centroid. */
  groupNodes(ids: string[]): Group | null {
    const members = this.patch.nodes.filter((n) => ids.includes(n.id) && !n.group && n.type !== 'output');
    if (members.length < 2) return null;
    return this.tx(() => {
      const cx = members.reduce((s, n) => s + n.x, 0) / members.length;
      const cy = members.reduce((s, n) => s + n.y, 0) / members.length;
      const group: Group = { id: uid(), x: cx, y: cy };
      for (const n of members) {
        n.group = group.id;
        n.x -= cx;
        n.y -= cy;
      }
      this.patch.groups.push(group);
      return group;
    });
  }

  expandGroup(id: string): boolean {
    const group = this.patch.groups.find((g) => g.id === id);
    if (!group) return false;
    this.tx(() => {
      for (const n of this.patch.nodes) {
        if (n.group !== id) continue;
        n.x += group.x;
        n.y += group.y;
        delete n.group;
      }
      this.patch.groups = this.patch.groups.filter((g) => g.id !== id);
    });
    return true;
  }

  /** Replaces a steps node's melody with a new random one. */
  shuffleSteps(id: string): number[] | null {
    const node = nodeById(this.patch, id);
    if (!node?.steps) return null;
    return this.tx(() => {
      node.steps = randomSteps();
      return node.steps;
    });
  }
}
