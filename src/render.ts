import type { AudioEngine } from './audio';
import { drawGlyph } from './glyphs';
import {
  anchor,
  bloomLayout,
  foldInlets,
  foldOutlets,
  entities,
  findEntity,
  inspectorLayout,
  stepsGrid,
  curveGrid,
  toScreen,
  type InspectorLayout,
  type InspectorRow,
  NODE_R,
  PETAL_R,
  PORT_R,
  portFan,
  wireGeoms,
  type Camera,
  type Entity,
} from './layout';
import {
  formatParam,
  SCALES,
  nodeById,
  OUTPUT_ID,
  paramFraction,
  SPECS,
  type NodeType,
  type Patch,
  KEY_NAMES,
  patchKey,
  patchScale,
} from './model';
import type { Pt } from './gestures';
import type { Settings } from './settings';
import type { Store } from './store';
import type { UI } from './ui';

/**
 * The colours everything is drawn with. These are the default "night" theme
 * (night #1E104E, plum #452E5A, coral #FF653F, gold #FFC85C); themes.ts
 * replaces them in place when another theme is chosen.
 */
export const COLORS = {
  /** Night: the canvas. */
  bg: '#1E104E',
  /** Cream, a pale tint of the gold: outlines and text. */
  line: '#FFE4AE',
  dim: 'rgba(255,228,174,0.55)',
  /** Plum: grid, hairlines and quiet structure. */
  faint: '#452E5A',
  /** Coral: sound. */
  audio: '#FF653F',
  /** Gold: control. */
  mod: '#FFC85C',
  /** Destructive feedback reuses coral, drawn thick so it reads as a snap. */
  cut: '#FF653F',
  /** Night blended a quarter of the way to plum. */
  panel: 'rgba(40,24,81,0.97)',
  /** Lifted surfaces: hovered nodes and petals. */
  raised: '#2E1C53',
};

const FONT = '"Zen Dots", ui-monospace, "SF Mono", Menlo, monospace';
const TAU = Math.PI * 2;
/** Zen Dots runs wide, so the port bubbles use a smaller size to fit their names. */
const PORT_LABEL = 8;
const GRID = 32;
/** The grid tile is drawn oversized so its dots stay round when zoomed in. */
const GRID_TILE_SCALE = 4;
const FADE_MS = 450;
const FLASH_MS = 520;
const TOAST_MS = 1800;
const UNFURL_MS = 240;
const UNFURL_STAGGER_MS = 14;
const FURL_MS = 220;
const SETTLE_MS = 280;
/** Switching patches: how long the old one takes to go, and the camera to settle on the new. */
const OUTGOING_MS = 320;
const TWEEN_MS = 560;
/** Scope timebase: a longer wire shows more time. 2.5 puts one cycle of A3 across about 80px. */
const SAMPLES_PER_PX = 2.5;
const TAPER = 26;

const roleColor = (role: 'audio' | 'mod'): string => (role === 'audio' ? COLORS.audio : COLORS.mod);

