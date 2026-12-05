// The four corners of the screen. Each holds one family of tools, and most of
// them only appear when there is something for them to do:
//
//   top left      your patches, opening as a modal
//   top right     settings, opening as a modal
//   bottom left   the tour's lesson card, then undo and redo once there is history
//   bottom right  frame-the-patch when some of it is off screen; the X while a node is held or selected

import type { AudioEngine } from './audio';
import type { Recorder } from './recorder';
import { allVisible, entities, wireGeoms } from './layout';
import { INSTRUMENTS, loadKept, saveKept, shelfPreview } from './instruments';
import { browserStorage, type Library } from './library';
import { snippetOf, type Snippet } from './snippet';
import type { Comparison } from './match';
import { OUTPUT_ID, SPECS, type NodeType, type Patch } from './model';
import { COLORS, familyColor } from './render';
import type { Settings } from './settings';
import type { Store } from './store';
import { drawDemo } from './demos';
import { THEMES, themeById } from './themes';
import { LESSONS, type Advance, type Feature, type Tour } from './tour';
import { toast, type UI } from './ui';

/** What the corners ask the rest of the app to do. */
export interface Session {
  newPatch(): void;
  openPatch(id: string): void;
  openExample(index: number): void;
  /** Adds an instrument from the shelf to the open patch, wired to the speaker. */
  placeInstrument(snippet: Snippet, name: string): void;
  openFile(file: File): void;
  download(): void;
  rename(name: string): void;
  remove(id: string): void;
  restartTour(): void;
  skipTour(): void;
  /** Plays again after the speaker guard cut the sound; `quieter` also lowers the volume. */
  resumeSound(quieter: boolean): void;
  /** A traced sound: hear the original instead of the patch, or the patch again. */
  playOriginal(): void;
  playSketch(): void;
  closeTrace(): void;
  /** Tunes the open sketch by ear against its original. */
  tuneTrace(): void;
  toggleRecord(): void;
  /** A setting was changed in the modal; apply and save it. */
  settingsChanged(): void;
  panelOpened(name: PanelName): void;
  fit(): void;
}

export interface Corners {
  /** Keeps every tool's visibility in step with what is going on. Cheap; call every frame. */
  update(): void;
  /** Opens a modal; settings can open straight onto the list of keys. */
  open(name: PanelName, showKeys?: boolean): void;
  /** Closes the open modal. Returns true if there was one. */
  close(): boolean;
  isOpen(): boolean;
  /** Slides the instrument shelf out, or away. */
  toggleShelf(): void;
  /** Shows that a lesson was finished and what it handed out. */
  celebrate(advance: Advance): void;
  /** Redraws the lesson card, and settings if open (after skip or restart). */
  refreshTour(): void;
  /** Shows or hides the speaker guard's notice to match its state. */
  refreshGuard(): void;
  /** Updates the record button after the recorder changes state. */
  refreshRecord(): void;
  /** Shows the trace card: working on a sound, ready to compare, or gone (null). */
  showTrace(state: TraceCard | null): void;
  /** Updates the trace card's tuning line without redrawing the rest. */
  showTuning(state: Tuning): void;
}

export type TraceCard = { state: 'working'; name: string } | { state: 'ready'; name: string; note: string | null };

/** Where tuning a sketch by ear has got to. Closeness is 0..100. */
export type Tuning =
  | { state: 'idle' }
  | { state: 'running'; progress: number; close: number }
  | { state: 'done'; from: number; to: number; outcome: 'applied' | 'no-better' | 'edited'; compare?: Comparison };

export type PanelName = 'patches' | 'settings';

const CHEER_MS = 2600;
const FINALE_MS = 5000;

const FEATURE_NAMES: Partial<Record<Feature, string>> = {
  undo: 'undo',
  cut: 'cutting wires',
  trash: 'deleting',
  group: 'folding',
  library: 'your patches',
};
const featureName = (f: Feature): string => FEATURE_NAMES[f] ?? SPECS[f as NodeType].short;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? 'Cmd' : 'Ctrl';

const KEYS: [string, string][] = [
  ['W A S D', 'move around (arrows too)'],
  ['Q  E', 'zoom out, in'],
  ['F', 'show the whole patch'],
  ['N', 'add a node: arrows choose, Enter places'],
  ['Tab', 'select the next node'],
  ['up down', 'pick a control'],
  ['left right', 'change it (Shift: finer)'],
  ['Enter', 'flip a switch'],
  ['Alt+arrows', 'nudge the node'],
  [`${MOD}+C V D`, 'copy, paste, duplicate'],
  ['Backspace', 'delete'],
  [`${MOD}+Z`, 'undo (Shift: redo)'],
  ['M', 'mute everything'],
  ['R', 'record, and stop'],
  ['I', 'instruments: the shelf'],
  ['Space+drag', 'pan with the mouse'],
  [`${MOD}+O  ${MOD}+,`, 'patches, settings'],
  ['Esc', 'close'],
];

