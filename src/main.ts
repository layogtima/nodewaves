import './style.css';
import pluckGarden from '../examples/pluck-garden.nodewaves.json';
import { AudioEngine } from './audio';
import { installCorners, type Corners, type Session } from './corners';
import { installInput } from './input';
import {
  allVisible,
  anchor,
  fitCamera,
  bloomLayout,
  foldInlets,
  foldOutlets,
  findEntity,
  inspectorLayout,
  portFan,
  stepsGrid,
  toScreen,
  type InspectorLayout,
} from './layout';
import { browserStorage, isBlank, Library } from './library';
import { createPatch, MAX_DEGREE, nodeById, SPECS, validatePatch, type NodeType, type Patch } from './model';
import { download, installDrop, readPatchFile, nameFromFile } from './persist';
import { Renderer } from './render';
import { loadSettings, saveSettings } from './settings';
import { Store } from './store';
import { drawDemo } from './demos';
import { applyTheme, themeById } from './themes';
import { Tour, type Advance } from './tour';
import { closePicker, createUI, reconcileUI, toast } from './ui';

// Canvas text does not reliably start a web font download, so ask for it up front.
// Until it arrives the canvas draws in the fallback face, then switches on the next frame.
void document.fonts.load('12px "Zen Dots"');

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const trashBtn = document.getElementById('trash') as HTMLButtonElement;

const storage = browserStorage();
const library = new Library(storage);
// Someone who already has patches has been here before: no tour unless they ask for it.
const tour = new Tour(storage, library.hadLegacy || library.list().some((p) => p.size > 0));
const settings = loadSettings(storage);
// Before anything draws, so the first frame is already in the chosen colours.
applyTheme(themeById(settings.theme));

const store = new Store(library.openCurrent());
const engine = new AudioEngine();
engine.setVolume(settings.volume);
engine.setGuard(settings.guard);
const ui = createUI();
const renderer = new Renderer(canvas, store, engine, ui, settings);
let corners: Corners | null = null;
const input = installInput(canvas, store, engine, ui, {
  trash: trashBtn,
  can: (f) => tour.can(f),
  intercept: () => corners?.close() ?? false,
  keys: {
    modalOpen: () => corners?.isOpen() ?? false,
    openSettings: (showKeys) => corners?.open('settings', showKeys),
    openPatches: () => {
      if (tour.can('library')) corners?.open('patches');
    },
    save: () => {
      flushSave();
      toast(ui, 'saved · patches also save themselves');
    },
    toggleMute: () => {
      ui.muted = !ui.muted;
      engine.setMuted(ui.muted);
      toast(ui, ui.muted ? 'muted · M to unmute' : 'sound on');
    },
  },
});

const EXAMPLES = [{ name: 'pluck garden', raw: pluckGarden as unknown }];

/** The canvas hints step aside while the tour's card is explaining things. */
const applyHints = (): void => {
  ui.hints = settings.hints && tour.lesson === null;
};
applyHints();

// A patch bigger than the window opens zoomed out far enough to see all of it.
if (!allVisible(store.patch, ui.cam, ui.view)) input.fit();

// Browsers only allow audio after a gesture, so the first press anywhere starts it.
window.addEventListener('pointerdown', () => engine.start(), { capture: true });
window.addEventListener('keydown', () => engine.start(), { capture: true });

// --- saving -------------------------------------------------------------------

let saveTimer = 0;
const flushSave = (): void => {
  window.clearTimeout(saveTimer);
  saveTimer = 0;
  library.save(store.patch);
};
store.onChange(() => {
  engine.sync(store.patch);
  reconcileUI(ui, store.patch);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSave, 250);
});
engine.sync(store.patch);
window.addEventListener('pagehide', flushSave);

// --- the tour -----------------------------------------------------------------

function onAdvance(advance: Advance): void {
  for (const f of advance.unlocked) if (f in SPECS) ui.fresh.add(f as NodeType);
  applyHints();
  corners?.celebrate(advance);
}

store.onAction((action) => {
  if (action.kind === 'add') ui.fresh.delete(action.type);
  const advance = tour.handle(action, store.patch);
  if (advance) onAdvance(advance);
});

// --- switching patches --------------------------------------------------------

/**
 * Shows a different patch: fresh history, nothing selected, camera framed on
 * it. The sound dips and comes back, and the old picture melts into the new.
 */
function show(patch: Patch, message: string): void {
  closePicker(ui);
  ui.inspector = null;
  ui.settle = null;
  ui.wiring = null;
  engine.crossfade();
  store.load(patch);
  const home = { x: 0, y: 0, k: 1 };
  renderer.transition(allVisible(patch, home, ui.view) ? home : fitCamera(patch, ui.view));
  toast(ui, message);
}

/** Saves the open patch before switching away; an untouched one is not worth keeping. */
function leave(): void {
  flushSave();
  library.dropIfBlank(store.patch);
}

function openAsNew(patch: Patch, name: string, message: string): void {
  leave();
  const meta = library.create(patch, name);
  show(patch, `${message} ${meta.name}`);
}

