import type { NodeType } from './model';

const NOISE_Y = [0, -6, 4, -9, 7, -3, 9, -7, 2, -5, 6, -2, 0];

/**
 * Traces a node type's glyph into the current path, centred on the origin in a
 * roughly 26 x 20 box. The caller translates, scales and strokes.
 */
function trace(ctx: CanvasRenderingContext2D, type: NodeType): void {
  switch (type) {
    case 'sine': {
      ctx.moveTo(-13, 0);
      for (let i = 1; i <= 26; i++) ctx.lineTo(-13 + i, -Math.sin((i / 26) * Math.PI * 2) * 9);
      break;
    }
    case 'triangle':
      ctx.moveTo(-13, 0);
      ctx.lineTo(-6.5, -9);
      ctx.lineTo(6.5, 9);
      ctx.lineTo(13, 0);
      break;
    case 'saw':
      ctx.moveTo(-13, 9);
      ctx.lineTo(0, -9);
      ctx.lineTo(0, 9);
      ctx.lineTo(13, -9);
      break;
    case 'square':
      ctx.moveTo(-13, 9);
      ctx.lineTo(-13, -9);
      ctx.lineTo(0, -9);
      ctx.lineTo(0, 9);
      ctx.lineTo(13, 9);
      ctx.lineTo(13, -9);
      break;
    case 'noise':
      NOISE_Y.forEach((y, i) => {
        const x = -13 + (i * 26) / (NOISE_Y.length - 1);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      break;
    case 'pulse':
      // Two beats, each a sharp rise and a curved fall.
      for (const x of [-13, 1]) {
        ctx.moveTo(x, 9);
        ctx.lineTo(x, -9);
        ctx.quadraticCurveTo(x + 2, 7, x + 12, 9);
      }
      break;
    case 'steps':
      // A staircase of held notes.
      ctx.moveTo(-13, 5);
      ctx.lineTo(-6, 5);
      ctx.lineTo(-6, -2);
      ctx.lineTo(0, -2);
      ctx.lineTo(0, -9);
      ctx.lineTo(7, -9);
      ctx.lineTo(7, 9);
      ctx.lineTo(13, 9);
      break;
    case 'contour':
      // A hand-drawn rise and fall.
      ctx.moveTo(-13, 8);
      ctx.bezierCurveTo(-8, 8, -7, -9, -1, -9);
      ctx.bezierCurveTo(4, -9, 4, 3, 8, 3);
      ctx.quadraticCurveTo(11, 3, 13, 8);
      break;
    case 'drive':
      // A wave with its tops flattened.
      ctx.moveTo(-13, 7);
      ctx.lineTo(-9, -7);
      ctx.lineTo(-2, -7);
      ctx.lineTo(2, 7);
      ctx.lineTo(9, 7);
      ctx.lineTo(13, -7);
      break;
    case 'echo':
      // Repeats, each quieter than the last.
      [9, 6, 3.5, 1.5].forEach((h, i) => {
        const x = -10 + i * 7;
        ctx.moveTo(x, -h);
        ctx.lineTo(x, h);
      });
      break;
    case 'space':
      // Ripples spreading from a point.
      ctx.moveTo(2, 0);
      ctx.arc(0, 0, 2, 0, Math.PI * 2);
      for (const r of [7, 12]) {
        for (const start of [-0.6, Math.PI - 0.6]) {
          ctx.moveTo(Math.cos(start) * r, Math.sin(start) * r);
          ctx.arc(0, 0, r, start, start + 1.2);
        }
      }
      break;
    case 'lowpass':
      ctx.moveTo(-13, -3);
      ctx.lineTo(1, -3);
      ctx.quadraticCurveTo(8, -3, 12, 9);
      break;
    case 'highpass':
      ctx.moveTo(13, -3);
      ctx.lineTo(-1, -3);
      ctx.quadraticCurveTo(-8, -3, -12, 9);
      break;
    case 'bandpass':
      ctx.moveTo(-13, 9);
      ctx.bezierCurveTo(-5, 9, -4, -9, 0, -9);
      ctx.bezierCurveTo(4, -9, 5, 9, 13, 9);
      break;
    case 'output': {
      // A speaker: box, cone, two sound arcs.
      ctx.moveTo(-12, -4);
      ctx.lineTo(-7, -4);
      ctx.lineTo(-1, -10);
      ctx.lineTo(-1, 10);
      ctx.lineTo(-7, 4);
      ctx.lineTo(-12, 4);
      ctx.closePath();
      for (const r of [6, 11]) {
        ctx.moveTo(1 + Math.cos(-0.85) * r, Math.sin(-0.85) * r);
        ctx.arc(1, 0, r, -0.85, 0.85);
      }
      break;
    }
  }
}

export function drawGlyph(
  ctx: CanvasRenderingContext2D,
  type: NodeType,
  x: number,
  y: number,
  color: string,
  scale = 1,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  trace(ctx, type);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6 / scale;
  ctx.stroke();
  ctx.restore();
}