/** Glyphs are tinted by what a node is for: coral makes sound, gold moves a setting, cream shapes sound. */
export function familyColor(type: NodeType): string {
  const family = SPECS[type].family;
  return family === 'source' ? COLORS.audio : family === 'control' ? COLORS.mod : COLORS.line;
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private grid: CanvasPattern | null = null;
  private dpr = 1;
  /** Smoothed peak per source node, so scope amplitude does not flicker. */
  private envs = new Map<string, number>();
  /** The speaker guard's gain reduction, eased for display. */
  private redline = 0;
  /** The speaker's face: its smoothed level, how far it has turned from glyph (0) to wave (1), and the wave's drawn height in pixels. */
  readonly speaker = { env: 0, mix: 0, height: 0 };
  /** Switching patches: the last frame of the old one, fading away over the new. */
  private outgoing: { snap: HTMLCanvasElement; t0: number } | null = null;
  /** The camera easing in on a newly opened patch. `set` is the last camera it wrote, to notice the user taking over. */
  private tween: { from: Camera; to: Camera; t0: number; set: Camera } | null = null;
  private calm = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(
    private canvas: HTMLCanvasElement,
    private store: Store,
    private engine: AudioEngine,
    private ui: UI,
    private settings: Settings,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.ui.view = { w, h };

    // One dot per grid cell, as a repeating tile the camera can slide and scale.
    const size = GRID * GRID_TILE_SCALE;
    const tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
    const g = tile.getContext('2d')!;
    g.fillStyle = COLORS.faint;
    g.beginPath();
    g.arc(size / 2, size / 2, 0.75 * GRID_TILE_SCALE, 0, TAU);
    g.fill();
    this.grid = this.ctx.createPattern(tile, 'repeat');
  }

  /**
   * Starts the change to a newly loaded patch. Call before the next frame
   * draws: the canvas still holds the old patch, which becomes the snapshot
   * that shrinks, blurs and fades away while the new one rises in and the
   * camera eases onto `to`.
   */
  transition(to: Camera): void {
    if (this.calm || !this.canvas.width) {
      this.ui.cam = to;
      return;
    }
    const snap = document.createElement('canvas');
    snap.width = this.canvas.width;
    snap.height = this.canvas.height;
    snap.getContext('2d')?.drawImage(this.canvas, 0, 0);
    const now = performance.now();
    this.outgoing = { snap, t0: now };
    const from = { k: to.k * 0.84, x: to.x * 0.84, y: to.y * 0.84 };
    this.ui.cam = from;
    this.tween = { from, to, t0: now, set: from };
  }

  private stepTween(now: number): void {
    const tw = this.tween;
    if (!tw) return;
    // Any other change to the camera means someone is steering: let them.
    if (this.ui.cam !== tw.set) {
      this.tween = null;
      return;
    }
    const t = Math.min(1, (now - tw.t0) / TWEEN_MS);
    const k = 1 - (1 - t) ** 3;
    const cam = {
      k: tw.from.k + (tw.to.k - tw.from.k) * k,
      x: tw.from.x + (tw.to.x - tw.from.x) * k,
      y: tw.from.y + (tw.to.y - tw.from.y) * k,
    };
    this.ui.cam = cam;
    tw.set = cam;
    if (t >= 1) this.tween = null;
  }

  /** The new patch rises out of the background while the old one's snapshot drifts back and blurs away. */
  private drawOutgoing(now: number): void {
    const out = this.outgoing;
    if (!out) return;
    const { ctx, canvas } = this;
    const age = now - out.t0;
    if (age > OUTGOING_MS + 200) {
      this.outgoing = null;
      return;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const rise = Math.min(1, Math.max(0, (age - 60) / 380));
    ctx.globalAlpha = 1 - rise * rise * (3 - 2 * rise);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const t = Math.min(1, age / OUTGOING_MS);
    const k = t * t * (3 - 2 * t);
    if (k < 1) {
      const s = 1 - 0.07 * k;
      ctx.globalAlpha = 1 - k;
      ctx.filter = `blur(${(k * 8 * this.dpr).toFixed(1)}px)`;
      ctx.setTransform(s, 0, 0, s, (canvas.width * (1 - s)) / 2, (canvas.height * (1 - s)) / 2);
      ctx.drawImage(out.snap, 0, 0);
      ctx.filter = 'none';
    }
    ctx.globalAlpha = 1;
  }

  frame(now: number): void {
    const { ctx, canvas, dpr } = this;
    const patch = this.store.patch;
    this.stepTween(now);
    const cam = this.ui.cam;
    const ox = canvas.width / 2;
    const oy = canvas.height / 2;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (this.grid && this.settings.grid) {
      // Dots sit on world grid points; they fade when zoomed far out, where they would crowd.
      const s = (dpr * cam.k) / GRID_TILE_SCALE;
      const half = (GRID * GRID_TILE_SCALE) / 2;
      this.grid.setTransform(new DOMMatrix([s, 0, 0, s, ox + dpr * cam.x - half * s, oy + dpr * cam.y - half * s]));
      ctx.globalAlpha = Math.min(1, Math.max(0, (cam.k - 0.3) / 0.4));
      ctx.fillStyle = this.grid;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // World space: where nodes live. Pans and zooms with the camera.
    ctx.setTransform(dpr * cam.k, 0, 0, dpr * cam.k, ox + dpr * cam.x, oy + dpr * cam.y);
    this.drawWires(patch);
    this.drawWiring(patch);
    for (const e of entities(patch)) this.drawEntity(e, now);
    this.drawFan(patch);
    this.drawFlashes(now);

    this.drawOutgoing(now);

    // Screen space: popups and ink stay the same size whatever the zoom.
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
    this.drawInk(now);
    this.drawPicker(now);
    this.drawInspector(patch);
    this.drawHint(patch, now);
    this.drawToast(now);
  }

  // --- wires -------------------------------------------------------------

  private drawWires(patch: Patch): void {
    const { ctx } = this;
    const seen = new Set<string>();
    const geoms = wireGeoms(patch);
    for (const wire of patch.wires) {
      const geom = geoms.get(wire.id);
      if (!geom) continue;
      const scope = this.settings.scopes ? this.engine.scope(wire.from) : null;

      if (scope && !seen.has(wire.from)) {
        seen.add(wire.from);
        const prev = this.envs.get(wire.from) ?? 0;
        this.envs.set(wire.from, scope.peak > prev ? scope.peak : prev + (scope.peak - prev) * 0.12);
      }
      const env = this.envs.get(wire.from) ?? 0;
      const color = roleColor(geom.role);

      this.traceScope(geom.a, geom.b, scope?.data ?? null, env);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // The dot marks the receiving end.
      ctx.beginPath();
      ctx.arc(geom.b.x, geom.b.y, 2.6, 0, TAU);
      ctx.fillStyle = color;
      ctx.fill();

      if (geom.label) this.text(geom.label, geom.labelAt.x, geom.labelAt.y, { size: 9, color, alpha: 0.75 });
    }
    for (const id of this.envs.keys()) if (!seen.has(id)) this.envs.delete(id);
  }

  /** Traces a wire as a live oscilloscope of its source signal. */
  private traceScope(a: Pt, b: Pt, data: Float32Array | null, env: number): void {
    const { ctx } = this;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    if (len < 4) {
      ctx.lineTo(b.x, b.y);
      return;
    }
    const ux = dx / len;
    const uy = dy / len;
    const STEP = 2;
    const count = Math.floor(len / STEP);

    let amp = 0;
    let start = 0;
    let stride = STEP * SAMPLES_PER_PX; // samples per drawn point
    if (data && env > 1e-4) {
      // Louder signals draw taller: clearly so up to 1, then only gently.
      amp = env <= 1 ? 2 + 7 * Math.sqrt(env) : Math.min(13, 9 + 2.5 * Math.log10(env));
      stride = Math.min(stride, (data.length - 64) / count);
      const limit = data.length - Math.ceil(count * stride) - 1;
      // Start on a rising zero crossing so the trace holds still.
      for (let i = 1; i < limit; i++) {
        if (data[i - 1] < 0 && data[i] >= 0) {
          start = i;
          break;
        }
      }
    }

    for (let k = 1; k < count; k++) {
      const t = k * STEP;
      let d = 0;
      if (amp > 0 && data) {
        const s = data[start + Math.floor(k * stride)] / env;
        // Ease the trace in and out so it meets the nodes without a kink.
        const edge = Math.min(1, t / TAPER, (len - t) / TAPER);
        const taper = edge * edge * (3 - 2 * edge);
        d = -Math.max(-1.2, Math.min(1.2, s)) * amp * taper;
      }
      ctx.lineTo(a.x + ux * t - uy * d, a.y + uy * t + ux * d);
    }
    ctx.lineTo(b.x, b.y);
  }

  /** The wire being pulled, before it is dropped on a port. */
  private drawWiring(patch: Patch): void {
    const w = this.ui.wiring;
    if (!w) return;
    const { ctx } = this;
    const node = nodeById(patch, w.from);
    if (!node) return;
    // Out of a fold, the wire leaves from the fold itself.
    const from = anchor(patch, node);
    let end: Pt = { x: w.x, y: w.y };
    let color = COLORS.dim;
    const port = this.wireEnd(patch);
    if (port) {
      end = port;
      color = roleColor(port.role);
    }
    if (w.outOf && !w.outOf.locked) this.drawOutlets(patch, w.outOf.group, w.from);
    else if (w.outOf) {
      // Out of a fold: a small glyph where the wire leaves says which member it carries.
      const dx = end.x - from.x;
      const dy = end.y - from.y;
      const len = Math.hypot(dx, dy) || 1;
      drawGlyph(ctx, node.type, from.x + (dx / len) * (NODE_R + 16), from.y + (dy / len) * (NODE_R + 16), familyColor(node.type), 0.5);
    }
    const dx = end.x - from.x;
    const dy = end.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    ctx.beginPath();
    ctx.moveTo(from.x + (dx / len) * (NODE_R + 4), from.y + (dy / len) * (NODE_R + 4));
    ctx.lineTo(end.x, end.y);
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** Where the wire being pulled would land, if it has a port to land on. */
  private wireEnd(patch: Patch): { x: number; y: number; role: 'audio' | 'mod' } | null {
    const w = this.ui.wiring;
    const node = w && nodeById(patch, w.from);
    if (!w || !node || !w.target || !w.port) return null;
    const source = anchor(patch, node);
    if (w.into) {
      const fold = findEntity(patch, 'group', w.into);
      if (fold?.kind !== 'group') return null;
      return foldInlets(fold.members, fold, source).inlets.find((i) => i.nodeId === w.target && i.key === w.port) ?? null;
    }
    const target = nodeById(patch, w.target);
    return (target && portFan(target, source, SPECS[target.type].ports).find((p) => p.key === w.port)) ?? null;
  }

  /** Labelled input ports of the node (or every node in the fold) a wire is hovering near. */
  private drawFan(patch: Patch): void {
    const w = this.ui.wiring;
    if (!w?.target) return;
    const node = nodeById(patch, w.from);
    if (!node) return;
    const source = anchor(patch, node);
    if (w.into) {
      const fold = findEntity(patch, 'group', w.into);
      if (fold?.kind !== 'group') return;
      const { inlets, members } = foldInlets(fold.members, fold, source);
      for (const m of members) {
        const on = m.nodeId === w.target;
        this.ctx.globalAlpha = on ? 1 : 0.55;
        drawGlyph(this.ctx, m.type, m.x, m.y, familyColor(m.type), 0.5);
        this.ctx.globalAlpha = 1;
      }
      for (const inlet of inlets) this.drawPort(inlet, inlet.key, inlet.nodeId === w.target && inlet.key === w.port);
      return;
    }
    const target = nodeById(patch, w.target);
    if (!target) return;
    for (const port of portFan(target, source, SPECS[target.type].ports)) this.drawPort(port, port.key, port.key === w.port);
  }

  private drawPort(at: { x: number; y: number; role: 'audio' | 'mod' }, label: string, hot: boolean): void {
    const { ctx } = this;
    const color = roleColor(at.role);
    ctx.beginPath();
    ctx.arc(at.x, at.y, PORT_R, 0, TAU);
    ctx.fillStyle = hot ? color : COLORS.bg;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    ctx.stroke();
    this.text(label, at.x, at.y + 0.5, { size: PORT_LABEL, color: hot ? COLORS.bg : color });
  }

  /** Pulling out of a fold: everything inside with an output, the chosen one lit. */
  private drawOutlets(patch: Patch, groupId: string, chosen: string): void {
    const fold = findEntity(patch, 'group', groupId);
    if (fold?.kind !== 'group') return;
    const { ctx } = this;
    for (const o of foldOutlets(fold.members, fold).outlets) {
      const on = o.nodeId === chosen;
      ctx.beginPath();
      ctx.arc(o.x, o.y, PORT_R, 0, TAU);
      ctx.fillStyle = on ? COLORS.raised : COLORS.bg;
      ctx.fill();
      ctx.strokeStyle = on ? familyColor(o.type) : COLORS.dim;
      ctx.lineWidth = on ? 1.8 : 1.1;
      ctx.stroke();
      drawGlyph(ctx, o.type, o.x, o.y, familyColor(o.type), 0.55);
    }
  }

  // --- nodes -------------------------------------------------------------

  /** Draws an entity; a freshly picked node is shown gliding in from its petal. */
  private drawEntity(e: Entity, now: number): void {
    const { ctx, ui } = this;
    const settle = ui.settle?.id === e.id ? ui.settle : null;
    const t = settle ? (now - settle.t0) / SETTLE_MS : 1;
    if (!settle || t >= 1) {
      if (settle) ui.settle = null;
      this.drawEntityAt(e, now);
      return;
    }
    const k = easeInOut(Math.max(0, t));
    const scale = settle.scale + (1 - settle.scale) * k;
    ctx.save();
    ctx.translate(settle.x + (e.x - settle.x) * k, settle.y + (e.y - settle.y) * k);
    ctx.scale(scale, scale);
    ctx.translate(-e.x, -e.y);
    this.drawEntityAt(e, now);
    ctx.restore();
  }

  private drawEntityAt(e: Entity, now: number): void {
    const { ctx, ui } = this;
    const doomed = ui.dragging?.id === e.id && ui.dragging.overTrash;
    const selected = ui.inspector?.id === e.id;
    const stroke = doomed ? COLORS.cut : COLORS.line;
    const hover = ui.hover;

    if (e.kind === 'node' && e.id === OUTPUT_ID) {
      this.drawRedline(e, now);
      // The output breathes with the level leaving the speakers.
      const level = Math.min(1, this.engine.level(OUTPUT_ID));
      if (level > 0.002) {
        ctx.beginPath();
        ctx.arc(e.x, e.y, NODE_R + 5 + level * 12, 0, TAU);
        ctx.strokeStyle = COLORS.audio;
        ctx.globalAlpha = 0.15 + level * 0.35;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    if (selected) {
      ctx.beginPath();
      ctx.arc(e.x, e.y, NODE_R + 6, 0, TAU);
      ctx.strokeStyle = COLORS.dim;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(e.x, e.y, NODE_R, 0, TAU);
    ctx.fillStyle = hover?.kind === 'core' && hover.id === e.id ? COLORS.raised : COLORS.bg;
    ctx.globalAlpha = doomed ? 0.6 : 1;
    ctx.fill();
    if (e.kind === 'node' && e.id !== OUTPUT_ID && !doomed) {
      // Nodes glow with what they are putting out, so a pulse visibly beats.
      const level = Math.min(1, this.engine.level(e.id));
      if (level > 0.003) {
        ctx.fillStyle = familyColor(e.node.type);
        ctx.globalAlpha = 0.05 + 0.2 * Math.sqrt(level);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (e.kind === 'group') {
      // A fold holding folds wears one more ring.
      for (const r of e.depth > 1 ? [NODE_R - 6, NODE_R - 11, NODE_R - 16] : [NODE_R - 7, NODE_R - 14]) {
        ctx.beginPath();
        ctx.arc(e.x, e.y, r, 0, TAU);
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      this.text(String(e.count), e.x, e.y + 0.5, { size: 11, color: stroke });
      // A named fold says what it holds underneath, like a caption.
      if (e.group.name) this.text(e.group.name, e.x, e.y + NODE_R + 13, { size: 10, color: COLORS.dim, spacing: 1 });
    } else if (e.node.type === 'output' && !doomed) {
      this.drawSpeaker(e.x, e.y, familyColor(e.node.type));
    } else {
      drawGlyph(ctx, e.node.type, e.x, e.y, doomed ? COLORS.cut : familyColor(e.node.type));
    }
    ctx.globalAlpha = 1;

    // Hovering the rim shows where a wire would leave from.
    if (hover?.kind === 'ring' && hover.id === e.id && !ui.wiring) {
      const pulse = 0.75 + 0.25 * Math.sin(now / 180);
      ctx.beginPath();
      ctx.arc(e.x, e.y, NODE_R + 7, hover.angle - 0.55, hover.angle + 0.55);
      ctx.strokeStyle = COLORS.audio;
      ctx.globalAlpha = pulse;
      ctx.lineWidth = 2;
      ctx.stroke();
      const tip = NODE_R + 15;
      const base = NODE_R + 9;
      ctx.beginPath();
      ctx.moveTo(e.x + Math.cos(hover.angle - 0.12) * base, e.y + Math.sin(hover.angle - 0.12) * base);
      ctx.lineTo(e.x + Math.cos(hover.angle) * tip, e.y + Math.sin(hover.angle) * tip);
      ctx.lineTo(e.x + Math.cos(hover.angle + 0.12) * base, e.y + Math.sin(hover.angle + 0.12) * base);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  /**
   * The speaker's face. While sound is reaching the speakers it is the wave
   * itself: every part of the patch summed into one line, as tall as it is
   * loud, so the volume and mute show on it. In silence (or with scopes off)
   * it is the speaker glyph, so the node still reads as the way out.
   */
  private drawSpeaker(x: number, y: number, color: string): void {
    const { ctx } = this;
    const scope = this.settings.scopes ? this.engine.finalScope() : null;
    const peak = scope?.peak ?? 0;
    // Quick to rise, slow to fall, so the height reads as loudness and not as flicker.
    this.speaker.env += (peak - this.speaker.env) * (peak > this.speaker.env ? 0.5 : 0.1);
    const env = this.speaker.env;
    this.speaker.mix += ((scope && env > 0.004 ? 1 : 0) - this.speaker.mix) * 0.18;
    const mix = this.speaker.mix;
    const alpha = ctx.globalAlpha;
    if (mix < 0.98) {
      ctx.globalAlpha = alpha * (1 - mix);
      drawGlyph(ctx, 'output', x, y, color);
    }
    this.speaker.height = 0;
    if (mix > 0.02 && scope && env > 1e-4) {
      const data = scope.data;
      const half = NODE_R - 6;
      // Taller with loudness, clearly so when quiet, and never past the rim.
      const height = (NODE_R - 9) * Math.min(1, env ** 0.45);
      this.speaker.height = height * mix;
      const SPAN = 720; // samples across the face: a low note still shows a whole cycle
      // Start on a rising zero crossing so the wave holds still.
      let start = 0;
      for (let i = 1; i < data.length - SPAN - 1; i++) {
        if (data[i - 1] < 0 && data[i] >= 0) {
          start = i;
          break;
        }
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, NODE_R - 3, 0, TAU);
      ctx.clip();
      ctx.beginPath();
      for (let px = -half; px <= half; px++) {
        const t = (px + half) / (2 * half);
        const v = data[start + Math.floor(t * SPAN)] / env;
        // Eased to nothing at each side, so the line meets the rim without a step.
        const ease = Math.sin(Math.PI * t) ** 0.5;
        const py = y - v * height * ease;
        if (px === -half) ctx.moveTo(x + px, py);
        else ctx.lineTo(x + px, py);
      }
      ctx.globalAlpha = alpha * mix;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }
    ctx.globalAlpha = alpha;
  }

  /**
   * When the speaker guard is turning the patch down, the speaker says so:
   * a coral arc that grows with the reduction, and by how much.
   */
  private drawRedline(e: Entity, now: number): void {
    const { ctx } = this;
    const g = this.engine.guard;
    // Ease the display so it reads as a meter, not a flicker.
    this.redline += ((this.engine.running ? g.reduction : 0) - this.redline) * 0.15;
    const db = this.redline;
    if (this.ui.muted) {
      this.text('muted', e.x, e.y + NODE_R + 16, { size: 10, color: COLORS.dim });
      return;
    }
    if (g.tripped) {
      this.text('stopped', e.x, e.y + NODE_R + 16, { size: 10, color: COLORS.cut });
      return;
    }
    if (!this.engine.guardOn) {
      this.text('guard off', e.x, e.y + NODE_R + 16, { size: 9, color: COLORS.cut, alpha: 0.7 });
      return;
    }
    if (db < 3) return;
    const k = Math.min(1, (db - 3) / 9);
    const pulse = g.slam > 5 ? 0.75 + 0.25 * Math.sin(now / 120) : 1;
    ctx.beginPath();
    ctx.arc(e.x, e.y, NODE_R + 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (0.15 + 0.85 * k));
    ctx.strokeStyle = COLORS.cut;
    ctx.globalAlpha = (0.45 + 0.5 * k) * pulse;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
    this.text(`loud · −${Math.round(db)} dB`, e.x, e.y + NODE_R + 20, { size: 9, color: COLORS.cut, alpha: 0.6 + 0.4 * k });
  }

  // --- ink ---------------------------------------------------------------

  /** The gesture being drawn, and recent ones fading out. */
  private drawInk(now: number): void {
    const { ctx, ui } = this;
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1.8;
    ui.fades = ui.fades.filter((f) => now - f.t0 < FADE_MS);
    for (const f of ui.fades) {
      ctx.beginPath();
      tracePts(ctx, f.pts);
      ctx.globalAlpha = 0.7 * (1 - (now - f.t0) / FADE_MS);
      ctx.stroke();
    }
    if (ui.ink) {
      ctx.beginPath();
      tracePts(ctx, ui.ink.pts);
      ctx.globalAlpha = 0.85;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawFlashes(now: number): void {
    const { ctx, ui } = this;
    ui.flashes = ui.flashes.filter((f) => now - f.t0 < FLASH_MS);
    for (const f of ui.flashes) {
      const k = 1 - (now - f.t0) / FLASH_MS;
      ctx.beginPath();
      ctx.moveTo(f.a.x, f.a.y);
      ctx.lineTo(f.b.x, f.b.y);
      ctx.strokeStyle = COLORS.cut;
      ctx.globalAlpha = k;
      ctx.lineWidth = 1.5 + 3 * k;
      ctx.stroke();
      if (f.label) {
        this.text(f.label, (f.a.x + f.b.x) / 2, (f.a.y + f.b.y) / 2 - 14, { size: 10, color: COLORS.cut });
      }
      ctx.globalAlpha = 1;
    }
  }

  // --- popups ------------------------------------------------------------

  /** The picker: petals unfurl from the tapped point; on closing, the unchosen ones fade. */
  private drawPicker(now: number): void {
    const { ctx, ui } = this;

    const out = ui.pickerOut;
    if (out) {
      const t = (now - out.t0) / FURL_MS;
      if (t >= 1) ui.pickerOut = null;
      else {
        const at = toScreen(ui.cam, out);
        for (const petal of bloomLayout(at, ui.view, out.types).petals) {
          if (petal.type === out.picked) continue;
          // Drift a little way back toward the centre while fading.
          const x = petal.x + (at.x - petal.x) * 0.3 * t;
          const y = petal.y + (at.y - petal.y) * 0.3 * t;
          this.drawPetal(petal.type, x, y, PETAL_R * (1 - 0.3 * t), 1 - t, false);
        }
      }
    }

    if (!ui.picker) return;
    const open = toScreen(ui.cam, ui.picker);
    const L = bloomLayout(open, ui.view, ui.picker.types);
    const age = now - ui.picker.t0;

    // Where the chosen node will land.
    ctx.beginPath();
    ctx.arc(open.x, open.y, NODE_R * ui.cam.k, 0, TAU);
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = COLORS.dim;
    ctx.globalAlpha = Math.min(1, age / UNFURL_MS);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    L.petals.forEach((petal, i) => {
      const t = Math.min(1, Math.max(0, (age - i * UNFURL_STAGGER_MS) / UNFURL_MS));
      if (t <= 0) return;
      const k = easeOutBack(t);
      const x = open.x + (petal.x - open.x) * k;
      const y = open.y + (petal.y - open.y) * k;
      const hot = ui.hover?.kind === 'tile' && ui.hover.type === petal.type;
      const fresh = ui.fresh.has(petal.type);
      if (fresh) {
        // Just unlocked: a slow gold halo until it is first used.
        ctx.beginPath();
        ctx.arc(x, y, PETAL_R + 5 + 1.5 * Math.sin(now / 260), 0, TAU);
        ctx.strokeStyle = COLORS.mod;
        ctx.globalAlpha = t * (0.55 + 0.25 * Math.sin(now / 260));
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      this.drawPetal(petal.type, x, y, PETAL_R * (0.35 + 0.65 * t) + (hot ? 3 : 0), Math.min(1, t * 1.6), hot);

      // Labels sit outside the ring and arrive once the petal has.
      if (t < 0.7) return;
      const lr = PETAL_R + 11;
      const cos = Math.cos(petal.angle);
      const align: CanvasTextAlign = cos > 0.3 ? 'left' : cos < -0.3 ? 'right' : 'center';
      const dy = align === 'center' ? Math.sign(Math.sin(petal.angle)) * 4 : 0;
      this.text(SPECS[petal.type].short, petal.x + cos * lr, petal.y + Math.sin(petal.angle) * lr + dy, {
        size: 10,
        color: hot ? familyColor(petal.type) : fresh ? COLORS.mod : COLORS.dim,
        align,
        alpha: (t - 0.7) / 0.3,
      });
    });
  }

  private drawPetal(type: NodeType, x: number, y: number, r: number, alpha: number, hot: boolean): void {
    const { ctx } = this;
    const color = familyColor(type);
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = hot ? COLORS.raised : COLORS.bg;
    ctx.fill();
    ctx.strokeStyle = hot ? color : COLORS.dim;
    ctx.lineWidth = hot ? 1.8 : 1.2;
    ctx.stroke();
    drawGlyph(ctx, type, x, y, color, (r / NODE_R) * 0.95);
    ctx.globalAlpha = 1;
  }

  private drawInspector(patch: Patch): void {
    const { ctx, ui } = this;
    const sel = ui.inspector;
    if (!sel) return;
    const entity = findEntity(patch, sel.kind, sel.id);
    if (!entity) return;
    const L = inspectorLayout(entity, ui.view, toScreen(ui.cam, entity), ui.cam.k, sel, { key: patchKey(patch), scale: patchScale(patch) });
    sel.scroll = Math.min(sel.scroll, L.maxScroll);

    this.panel(L.x, L.y, L.w, L.h);
    this.text(L.title, L.x + 12, L.y + L.headH / 2 + 1, { size: 10, color: COLORS.line, align: 'left', spacing: 1.5 });
    if (L.expand) {
      const hot = ui.hover?.kind === 'expand';
      this.text('expand', L.expand.x + L.expand.w - 12, L.y + L.headH / 2 + 1, {
        size: 10,
        color: hot ? COLORS.audio : COLORS.dim,
        align: 'right',
      });
    }
    ctx.fillStyle = COLORS.faint;
    ctx.fillRect(L.x + 1, L.y + L.headH - 0.5, L.w - 2, 1);

    // Rows scroll under the header; anything outside the body is clipped away.
    ctx.save();
    ctx.beginPath();
    ctx.rect(L.body.x, L.body.y, L.body.w, L.body.h - 4);
    ctx.clip();
    L.rows.forEach((row, i) => {
      if (row.y + row.h < L.body.y || row.y > L.body.y + L.body.h) return;
      const focused = sel.focus === i;
      const hot =
        focused ||
        (ui.hover?.kind === 'row' && ui.hover.index === i) ||
        (row.kind === 'param' && ui.sweep?.id === row.nodeId && ui.sweep.key === row.spec.key);
      if (row.kind === 'steps') {
        this.drawSteps(L, row);
        return;
      }
      if (row.kind === 'curve') {
        this.drawCurve(L, row);
        return;
      }
      if (hot || (row.kind === 'member' && row.open)) {
        ctx.fillStyle = COLORS.faint;
        ctx.globalAlpha = hot ? 0.85 : 0.45;
        ctx.fillRect(L.x + 1, row.y, L.w - 2, row.h);
        ctx.globalAlpha = 1;
      }
      const mid = row.y + row.h / 2 - 1;
      if (focused) {
        // The keyboard is here.
        ctx.fillStyle = COLORS.mod;
        ctx.fillRect(L.x + 1, row.y + 4, 2, row.h - 8);
      }
      if (row.kind === 'member') {
        const color = familyColor(row.type);
        drawGlyph(ctx, row.type, L.x + 22, mid + 1, color, 0.6);
        this.text(row.label, L.x + 42, mid + 1, { size: 10, color: row.open || hot ? COLORS.line : COLORS.dim, align: 'left', spacing: 1 });
        this.text(row.open ? '–' : '+', L.x + L.w - 14, mid + 1, { size: 11, color: COLORS.dim, align: 'right' });
        return;
      }
      if (row.kind === 'action') {
        this.text(row.label, L.x + L.w / 2, mid + 1, { size: 11, color: hot ? COLORS.mod : COLORS.dim });
        return;
      }
      if (row.kind === 'scale') {
        this.text('scale', L.x + 12, mid + 1, { size: 10, color: hot ? COLORS.line : COLORS.dim, align: 'left' });
        this.text(SCALES[row.scale].label, L.x + L.w - 12, mid + 1, { size: 10, color: COLORS.line, align: 'right' });
        return;
      }
      if (row.kind === 'key') {
        this.text('key', L.x + 12, mid + 1, { size: 10, color: hot ? COLORS.line : COLORS.dim, align: 'left' });
        this.text(KEY_NAMES[row.key], L.x + L.w - 12, mid + 1, { size: 10, color: COLORS.line, align: 'right' });
        return;
      }
      if (row.kind === 'toggle') {
        this.text(row.label, L.x + 12, mid + 1, { size: 10, color: hot ? COLORS.line : COLORS.dim, align: 'left' });
        this.drawSwitch(L.x + L.w - 12 - 26, mid + 1, row.on);
        return;
      }
      const free = nodeById(patch, row.nodeId)?.free === true;
      this.text(row.spec.key, L.x + 12, mid, { size: 11, color: COLORS.dim, align: 'left' });
      this.text(formatParam(row.spec, row.value, free), L.x + L.w - 12, mid, { size: 12, color: COLORS.line, align: 'right' });
      // A hairline shows where the value sits on its range.
      const tx = L.x + 12;
      const tw = L.w - 24;
      const ty = row.y + row.h - 5;
      ctx.fillStyle = COLORS.faint;
      ctx.fillRect(tx, ty, tw, 1);
      ctx.fillStyle = hot ? COLORS.audio : COLORS.dim;
      ctx.fillRect(tx, ty - 0.5, tw * paramFraction(row.spec, row.value), 2);
    });
    ctx.restore();

    if (L.maxScroll > 0) {
      // A thumb on the right edge shows there is more, and where you are in it.
      const track = L.body.h - 12;
      const thumb = Math.max(24, (track * L.body.h) / (L.body.h + L.maxScroll));
      ctx.fillStyle = COLORS.dim;
      ctx.fillRect(L.x + L.w - 4, L.body.y + 4 + (track - thumb) * (sel.scroll / L.maxScroll), 2, thumb);
    }
  }

  /** A small on/off switch, 26 by 14, its left edge at x and centred on y. */
  private drawSwitch(x: number, y: number, on: boolean): void {
    const { ctx } = this;
    roundRect(ctx, x, y - 7, 26, 14, 7);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();
    ctx.strokeStyle = on ? COLORS.mod : COLORS.faint;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(on ? x + 19 : x + 7, y, 4.5, 0, TAU);
    ctx.fillStyle = on ? COLORS.mod : COLORS.dim;
    ctx.fill();
  }

  /** A melody: one column per step, its height the note. The step sounding now is lit. */
  private drawSteps(L: InspectorLayout, row: Extract<InspectorRow, { kind: 'steps' }>): void {
    const { ctx } = this;
    const g = stepsGrid(L, row);
    const playing = this.engine.running
      ? ((Math.floor(this.engine.time * row.rate) % row.length) + row.length) % row.length
      : -1;

    // Faint lines at the root and each octave, so heights read as notes.
    ctx.fillStyle = COLORS.faint;
    const octave = row.max / 2;
    for (const degree of [0, octave, row.max]) ctx.fillRect(g.x, g.y + g.h * (1 - degree / row.max) - 0.5, g.w, 1);

    for (let i = 0; i < row.length; i++) {
      const x = g.x + i * g.cell;
      const y = g.y + g.h * (1 - row.steps[i] / row.max);
      const on = i === playing;
      // A stem down to the floor and a bar at the note.
      ctx.fillStyle = COLORS.mod;
      ctx.globalAlpha = on ? 1 : 0.2;
      ctx.fillRect(x + 1, y, Math.max(1, g.cell - 2), g.y + g.h - y + 2);
      ctx.globalAlpha = 1;
      ctx.fillStyle = on ? COLORS.line : COLORS.mod;
      ctx.fillRect(x + 1, y - 1.5, Math.max(1, g.cell - 2), 3);
    }
  }

  /** A contour: its shape filled in below, with a line where the loop is playing now. */
  private drawCurve(L: InspectorLayout, row: Extract<InspectorRow, { kind: 'curve' }>): void {
    const { ctx } = this;
    const g = curveGrid(L, row);
    const n = row.curve.length;
    // Points sit in the middle of their slice of the loop, and the shape wraps round.
    const px = (i: number): number => g.x + ((i + 0.5) / n) * g.w;
    const py = (v: number): number => g.y + g.h * (1 - v);
    const edge = (row.curve[0] + row.curve[n - 1]) / 2;
    ctx.fillStyle = COLORS.faint;
    ctx.fillRect(g.x, g.y + g.h - 0.5, g.w, 1);
    ctx.beginPath();
    ctx.moveTo(g.x, g.y + g.h);
    ctx.lineTo(g.x, py(edge));
    for (let i = 0; i < n; i++) ctx.lineTo(px(i), py(row.curve[i]));
    ctx.lineTo(g.x + g.w, py(edge));
    ctx.lineTo(g.x + g.w, g.y + g.h);
    ctx.closePath();
    ctx.fillStyle = COLORS.mod;
    ctx.globalAlpha = 0.2;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(g.x, py(edge));
    for (let i = 0; i < n; i++) ctx.lineTo(px(i), py(row.curve[i]));
    ctx.lineTo(g.x + g.w, py(edge));
    ctx.strokeStyle = COLORS.mod;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (this.engine.running) {
      const phase = (((this.engine.time / row.time) % 1) + 1) % 1;
      ctx.fillStyle = COLORS.line;
      ctx.globalAlpha = 0.7;
      ctx.fillRect(g.x + phase * g.w - 0.5, g.y, 1, g.h);
      ctx.globalAlpha = 1;
    }
  }

  private drawHint(patch: Patch, now: number): void {
    const { ui } = this;
    if (ui.picker || ui.pickerOut || ui.ink || ui.wiring || ui.dragging || ui.inspector) return;
    let hint: string | null = null;
    // While the tour runs its card does the explaining; only the wake-up hint stays.
    if (ui.hints && patch.nodes.length <= 1) hint = 'tap anywhere';
    else if (ui.hints && patch.wires.length === 0) hint = "drag from a node's edge to another node";
    else if (patch.wires.length > 0 && !this.engine.running) hint = 'tap anywhere to wake the sound';
    if (!hint) return;
    const alpha = 0.42 + 0.14 * Math.sin(now / 700);
    this.text(hint, 0, ui.view.h / 2 - 40, { size: 12, color: COLORS.line, alpha, spacing: 1 });
  }

  private drawToast(now: number): void {
    const t = this.ui.toast;
    if (!t) return;
    const age = now - t.t0;
    if (age > TOAST_MS) {
      this.ui.toast = null;
      return;
    }
    const alpha = Math.min(1, age / 120, (TOAST_MS - age) / 400);
    this.text(t.text, 0, -this.ui.view.h / 2 + 40, { size: 12, color: COLORS.line, alpha, spacing: 1 });
  }

  // --- helpers -----------------------------------------------------------

  private panel(x: number, y: number, w: number, h: number): void {
    const { ctx } = this;
    roundRect(ctx, x, y, w, h, 10);
    ctx.fillStyle = COLORS.panel;
    ctx.fill();
    ctx.strokeStyle = COLORS.dim;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  private text(
    str: string,
    x: number,
    y: number,
    o: { size: number; color: string; align?: CanvasTextAlign; alpha?: number; spacing?: number },
  ): void {
    const { ctx } = this;
    ctx.font = `${o.size}px ${FONT}`;
    ctx.textAlign = o.align ?? 'center';
    ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${o.spacing ?? 0}px`;
    ctx.fillStyle = o.color;
    const prev = ctx.globalAlpha;
    if (o.alpha !== undefined) ctx.globalAlpha = prev * o.alpha;
    ctx.fillText(str, x, y);
    ctx.globalAlpha = prev;
  }
}

/** Traces a flat x,y list as a smoothed curve into the current path. */
function tracePts(ctx: CanvasRenderingContext2D, pts: number[]): void {
  const n = pts.length >> 1;
  if (n === 0) return;
  ctx.moveTo(pts[0], pts[1]);
  if (n === 1) {
    ctx.lineTo(pts[0] + 0.01, pts[1]);
    return;
  }
  for (let i = 1; i < n - 1; i++) {
    const mx = (pts[2 * i] + pts[2 * i + 2]) / 2;
    const my = (pts[2 * i + 1] + pts[2 * i + 3]) / 2;
    ctx.quadraticCurveTo(pts[2 * i], pts[2 * i + 1], mx, my);
  }
  ctx.lineTo(pts[2 * n - 2], pts[2 * n - 1]);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

/** Overshoots slightly before settling, so petals arrive with a little spring. */
function easeOutBack(t: number): number {
  const c = 1.4;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
}
