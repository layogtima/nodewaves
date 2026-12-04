import { describe, expect, it } from 'vitest';
import { contrast, THEMES } from '../src/themes';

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
});
