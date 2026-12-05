// A piece of a patch that travels on its own: one node, or a whole fold with
// everything inside it and the wires between them. Copying makes one, pasting
// puts a fresh copy (new ids) into whatever patch is open, and the shelf of
// ready-made instruments is a list of them.

import { groupNodes, isInside, OUTPUT_ID, validatePatch, type Group, type PatchNode, type Patch, type Wire } from './model';

export interface Snippet {
  kind: 'nodewaves-snippet';
  version: 1;
  /** Positions as in a patch: the top level (no `group`) sits around 0, 0. */
  nodes: PatchNode[];
  wires: Wire[];
  groups: Group[];
}

/** A node or a fold of a patch, lifted out with its inner wires, its top level centred on 0, 0. */
export function snippetOf(patch: Patch, kind: 'node' | 'group', id: string): Snippet | null {
  let nodes: PatchNode[];
  let groups: Group[];
  if (kind === 'node') {
    const node = patch.nodes.find((n) => n.id === id);
    if (!node || node.type === 'output') return null;
    nodes = [node];
    groups = [];
  } else {
    const root = patch.groups.find((g) => g.id === id);
    if (!root) return null;
    nodes = groupNodes(patch, id).filter((n) => n.type !== 'output');
    groups = [root, ...patch.groups.filter((g) => isInside(patch, g, id))];
  }
  const inside = new Set(nodes.map((n) => n.id));
  const copy = structuredClone({
    nodes,
    groups,
    wires: patch.wires.filter((w) => inside.has(w.from) && inside.has(w.to)),
  });
  // The lifted thing becomes the top level, at the origin.
  const top = kind === 'node' ? copy.nodes[0] : copy.groups[0];
  delete top.group;
  top.x = 0;
  top.y = 0;
  return { kind: 'nodewaves-snippet', version: 1, ...copy };
}

/** A snippet from text (the system clipboard, a file), checked like a patch; null if it is not one. */
export function parseSnippet(text: string): Snippet | null {
  try {
    const raw = JSON.parse(text);
    if (!raw || raw.kind !== 'nodewaves-snippet') return null;
    return cleanSnippet(raw);
  } catch {
    return null;
  }
}

/** Checks a snippet the way a patch is checked: unknown nodes, bad wires and loops dropped. */
export function cleanSnippet(raw: unknown): Snippet | null {
  try {
    const patch = validatePatch(raw);
    // validatePatch always adds a speaker; a snippet carries none.
    const outputs = new Set(patch.nodes.filter((n) => n.type === 'output').map((n) => n.id));
    const nodes = patch.nodes.filter((n) => !outputs.has(n.id));
    if (!nodes.length) return null;
    return {
      kind: 'nodewaves-snippet',
      version: 1,
      nodes,
      wires: patch.wires.filter((w) => !outputs.has(w.from) && !outputs.has(w.to)),
      groups: patch.groups,
    };
  } catch {
    return null;
  }
}

/**
 * A fresh copy of a snippet for a patch: every id new, so it can be pasted
 * again and again, with its top level moved to sit around x, y.
 */
export function placeSnippet(s: Snippet, x: number, y: number, makeId: () => string): Snippet {
  const ids = new Map<string, string>();
  const fresh = (id: string): string => {
    if (!ids.has(id)) ids.set(id, makeId());
    return ids.get(id)!;
  };
  const top = [...s.nodes.filter((n) => !n.group), ...s.groups.filter((g) => !g.group)];
  const cx = top.reduce((sum, t) => sum + t.x, 0) / Math.max(1, top.length);
  const cy = top.reduce((sum, t) => sum + t.y, 0) / Math.max(1, top.length);
  const move = <T extends { x: number; y: number; group?: string }>(t: T): T =>
    t.group ? { ...t, group: fresh(t.group) } : { ...t, x: t.x - cx + x, y: t.y - cy + y };
  return {
    kind: 'nodewaves-snippet',
    version: 1,
    groups: s.groups.map((g) => ({ ...move(g), id: fresh(g.id) })),
    nodes: s.nodes.map((n) => structuredClone({ ...move(n), id: n.id === OUTPUT_ID ? makeId() : fresh(n.id) })),
    wires: s.wires.map((w) => ({ ...w, id: makeId(), from: fresh(w.from), to: fresh(w.to) })),
  };
}
