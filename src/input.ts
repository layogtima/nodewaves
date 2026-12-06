import type { AudioEngine } from './audio';
import { classifyStroke, pathLength, type Pt, type Segment, type Target } from './gestures';
import {
  anchor,
  bloomLayout,
  foldInlets,
  foldOutlets,
  CORE_R,
  entities,
  findEntity,
  fitCamera,
  inRect,
  inspectorLayout,
  NODE_R,
  PETAL_R,
  PORT_R,
  petalAt,
  portFan,
  REACH,
  RING_R,
  rowAt,
  stepAt,
  curvePointAt,
  toScreen,
  toWorld,
  wireGeoms,
  zoomAt,
  type Entity,
  type InspectorLayout,
} from './layout';
import { KEY_NAMES, nodeById, nudgeValue, patchKey, patchScale, PICKER_TYPES, SCALE_IDS, SCALES, snapParam, SPECS, sweepValue, type NodeType, type ScaleId } from './model';
import type { Store } from './store';
import { parseSnippet, snippetOf, type Snippet } from './snippet';
import type { Feature } from './tour';
import { closePicker, toast, type UI } from './ui';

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
  /** Glides the board for held keys. Call every frame with seconds elapsed. */
  tick(dt: number): void;
}

export function installInput(
  canvas: HTMLCanvasElement,
  store: Store,
  engine: AudioEngine,
  ui: UI,
  opts: {
    trash: HTMLElement;
    /** Whether the tour has handed this out yet. */
    can: (feature: Feature) => boolean;
    /** Called before acting on a press or key, so open panels can close first. Return true to swallow it. */
    intercept?: () => boolean;
    /** Keyboard shortcuts that reach outside the canvas. */
    keys?: {
      /** While a modal is open the canvas ignores the keyboard. */
      modalOpen(): boolean;
      openSettings(showKeys: boolean): void;
      openPatches(): void;
      save(): void;
      toggleMute(): void;
      toggleRecord(): void;
      toggleShelf(): void;
    };
  },
): InputHandle {
  const { can } = opts;
  const pickerTypes = (): NodeType[] => PICKER_TYPES.filter((t) => can(t));
  const openPicker = (at: Pt, now: number): void => {
    ui.picker = { ...toWorld(ui.cam, at), t0: now, types: pickerTypes() };
  };
  let active: number | null = null;
  let action: Action = { k: 'idle' };
  let spaceHeld = false;
  /** Where the mouse last was over the canvas (screen space), for keyboard actions that need a place. */
  let lastPointer: Pt | null = null;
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
    // A fold has a rim to pull wires from if anything inside it has an output.
    const wires =
      best.kind === 'node' ? SPECS[best.node.type].hasOutput : best.members.some((m) => SPECS[m.type].hasOutput);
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
    return sel && ent ? inspectorLayout(ent, ui.view, toScreen(ui.cam, ent), ui.cam.k, sel, { key: patchKey(store.patch), scale: patchScale(store.patch) }) : null;
  };

  const bloom = () => (ui.picker ? bloomLayout(toScreen(ui.cam, ui.picker), ui.view, ui.picker.types) : null);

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
        cursor = hit.row.kind === 'param' ? 'ew-resize' : hit.row.kind === 'steps' || hit.row.kind === 'curve' ? 'crosshair' : 'pointer';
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

  /**
   * While pulling a wire: find the node and port the pointer is closest to.
   * Out of a fold, the pointer first passes through the member to pull from;
   * into a fold, the ports of everything inside fan out to choose from.
   */
  const updateWire = (p: Pt): void => {
    const w = ui.wiring;
    if (!w) return;
    w.x = p.x;
    w.y = p.y;
    w.target = null;
    w.port = null;
    w.into = null;

    if (w.outOf && !w.outOf.locked) {
      const fold = findEntity(store.patch, 'group', w.outOf.group);
      if (fold?.kind === 'group') {
        const { outlets, r } = foldOutlets(fold.members, fold);
        if (Math.hypot(p.x - fold.x, p.y - fold.y) < r + PORT_R + 6) {
          let best = Infinity;
          for (const o of outlets) {
            const d = Math.hypot(p.x - o.x, p.y - o.y);
            if (d < best) {
              best = d;
              w.from = o.nodeId;
            }
          }
          return;
        }
      }
      w.outOf.locked = true;
    }

    const from = nodeById(store.patch, w.from);
    if (!from) return;
    const source = anchor(store.patch, from);
    let best: Entity | null = null;
    let bestD = Infinity;
    for (const ent of entities(store.patch)) {
      if (ent.id === source.id) continue;
      const d = Math.hypot(p.x - ent.x, p.y - ent.y);
      const reach = ent.kind === 'node' ? REACH : Math.max(REACH, foldInlets(ent.members, ent, source).r + PORT_R + 24);
      if (d < reach && d < bestD) {
        bestD = d;
        best = ent;
      }
    }
    if (!best) return;
    let portD = Infinity;
    if (best.kind === 'node') {
      w.target = best.id;
      for (const port of portFan(best, source, SPECS[best.node.type].ports)) {
        const d = Math.hypot(p.x - port.x, p.y - port.y);
        if (d < portD) {
          portD = d;
          w.port = port.key;
        }
      }
      return;
    }
    w.into = best.id;
    for (const inlet of foldInlets(best.members, best, source).inlets) {
      const d = Math.hypot(p.x - inlet.x, p.y - inlet.y);
      if (d < portD) {
        portD = d;
        w.target = inlet.nodeId;
        w.port = inlet.key;
      }
    }
  };

  /** Moves a steps node on to the next scale (or back), keeping its tune as close as it can. */
  const cycleScale = (id: string, from: ScaleId, dir: 1 | -1): void => {
    const next = SCALE_IDS[(SCALE_IDS.indexOf(from) + dir + SCALE_IDS.length) % SCALE_IDS.length];
    // On the speaker it is the whole patch's scale.
    const done = nodeById(store.patch, id)?.type === 'output' ? store.setPatchScale(next) : store.setScale(id, next);
    if (done) toast(ui, `scale: ${SCALES[next].label}`);
  };

  /** Moves the patch to the next key (or back): everything quantized moves with it. */
  const cycleKey = (from: number, dir: 1 | -1): void => {
    const next = (from + dir + 12) % 12;
    if (store.setPatchKey(next)) toast(ui, `key: ${KEY_NAMES[next]}`);
  };

  /** Drawing across a steps row sets each step the pointer passes to the note at its height. */
  const paint = (sp: Pt): void => {
    if (action.k !== 'paint') return;
    const id = action.id;
    const L = inspector();
    const row = L?.rows.find((r) => (r.kind === 'steps' || r.kind === 'curve') && r.nodeId === id);
    if (!L || !row) return;
    // Walk the whole segment since the last event, so a fast stroke skips no steps.
    const from = action.last ?? sp;
    action.last = sp;
    if (row.kind === 'curve') {
      // Every point between where the stroke was and where it is now, along a straight line.
      const a = curvePointAt(from, L, row);
      const b = curvePointAt(sp, L, row);
      const span = Math.abs(b.index - a.index);
      let changed = false;
      for (let i = 0; i <= span; i++) {
        const t = span ? i / span : 1;
        const index = a.index + Math.sign(b.index - a.index) * i;
        const value = a.value + (b.value - a.value) * t;
        if (!action.started) {
          store.begin();
          action.started = true;
        }
        changed = store.setCurvePoint(id, index, value) || changed;
      }
      if (changed) engine.setCurve(id, row.curve);
      return;
    }
    if (row.kind !== 'steps') return;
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
    if (changed) engine.setSteps(id, row.steps, row.scale);
  };

  /** The chosen petal becomes the node and glides to where the picker opened; the rest fade. */
  const place = (type: NodeType): void => {
    const at = ui.picker;
    const petal = bloom()?.petals.find((p) => p.type === type);
    if (!at || !petal) return;
    closePicker(ui, type);
    const node = store.addNode(type, at.x, at.y);
    ui.settle = {
      id: node.id,
      ...toWorld(ui.cam, petal),
      scale: PETAL_R / (NODE_R * ui.cam.k),
      t0: performance.now(),
    };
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
      else openPicker({ x: pts[0], y: pts[1] }, now);
      return;
    }
    // Gestures are judged as drawn, in screen space, so they work at any zoom.
    const patch = store.patch;
    const targets: Target[] = entities(patch).map((e) => ({
      id: e.id,
      ...toScreen(cam, e),
      // Folds can be folded too.
      groupable: !(e.kind === 'node' && e.node.type === 'output'),
    }));
    const geoms = wireGeoms(patch);
    const segments: Segment[] = [];
    for (const [id, g] of geoms) segments.push({ id, a: toScreen(cam, g.a), b: toScreen(cam, g.b) });

    const gesture = classifyStroke(pts, targets, segments);
    // Gestures the tour has not reached yet just fade, like a stray stroke.
    if ((gesture.kind === 'group' && !can('group')) || (gesture.kind === 'cut' && !can('cut'))) {
      ui.fades.push({ pts, t0: now });
      return;
    }
    switch (gesture.kind) {
      case 'spawn':
        openPicker(gesture, now);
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
    if (opts.intercept?.()) return;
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
      const petal = petalAt(sp, petals);
      if (petal) place(petal.type);
      else closePicker(ui, null);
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
      } else if (row?.kind === 'steps' || row?.kind === 'curve') {
        action = { k: 'paint', id: row.nodeId, started: false, last: null };
        paint(sp);
      } else if (row?.kind === 'action') {
        store.shuffleSteps(row.nodeId);
      } else if (row?.kind === 'toggle') {
        store.setQuantize(row.nodeId, !row.on);
      } else if (row?.kind === 'scale') {
        cycleScale(row.nodeId, row.scale, 1);
      } else if (row?.kind === 'key') {
        cycleKey(row.key, 1);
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
    if (e.pointerType !== 'touch') lastPointer = sp;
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
          if (ent.kind === 'node') {
            ui.wiring = { from: ent.id, x: p.x, y: p.y, target: null, port: null, outOf: null, into: null };
          } else {
            // Out of a fold: the member to pull from is chosen on the way out, unless there is only one.
            const { outlets } = foldOutlets(ent.members, ent);
            if (!outlets.length) break;
            ui.wiring = {
              from: outlets[0].nodeId,
              x: p.x,
              y: p.y,
              target: null,
              port: null,
              outOf: { group: ent.id, locked: outlets.length === 1 },
              into: null,
            };
          }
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
        if (ui.dragging) ui.dragging.overTrash = can('trash') && nearTrash(e);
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
        // beat rates unless quantize is off for this node or Shift is held.
        action.raw = sweepValue(spec, action.raw, d, e.shiftKey);
        const v = store.setParam(node.id, key, snapParam(spec, action.raw, e.shiftKey || node.free === true, patchKey(store.patch), patchScale(store.patch)));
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
        ui.inspector = same ? null : { kind: done.ent.kind, id: done.ent.id, open: null, scroll: 0, focus: null };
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
    lastPointer = null;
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
    if (!sel || !can('trash')) return false;
    const ok = deleteEntity(sel.kind, sel.id);
    if (ok) ui.inspector = null;
    return ok;
  };

  const fit = (): void => {
    ui.cam = fitCamera(store.patch, ui.view);
  };

  // --- keyboard ------------------------------------------------------------
  //
  // WASD (or arrows, when nothing is selected) glides the board; Q and E zoom.
  // N adds a node where the mouse is; in the picker, arrows choose and Enter
  // places. Tab walks through nodes; with one selected, up and down pick a
  // control, left and right change it, Enter flips switches. Alt+arrows
  // nudge the selected node. Shift is faster on the board and finer on values.

  /** Keys held down right now, for gliding and zooming. */
  const held = new Set<string>();
  let shiftHeld = false;
  let vel = { x: 0, y: 0 };
  const PAN_SPEED = 640; // px/s
  const ZOOM_SPEED = 1.3; // e-folds/s

  const typing = (t: EventTarget | null): boolean =>
    t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;

  /** Where a keyboard action should happen: under the mouse if it is over the canvas, else the middle. */
  const aim = (): Pt => lastPointer ?? { x: 0, y: 0 };

  const selectEntity = (ent: Entity): void => {
    closePicker(ui);
    ui.inspector = { kind: ent.kind, id: ent.id, open: null, scroll: 0, focus: null };
    // Bring it into view if it is off screen.
    const at = toScreen(ui.cam, ent);
    const margin = NODE_R * ui.cam.k + 40;
    if (Math.abs(at.x) > ui.view.w / 2 - margin || Math.abs(at.y) > ui.view.h / 2 - margin) {
      ui.cam = { ...ui.cam, x: -ent.x * ui.cam.k, y: -ent.y * ui.cam.k };
    }
  };

  /** Tab order: reading order, top to bottom in bands, then left to right. */
  const cycle = (dir: 1 | -1): void => {
    const all = entities(store.patch).sort((a, b) => Math.round(a.y / 120) - Math.round(b.y / 120) || a.x - b.x);
    if (!all.length) return;
    const i = all.findIndex((e) => e.id === ui.inspector?.id);
    const next = i < 0 ? (dir > 0 ? 0 : all.length - 1) : (i + dir + all.length) % all.length;
    selectEntity(all[next]);
  };

  /** Rows the keyboard can land on. */
  const focusable = (r: InspectorLayout['rows'][number]): boolean => r.kind !== 'steps' && r.kind !== 'curve';

  const moveFocus = (dir: 1 | -1): void => {
    const sel = ui.inspector;
    const L = inspector();
    if (!sel || !L) return;
    const idx = L.rows.map((r, i) => (focusable(r) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return;
    const at = sel.focus === null ? -1 : idx.indexOf(sel.focus);
    sel.focus = at < 0 ? (dir > 0 ? idx[0] : idx[idx.length - 1]) : idx[Math.min(idx.length - 1, Math.max(0, at + dir))];
    // Keep the focused row in view.
    const row = inspector()?.rows[sel.focus];
    if (row && L) {
      if (row.y < L.body.y) sel.scroll -= L.body.y - row.y;
      else if (row.y + row.h > L.body.y + L.body.h) sel.scroll += row.y + row.h - (L.body.y + L.body.h);
      sel.scroll = Math.min(Math.max(0, sel.scroll), L.maxScroll);
    }
  };

  const focusedRow = (): InspectorLayout['rows'][number] | null => {
    const f = ui.inspector?.focus;
    return f === null || f === undefined ? null : (inspector()?.rows[f] ?? null);
  };

  const adjustFocused = (dir: 1 | -1, fine: boolean): void => {
    const row = focusedRow();
    if (row?.kind === 'toggle') {
      store.setQuantize(row.nodeId, dir > 0);
      return;
    }
    if (row?.kind === 'scale') {
      cycleScale(row.nodeId, row.scale, dir);
      return;
    }
    if (row?.kind === 'key') {
      cycleKey(row.key, dir);
      return;
    }
    if (row?.kind !== 'param') return;
    const node = nodeById(store.patch, row.nodeId);
    if (!node) return;
    const v = store.setParam(node.id, row.spec.key, nudgeValue(row.spec, row.value, dir, fine, node.free === true, patchKey(store.patch), patchScale(store.patch)));
    if (v !== null) {
      engine.setParam(node.id, row.spec.key, v);
      ui.sweep = { id: node.id, key: row.spec.key };
    }
  };

  const activateFocused = (): void => {
    const row = focusedRow();
    if (!row || !ui.inspector) return;
    if (row.kind === 'toggle') store.setQuantize(row.nodeId, !row.on);
    else if (row.kind === 'scale') cycleScale(row.nodeId, row.scale, 1);
    else if (row.kind === 'key') cycleKey(row.key, 1);
    else if (row.kind === 'action') store.shuffleSteps(row.nodeId);
    else if (row.kind === 'member') toggleMember(row.nodeId);
  };

  /** Moves the selected node or group a little. */
  const nudge = (dx: number, dy: number): void => {
    const ent = selectedEntity();
    if (!ent) return;
    store.begin();
    store.moveEntity(ent.kind, ent.id, ent.x + dx, ent.y + dy);
    store.end();
  };

  /**
   * The last thing copied: a node, or a fold with all it holds and the wires
   * inside it. It outlives switching patches, so a part built in one patch can
   * be pasted into another; it also goes on the system clipboard as text, so
   * another tab (or a message to a friend) can take it.
   */
  let clipboard: Snippet | null = null;
  const copySelected = (quiet = false): boolean => {
    const ent = selectedEntity();
    if (!ent) return false;
    const snippet = snippetOf(store.patch, ent.kind, ent.id);
    if (!snippet) return false;
    clipboard = snippet;
    // Say so: copying shows nothing on the canvas otherwise.
    const fold = snippet.groups.find((g) => !g.group);
    if (!quiet) toast(ui, fold ? `copied ${fold.name ?? 'fold'} (${snippet.nodes.length} nodes): paste it here or in another patch` : `copied ${snippet.nodes[0].type}`);
    void navigator.clipboard?.writeText(JSON.stringify(snippet)).catch(() => {});
    return true;
  };
  const pasteAt = (p: Pt, snippet: Snippet | null = clipboard): void => {
    // During the tour, only what has been unlocked so far.
    if (!snippet || !snippet.nodes.every((n) => can(n.type)) || (snippet.groups.length && !can('group'))) return;
    const top = store.insertSnippet(snippet, p.x, p.y);
    const ent = top && entities(store.patch).find((e) => e.id === top.id);
    if (ent) selectEntity(ent);
  };
  const pastePoint = (): Pt => (lastPointer ? toWorld(ui.cam, lastPointer) : toWorld(ui.cam, { x: 40, y: 40 }));
  // Cmd/Ctrl+V lets the browser's paste through first, which carries what another tab copied; if
  // none arrives (some browsers only paste into text fields), the copy held here is used instead.
  let pendingPaste: number | null = null;
  window.addEventListener('paste', (e) => {
    if (typing(e.target) || opts.keys?.modalOpen()) return;
    const from = parseSnippet(e.clipboardData?.getData('text/plain') ?? '');
    if (pendingPaste) clearTimeout(pendingPaste);
    pendingPaste = null;
    if (!from && !clipboard) return;
    e.preventDefault();
    if (from) clipboard = from;
    pasteAt(pastePoint());
  });

  /** Cycles the highlighted petal while the picker is open. */
  const cyclePetal = (dir: 1 | -1): void => {
    const petals = bloom()?.petals;
    if (!petals?.length) return;
    const i = ui.hover?.kind === 'tile' ? petals.findIndex((p) => ui.hover?.kind === 'tile' && p.type === ui.hover.type) : -1;
    const next = i < 0 ? (dir > 0 ? 0 : petals.length - 1) : (i + dir + petals.length) % petals.length;
    ui.hover = { kind: 'tile', type: petals[next].type };
  };

  window.addEventListener('keydown', (e) => {
    const t = e.target;
    if (typing(t) || opts.keys?.modalOpen()) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    shiftHeld = e.shiftKey;
    // Space and Enter press a focused button; leave them to it.
    if (t instanceof HTMLButtonElement && (key === ' ' || key === 'enter')) return;
    if (key === 'escape' && opts.intercept?.()) return;

    if (mod) {
      let handled = true;
      if (key === 'z') {
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (key === 'y') store.redo();
      else if (key === 'd') {
        const ent = selectedEntity();
        if (ent && copySelected(true)) pasteAt({ x: ent.x + 48, y: ent.y + 48 });
      } else if (key === 'c') handled = copySelected();
      else if (key === 'v') {
        // Not handled here: the paste event comes next. Wait briefly for it.
        handled = false;
        if (pendingPaste) clearTimeout(pendingPaste);
        pendingPaste = window.setTimeout(() => {
          pendingPaste = null;
          pasteAt(pastePoint());
        }, 80);
      } else if (key === 's') opts.keys?.save();
      else if (key === 'o') opts.keys?.openPatches();
      else if (key === ',') opts.keys?.openSettings(false);
      else handled = false;
      if (handled) e.preventDefault();
      return;
    }
    if (e.altKey) {
      const step = e.shiftKey ? 64 : 16;
      const d = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] }[key];
      if (d) {
        e.preventDefault();
        nudge(d[0], d[1]);
      }
      return;
    }

    // The picker takes arrows, Tab, Enter, Space and digits while it is open.
    if (ui.picker) {
      const petals = bloom()?.petals ?? [];
      if (key === 'arrowright' || key === 'arrowdown' || (key === 'tab' && !e.shiftKey)) cyclePetal(1);
      else if (key === 'arrowleft' || key === 'arrowup' || key === 'tab') cyclePetal(-1);
      else if (key === 'enter' || key === ' ') {
        const type = ui.hover?.kind === 'tile' ? ui.hover.type : petals[0]?.type;
        if (type) place(type);
      } else if (/^[1-9]$/.test(key) && petals[Number(key) - 1]) place(petals[Number(key) - 1].type);
      else if (key === '0' && petals[9]) place(petals[9].type);
      else if (key === 'escape') closePicker(ui);
      else if (!['w', 'a', 's', 'd', 'q', 'e', 'shift'].includes(key)) return;
      if (!['w', 'a', 's', 'd', 'q', 'e', 'shift'].includes(key)) {
        e.preventDefault();
        return;
      }
    }

    const sel = ui.inspector;
    if (sel && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'enter'].includes(key)) {
      e.preventDefault();
      if (key === 'arrowup') moveFocus(-1);
      else if (key === 'arrowdown') moveFocus(1);
      else if (key === 'enter') activateFocused();
      else adjustFocused(key === 'arrowright' ? 1 : -1, e.shiftKey);
      return;
    }

    if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      e.preventDefault();
      held.add(key);
      return;
    }

    if (key === ' ') {
      // Hold Space and drag to pan, for mice without a scroll surface.
      e.preventDefault();
      if (!spaceHeld) {
        spaceHeld = true;
        if (active === null) canvas.style.cursor = 'grab';
      }
    } else if (key === 'tab') {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
    } else if (key === 'n' || key === 'enter') {
      ui.inspector = null;
      openPicker(aim(), performance.now());
    } else if (key === 'f' || key === '0') {
      fit();
    } else if (key === '=' || key === '+') {
      ui.cam = zoomAt(ui.cam, aim(), 1.25);
    } else if (key === '-' || key === '_') {
      ui.cam = zoomAt(ui.cam, aim(), 0.8);
    } else if (key === 'm') {
      opts.keys?.toggleMute();
    } else if (key === 'r') {
      opts.keys?.toggleRecord();
    } else if (key === 'i') {
      opts.keys?.toggleShelf();
    } else if (key === '?' || key === '/') {
      opts.keys?.openSettings(true);
    } else if (key === 'escape') {
      closePicker(ui);
      ui.inspector = null;
    } else if (key === 'backspace' || key === 'delete' || key === 'x') {
      if (deleteSelected()) e.preventDefault();
    }
  });
  window.addEventListener('keyup', (e) => {
    const key = e.key.toLowerCase();
    shiftHeld = e.shiftKey;
    held.delete(key);
    if (key === 'arrowleft' || key === 'arrowright') ui.sweep = null;
    if (e.key === ' ') {
      spaceHeld = false;
      if (active === null) canvas.style.cursor = 'crosshair';
    }
  });
  window.addEventListener('blur', () => {
    spaceHeld = false;
    held.clear();
  });

  /** Glides the board while movement keys are held. Call once per frame with seconds elapsed. */
  const tick = (dt: number): void => {
    dt = Math.min(dt, 0.05);
    const on = (...keys: string[]): number => (keys.some((k) => held.has(k)) ? 1 : 0);
    // Arrows only move the board when no inspector has claimed them.
    const arrows = !ui.inspector;
    const dx = on('a', ...(arrows ? ['arrowleft'] : [])) - on('d', ...(arrows ? ['arrowright'] : []));
    const dy = on('w', ...(arrows ? ['arrowup'] : [])) - on('s', ...(arrows ? ['arrowdown'] : []));
    const len = Math.hypot(dx, dy) || 1;
    const speed = PAN_SPEED * (shiftHeld ? 2.5 : 1);
    const target = { x: (dx / len) * speed, y: (dy / len) * speed };
    // Ease in and out so the board glides rather than jerks.
    const ease = Math.min(1, dt * 14);
    vel = { x: vel.x + (target.x - vel.x) * ease, y: vel.y + (target.y - vel.y) * ease };
    if (Math.abs(vel.x) < 0.5 && Math.abs(vel.y) < 0.5 && !dx && !dy) vel = { x: 0, y: 0 };
    else ui.cam = { ...ui.cam, x: ui.cam.x + vel.x * dt, y: ui.cam.y + vel.y * dt };
    const dz = on('e') - on('q');
    if (dz) ui.cam = zoomAt(ui.cam, aim(), Math.exp(dz * ZOOM_SPEED * dt * (shiftHeld ? 2 : 1)));
  };

  return { deleteSelected, fit, tick };
}