/** A small element with optional class and text. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function ago(t: number, now = Date.now()): string {
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** A patch drawn small inside a circle, as if it were a node: wires as lines, nodes as dots. */
export function drawThumb(canvas: HTMLCanvasElement, patch: Patch, size = 72): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  const all = entities(patch);
  const xs = all.map((e) => e.x);
  const ys = all.map((e) => e.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  // Fit the patch inside the circle, not the square around it.
  const span = Math.max(Math.hypot(x1 - x0, y1 - y0), 1);
  const k = Math.min((size * 0.72) / span, 0.2);
  const ox = size / 2 - ((x1 + x0) / 2) * k;
  const oy = size / 2 - ((y1 + y0) / 2) * k;
  ctx.lineWidth = 1;
  for (const g of wireGeoms(patch).values()) {
    ctx.beginPath();
    ctx.moveTo(ox + g.a.x * k, oy + g.a.y * k);
    ctx.lineTo(ox + g.b.x * k, oy + g.b.y * k);
    ctx.strokeStyle = g.role === 'audio' ? COLORS.audio : COLORS.mod;
    ctx.globalAlpha = 0.75;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  for (const e of all) {
    ctx.beginPath();
    ctx.arc(ox + e.x * k, oy + e.y * k, e.kind === 'group' ? 2.8 : 2.2, 0, Math.PI * 2);
    ctx.fillStyle = e.kind === 'group' || e.node.type === 'output' ? COLORS.line : familyColor(e.node.type);
    ctx.fill();
  }
}

export function installCorners(deps: {
  store: Store;
  engine: AudioEngine;
  recorder: Recorder;
  ui: UI;
  tour: Tour;
  library: Library;
  settings: Settings;
  session: Session;
  canvas: HTMLCanvasElement;
  examples: { name: string; patch: Patch }[];
}): Corners {
  const { store, engine, recorder, ui, tour, library, settings, session, examples } = deps;
  const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

  const patchesBtn = $<HTMLButtonElement>('patches');
  const shelfBtn = $<HTMLButtonElement>('shelf');
  const shelfEl = $<HTMLElement>('shelf-list');
  const nameBtn = $<HTMLButtonElement>('patch-name');
  const settingsBtn = $<HTMLButtonElement>('settings');
  const undoBtn = $<HTMLButtonElement>('undo');
  const redoBtn = $<HTMLButtonElement>('redo');
  const fitBtn = $<HTMLButtonElement>('fit');
  const trashBtn = $<HTMLButtonElement>('trash');
  const lessonEl = $<HTMLElement>('lesson');
  const fileInput = $<HTMLInputElement>('file');
  const guardEl = $<HTMLElement>('guard');
  const recordBtn = $<HTMLButtonElement>('record');
  const recordTime = $<HTMLElement>('record-time');
  const traceEl = $<HTMLElement>('trace');
  const modals: Record<PanelName, { dialog: HTMLDialogElement; button: HTMLButtonElement; render: (showKeys: boolean) => void }> = {
    patches: { dialog: $('patches-modal'), button: patchesBtn, render: () => renderPatches() },
    settings: { dialog: $('settings-modal'), button: settingsBtn, render: (k) => renderSettings(k) },
  };
  let open: PanelName | null = null;
  /** Tools the tour just handed out, highlighted until first used. */
  const freshTools = new Set<HTMLElement>();
  let cheer: { until: number; finale: boolean } | null = null;
  let cheerTimer = 0;

  // --- modals -----------------------------------------------------------------

  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const CLOSE_MS = 220;

  function show(name: PanelName, showKeys = false): void {
    if (open === name && !modals[name].dialog.classList.contains('closing')) {
      if (showKeys) modals[name].render(true);
      return;
    }
    close(true);
    open = name;
    const m = modals[name];
    m.render(showKeys);
    m.dialog.showModal();
    // Focus the sheet itself, not its first button, so nothing lights up uninvited.
    m.dialog.tabIndex = -1;
    m.dialog.focus();
    m.button.setAttribute('aria-expanded', 'true');
    session.panelOpened(name);
  }

  /** Closes the open modal, easing it away unless `now` (or reduced motion) asks for it at once. */
  function close(now = false): boolean {
    if (!open) return false;
    const d = modals[open].dialog;
    if (now || calm) {
      d.classList.remove('closing');
      d.close();
      return true;
    }
    if (d.classList.contains('closing')) return true;
    d.classList.add('closing');
    window.setTimeout(() => {
      if (!d.classList.contains('closing')) return;
      d.classList.remove('closing');
      d.close();
    }, CLOSE_MS);
    return true;
  }

  for (const [name, m] of Object.entries(modals) as [PanelName, (typeof modals)[PanelName]][]) {
    // Esc, the close button and clicks on the dimmed canvas all end here.
    m.dialog.addEventListener('close', () => {
      if (open !== name) return;
      open = null;
      m.button.setAttribute('aria-expanded', 'false');
      // Hand the keyboard back to the board, rather than to the button that opened this.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    m.dialog.addEventListener('click', (e) => {
      if (e.target === m.dialog) close();
    });
    // Esc eases the modal away too, rather than snapping it shut.
    m.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
  }

  // A click on a corner tool should not keep the keyboard: Enter and Space belong
  // to the board. Tabbing to the tools still works.
  for (const b of [patchesBtn, shelfBtn, nameBtn, settingsBtn, undoBtn, redoBtn, fitBtn, trashBtn, recordBtn]) {
    b.addEventListener('mousedown', (e) => e.preventDefault());
  }

  const toggle = (name: PanelName): void => {
    if (open === name) close();
    else show(name);
  };

  patchesBtn.addEventListener('click', () => {
    unfresh(patchesBtn);
    toggle('patches');
  });
  nameBtn.addEventListener('click', () => toggle('patches'));
  settingsBtn.addEventListener('click', () => toggle('settings'));

  /** The top of a sheet: a title (or the given element) and a close button. */
  function head(title: HTMLElement): HTMLElement {
    const h = el('header', 'sheet-head');
    const x = button('×', 'sheet-x', () => close());
    x.setAttribute('aria-label', 'Close');
    h.append(title, x);
    return h;
  }

  // --- patches ------------------------------------------------------------------

  /** One patch as a round node: its map inside, its name below. */
  function orb(opts: {
    name: string;
    meta: string;
    patch: Patch | null;
    current?: boolean;
    label: string;
    onOpen: () => void;
    onDelete?: () => void;
  }): HTMLElement {
    const item = el('div', `orb-item${opts.current ? ' current' : ''}`);
    item.setAttribute('role', 'listitem');
    const b = el('button', 'orb');
    b.type = 'button';
    b.setAttribute('aria-label', opts.label);
    const thumb = el('canvas');
    if (opts.patch) drawThumb(thumb, opts.patch);
    b.append(thumb);
    b.addEventListener('click', opts.onOpen);
    item.append(b, el('span', 'orb-name', opts.name), el('span', 'orb-meta', opts.meta));
    if (opts.onDelete) {
      // Deleting takes two presses; the second within a few seconds.
      let armed = 0;
      const onDelete = opts.onDelete;
      const del = button('×', 'orb-del', () => {
        if (performance.now() - armed < 3000) {
          onDelete();
          return;
        }
        armed = performance.now();
        del.textContent = 'sure?';
        del.classList.add('confirm');
        window.setTimeout(() => {
          del.textContent = '×';
          del.classList.remove('confirm');
        }, 3000);
      });
      del.setAttribute('aria-label', `Delete ${opts.name}`);
      item.append(del);
    }
    return item;
  }

  function renderPatches(): void {
    const dialog = modals.patches.dialog;
    const sheet = el('div', 'sheet');
    let currentName: HTMLElement | null = null;

    const title = el('input', 'title-input');
    title.value = library.current?.name ?? '';
    title.setAttribute('aria-label', 'Patch name');
    title.spellcheck = false;
    title.maxLength = 40;
    // Updated in place: re-rendering here would pull the sheet out from under a click that caused the blur.
    const commit = (): void => {
      if (title.value.trim() && title.value !== library.current?.name) session.rename(title.value);
      title.value = library.current?.name ?? '';
      if (currentName) currentName.textContent = title.value;
    };
    title.addEventListener('change', commit);
    title.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') title.blur();
    });
    sheet.append(head(title));

    const grid = el('div', 'orbs');
    grid.setAttribute('role', 'list');
    const fresh = el('div', 'orb-item');
    fresh.setAttribute('role', 'listitem');
    const nb = button('+', 'orb orb-new', () => {
      session.newPatch();
      close();
    });
    nb.setAttribute('aria-label', 'New patch');
    fresh.append(nb, el('span', 'orb-name', 'new'), el('span', 'orb-meta', 'empty canvas'));
    grid.append(fresh);

    for (const meta of library.list()) {
      const isCurrent = meta.id === library.currentId;
      const item = orb({
        name: meta.name,
        meta: isCurrent ? 'open now' : ago(meta.updated),
        patch: isCurrent ? store.patch : library.read(meta.id),
        current: isCurrent,
        label: isCurrent ? `${meta.name}, open now` : `Open ${meta.name}`,
        onOpen: () => {
          if (!isCurrent) session.openPatch(meta.id);
          close();
        },
        onDelete: isCurrent
          ? undefined
          : () => {
              session.remove(meta.id);
              renderPatches();
            },
      });
      if (isCurrent) currentName = item.querySelector('.orb-name');
      grid.append(item);
    }
    sheet.append(grid);

    if (examples.length) {
      sheet.append(el('div', 'orb-label', 'examples'));
      const ex = el('div', 'orbs');
      ex.setAttribute('role', 'list');
      examples.forEach((example, i) =>
        ex.append(
          orb({
            name: example.name,
            meta: 'opens a copy',
            patch: example.patch,
            label: `Open a copy of ${example.name}`,
            onOpen: () => {
              session.openExample(i);
              close();
            },
          }),
        ),
      );
      sheet.append(ex);
    }

    const foot = el('footer', 'sheet-foot');
    foot.append(
      button('open file', 'link', () => fileInput.click()),
      el('span', 'sep', '·'),
      button('download', 'link', () => session.download()),
      el('span', 'sep', '·'),
      el('span', '', 'drop a sound anywhere to trace it'),
    );
    sheet.append(foot);
    dialog.replaceChildren(sheet);
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    close();
    session.openFile(file);
  });

  // --- settings -----------------------------------------------------------------

  function chip(label: string, key: 'scopes' | 'grid' | 'hints'): HTMLButtonElement {
    const b = button(label, 'chip', () => {
      settings[key] = !settings[key];
      b.setAttribute('aria-pressed', String(settings[key]));
      session.settingsChanged();
    });
    b.setAttribute('aria-pressed', String(settings[key]));
    return b;
  }

  function renderSettings(showKeys = false): void {
    const dialog = modals.settings.dialog;
    const sheet = el('div', 'sheet narrow');
    sheet.append(head(el('h2', 'sheet-title', 'settings')));

    const vol = el('input', 'range');
    vol.type = 'range';
    vol.min = '0';
    vol.max = '1';
    vol.step = '0.01';
    vol.value = String(settings.volume);
    vol.setAttribute('aria-label', 'Volume');
    const readout = el('span', 's-val');
    const paint = (): void => {
      vol.style.setProperty('--fill', `${settings.volume * 100}%`);
      readout.textContent = String(Math.round(settings.volume * 100));
    };
    paint();
    vol.addEventListener('input', () => {
      settings.volume = Number(vol.value);
      paint();
      session.settingsChanged();
    });
    const volRow = el('div', 's-row');
    volRow.append(el('span', 's-label', 'volume'), vol, readout);

    const chips = el('div', 's-row');
    const chipSet = el('div', 'chips');
    chipSet.append(chip('waveforms', 'scopes'), chip('grid', 'grid'), chip('hints', 'hints'));
    chips.append(el('span', 's-label', 'show'), chipSet);

    const themeRow = el('div', 's-row s-top');
    const swatches = el('div', 'swatches');
    const themeName = el('span', 'theme-name', themeById(settings.theme).name);
    for (const t of THEMES) {
      const b = button('', 'swatch', () => {
        settings.theme = t.id;
        for (const other of swatches.children) other.setAttribute('aria-pressed', String(other === b));
        themeName.textContent = t.name;
        session.settingsChanged();
      });
      b.title = t.name;
      b.setAttribute('aria-label', `Theme: ${t.name}`);
      b.setAttribute('aria-pressed', String(t.id === themeById(settings.theme).id));
      const [a, c, d, e] = t.swatch;
      b.style.background = `conic-gradient(${a} 0 25%, ${c} 0 50%, ${d} 0 75%, ${e} 0)`;
      swatches.append(b);
    }
    const themeBox = el('div', 'theme-box');
    themeBox.append(swatches, themeName);
    themeRow.append(el('span', 's-label', 'theme'), themeBox);

    const tourRow = el('div', 's-row');
    const tourActs = el('span', 's-acts');
    if (tour.lesson) tourActs.append(button('unlock all', 'link', () => session.skipTour()), el('span', 'sep', '·'));
    tourActs.append(button(tour.lesson ? 'restart' : 'again', 'link', () => session.restartTour()));
    tourRow.append(el('span', 's-label', 'tour'), el('span', 's-status', tour.lesson ? 'in progress' : 'finished'), tourActs);
    tourRow.title = tour.lesson
      ? `Lesson ${tour.step + 1} of ${LESSONS.length}. Restarting opens a fresh patch; this one stays in your patches.`
      : 'Finished. Taking it again opens a fresh patch; this one stays in your patches.';

    const keys = el('details', 'keys-fold');
    keys.open = showKeys;
    const summary = el('summary', '', 'keys');
    const grid = el('div', 'keys');
    for (const [k, what] of KEYS) grid.append(el('kbd', '', k), el('span', '', what));
    keys.append(summary, grid);

    const recRow = el('div', 's-row');
    const recChips = el('div', 'chips');
    for (const format of ['mp3', 'wav'] as const) {
      const b = button(format, 'chip', () => {
        settings.recordFormat = format;
        for (const other of recChips.children) other.setAttribute('aria-pressed', String(other === b));
        session.settingsChanged();
      });
      b.setAttribute('aria-pressed', String(settings.recordFormat === format));
      recChips.append(b);
    }
    recRow.append(el('span', 's-label', 'record'), recChips, el('span', 's-status', 'what R and the dot save'));

    sheet.append(volRow, themeRow, chips, guardRow(), recRow, tourRow, keys, credits());
    dialog.replaceChildren(sheet);
  }

  const link = (href: string, text: string): HTMLAnchorElement => {
    const a = el('a', 'link', text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  };

  /**
   * The speaker guard: on by default. Hovering (or focusing) the row says what
   * it does; switching it off asks first, saying what you give up.
   */
  function guardRow(): HTMLElement {
    const wrap = el('div', 'guard-wrap');
    const row = el('div', 's-row tip-host');
    const state = button(settings.guard ? 'on' : 'off', 'chip', () => {
      if (!settings.guard) {
        settings.guard = true;
        session.settingsChanged();
        wrap.replaceWith(guardRow());
        return;
      }
      if (warn.isConnected) return;
      wrap.append(warn);
      keep.focus({ preventScroll: true });
    });
    state.setAttribute('aria-pressed', String(settings.guard));
    state.setAttribute('aria-describedby', 'guard-tip');
    const tip = el(
      'span',
      'tip',
      "Keeps nodewaves from ever getting louder than a normal song, takes out deep rumble your speakers can't play, and stops the sound if a patch gets stuck blasting.",
    );
    tip.id = 'guard-tip';
    tip.setAttribute('role', 'tooltip');
    row.append(el('span', 's-label', 'guard'), state, el('span', 's-status', settings.guard ? 'keeping it ear-safe' : 'off: it can get very loud'), tip);

    // Plain words: what you lose, who it can hurt, and what to do first. The safe choice comes first.
    const warn = el('div', 'warn');
    warn.setAttribute('role', 'alertdialog');
    warn.setAttribute('aria-label', 'Turn off the speaker guard?');
    warn.append(
      el('h3', '', 'turn off the speaker guard?'),
      el('p', '', 'Right now nodewaves never plays louder than a normal song. Without the guard, sound can jump to full blast with no warning.'),
      el('p', '', "That can hurt your ears, especially in headphones, and it's hard on speakers."),
      el('p', 'warn-hint', 'If you do, turn your computer volume down first.'),
    );
    const acts = el('div', 'warn-acts');
    // The safe choice comes first and takes focus, so Enter keeps it on.
    const keep = button('keep it on', 'btn safe', () => warn.remove());
    acts.append(
      keep,
      button('turn off anyway', 'btn quiet danger', () => {
        settings.guard = false;
        session.settingsChanged();
        wrap.replaceWith(guardRow());
      }),
    );
    warn.append(acts);
    wrap.append(row);
    return wrap;
  }

  /** A small fold at the bottom: who this is inspired by and built with. */
  function credits(): HTMLElement {
    const d = el('details', 'keys-fold credits');
    d.append(el('summary', '', 'credits'));
    const body = el('div', 'credits-body');
    const para = (...parts: (string | Node)[]): HTMLParagraphElement => {
      const p = el('p');
      p.append(...parts);
      return p;
    };
    body.append(
      para(
        'Inspired by ',
        link('https://spencersalazar.com/auraglyph', 'Auraglyph'),
        ', ',
        link('https://derivative.ca', 'TouchDesigner'),
        ', ',
        link('https://puredata.info', 'Pure Data'),
        ', ',
        link('https://cycling74.com/products/max', 'Max'),
        ', the reacTable, and modular synthesizers everywhere.',
      ),
      para(
        'Made with the Web Audio API, ',
        link('https://vite.dev', 'Vite'),
        ', ',
        link('https://www.typescriptlang.org', 'TypeScript'),
        ', ',
        link('https://vitest.dev', 'Vitest'),
        ', ',
        link('https://playwright.dev', 'Playwright'),
        ' and ',
        link('https://developers.cloudflare.com/cf/', 'Cloudflare cf'),
        '. MP3s are encoded by ',
        link('https://lame.sourceforge.io', 'LAME'),
        ' (as lamejs, LGPL).',
      ),
      para('Set in ', link('./licenses/ZenDots-OFL.txt', 'Zen Dots'), ' by The Dots Project Authors (SIL OFL). Theme palettes from Figma.'),
      para('nodewaves is free software under the ', link('https://www.gnu.org/licenses/gpl-3.0.html', 'GNU GPL v3'), '.'),
    );
    d.append(body);
    return d;
  }

  // --- lesson card ---------------------------------------------------------

  function renderLesson(): void {
    if (cheer && performance.now() > cheer.until) cheer = null;
    lessonEl.classList.toggle('cheer', !!cheer);
    lessonEl.replaceChildren();
    const lesson = tour.lesson;
    if (!cheer && !lesson) {
      lessonEl.hidden = true;
      return;
    }
    lessonEl.hidden = false;
    const head = el('div', 'lesson-head');
    const dots = el('div', 'lesson-dots');
    LESSONS.forEach((_, i) => dots.append(el('span', i < tour.step || tour.finished ? 'on' : i === tour.step ? 'now' : '')));

    if (cheer?.finale) {
      head.append(el('h3', 'lesson-title', 'tour complete'));
      lessonEl.append(head, el('p', '', 'Everything is unlocked. You can take the tour again from settings, top right.'), dots);
      return;
    }
    if (cheer && last) {
      head.append(el('h3', 'lesson-title', 'nice'));
      lessonEl.append(head, el('p', '', `${last.lesson.title}: done.`));
      if (last.unlocked.length) lessonEl.append(el('p', 'lesson-unlocked', `unlocked: ${last.unlocked.map(featureName).join(' · ')}`));
      lessonEl.append(dots);
      return;
    }
    if (!lesson) return;
    // A little looping scene of the gesture, above the words.
    demoLesson = tour.step;
    lessonEl.append(demoCanvas);
    const skip = button('skip', 'skip', () => session.skipTour());
    skip.title = 'Skip the tour and unlock everything';
    head.append(el('h3', 'lesson-title', lesson.title), skip);
    lessonEl.append(head, el('p', '', lesson.text), dots);
    drawDemo(demoCanvas, demoLesson, performance.now(), still);
  }

  let last: Advance | null = null;
  const demoCanvas = el('canvas', 'lesson-demo');
  demoCanvas.setAttribute('aria-hidden', 'true');
  let demoLesson = -1;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function celebrate(advance: Advance): void {
    last = advance;
    cheer = { until: performance.now() + (advance.finished ? FINALE_MS : CHEER_MS), finale: advance.finished };
    if (advance.unlocked.includes('undo')) freshTools.add(undoBtn);
    if (advance.unlocked.includes('library')) freshTools.add(patchesBtn);
    if (advance.unlocked.includes('library') || advance.unlocked.includes('group')) freshTools.add(shelfBtn);
    renderLesson();
    window.clearTimeout(cheerTimer);
    cheerTimer = window.setTimeout(renderLesson, (advance.finished ? FINALE_MS : CHEER_MS) + 20);
  }

  function refreshTour(): void {
    cheer = null;
    renderLesson();
    if (open === 'settings') renderSettings();
  }

  const unfresh = (b: HTMLElement): void => {
    freshTools.delete(b);
    b.classList.remove('fresh');
  };

  // --- the speaker guard's notice ---------------------------------------------

  function refreshGuard(): void {
    const g = engine.guard;
    guardEl.replaceChildren();
    if (!g.tripped && !g.systemPaused) {
      guardEl.hidden = true;
      return;
    }
    guardEl.hidden = false;
    const row = el('div', 'btn-row');
    if (g.tripped) {
      guardEl.append(
        el('h3', '', 'sound stopped'),
        el('p', '', 'This patch was blasting at full volume for 15 seconds, so nodewaves stopped it to protect your ears and speakers.'),
        el('p', '', 'Turn something down, or play it again a little quieter.'),
      );
      row.append(
        button('play quieter', 'btn primary', () => session.resumeSound(true)),
        button('play as it was', 'btn', () => session.resumeSound(false)),
      );
    } else {
      guardEl.append(
        el('h3', '', 'sound paused'),
        el('p', '', 'Your computer paused the audio (a headphone or speaker change, sleep, or another app taking over). Tap anywhere to bring it back.'),
      );
    }
    if (row.childElementCount) guardEl.append(row);
  }

  // --- recording -------------------------------------------------------------------

  recordBtn.addEventListener('click', () => session.toggleRecord());

  function refreshRecord(): void {
    const s = recorder.state;
    recordBtn.classList.toggle('recording', s === 'recording');
    recordBtn.classList.toggle('saving', s === 'saving');
    recordBtn.setAttribute('aria-pressed', String(s === 'recording'));
    recordBtn.setAttribute('aria-label', s === 'recording' ? 'Stop recording' : 'Record');
    recordBtn.title = s === 'recording' ? 'Stop and save (R)' : `Record what you hear as ${settings.recordFormat} (R)`;
    recordTime.classList.toggle('on', s !== 'idle');
    if (s === 'saving') recordTime.textContent = 'saving…';
  }

  let shownTime = '';
  function tickRecord(): void {
    if (recorder.state !== 'recording') return;
    const t = Math.floor(recorder.elapsed);
    const label = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    if (label !== shownTime) {
      shownTime = label;
      recordTime.textContent = label;
    }
  }

  // --- the trace card ------------------------------------------------------------------

  let hearing: 'original' | 'sketch' = 'sketch';
  let tuneLine: HTMLElement | null = null;
  let tuneBar: HTMLElement | null = null;
  let tuneButton: HTMLButtonElement | null = null;
  let compareEl: HTMLElement | null = null;

  function showTrace(card: TraceCard | null): void {
    traceEl.replaceChildren();
    traceEl.hidden = card === null;
    tuneLine = tuneBar = tuneButton = compareEl = null;
    if (!card) {
      hearing = 'sketch';
      return;
    }
    if (card.state === 'working') {
      traceEl.classList.add('working');
      traceEl.append(
        el('h3', '', `tracing ${card.name}…`),
        el('p', '', 'Listening for its tempo, key, melody, bass, tone and space.'),
      );
      return;
    }
    traceEl.classList.remove('working');
    const head = el('div', 'trace-head');
    const x = button('×', 'sheet-x', () => session.closeTrace());
    x.setAttribute('aria-label', 'Close the comparison');
    head.append(el('h3', '', `traced from ${card.name}`), x);
    traceEl.append(head);
    if (card.note) traceEl.append(el('p', '', card.note));
    const row = el('div', 'chips');
    const hear = (which: 'original' | 'sketch'): void => {
      hearing = which;
      original.setAttribute('aria-pressed', String(which === 'original'));
      sketch.setAttribute('aria-pressed', String(which === 'sketch'));
    };
    const original = button('original', 'chip', () => {
      session.playOriginal();
      hear('original');
    });
    const sketch = button('sketch', 'chip', () => {
      session.playSketch();
      hear('sketch');
    });
    hear(hearing);
    row.append(el('span', 'trace-label', 'hear'), original, sketch);
    traceEl.append(row);
    const tune = el('div', 'trace-tune');
    tuneLine = el('p', '', '');
    tuneBar = el('div', 'trace-bar');
    tuneBar.append(el('span', '', ''));
    tuneButton = button('tune by ear', 'chip', () => session.tuneTrace());
    tuneButton.title = 'Play the sketch silently, compare it with the original, and nudge its knobs until it sounds closer';
    tune.append(tuneLine, tuneButton);
    compareEl = el('div', 'trace-compare');
    compareEl.hidden = true;
    traceEl.append(tuneBar, tune, compareEl);
    showTuning({ state: 'idle' });
  }

  /** The original and the sketch, band by band from the lows up, with the biggest differences in words. */
  function showCompare(c: Comparison | undefined): void {
    if (!compareEl) return;
    compareEl.replaceChildren();
    compareEl.hidden = !c;
    if (!c) return;
    const chart = el('div', 'bands');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `Original and sketch, band by band: ${c.bands.map((b) => `${b.name} ${Math.round(b.original)} and ${Math.round(b.sketch)} dB`).join(', ')}`);
    // Bars show each band against its sound's loudest, over 36 dB.
    const height = (db: number): string => `${Math.round(Math.max(0.04, 1 + db / 36) * 100)}%`;
    for (const b of c.bands) {
      const col = el('div', 'band');
      const bars = el('div', 'bars');
      const o = el('span', 'o', '');
      const k = el('span', 's', '');
      o.style.height = height(b.original);
      k.style.height = height(b.sketch);
      bars.append(o, k);
      col.append(bars, el('span', 'name', b.name));
      chart.append(col);
    }
    const legend = el('p', 'legend', '');
    legend.append(el('span', 'key o', ''), document.createTextNode(' original  '), el('span', 'key s', ''), document.createTextNode(' sketch'));
    compareEl.append(chart, legend);
    if (c.notes.length) compareEl.append(el('p', 'notes', `Furthest apart: ${c.notes.join('; ')}.`));
  }

  function showTuning(t: Tuning): void {
    if (!tuneLine || !tuneBar || !tuneButton) return;
    showCompare(t.state === 'done' ? t.compare : undefined);
    tuneBar.hidden = t.state !== 'running';
    tuneButton.hidden = t.state === 'running';
    if (t.state === 'running') {
      tuneLine.textContent = 'tuning by ear…';
      (tuneBar.firstElementChild as HTMLElement).style.width = `${Math.round(t.progress * 100)}%`;
    } else if (t.state === 'idle') {
      tuneLine.textContent = 'Not tuned yet.';
      tuneButton.textContent = 'tune by ear';
    } else {
      tuneButton.textContent = 'tune again';
      tuneLine.textContent =
        t.outcome === 'applied'
          ? 'tuned by ear · undo hears the first guess'
          : t.outcome === 'edited'
            ? 'found a closer mix, but you had changed the patch, so it is left as you made it'
            : 'already about as close as these parts get';
    }
  }

  // --- the shelf: instruments, sliding out under the menu ---------------------

  let kept = loadKept(browserStorage());
  let shelfOpen = false;
  let naming = false;
  let keepBtn: HTMLButtonElement | null = null;
  const selectedFold = (): string | null => (ui.inspector?.kind === 'group' && store.patch.groups.some((g) => g.id === ui.inspector?.id) ? ui.inspector.id : null);

  function renderShelf(): void {
    const items: HTMLElement[] = [];
    // A section per family, so a label never parts from what it names when the column wraps.
    const sections: HTMLElement[] = [];
    const label = (text: string): void => {
      sections.push(el('div', 'shelf-section'));
      items.push(el('span', 'shelf-label', text));
    };
    const entry = (name: string, about: string, snippet: () => Snippet, onRemove?: () => void): void => {
      const b = el('button', 'shelf-item');
      b.type = 'button';
      b.title = about;
      b.setAttribute('aria-label', `Add ${name}: ${about}`);
      const thumb = el('canvas');
      drawThumb(thumb, shelfPreview(snippet()), 36);
      b.append(thumb, el('span', 'shelf-name', name));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => session.placeInstrument(snippet(), name));
      if (!onRemove) {
        items.push(b);
        return;
      }
      // Yours can be taken off again; it asks twice.
      const row = el('span', 'shelf-row');
      let armed = 0;
      const del = button('×', 'shelf-del', () => {
        if (performance.now() - armed < 3000) return onRemove();
        armed = performance.now();
        del.textContent = 'sure?';
        window.setTimeout(() => (del.textContent = '×'), 3000);
      });
      del.setAttribute('aria-label', `Take ${name} off the shelf`);
      row.append(b, del);
      items.push(row);
    };
    label('drums');
    for (const i of INSTRUMENTS.filter((x) => x.family === 'drums')) entry(i.name, i.about, i.build);
    label('tones');
    for (const i of INSTRUMENTS.filter((x) => x.family === 'tones')) entry(i.name, i.about, i.build);
    label('yours');
    kept.forEach((k, at) =>
      entry(k.name, 'a fold you kept', () => k.snippet, () => {
        kept = kept.filter((_, j) => j !== at);
        saveKept(browserStorage(), kept);
        renderShelf();
      }),
    );
    if (naming) {
      const fold = selectedFold();
      const input = el('input', 'shelf-input');
      input.maxLength = 24;
      input.spellcheck = false;
      input.setAttribute('aria-label', 'Name for this instrument');
      input.value = store.patch.groups.find((g) => g.id === fold)?.name ?? 'my instrument';
      const done = (save: boolean): void => {
        if (!naming) return;
        naming = false;
        const name = input.value.trim();
        const snippet = save && fold && name ? snippetOf(store.patch, 'group', fold) : null;
        if (snippet && fold) {
          // The fold on the canvas takes the name too, and so does the copy on the shelf.
          store.setGroupName(fold, name);
          snippet.groups[0].name = name;
          kept = [...kept.filter((k) => k.name !== name), { name, snippet }];
          toast(ui, saveKept(browserStorage(), kept) ? `${name} is on your shelf` : 'kept for now: this browser will not save it');
        }
        renderShelf();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') done(true);
        else if (e.key === 'Escape') done(false);
        e.stopPropagation();
      });
      input.addEventListener('blur', () => done(false));
      items.push(input);
      window.setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
      keepBtn = null;
    } else {
      keepBtn = button('+ keep a fold', 'shelf-keep', () => {
        if (!selectedFold()) return;
        naming = true;
        renderShelf();
      });
      keepBtn.addEventListener('mousedown', (e) => e.preventDefault());
      items.push(keepBtn);
    }
    // Each unfurls a moment after the one before, as the picker's petals do.
    items.forEach((item, i) => item.style.setProperty('--i', String(i)));
    let section = -1;
    for (const item of items) {
      if (item.classList.contains('shelf-label')) section++;
      sections[section].append(item);
    }
    shelfEl.replaceChildren(...sections);
  }

  function setShelf(openIt: boolean): void {
    if (shelfOpen === openIt) return;
    shelfOpen = openIt;
    naming = false;
    if (openIt) renderShelf();
    shelfEl.classList.toggle('open', openIt);
    shelfEl.inert = !openIt;
    shelfBtn.setAttribute('aria-expanded', String(openIt));
  }
  shelfEl.inert = true;
  shelfBtn.addEventListener('click', () => {
    unfresh(shelfBtn);
    setShelf(!shelfOpen);
  });
  // Not a modal: the canvas stays live beside it, and a tap on the canvas puts it away.
  deps.canvas.addEventListener('pointerdown', () => setShelf(false));

  // --- the small tools -----------------------------------------------------

  undoBtn.addEventListener('click', () => {
    unfresh(undoBtn);
    store.undo();
  });
  redoBtn.addEventListener('click', () => store.redo());
  fitBtn.addEventListener('click', () => session.fit());

  let shownName = '';
  function update(): void {
    tickRecord();
    if (!still && demoLesson >= 0 && demoCanvas.isConnected && !lessonEl.hidden) drawDemo(demoCanvas, demoLesson, performance.now());
    const can = (f: Feature): boolean => tour.can(f);
    patchesBtn.classList.toggle('gone', !can('library'));
    nameBtn.classList.toggle('gone', !can('library'));
    const shelfReady = can('library') && can('group');
    shelfBtn.classList.toggle('gone', !shelfReady);
    if (!shelfReady && shelfOpen) setShelf(false);
    if (keepBtn) {
      const ready = selectedFold() !== null;
      keepBtn.disabled = !ready;
      keepBtn.title = ready ? 'Keep the selected fold on your shelf' : 'Select a fold on the canvas first';
    }
    const name = library.current?.name ?? '';
    if (name !== shownName) {
      shownName = name;
      nameBtn.textContent = name;
    }
    undoBtn.classList.toggle('gone', !(can('undo') && store.canUndo));
    redoBtn.classList.toggle('gone', !(can('undo') && store.canRedo));
    fitBtn.classList.toggle('gone', allVisible(store.patch, ui.cam, ui.view));
    const sel = ui.inspector;
    const deletable = sel !== null && !(sel.kind === 'node' && sel.id === OUTPUT_ID);
    trashBtn.classList.toggle('gone', !can('trash') || !(ui.dragging || deletable));
    trashBtn.classList.toggle('armed', ui.dragging !== null);
    trashBtn.classList.toggle('hot', ui.dragging?.overTrash === true);
    for (const b of freshTools) b.classList.toggle('fresh', !b.classList.contains('gone'));
  }

  renderLesson();
  refreshGuard();
  refreshRecord();
  /** Esc puts the shelf away first, then any modal. */
  const closeAny = (): boolean => {
    if (shelfOpen) {
      setShelf(false);
      return true;
    }
    return close();
  };
  const toggleShelf = (): void => {
    if (!shelfBtn.classList.contains('gone')) setShelf(!shelfOpen);
  };
  return { update, open: show, close: closeAny, toggleShelf, isOpen: () => open !== null, celebrate, refreshTour, refreshGuard, refreshRecord, showTrace, showTuning };
}
