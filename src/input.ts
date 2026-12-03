import type { AudioEngine } from './audio';
import { classifyStroke, pathLength, type Pt, type Segment, type Target } from './gestures';
import {
  bloomLayout,
  CORE_R,
  entities,
  findEntity,
  fitCamera,
  inRect,
  inspectorLayout,
  NODE_R,
  PETAL_R,
  petalAt,
  portFan,
  REACH,
  RING_R,
  rowAt,
  stepAt,
  toScreen,
  toWorld,
  wireGeoms,
  zoomAt,
  type Entity,
  type InspectorLayout,
} from './layout';
import { nodeById, snapParam, SPECS, sweepValue } from './model';
import type { Store } from './store';
import { closePicker, type UI } from './ui';

/** What the active pointer is in the middle of doing. Screen points are px from the window centre. */
type Action =
  | { k: 'idle' }
  | { k: 'swallow' }
  | { k: 'press'; ent: Entity; zone: 'core' | 'ring'; screen: Pt; world: Pt }
  | { k: 'move'; kind: 'node' | 'group'; id: string; ox: number; oy: number }
  | { k: 'wire' }
  | { k: 'sweep'; id: string; key: string; x: number; y: number; started: boolean; raw: number }
  | { k: 'paint'; id: string; started: boolean; last: Pt | null }
  | { k: 'member'; nodeId: string; y0: number; scroll0: number; moved: boolean }
  | { k: 'pan'; x: number; y: number }
  | { k: 'ink' };

const DRAG_SLOP = 5;
const TRASH_REACH = 46;

export interface InputHandle {
  /** Deletes whatever the inspector is showing. */
  deleteSelected(): boolean;
  /** Frames the whole patch. */
  fit(): void;
}

