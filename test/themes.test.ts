import { describe, expect, it } from 'vitest';
import { contrast, fit, THEMES } from '../src/themes';

describe('themes', () => {
  it('have unique ids', () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
  });
  for (const t of THEMES) {
    it(`${t.name} keeps text and wires readable`, () => {
      expect(contrast(t.line, t.bg), 'text').toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.audio, t.bg), 'sound wires').toBeGreaterThanOrEqual(3);
      expect(contrast(t.mod, t.bg), 'control wires').toBeGreaterThanOrEqual(3);
    });
  }

  it('use the palette colour itself as the background', () => {
    for (const t of THEMES) expect(t.swatch.map((c) => c.toLowerCase())).toContain(t.bg.toLowerCase());
  });
});

describe('fit', () => {
  it('leaves a colour that already reads alone', () => {
    expect(fit('#FFC85C', '#1E104E', 3)).toBe('#FFC85C');
  });
  it('pushes a colour the way it already leans, just far enough', () => {
    const pink = fit('#FF9CE9', '#AD56C4', 3.2);
    expect(contrast(pink, '#AD56C4')).toBeGreaterThanOrEqual(3.2);
    expect(contrast(pink, '#ffffff')).toBeLessThan(contrast('#FF9CE9', '#ffffff')); // lighter, not darker
    const orange = fit('#FF7900', '#FFBF00', 3.2);
    expect(contrast(orange, '#000000')).toBeLessThan(contrast('#FF7900', '#000000')); // darker
  });
});
