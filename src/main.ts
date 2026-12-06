import './style.css';
import noiseGarden from '../examples/noise-garden.nodewaves.json';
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
  curveGrid,
  toScreen,
  toWorld,
  entities,
  type InspectorLayout,
} from './layout';
import { soundOut } from './instruments';
import { browserStorage, isBlank, Library } from './library';
import { createPatch, nodeById, OUTPUT_ID, patchKey, patchScale, SPECS, validatePatch, type NodeType, type Patch } from './model';
import { download, installDrop, isAudioFile, nameFromFile, readPatchFile, soundName } from './persist';
import { Recorder } from './recorder';
import { closeness, compareBands, MATCH_RATE } from './match';
import { canRenderOffline, renderPatch } from './offline';
import { buildTracePatch, TRACE_SECONDS, type TraceResult } from './trace';
import { listenTo, tunePatch, type Target, type TuneResult } from './tune';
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
    toggleRecord: () => recorder.toggle(),
    toggleShelf: () => corners?.toggleShelf(),
  },
});

// --- recording ------------------------------------------------------------------

const recorder = new Recorder(engine, {
  format: () => settings.recordFormat,
  name: () => library.current?.name ?? 'nodewaves',
  onChange: () => corners?.refreshRecord(),
  onSaved: (fileName, seconds) => toast(ui, `saved ${fileName} · ${Math.round(seconds)}s`),
  onError: (message) => toast(ui, message),
  onLimit: () => toast(ui, 'twenty minutes: recording stopped and saved'),
});

// --- tracing a sound ------------------------------------------------------------

let traceWorker: Worker | null = null;
/** The original of the traced patch that is open, kept in memory for comparing; never saved. */
let traced: {
  name: string;
  buffer: AudioBuffer;
  /** Whether what happens when should line up between the two (see TuneOptions). */
  aligned: boolean;
  /** Where the sketch's time zero falls in the original, and how much of it to compare. */
  start: number;
  seconds: number;
  /** How the original sounds to the tuner, once heard. */
  heard?: Target;
} | null = null;
/** The tuning in progress, if any; set `aborted` to stop it. */
let tuning: { aborted: boolean } | null = null;
/** The last tuning's result, for the debug handle. */
let lastTune: TuneResult | null = null;

/** What a patch sounds like, as text: its parts, settings and wiring, not where they sit. */
const soundOf = (p: Patch): string =>
  JSON.stringify([p.nodes.map((n) => [n.id, n.type, n.params, n.steps ?? null, n.scale ?? null, n.curve ?? null]), p.wires.map((w) => [w.from, w.to, w.port])]);

function stopTuning(): void {
  if (tuning) tuning.aborted = true;
  tuning = null;
}

/**
 * Tunes the open sketch by ear against its original. The result goes in as
 * one undoable change, unless the patch was edited while it worked: then your
 * edits win and the card says what it found.
 */
async function tuneTraced(): Promise<void> {
  const t = traced;
  if (!t || !canRenderOffline()) return;
  stopTuning();
  const run = { aborted: false };
  tuning = run;
  const before = structuredClone(store.patch);
  const snapshot = soundOf(before);
  corners?.showTuning({ state: 'running', progress: 0, close: 0 });
  try {
    t.heard ??= await listenTo(t.buffer, t);
    const result = await tunePatch(before, t.heard, {
      aligned: t.aligned,
      start: t.start,
      seconds: t.seconds,
      signal: run,
      onProgress: (progress, best) => {
        if (!run.aborted) corners?.showTuning({ state: 'running', progress, close: closeness(best) });
      },
    });
    if (run.aborted) return;
    tuning = null;
    lastTune = result;
    const from = closeness(result.before);
    const to = closeness(result.after);
    if (to <= from) {
      corners?.showTuning({ state: 'done', from, to, outcome: 'no-better', compare: compareBands(result.prints.target, result.prints.sketch) });
      return;
    }
    if (soundOf(store.patch) !== snapshot) {
      corners?.showTuning({ state: 'done', from, to, outcome: 'edited', compare: compareBands(result.prints.target, result.prints.sketch) });
      return;
    }
    store.begin();
    for (const node of result.patch.nodes) for (const [key, v] of Object.entries(node.params)) store.setParam(node.id, key, v);
    store.end();
    corners?.showTuning({ state: 'done', from, to, outcome: 'applied', compare: compareBands(result.prints.target, result.prints.sketch) });
  } catch {
    if (tuning === run) tuning = null;
    corners?.showTuning({ state: 'idle' });
    toast(ui, 'could not tune this one');
  }
}

