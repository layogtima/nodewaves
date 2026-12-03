import { describe, expect, it } from 'vitest';
import {
  classifyStroke,
  isClosed,
  pointInPolygon,
  segmentsIntersect,
  type Segment,
  type Target,
} from '../src/gestures';

/** A hand-drawn-ish circle: `turns` of 1 closes exactly, less stops short, more overshoots. */
function circle(cx: number, cy: number, r: number, turns = 1, steps = 40): number[] {
  const pts: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2 * turns;
    const wobble = 1 + 0.06 * Math.sin(a * 3);
    pts.push(cx + Math.cos(a) * r * wobble, cy + Math.sin(a) * r * wobble);
  }
  return pts;
}

function line(x0: number, y0: number, x1: number, y1: number, steps = 20): number[] {
  const pts: number[] = [];
  for (let i = 0; i <= steps; i++) pts.push(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
  return pts;
}

const node = (id: string, x: number, y: number, groupable = true): Target => ({ id, x, y, groupable });

describe('isClosed', () => {
  it('accepts a full circle', () => {
    expect(isClosed(circle(0, 0, 40))).toBe(true);
  });
  it('accepts a circle that stops a little short', () => {
    expect(isClosed(circle(0, 0, 40, 0.93))).toBe(true);
  });
  it('accepts a circle that overshoots its start', () => {
    expect(isClosed(circle(0, 0, 40, 1.15))).toBe(true);
  });
  it('rejects a half circle', () => {
    expect(isClosed(circle(0, 0, 40, 0.5))).toBe(false);
  });
  it('rejects a straight slash', () => {
    expect(isClosed(line(0, 0, 200, 30))).toBe(false);
  });
  it('rejects a back-and-forth scribble that returns to its start', () => {
    expect(isClosed([...line(0, 0, 200, 40), ...line(200, 40, 0, 2)])).toBe(false);
  });
  it('rejects a tiny loop', () => {
    expect(isClosed(circle(0, 0, 8))).toBe(false);
  });
});

describe('pointInPolygon', () => {
  const square = [0, 0, 100, 0, 100, 100, 0, 100];
  it('finds points inside and outside', () => {
    expect(pointInPolygon(50, 50, square)).toBe(true);
    expect(pointInPolygon(150, 50, square)).toBe(false);
    expect(pointInPolygon(50, -1, square)).toBe(false);
  });
});

describe('segmentsIntersect', () => {
  it('detects a crossing', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true);
  });
  it('ignores segments that do not reach each other', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 1 }, { x: 5, y: 10 })).toBe(false);
  });
});

describe('classifyStroke', () => {
  const wire: Segment = { id: 'w1', a: { x: -100, y: 0 }, b: { x: 100, y: 0 } };

  it('spawns at the centre of an empty loop', () => {
    const g = classifyStroke(circle(300, 200, 40), [node('a', 0, 0)], []);
    expect(g.kind).toBe('spawn');
    if (g.kind === 'spawn') {
      expect(g.x).toBeCloseTo(300, 0);
      expect(g.y).toBeCloseTo(200, -1);
    }
  });

  it('groups two or more nodes inside a loop', () => {
    const targets = [node('a', -30, 0), node('b', 30, 0), node('far', 500, 0)];
    expect(classifyStroke(circle(0, 0, 90), targets, [])).toEqual({ kind: 'group', ids: ['a', 'b'] });
  });

  it('leaves the output node out of a group', () => {
    const targets = [node('a', -30, 0), node('b', 30, 0), node('out', 0, 30, false)];
    expect(classifyStroke(circle(0, 0, 90), targets, [])).toEqual({ kind: 'group', ids: ['a', 'b'] });
  });

  it('does nothing for a loop around a single node', () => {
    expect(classifyStroke(circle(0, 0, 60), [node('a', 0, 0)], []).kind).toBe('none');
  });

  it('does nothing for a loop around one node and the output', () => {
    const targets = [node('a', -30, 0), node('out', 30, 0, false)];
    expect(classifyStroke(circle(0, 0, 90), targets, []).kind).toBe('none');
  });

  it('cuts a wire that an open stroke crosses', () => {
    expect(classifyStroke(line(0, -60, 10, 60), [], [wire])).toEqual({ kind: 'cut', ids: ['w1'] });
  });

  it('does nothing for a stroke that misses every wire', () => {
    expect(classifyStroke(line(0, 20, 10, 120), [], [wire]).kind).toBe('none');
  });

  it('does not cut when a loop is drawn over a wire', () => {
    expect(classifyStroke(circle(0, 0, 40), [], [wire]).kind).toBe('spawn');
  });
});
