// Little looping scenes for the tour's lesson card, one per lesson. Each shows
// the gesture being asked for, drawn the way the canvas draws: nodes, live
// wires, and a touch cursor. They are drawn live rather than shipped as GIFs,
// so they stay crisp at any pixel density and follow the colour theme.

import { drawGlyph } from './glyphs';
import type { NodeType } from './model';
import { COLORS, familyColor } from './render';

export const DEMO_W = 268;
export const DEMO_H = 92;
/** One loop, in milliseconds. */
const LOOP_MS = 4200;
const R = 14;
const TAU = Math.PI * 2;

type Pt = { x: number; y: number };

/** 0 before a, 1 after b, eased in between. */
function seg(t: number, a: number, b: number): number {
  const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return k * k * (3 - 2 * k);
}
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const lerpPt = (a: Pt, b: Pt, k: number): Pt => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });

class Painter {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    private now: number,
  ) {}

  node(p: Pt, type: NodeType, o: { alpha?: number; scale?: number; glow?: number; rings?: number; count?: string } = {}): void {
    const { ctx } = this;
    const r = R * (o.scale ?? 1);
    if (r <= 0.2) return;
    ctx.globalAlpha = o.alpha ?? 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();
    if (o.glow) {
      ctx.fillStyle = type === 'output' ? COLORS.audio : familyColor(type);
      ctx.globalAlpha = (o.alpha ?? 1) * 0.3 * o.glow;
      ctx.fill();
      ctx.globalAlpha = o.alpha ?? 1;
    }
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    if (o.rings) {
      for (let i = 1; i <= o.rings; i++) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r - i * 3.6, 0, TAU);
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
      if (o.count) this.label(o.count, p.x, p.y + 0.5, COLORS.line, 7);
    } else {
      drawGlyph(ctx, type, p.x, p.y, type === 'output' ? COLORS.line : familyColor(type), 0.46 * (o.scale ?? 1));
    }
    ctx.globalAlpha = 1;
  }

  /** A wire, optionally carrying a wave: `f` cycles across it, `amp` px tall, scrolling with time. */
  wire(a: Pt, b: Pt, color: string, o: { f?: number; amp?: number | ((s: number) => number); upto?: number; dashed?: boolean; alpha?: number; fm?: number } = {}): void {
    const { ctx } = this;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const start = R + 1;
    // `upto` draws only part of the wire, for one that is still being laid.
    const stop = start + (len - 2 * R - 2) * Math.min(1, o.upto ?? 1);
    ctx.globalAlpha = o.alpha ?? 1;
    ctx.beginPath();
    const phase = this.now / 260;
    for (let s = start; s <= stop; s += 1.5) {
      const u = (s - start) / Math.max(1, len - 2 * R - 2);
      const taper = Math.min(1, (s - start) / 10, (len - R - 1 - s) / 10);
      const amp = typeof o.amp === 'function' ? o.amp(u) : (o.amp ?? 0);
      const f = o.f ?? 0;
      const wob = o.fm ? Math.sin(u * TAU * 2 + phase * 0.7) * o.fm : 0;
      const d = f ? Math.sin(u * TAU * f + phase * 2 + wob) * amp * Math.max(0, taper) : 0;
      const x = a.x + ux * s - uy * d;
      const y = a.y + uy * s + ux * d;
      if (s === start) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (o.dashed) ctx.setLineDash([4, 4]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  /** A fingertip: a dot, with a halo while pressed. */
  cursor(p: Pt, down: number, alpha = 1): void {
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    if (down > 0) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7 + 4 * down, 0, TAU);
      ctx.fillStyle = COLORS.mod;
      ctx.globalAlpha = alpha * 0.22 * down;
      ctx.fill();
      ctx.globalAlpha = alpha;
    }
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4.2, 0, TAU);
    ctx.fillStyle = COLORS.line;
    ctx.fill();
    ctx.strokeStyle = COLORS.bg;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  port(p: Pt, label: string, color: string, hot: boolean, alpha = 1): void {
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9, 0, TAU);
    ctx.fillStyle = hot ? color : COLORS.bg;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    this.label(label, p.x, p.y + 0.5, hot ? COLORS.bg : color, 5.5);
    ctx.globalAlpha = 1;
  }

  label(text: string, x: number, y: number, color: string, size = 8, align: CanvasTextAlign = 'center'): void {
    const { ctx } = this;
    ctx.font = `${size}px "Zen Dots", ui-monospace, monospace`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  ink(pts: Pt[], alpha = 0.8): void {
    if (pts.length < 2) return;
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

type Scene = (p: Painter, t: number) => void;

const SPEAKER: Pt = { x: 222, y: 50 };

const SCENES: Scene[] = [
  // make a sound: tap, the picker blooms, pick the sine, it lands.
  (p, t) => {
    const at = { x: 112, y: 60 };
    const petal = { x: 112, y: 22 };
    const press1 = seg(t, 0.22, 0.26) * (1 - seg(t, 0.3, 0.34));
    const bloom = seg(t, 0.28, 0.4) * (1 - seg(t, 0.6, 0.62));
    const press2 = seg(t, 0.54, 0.57) * (1 - seg(t, 0.6, 0.64));
    const land = seg(t, 0.6, 0.74);
    p.node(SPEAKER, 'output');
    if (bloom > 0 && land === 0) {
      const ctx = p.ctx;
      ctx.setLineDash([2, 3]);
      ctx.globalAlpha = bloom;
      ctx.beginPath();
      ctx.arc(at.x, at.y, R, 0, TAU);
      ctx.strokeStyle = COLORS.dim;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      p.node(lerpPt(at, petal, bloom), 'sine', { scale: 0.5 + 0.35 * bloom, alpha: bloom });
    }
    if (land > 0) p.node(lerpPt(petal, at, land), 'sine', { scale: 0.85 + 0.15 * land });
    const c = t < 0.4 ? lerpPt({ x: 40, y: 84 }, at, seg(t, 0.04, 0.22)) : t < 0.6 ? lerpPt(at, petal, seg(t, 0.38, 0.52)) : lerpPt(petal, { x: 170, y: 84 }, seg(t, 0.66, 0.86));
    p.cursor(c, Math.max(press1, press2));
  },

  // hear it: drag from the sine's edge to the speaker; the wire comes alive.
  (p, t) => {
    const sine = { x: 46, y: 50 };
    const drag = seg(t, 0.18, 0.5);
    const done = t > 0.54;
    p.node(sine, 'sine', { glow: done ? 0.6 : 0 });
    p.node(SPEAKER, 'output', { glow: done ? 0.4 + 0.3 * Math.sin(t * 40) : 0 });
    const rim = { x: sine.x + R, y: sine.y };
    const end = lerpPt(rim, { x: SPEAKER.x - 22, y: SPEAKER.y }, drag);
    if (!done && t > 0.18) {
      p.wire(sine, end, COLORS.dim, { dashed: true });
      if (drag > 0.6) p.port({ x: SPEAKER.x - 24, y: SPEAKER.y }, 'input', COLORS.audio, drag > 0.95, seg(drag, 0.6, 0.8));
    }
    if (done) p.wire(sine, SPEAKER, COLORS.audio, { f: 5, amp: 5, upto: seg(t, 0.54, 0.62) });
    const c = t < 0.18 ? lerpPt({ x: 70, y: 86 }, rim, seg(t, 0.02, 0.16)) : t < 0.56 ? end : lerpPt(end, { x: 150, y: 86 }, seg(t, 0.6, 0.8));
    p.cursor(c, seg(t, 0.14, 0.18) * (1 - seg(t, 0.52, 0.56)));
  },

  // change the pitch: drag along freq; the wave squeezes and stretches.
  (p, t) => {
    const sine = { x: 40, y: 30 };
    const spk = { x: 228, y: 30 };
    const sweep = Math.sin(seg(t, 0.15, 0.85) * TAU);
    const f = 5 + 3.5 * sweep;
    p.node(sine, 'sine', { glow: 0.5 });
    p.node(spk, 'output');
    p.wire(sine, spk, COLORS.audio, { f, amp: 5 });
    const x0 = 84;
    const x1 = 210;
    const pos = lerp(x0, x1, 0.45 + 0.4 * sweep);
    p.label('freq', 60, 72, COLORS.dim, 7, 'center');
    const ctx = p.ctx;
    ctx.fillStyle = COLORS.faint;
    ctx.fillRect(x0, 72, x1 - x0, 1.2);
    ctx.fillStyle = COLORS.audio;
    ctx.fillRect(x0, 71.4, pos - x0, 2.4);
    const down = seg(t, 0.1, 0.15) * (1 - seg(t, 0.86, 0.9));
    p.cursor(t < 0.12 ? lerpPt({ x: 150, y: 90 }, { x: pos, y: 72 }, seg(t, 0, 0.1)) : { x: pos, y: 72 }, down);
  },

  // wobble: one oscillator into another's freq.
  (p, t) => {
    const mod = { x: 120, y: 18 };
    const car = { x: 40, y: 62 };
    const spk = { x: 222, y: 62 };
    const linked = t > 0.5;
    p.node(car, 'sine', { glow: 0.5 });
    p.node(spk, 'output');
    p.node(mod, 'triangle', { alpha: seg(t, 0, 0.12), glow: linked ? 0.5 : 0 });
    p.wire(car, spk, COLORS.audio, { f: 6, amp: 5, fm: linked ? 4 * seg(t, 0.5, 0.65) : 0 });
    const target = { x: car.x + 16, y: car.y - 24 };
    const drag = seg(t, 0.2, 0.46);
    const rim = { x: mod.x - 12, y: mod.y + 8 };
    const end = lerpPt(rim, target, drag);
    if (!linked && t > 0.2) {
      p.wire(mod, end, COLORS.dim, { dashed: true });
      if (drag > 0.6) p.port(target, 'freq', COLORS.mod, drag > 0.95, seg(drag, 0.6, 0.8));
    }
    if (linked) p.wire(mod, car, COLORS.mod, { f: 2, amp: 3 });
    const c = t < 0.2 ? lerpPt({ x: 180, y: 86 }, rim, seg(t, 0.04, 0.18)) : t < 0.52 ? end : lerpPt(end, { x: 150, y: 88 }, seg(t, 0.56, 0.76));
    p.cursor(c, seg(t, 0.16, 0.2) * (1 - seg(t, 0.47, 0.51)));
  },

  // pluck: a pulse into gain turns the drone into notes.
  (p, t) => {
    const pulse = { x: 40, y: 20 };
    const osc = { x: 40, y: 66 };
    const spk = { x: 222, y: 66 };
    const linked = seg(t, 0.12, 0.3);
    const beat = (t * 4) % 1;
    const env = linked > 0.99 ? Math.exp(-beat * 6) : 1 - linked * 0.9;
    p.node(pulse, 'pulse', { glow: linked > 0.99 ? Math.exp(-beat * 5) : 0 });
    p.node(osc, 'saw', { glow: env * 0.8 });
    p.node(spk, 'output');
    p.wire(pulse, osc, COLORS.mod, { upto: linked, f: 1, amp: 2 });
    // Each pluck travels down the wire: loud at its front, decaying behind.
    const pluck = (u: number): number => {
      const x = (((beat - u * 0.3) % 1) + 1) % 1;
      return Math.exp(-x * 7);
    };
    p.wire(osc, spk, COLORS.audio, { f: 7, amp: (u) => 6 * (linked > 0.99 ? pluck(u) : env) });
  },

  // shape it: a filter rounds off a buzzy saw.
  (p, t) => {
    const osc = { x: 34, y: 50 };
    const flt = { x: 128, y: 50 };
    const drop = seg(t, 0.08, 0.3);
    p.node(osc, 'saw', { glow: 0.5 });
    p.node(SPEAKER, 'output');
    p.node({ x: flt.x, y: lerp(14, flt.y, drop) }, 'lowpass', { alpha: drop });
    if (drop < 1) p.wire(osc, SPEAKER, COLORS.audio, { f: 9, amp: 5, alpha: 1 - drop });
    if (drop > 0) {
      p.wire(osc, flt, COLORS.audio, { f: 9, amp: 5, alpha: drop });
      p.wire(flt, SPEAKER, COLORS.audio, { f: 3, amp: 5, alpha: drop });
    }
  },

  // a melody: steps into freq; the bars play along.
  (p, t) => {
    const steps = { x: 34, y: 24 };
    const osc = { x: 34, y: 68 };
    const spk = { x: 222, y: 68 };
    const tune = [2, 5, 3, 7, 4, 6, 1, 5];
    const i = Math.floor(t * 8) % 8;
    p.node(steps, 'steps', { glow: 0.5 });
    p.node(osc, 'sine', { glow: 0.5 });
    p.node(spk, 'output');
    p.wire(steps, osc, COLORS.mod, {});
    p.wire(osc, spk, COLORS.audio, { f: 3 + tune[i] * 0.9, amp: 5 });
    const ctx = p.ctx;
    tune.forEach((d, k) => {
      const x = 62 + k * 12;
      const y = 40 - d * 4;
      ctx.fillStyle = k === i ? COLORS.mod : COLORS.faint;
      ctx.fillRect(x, y, 9, 42 - y);
      ctx.fillStyle = k === i ? COLORS.line : COLORS.mod;
      ctx.fillRect(x, y - 1, 9, 2);
    });
  },

  // make room: echo repeats each note, fading.
  (p, t) => {
    const osc = { x: 34, y: 50 };
    const echo = { x: 128, y: 50 };
    const beat = (t * 2) % 1;
    const burst = (u: number, delay: number): number => {
      const x = beat - u * 0.18 - delay;
      return x < 0 || x > 0.08 ? 0 : Math.sin((x / 0.08) * Math.PI);
    };
    p.node(osc, 'sine', { glow: Math.exp(-beat * 8) });
    p.node(echo, 'echo', { glow: 0.4 });
    p.node(SPEAKER, 'output');
    p.wire(osc, echo, COLORS.audio, { f: 8, amp: (u) => 6 * burst(u, 0) });
    p.wire(echo, SPEAKER, COLORS.audio, { f: 8, amp: (u) => 6 * burst(u, 0.06) + 4 * burst(u, 0.28) + 2.4 * burst(u, 0.5) });
  },

  // cut: a quick slash across a wire.
  (p, t) => {
    const osc = { x: 40, y: 50 };
    const cut = t > 0.42 && t < 0.84;
    p.node(osc, 'sine', { glow: cut ? 0 : 0.5 });
    p.node(SPEAKER, 'output');
    const back = seg(t, 0.84, 0.94);
    if (!cut) p.wire(osc, SPEAKER, COLORS.audio, { f: 5, amp: 5, alpha: t > 0.84 ? back : 1 });
    if (cut) {
      const k = seg(t, 0.42, 0.6);
      p.wire(osc, { x: lerp(131, 70, k), y: 50 }, COLORS.cut, { alpha: 1 - k });
      p.wire({ x: lerp(131, 190, k), y: 50 }, SPEAKER, COLORS.cut, { alpha: 1 - k });
    }
    const a = { x: 126, y: 16 };
    const b = { x: 136, y: 84 };
    const s = seg(t, 0.3, 0.42);
    if (t > 0.28 && t < 0.62) p.ink([a, lerpPt(a, b, s)], 0.8 * (1 - seg(t, 0.46, 0.62)));
    if (t > 0.84) p.label('undo', 131, 80, COLORS.dim, 7);
    const c = t < 0.3 ? lerpPt({ x: 70, y: 86 }, a, seg(t, 0.05, 0.28)) : t < 0.44 ? lerpPt(a, b, s) : lerpPt(b, { x: 200, y: 88 }, seg(t, 0.46, 0.7));
    p.cursor(c, seg(t, 0.27, 0.3) * (1 - seg(t, 0.42, 0.45)));
  },

  // let go: drag a node onto the X in the corner.
  (p, t) => {
    const home = { x: 80, y: 42 };
    const x = { x: 236, y: 72 };
    const drag = seg(t, 0.2, 0.55);
    const gone = seg(t, 0.58, 0.66);
    const back = seg(t, 0.86, 0.98);
    const at = lerpPt(home, { x: x.x - 4, y: x.y - 4 }, drag);
    const near = seg(drag, 0.7, 1);
    const ctx = p.ctx;
    const xr = 11 * (1 + 0.3 * near) * seg(t, 0.12, 0.2) * (1 - gone * 0.6);
    if (xr > 0.5 && back === 0) {
      ctx.beginPath();
      ctx.arc(x.x, x.y, xr, 0, TAU);
      ctx.fillStyle = near > 0.5 ? COLORS.cut : COLORS.bg;
      ctx.fill();
      ctx.strokeStyle = near > 0 ? COLORS.cut : COLORS.dim;
      ctx.lineWidth = 1;
      ctx.stroke();
      const k = xr * 0.38;
      ctx.beginPath();
      ctx.moveTo(x.x - k, x.y - k);
      ctx.lineTo(x.x + k, x.y + k);
      ctx.moveTo(x.x + k, x.y - k);
      ctx.lineTo(x.x - k, x.y + k);
      ctx.strokeStyle = near > 0.5 ? COLORS.bg : COLORS.line;
      ctx.stroke();
    }
    if (t < 0.66) p.node(at, 'square', { scale: 1 - gone });
    if (back > 0) p.node(home, 'square', { alpha: back });
    const c = t < 0.2 ? lerpPt({ x: 40, y: 86 }, home, seg(t, 0.04, 0.18)) : t < 0.6 ? at : lerpPt(at, { x: 160, y: 86 }, seg(t, 0.62, 0.8));
    p.cursor(c, seg(t, 0.17, 0.2) * (1 - seg(t, 0.56, 0.6)));
  },

  // fold: a loop around nodes folds them into one.
  (p, t) => {
    const nodes: [Pt, NodeType][] = [
      [{ x: 92, y: 28 }, 'sine'],
      [{ x: 130, y: 64 }, 'pulse'],
      [{ x: 168, y: 30 }, 'lowpass'],
    ];
    const centre = { x: 130, y: 46 };
    const draw = seg(t, 0.12, 0.5);
    const merge = seg(t, 0.54, 0.68);
    const back = seg(t, 0.88, 0.98);
    const loop: Pt[] = [];
    for (let k = 0; k <= 48 * draw; k++) {
      const a = -Math.PI * 0.75 + (k / 48) * TAU;
      loop.push({ x: centre.x + Math.cos(a) * 66, y: centre.y + Math.sin(a) * 36 });
    }
    if (t < 0.66) p.ink(loop, 0.8 * (1 - seg(t, 0.52, 0.64)));
    if (merge < 1 || back > 0) {
      for (const [pos, type] of nodes) {
        p.node(back > 0 ? pos : lerpPt(pos, centre, merge), type, { alpha: back > 0 ? back : 1 - merge * 0.9, scale: back > 0 ? 1 : 1 - merge * 0.3 });
      }
    }
    if (merge > 0 && back < 1) p.node(centre, 'sine', { rings: 2, count: '3', alpha: merge * (1 - back), scale: 0.6 + 0.4 * merge });
    const c = draw > 0 && draw < 1 ? loop[loop.length - 1] : t < 0.12 ? lerpPt({ x: 40, y: 86 }, loop[0] ?? centre, seg(t, 0.02, 0.12)) : lerpPt(loop[loop.length - 1] ?? centre, { x: 220, y: 86 }, seg(t, 0.52, 0.72));
    p.cursor(c, seg(t, 0.1, 0.13) * (1 - seg(t, 0.49, 0.52)));
  },

  // keep it: your patches, each one a round node.
  (p, t) => {
    const ctx = p.ctx;
    const orbs = [62, 112, 162, 212];
    orbs.forEach((x, i) => {
      const k = seg(t, 0.08 + i * 0.08, 0.22 + i * 0.08);
      if (k <= 0) return;
      ctx.globalAlpha = k;
      ctx.beginPath();
      ctx.arc(x, 44, 17 * (0.7 + 0.3 * k), 0, TAU);
      ctx.fillStyle = COLORS.bg;
      ctx.fill();
      if (i === 0) ctx.setLineDash([2, 3]);
      ctx.strokeStyle = i === 2 ? COLORS.mod : COLORS.dim;
      ctx.lineWidth = i === 2 ? 1.6 : 1.1;
      ctx.stroke();
      ctx.setLineDash([]);
      if (i === 0) p.label('+', x, 44, COLORS.dim, 11);
      else {
        for (let d = 0; d < 4; d++) {
          ctx.beginPath();
          ctx.arc(x - 8 + d * 5 + ((i * 3 + d) % 3), 40 + ((i + d * 2) % 4) * 3, 1.6, 0, TAU);
          ctx.fillStyle = d % 2 ? COLORS.mod : COLORS.audio;
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    });
    const press = seg(t, 0.62, 0.66) * (1 - seg(t, 0.7, 0.74));
    p.cursor(lerpPt({ x: 120, y: 88 }, { x: 62, y: 44 }, seg(t, 0.4, 0.6)), press);
  },
];

/** Draws one frame of a lesson's scene. Loops seamlessly; fades at the seam. */
export function drawDemo(canvas: HTMLCanvasElement, lesson: number, now: number, still = false): void {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== DEMO_W * dpr) {
    canvas.width = DEMO_W * dpr;
    canvas.height = DEMO_H * dpr;
  }
  const ctx = canvas.getContext('2d');
  const scene = SCENES[lesson];
  if (!ctx || !scene) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, DEMO_W, DEMO_H);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const t = still ? 0.7 : (now % LOOP_MS) / LOOP_MS;
  // Fade in and out at the seam, so the loop never jumps.
  ctx.globalAlpha = 1;
  const edge = still ? 1 : Math.min(1, t / 0.05, (1 - t) / 0.05);
  ctx.save();
  scene(new Painter(ctx, still ? 0 : now), t);
  ctx.restore();
  if (edge < 1) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0,0,0,${1 - edge})`;
    ctx.fillRect(0, 0, DEMO_W, DEMO_H);
    ctx.globalCompositeOperation = 'source-over';
  }
}

export const DEMO_COUNT = SCENES.length;