const session: Session = {
  newPatch() {
    if (isBlank(store.patch)) {
      toast(ui, 'this patch is already empty');
      return;
    }
    leave();
    const patch = createPatch();
    const meta = library.create(patch);
    show(patch, `new patch: ${meta.name}`);
  },
  openPatch(id) {
    leave();
    const patch = library.open(id);
    if (patch) show(patch, `opened ${library.current?.name ?? ''}`);
    else show(library.openCurrent(), 'that patch could not be read');
  },
  openExample(index) {
    const ex = EXAMPLES[index];
    if (ex) openAsNew(validatePatch(ex.raw), ex.name, 'opened');
  },
  openFile(file) {
    readPatchFile(file)
      .then((patch) => openAsNew(patch, nameFromFile(file.name), 'opened'))
      .catch(() => toast(ui, 'not a nodewaves patch'));
  },
  download() {
    flushSave();
    download(store.patch, library.current?.name ?? 'patch');
    toast(ui, 'patch downloaded');
  },
  rename(name) {
    const id = library.currentId;
    if (id && library.rename(id, name)) toast(ui, 'renamed');
  },
  remove(id) {
    if (library.remove(id)) toast(ui, 'patch deleted');
  },
  restartTour() {
    tour.restart();
    ui.fresh.clear();
    corners?.close();
    if (!isBlank(store.patch)) {
      leave();
      const patch = createPatch();
      library.create(patch);
      show(patch, 'tour restarted');
    } else toast(ui, 'tour restarted');
    applyHints();
    corners?.refreshTour();
  },
  skipTour() {
    tour.skip();
    ui.fresh.clear();
    applyHints();
    corners?.refreshTour();
    toast(ui, 'everything unlocked');
  },
  resumeSound(quieter) {
    if (quieter) {
      settings.volume = Math.round(settings.volume * 0.6 * 100) / 100;
      saveSettings(storage, settings);
      engine.setVolume(settings.volume);
engine.setGuard(settings.guard);
      toast(ui, `volume ${Math.round(settings.volume * 100)}%`);
    }
    engine.resumeGuard();
  },
  settingsChanged() {
    saveSettings(storage, settings);
    applyTheme(themeById(settings.theme));
    renderer.resize(); // rebuilds the grid in the new colours
    engine.setGuard(settings.guard);
    corners?.refreshGuard();
    engine.setVolume(settings.volume);
engine.setGuard(settings.guard);
    applyHints();
  },
  panelOpened(name) {
    if (name !== 'patches') return;
    const advance = tour.handle({ kind: 'library' }, store.patch);
    if (advance) onAdvance(advance);
  },
  fit: () => input.fit(),
};

corners = installCorners({
  store,
  engine,
  ui,
  tour,
  library,
  settings,
  session,
  canvas,
  examples: EXAMPLES.map((e) => ({ name: e.name, patch: validatePatch(e.raw) })),
});

trashBtn.addEventListener('click', () => input.deleteSelected());

// The speaker guard reports what it did, so silence is never a mystery.
engine.onGuard((event) => {
  if (event === 'blowup') toast(ui, 'a sound went unstable, so it was reset');
  corners?.refreshGuard();
});

installDrop(
  (patch, name) => openAsNew(patch, name, 'opened'),
  (message) => toast(ui, message),
);

window.addEventListener('resize', () => renderer.resize());

let lastFrame = performance.now();
function loop(now: number): void {
  input.tick((now - lastFrame) / 1000);
  lastFrame = now;
  renderer.frame(now);
  corners?.update();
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
  library,
  tour,
  settings,
  drawDemo,
  /** Where a world point is drawn. */
  at(x: number, y: number) {
    return toClient(toScreen(ui.cam, { x, y }));
  },
  /** Centre of a picker petal, or null if the picker is closed or does not offer it. */
  tileCenter(type: NodeType) {
    if (!ui.picker) return null;
    const petal = bloomLayout(toScreen(ui.cam, ui.picker), ui.view, ui.picker.types).petals.find((t) => t.type === type);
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
    const port = a && b && portFan(b, anchor(store.patch, a), SPECS[b.type].ports).find((p) => p.key === key);
    return port ? toClient(toScreen(ui.cam, port)) : null;
  },
  /** Where node `to`'s port appears in a fold's fan when a wire from `from` arrives at the fold. */
  inletCenter(from: string, fold: string, to: string, key: string) {
    const a = nodeById(store.patch, from);
    const f = findEntity(store.patch, 'group', fold);
    if (!a || f?.kind !== 'group') return null;
    const inlet = foldInlets(f.members, f, anchor(store.patch, a)).inlets.find((i) => i.nodeId === to && i.key === key);
    return inlet ? toClient(toScreen(ui.cam, inlet)) : null;
  },
  /** Where a fold's member shows when pulling a wire out of the fold. */
  outletCenter(fold: string, node: string) {
    const f = findEntity(store.patch, 'group', fold);
    if (f?.kind !== 'group') return null;
    const o = foldOutlets(f.members, f).outlets.find((x) => x.nodeId === node);
    return o ? toClient(toScreen(ui.cam, o)) : null;
  },
};