export function installInput(
  canvas: HTMLCanvasElement,
  store: Store,
  engine: AudioEngine,
  ui: UI,
  opts: { trash: HTMLElement },
): InputHandle {
  let active: number | null = null;
  let action: Action = { k: 'idle' };
  let spaceHeld = false;
  /** Fingers currently down, for two-finger pan and pinch. */
  const touches = new Map<number, Pt>();
  let pinch: { dist: number; world: Pt; k: number } | null = null;

  const screenOf = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  const nearTrash = (e: PointerEvent): boolean => {
    const r = opts.trash.getBoundingClientRect();
    return Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) < TRASH_REACH;
  };

  /** The entity under a world point, and whether the point is on its core or its rim. */
  const hitEntity = (p: Pt): { ent: Entity; zone: 'core' | 'ring'; angle: number } | null => {
    let best: Entity | null = null;
    let bestD = Infinity;
    for (const ent of entities(store.patch)) {
      const d = Math.hypot(p.x - ent.x, p.y - ent.y);
      if (d <= RING_R && d < bestD) {
        best = ent;
        bestD = d;
      }
    }
    if (!best) return null;
    const wires = best.kind === 'node' && SPECS[best.node.type].hasOutput;
    return {
      ent: best,
      zone: wires && bestD > CORE_R ? 'ring' : 'core',
      angle: Math.atan2(p.y - best.y, p.x - best.x),
    };
  };

  const selectedEntity = (): Entity | undefined =>
    ui.inspector ? findEntity(store.patch, ui.inspector.kind, ui.inspector.id) : undefined;

  /** The open inspector's layout, in screen space. */
  const inspector = (): InspectorLayout | null => {
    const sel = ui.inspector;
    const ent = selectedEntity();
    return sel && ent ? inspectorLayout(ent, ui.view, toScreen(ui.cam, ent), ui.cam.k, sel) : null;
  };

  const bloom = () => (ui.picker ? bloomLayout(toScreen(ui.cam, ui.picker), ui.view) : null);

  const updateHover = (sp: Pt): void => {
    ui.hover = null;
    let cursor = spaceHeld ? 'grab' : 'crosshair';
    const petals = bloom();
    const insp = inspector();
    if (petals) {
      const petal = petalAt(sp, petals);
      cursor = petal ? 'pointer' : 'default';
      if (petal) ui.hover = { kind: 'tile', type: petal.type };
    } else if (insp && inRect(sp, insp)) {
      cursor = 'default';
      const hit = rowAt(insp, sp);
      if (insp.expand && inRect(sp, insp.expand)) {
        ui.hover = { kind: 'expand' };
        cursor = 'pointer';
      } else if (hit) {
        ui.hover = { kind: 'row', index: hit.index };
        cursor = hit.row.kind === 'param' ? 'ew-resize' : hit.row.kind === 'steps' ? 'crosshair' : 'pointer';
      }
    } else if (!spaceHeld) {
      const hit = hitEntity(toWorld(ui.cam, sp));
      if (hit?.zone === 'ring') ui.hover = { kind: 'ring', id: hit.ent.id, angle: hit.angle };
      else if (hit) {
        ui.hover = { kind: 'core', entity: hit.ent.kind, id: hit.ent.id };
        cursor = 'grab';
      }
    }
    canvas.style.cursor = cursor;
  };

  /** While pulling a wire: find the node and port the pointer is closest to. */
  const updateWire = (p: Pt): void => {
    const w = ui.wiring;
    if (!w) return;
    w.x = p.x;
    w.y = p.y;
    w.target = null;
    w.port = null;
    const from = nodeById(store.patch, w.from);
    if (!from) return;
    let bestD = REACH;
    for (const ent of entities(store.patch)) {
      if (ent.kind !== 'node' || ent.id === w.from) continue;
      const d = Math.hypot(p.x - ent.x, p.y - ent.y);
      if (d < bestD) {
        bestD = d;
        w.target = ent.id;
      }
    }
    const target = w.target ? nodeById(store.patch, w.target) : undefined;
    if (!target) return;
    let portD = Infinity;
    for (const port of portFan(target, from, SPECS[target.type].ports)) {
      const d = Math.hypot(p.x - port.x, p.y - port.y);
      if (d < portD) {
        portD = d;
        w.port = port.key;
      }
    }
  };

  /** Drawing across a steps row sets each step the pointer passes to the note at its height. */
  const paint = (sp: Pt): void => {
    if (action.k !== 'paint') return;
    const id = action.id;
    const L = inspector();
    const row = L?.rows.find((r) => r.kind === 'steps' && r.nodeId === id);
    if (!L || row?.kind !== 'steps') return;
    // Walk the whole segment since the last event, so a fast stroke skips no steps.
    const from = action.last ?? sp;
    action.last = sp;
    const hops = Math.max(1, Math.ceil(Math.hypot(sp.x - from.x, sp.y - from.y) / 5));
    let changed = false;
    for (let i = 1; i <= hops; i++) {
      const q = { x: from.x + ((sp.x - from.x) * i) / hops, y: from.y + ((sp.y - from.y) * i) / hops };
      const { index, degree } = stepAt(q, L, row);
      if (row.steps[index] === degree) continue;
      if (!action.started) {
        store.begin();
        action.started = true;
      }
      changed = store.setStep(id, index, degree) || changed;
    }
    if (changed) engine.setSteps(id, row.steps);
  };

  const deleteEntity = (kind: 'node' | 'group', id: string): boolean =>
    kind === 'node' ? store.deleteNode(id) : store.deleteGroup(id);

  /** Folds a group member's controls open or shut, keeping its line in view. */
  const toggleMember = (nodeId: string): void => {
    const sel = ui.inspector;
    if (!sel) return;
    sel.open = sel.open === nodeId ? null : nodeId;
    const L = inspector();
    const row = L?.rows.find((r) => r.kind === 'member' && r.nodeId === nodeId);
    if (!L || !row) return;
    // Bring the member's line to the top if its controls would hang off the bottom.
    const bottom = row.y + row.h + (sel.open ? 150 : 0);
    if (bottom > L.body.y + L.body.h) sel.scroll += row.y - L.body.y;
    sel.scroll = Math.min(Math.max(0, sel.scroll), inspector()?.maxScroll ?? 0);
  };

  /** A finished stroke on empty canvas (screen-space points): work out what it meant and do it. */
  const finishGesture = (pts: number[]): void => {
    const now = performance.now();
    const cam = ui.cam;
    if (pathLength(pts) < 6) {
      // A tap on empty canvas: dismiss what is open, otherwise bloom the picker here.
      if (ui.inspector) ui.inspector = null;
      else ui.picker = { ...toWorld(cam, { x: pts[0], y: pts[1] }), t0: now };
      return;
    }
    // Gestures are judged as drawn, in screen space, so they work at any zoom.
    const patch = store.patch;
    const targets: Target[] = entities(patch).map((e) => ({
      id: e.id,
      ...toScreen(cam, e),
      groupable: e.kind === 'node' && e.node.type !== 'output',
    }));
    const geoms = wireGeoms(patch);
    const segments: Segment[] = [];
    for (const [id, g] of geoms) segments.push({ id, a: toScreen(cam, g.a), b: toScreen(cam, g.b) });

    const gesture = classifyStroke(pts, targets, segments);
    switch (gesture.kind) {
      case 'spawn':
        ui.picker = { ...toWorld(cam, gesture), t0: now };
        ui.inspector = null;
        break;
      case 'group':
        ui.inspector = null;
        store.groupNodes(gesture.ids);
        break;
      case 'cut':
        for (const id of gesture.ids) {
          const g = geoms.get(id);
          if (g) ui.flashes.push({ a: g.a, b: g.b, t0: now });
        }
        store.cutWires(gesture.ids);
        break;
      case 'none':
        break;
    }
    ui.fades.push({ pts, t0: now });
  };

  const down = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, screenOf(e));
      if (touches.size === 2) {
        // A second finger turns whatever was happening into a pan and pinch.
        if (active !== null) finish(screenOf(e), true, e);
        const [a, b] = [...touches.values()];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, world: toWorld(ui.cam, mid), k: ui.cam.k };
        return;
      }
      if (touches.size > 2) return;
    }
    if (active !== null || (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1)) return;
    active = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
    const sp = screenOf(e);
    const p = toWorld(ui.cam, sp);
    ui.hover = null;

    if (e.button === 1 || spaceHeld) {
      action = { k: 'pan', x: sp.x, y: sp.y };
      ui.panning = true;
      canvas.style.cursor = 'grabbing';
      return;
    }

    const petals = bloom();
    if (petals && ui.picker) {
      // The chosen petal becomes the node and glides to the tapped point; the rest fade.
      const at = ui.picker;
      const petal = petalAt(sp, petals);
      closePicker(ui, petal?.type ?? null);
      if (petal) {
        const node = store.addNode(petal.type, at.x, at.y);
        ui.settle = {
          id: node.id,
          ...toWorld(ui.cam, petal),
          scale: PETAL_R / (NODE_R * ui.cam.k),
          t0: performance.now(),
        };
      }
      action = { k: 'swallow' };
      return;
    }

    const L = inspector();
    if (L && ui.inspector && inRect(sp, L)) {
      action = { k: 'swallow' };
      if (L.expand && inRect(sp, L.expand)) {
        const id = ui.inspector.id;
        ui.inspector = null;
        store.expandGroup(id);
        return;
      }
      const row = rowAt(L, sp)?.row;
      if (row?.kind === 'param') {
        ui.sweep = { id: row.nodeId, key: row.spec.key };
        action = { k: 'sweep', id: row.nodeId, key: row.spec.key, x: sp.x, y: sp.y, started: false, raw: row.value };
      } else if (row?.kind === 'steps') {
        action = { k: 'paint', id: row.nodeId, started: false, last: null };
        paint(sp);
      } else if (row?.kind === 'action') {
        store.shuffleSteps(row.nodeId);
      } else if (row?.kind === 'member') {
        action = { k: 'member', nodeId: row.nodeId, y0: sp.y, scroll0: ui.inspector.scroll, moved: false };
      }
      return;
    }

    const hit = hitEntity(p);
    if (hit) {
      action = { k: 'press', ent: hit.ent, zone: hit.zone, screen: sp, world: p };
      return;
    }
    ui.ink = { pts: [sp.x, sp.y] };
    action = { k: 'ink' };
  };

  const move = (e: PointerEvent): void => {
    const sp = screenOf(e);
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
      touches.set(e.pointerId, sp);
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const k = zoomAt({ x: 0, y: 0, k: pinch.k }, mid, Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist).k;
        // Keep the world point that was between the fingers between the fingers.
        ui.cam = { k, x: mid.x - pinch.world.x * k, y: mid.y - pinch.world.y * k };
        return;
      }
    }
    if (active !== e.pointerId) {
      if (active === null && e.pointerType !== 'touch') updateHover(sp);
      return;
    }
    const p = toWorld(ui.cam, sp);

    switch (action.k) {
      case 'press': {
        if (Math.hypot(sp.x - action.screen.x, sp.y - action.screen.y) < DRAG_SLOP) break;
        const { ent, zone, world } = action;
        if (zone === 'ring') {
          ui.inspector = null;
          ui.wiring = { from: ent.id, x: p.x, y: p.y, target: null, port: null };
          action = { k: 'wire' };
          updateWire(p);
        } else {
          store.begin();
          ui.dragging = { kind: ent.kind, id: ent.id, overTrash: false };
          action = { k: 'move', kind: ent.kind, id: ent.id, ox: world.x - ent.x, oy: world.y - ent.y };
          store.moveEntity(ent.kind, ent.id, p.x - action.ox, p.y - action.oy);
          canvas.style.cursor = 'grabbing';
        }
        break;
      }
      case 'move':
        store.moveEntity(action.kind, action.id, p.x - action.ox, p.y - action.oy);
        if (ui.dragging) ui.dragging.overTrash = nearTrash(e);
        break;
      case 'wire':
        updateWire(p);
        break;
      case 'sweep': {
        const node = nodeById(store.patch, action.id);
        const key = action.key;
        const spec = node && SPECS[node.type].params.find((s) => s.key === key);
        if (!node || !spec) break;
        const d = sp.x - action.x - (sp.y - action.y);
        action.x = sp.x;
        action.y = sp.y;
        if (d === 0) break;
        if (!action.started) {
          store.begin();
          action.started = true;
        }
        // The drag moves a continuous value; what is stored settles on notes and
        // beat rates unless Shift is held.
        action.raw = sweepValue(spec, action.raw, d, e.shiftKey);
        const v = store.setParam(node.id, key, snapParam(spec, action.raw, e.shiftKey));
        if (v !== null) engine.setParam(node.id, key, v);
        break;
      }
      case 'paint':
        paint(sp);
        break;
      case 'member': {
        // Dragging a member's line scrolls the list; a tap (handled on release) folds it.
        const dy = sp.y - action.y0;
        if (Math.abs(dy) > DRAG_SLOP) action.moved = true;
        if (action.moved && ui.inspector) {
          ui.inspector.scroll = Math.min(Math.max(0, action.scroll0 - dy), inspector()?.maxScroll ?? 0);
        }
        break;
      }
      case 'pan':
        ui.cam = { ...ui.cam, x: ui.cam.x + sp.x - action.x, y: ui.cam.y + sp.y - action.y };
        action.x = sp.x;
        action.y = sp.y;
        break;
      case 'ink': {
        const ink = ui.ink;
        if (!ink) break;
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        for (const ev of events.length ? events : [e]) {
          const q = screenOf(ev);
          const n = ink.pts.length;
          if (Math.hypot(q.x - ink.pts[n - 2], q.y - ink.pts[n - 1]) >= 2) ink.pts.push(q.x, q.y);
        }
        break;
      }
      default:
        break;
    }
  };

  /** Ends the active pointer's action, either completing it or (cancelled) backing out. */
  const finish = (sp: Pt, cancelled: boolean, e: PointerEvent): void => {
    if (active !== null && canvas.hasPointerCapture(active)) canvas.releasePointerCapture(active);
    active = null;
    const done = action;
    action = { k: 'idle' };

    switch (done.k) {
      case 'press': {
        if (cancelled) break;
        // A tap: toggle the inspector for this entity.
        const same = ui.inspector?.id === done.ent.id;
        ui.inspector = same ? null : { kind: done.ent.kind, id: done.ent.id, open: null, scroll: 0 };
        break;
      }
      case 'move': {
        const drop = ui.dragging;
        ui.dragging = null;
        if (!cancelled && drop?.overTrash) {
          if (ui.inspector?.id === done.id) ui.inspector = null;
          deleteEntity(done.kind, done.id);
        }
        store.end();
        break;
      }
      case 'wire': {
        const w = ui.wiring;
        ui.wiring = null;
        if (cancelled || !w?.target || !w.port) break;
        const result = store.connect(w.from, w.target, w.port);
        if (result === 'cycle' || result === 'duplicate') {
          const a = nodeById(store.patch, w.from);
          const b = nodeById(store.patch, w.target);
          if (a && b) {
            ui.flashes.push({
              a: { x: a.x, y: a.y },
              b: { x: b.x, y: b.y },
              t0: performance.now(),
              label: result === 'cycle' ? 'feedback loop' : 'already connected',
            });
          }
        }
        break;
      }
      case 'sweep':
        ui.sweep = null;
        if (done.started) store.end();
        break;
      case 'paint':
        if (done.started) store.end();
        break;
      case 'member':
        if (!done.moved && !cancelled) toggleMember(done.nodeId);
        break;
      case 'pan':
        ui.panning = false;
        break;
      case 'ink': {
        const ink = ui.ink;
        ui.ink = null;
        if (ink && !cancelled) finishGesture(ink.pts);
        break;
      }
      default:
        break;
    }
    if (e.pointerType !== 'touch') updateHover(sp);
  };

  const up = (e: PointerEvent, cancelled = false): void => {
    if (e.pointerType === 'touch') {
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch = null;
    }
    if (active === e.pointerId) finish(screenOf(e), cancelled, e);
  };

  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', (e) => up(e));
  canvas.addEventListener('pointercancel', (e) => up(e, true));
  canvas.addEventListener('pointerleave', () => {
    if (active === null) ui.hover = null;
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // Two-finger scroll pans, pinch (or Ctrl/Cmd + wheel) zooms about the cursor.
  // Over a long group list, the wheel scrolls the list instead.
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const sp = screenOf(e);
      const zooming = e.ctrlKey || e.metaKey;
      const L = inspector();
      if (L && ui.inspector && inRect(sp, L) && !zooming) {
        ui.inspector.scroll = Math.min(Math.max(0, ui.inspector.scroll + dy), L.maxScroll);
        return;
      }
      if (zooming) ui.cam = zoomAt(ui.cam, sp, Math.exp(-dy * 0.01));
      else ui.cam = { ...ui.cam, x: ui.cam.x - dx, y: ui.cam.y - dy };
    },
    { passive: false },
  );

  const deleteSelected = (): boolean => {
    const sel = ui.inspector;
    if (!sel) return false;
    const ok = deleteEntity(sel.kind, sel.id);
    if (ok) ui.inspector = null;
    return ok;
  };

  const fit = (): void => {
    ui.cam = fitCamera(store.patch, ui.view);
  };

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
    } else if (mod && key === 'y') {
      e.preventDefault();
      store.redo();
    } else if (mod || e.altKey) {
      return;
    } else if (key === ' ') {
      // Hold Space and drag to pan, for mice without a scroll surface.
      e.preventDefault();
      if (!spaceHeld) {
        spaceHeld = true;
        if (active === null) canvas.style.cursor = 'grab';
      }
    } else if (key === 'f' || key === '0') {
      fit();
    } else if (key === '=' || key === '+') {
      ui.cam = zoomAt(ui.cam, { x: 0, y: 0 }, 1.25);
    } else if (key === '-') {
      ui.cam = zoomAt(ui.cam, { x: 0, y: 0 }, 0.8);
    } else if (key === 'escape') {
      closePicker(ui);
      ui.inspector = null;
    } else if (key === 'backspace' || key === 'delete') {
      if (deleteSelected()) e.preventDefault();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') {
      spaceHeld = false;
      if (active === null) canvas.style.cursor = 'crosshair';
    }
  });
  window.addEventListener('blur', () => {
    spaceHeld = false;
  });

  return { deleteSelected, fit };
}