/**
 * One channel from however many the file has: the loudest stretch as long as
 * a trace looks at. Songs often open quietly and only show what they are made
 * of once everything has come in. `offset` is where the stretch starts, in seconds.
 */
function mixdown(buffer: AudioBuffer): { samples: Float32Array; offset: number } {
  const sr = buffer.sampleRate;
  const mono = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < buffer.length; i++) mono[i] += data[i] / buffer.numberOfChannels;
  }
  const span = Math.min(buffer.length, Math.floor(sr * TRACE_SECONDS));
  // Energy per second, then the window of whole seconds with the most.
  const perSecond: number[] = [];
  for (let s = 0; s * sr < buffer.length; s++) {
    let e = 0;
    for (let i = s * sr; i < Math.min(buffer.length, (s + 1) * sr); i++) e += mono[i] * mono[i];
    perSecond.push(e);
  }
  const width = Math.floor(span / sr);
  let best = 0;
  let run = perSecond.slice(0, width).reduce((a, b) => a + b, 0);
  let top = run;
  for (let s = 1; s + width <= perSecond.length && (s + width) * sr <= buffer.length; s++) {
    run += perSecond[s + width - 1] - perSecond[s - 1];
    if (run > top * 1.0001) {
      top = run;
      best = s;
    }
  }
  return { samples: mono.slice(best * sr, best * sr + span), offset: best };
}

/** Listens to a sound file and opens a sketch of it made from nodewaves parts. */
async function traceFile(file: File): Promise<void> {
  const name = soundName(file.name);
  corners?.showTrace({ state: 'working', name });
  try {
    const buffer = await engine.decode(await file.arrayBuffer());
    const { samples, offset } = mixdown(buffer);
    traceWorker ??= new Worker(new URL('./trace-worker.ts', import.meta.url), { type: 'module' });
    const worker = traceWorker;
    const result = await new Promise<TraceResult>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ result?: TraceResult; error?: string }>) =>
        e.data.result ? resolve(e.data.result) : reject(new Error(e.data.error));
      worker.postMessage({ samples, sampleRate: buffer.sampleRate }, [samples.buffer]);
    });
    openAsNew(buildTracePatch(result), `trace of ${name}`, 'opened');
    // Beats line up from the first beat; a texture's contours replay it from the start of the stretch heard.
    traced = { name, buffer, aligned: true, start: offset + (result.wash ? 0 : result.start), seconds: result.wash ? 12 : 8 };
    corners?.showTrace({
      state: 'ready',
      name,
      note: describeTrace(result),
    });
    void tuneTraced();
  } catch {
    corners?.showTrace(null);
    toast(ui, 'could not read that sound');
  }
}

/** What a trace heard, in a sentence: each part, as the folds on the canvas name them. */
function describeTrace(r: TraceResult): string {
  if (r.wash) return 'Heard as texture, not notes: noise bands that swell when the sound did.';
  const kit = r.drums && [r.drums.kick && 'kick', r.drums.snare && 'snare', r.drums.hats && 'hats'].filter(Boolean).join(', ');
  const parts = [
    r.chords && `chords ${r.chords.join(' → ')}`,
    r.lead && (r.voices.length ? `${r.voices.length + 1} melodies, each at its own pace` : 'a melody'),
    [r.lead, ...r.voices].some((l) => l?.fm) && 'a bell (one sine bending another)',
    r.bass && 'a bass line',
    r.echo && `an echo (${r.echo.time.toFixed(2)} s)`,
    kit && `drums (${kit})`,
    r.air && 'air up top',
  ].filter(Boolean) as string[];
  if (!parts.length) return 'Nothing clear to follow: this sketch is a starting point.';
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `Heard ${list}. Open a circle to see how each part is made.`;
}

