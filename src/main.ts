import './style.css';
import { AudioEngine } from './audio';
import { installInput } from './input';
import {
  allVisible,
  bloomLayout,
  findEntity,
  inspectorLayout,
  portFan,
  stepsGrid,
  toScreen,
  type InspectorLayout,
} from './layout';
import { MAX_DEGREE, nodeById, SPECS, type NodeType } from './model';
import { download, installDrop, loadLocal, saveLocal } from './persist';
import { Renderer } from './render';
import { Store } from './store';
import { closePicker, createUI, reconcileUI, toast } from './ui';

// Canvas text does not reliably start a web font download, so ask for it up front.
// Until it arrives the canvas draws in the fallback face, then switches on the next frame.
void document.fonts.load('12px "Zen Dots"');

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const saveBtn = document.getElementById('save') as HTMLButtonElement;
const trashBtn = document.getElementById('trash') as HTMLButtonElement;

const store = new Store(loadLocal() ?? undefined);
const engine = new AudioEngine();
const ui = createUI();
const renderer = new Renderer(canvas, store, engine, ui);
const input = installInput(canvas, store, engine, ui, { trash: trashBtn });

// A patch bigger than the window opens zoomed out far enough to see all of it.
if (!allVisible(store.patch, ui.cam, ui.view)) input.fit();

// Browsers only allow audio after a gesture, so the first press anywhere starts it.
window.addEventListener('pointerdown', () => engine.start(), { capture: true });
window.addEventListener('keydown', () => engine.start(), { capture: true });

let saveTimer = 0;
store.onChange(() => {
  engine.sync(store.patch);
  reconcileUI(ui, store.patch);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveLocal(store.patch), 250);
});
engine.sync(store.patch);
window.addEventListener('pagehide', () => saveLocal(store.patch));

saveBtn.addEventListener('click', () => {
  download(store.patch);
  toast(ui, 'patch saved');
});
trashBtn.addEventListener('click', () => input.deleteSelected());

installDrop(
  (patch) => {
    closePicker(ui);
    ui.inspector = null;
    store.replace(patch);
    input.fit();
    toast(ui, 'patch loaded');
  },
  (message) => toast(ui, message),
);

window.addEventListener('resize', () => renderer.resize());

function loop(now: number): void {
  renderer.frame(now);
  trashBtn.classList.toggle('armed', ui.dragging !== null);
  trashBtn.classList.toggle('hot', ui.dragging?.overTrash === true);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// A small handle for the smoke test and for poking at a patch from the console.
// The helpers return client coordinates of things drawn on the canvas. It is
// only attached in development, or when the page is opened with ?debug.
declare global {
  interface Window {
    __nodewaves: unknown;
  }
}
/** Screen space (px from the window centre) to client coordinates. */
const toClient = (p: { x: number; y: number }): { x: number; y: number } => {
  const r = canvas.getBoundingClientRect();
  return { x: r.left + r.width / 2 + p.x, y: r.top + r.height / 2 + p.y };
};
const openInspector = (): InspectorLayout | null => {
  const sel = ui.inspector;
  const entity = sel && findEntity(store.patch, sel.kind, sel.id);
  return sel && entity ? inspectorLayout(entity, ui.view, toScreen(ui.cam, entity), ui.cam.k, sel) : null;
};
if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug')) window.__nodewaves = {
  store,
  engine,
  ui,
  /** Where a world point is drawn. */
  at(x: number, y: number) {
    return toClient(toScreen(ui.cam, { x, y }));
  },
  /** Centre of a picker petal, or null if the picker is closed. */
  tileCenter(type: NodeType) {
    if (!ui.picker) return null;
    const petal = bloomLayout(toScreen(ui.cam, ui.picker), ui.view).petals.find((t) => t.type === type);
    return petal ? toClient(petal) : null;
  },
  /** Centre of an inspector row, or null if the inspector is closed or the row is scrolled away. */
  rowCenter(index: number) {
    const L = openInspector();
    const row = L?.rows[index];
    if (!L || !row || row.y < L.body.y || row.y + row.h > L.body.y + L.body.h) return null;
    return toClient({ x: L.x + L.w / 2, y: row.y + row.h / 2 });
  },
  /** The kinds of the open inspector's rows, in order. */
  rowKinds() {
    return openInspector()?.rows.map((r) => r.kind) ?? null;
  },
  /** The open inspector's box, and how far it can scroll. */
  inspectorBox() {
    const L = openInspector();
    return L ? { ...toClient(L), w: L.w, h: L.h, maxScroll: L.maxScroll } : null;
  },
  /** Centre of a group inspector's expand button. */
  expandCenter() {
    const b = openInspector()?.expand;
    return b ? toClient({ x: b.x + b.w / 2, y: b.y + b.h / 2 }) : null;
  },
  /** The point in the open inspector's melody editor that means "step `index` plays `degree`". */
  stepCell(index: number, degree: number) {
    const L = openInspector();
    const row = L?.rows.find((r) => r.kind === 'steps');
    if (!L || row?.kind !== 'steps') return null;
    const g = stepsGrid(L, row);
    return toClient({ x: g.x + (index + 0.5) * g.cell, y: g.y + g.h * (1 - degree / MAX_DEGREE) });
  },
  /** Where a port bubble appears when a wire from `from` approaches `to`. */
  portCenter(from: string, to: string, key: string) {
    const a = nodeById(store.patch, from);
    const b = nodeById(store.patch, to);
    const port = a && b && portFan(b, a, SPECS[b.type].ports).find((p) => p.key === key);
    return port ? toClient(toScreen(ui.cam, port)) : null;
  },
};