const EXAMPLES = [
  { name: 'pluck garden', raw: pluckGarden as unknown },
  // Noise recipes: hats, a snare-ish hit and wind, over a bass pluck.
  { name: 'noise garden', raw: noiseGarden as unknown },
];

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
  if (action.kind === 'paste') for (const t of action.types) ui.fresh.delete(t);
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
  // A traced sound's original belongs to its own patch: leaving it ends the comparison.
  if (traced) {
    traced = null;
    stopTuning();
    engine.stopReference();
    corners?.showTrace(null);
  }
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
  placeInstrument(snippet, name) {
    // Near the middle of the view, in the first clear spot spiralling out, so it lands in sight and on nothing.
    const mid = toWorld(ui.cam, { x: 0, y: 0 });
    const taken = entities(store.patch);
    let at = mid;
    for (let i = 0; i < 60; i++) {
      const a = i * 2.4;
      const r = i === 0 ? 0 : 90 + i * 22;
      const p = { x: mid.x + Math.cos(a) * r, y: mid.y + Math.sin(a) * r };
      if (taken.every((e) => Math.hypot(e.x - p.x, e.y - p.y) > 170)) {
        at = p;
        break;
      }
    }
    store.begin();
    const top = store.insertSnippet(snippet, at.x, at.y);
    // Wired to the speaker, so it plays straight away; cut the wire to hush it.
    const out = top && soundOut(store.patch, top.id);
    if (out) store.connect(out.id, OUTPUT_ID, 'input');
    store.end();
    if (top) ui.inspector = { kind: top.kind, id: top.id, open: null, scroll: 0, focus: null };
    toast(ui, `${name} added: open it to see how it is made`);
  },
  openFile(file) {
    if (isAudioFile(file)) {
      void traceFile(file);
      return;
    }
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
  playOriginal() {
    if (!traced) return;
    engine.start();
    engine.playReference(traced.buffer);
  },
  playSketch() {
    engine.stopReference();
  },
  closeTrace() {
    traced = null;
    stopTuning();
    engine.stopReference();
    corners?.showTrace(null);
  },
  tuneTrace() {
    void tuneTraced();
  },
  toggleRecord: () => recorder.toggle(),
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
    corners?.refreshRecord();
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
  recorder,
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
  (file) => void traceFile(file),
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
  return sel && entity ? inspectorLayout(entity, ui.view, toScreen(ui.cam, entity), ui.cam.k, sel, { key: patchKey(store.patch), scale: patchScale(store.patch) }) : null;
};
if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug')) window.__nodewaves = {
  store,
  engine,
  ui,
  library,
  tour,
  settings,
  drawDemo,
  /** Renders the open patch offline, for timing and checking what the tuner hears. */
  async renderTimed(seconds: number) {
    const t0 = performance.now();
    const out = await renderPatch(store.patch, seconds, MATCH_RATE);
    let s = 0;
    for (const v of out) s += v * v;
    return { ms: Math.round(performance.now() - t0), rms: Math.sqrt(s / out.length) };
  },
  /** The last tuning by ear: scores before and after, and the parts of the difference left. */
  get lastTune() {
    return lastTune && { before: lastTune.before, after: lastTune.after, detail: lastTune.detail, renders: lastTune.renders, prints: lastTune.prints };
  },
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
  /** The speaker's face: how far it is showing the wave (0..1) and how tall the wave is drawn. */
  speaker() {
    return { ...renderer.speaker };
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
  /** The point in the open inspector's contour editor that means "at `u` of the loop, level `v`". */
  curvePoint(u: number, v: number) {
    const L = openInspector();
    const row = L?.rows.find((r) => r.kind === 'curve');
    if (!L || row?.kind !== 'curve') return null;
    const g = curveGrid(L, row);
    return toClient({ x: g.x + u * g.w, y: g.y + (1 - v) * g.h });
  },
  /** The point in the open inspector's melody editor that means "step `index` plays `degree`". */
  stepCell(index: number, degree: number) {
    const L = openInspector();
    const row = L?.rows.find((r) => r.kind === 'steps');
    if (!L || row?.kind !== 'steps') return null;
    const g = stepsGrid(L, row);
    return toClient({ x: g.x + (index + 0.5) * g.cell, y: g.y + g.h * (1 - degree / row.max) });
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
