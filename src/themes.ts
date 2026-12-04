// Colour themes. Each is a four-colour palette mapped onto the roles the
// canvas draws with: background, structure (grid and hairlines), sound wires,
// control wires, and text and outlines. Where a palette has no colour dark (or
// light) enough for a role, the role is mixed from the palette's own colours.

import { COLORS } from './render';

export interface Theme {
  id: string;
  name: string;
  /** The palette as given, for the swatch. */
  swatch: [string, string, string, string];
  bg: string;
  /** Grid, hairlines, quiet structure. */
  faint: string;
  /** Sound. */
  audio: string;
  /** Control. */
  mod: string;
  /** Text and outlines. */
  line: string;
  light?: boolean;
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const hex = (c: [number, number, number]): string =>
  '#' + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');

/** `a` moved toward `b` by `t`. */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return hex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

const rgba = (c: string, a: number): string => {
  const [r, g, b] = rgb(c);
  return `rgba(${r},${g},${b},${a})`;
};

const K = '#000000';
const W = '#ffffff';

export const THEMES: Theme[] = [
  { id: 'night', name: 'night', swatch: ['#1E104E', '#452E5A', '#FF653F', '#FFC85C'], bg: '#1E104E', faint: '#452E5A', audio: '#FF653F', mod: '#FFC85C', line: '#FFE4AE' },
  { id: 'spiced-chai', name: 'spiced chai', light: true, swatch: ['#FDFBD4', '#D47E30', '#8D5A2B', '#825E34'], bg: '#FDFBD4', faint: mix('#FDFBD4', '#8D5A2B', 0.3), audio: mix('#D47E30', K, 0.1), mod: '#825E34', line: mix('#8D5A2B', K, 0.55) },
  { id: 'tuscan-sunset', name: 'tuscan sunset', swatch: ['#E35336', '#FFD3AC', '#9988A1', '#8A2B0E'], bg: mix('#8A2B0E', K, 0.66), faint: mix('#8A2B0E', K, 0.2), audio: '#E35336', mod: '#9988A1', line: '#FFD3AC' },
  { id: 'freshly-squeezed', name: 'freshly squeezed', swatch: ['#FFBF00', '#F2CF7E', '#FFE642', '#FF7900'], bg: mix('#FF7900', K, 0.86), faint: mix('#FF7900', K, 0.62), audio: '#FF7900', mod: '#FFE642', line: '#F2CF7E' },
  { id: 'retro-sunset', name: 'retro sunset', swatch: ['#BE5103', '#FFCE1B', '#069494', '#B7410E'], bg: mix('#069494', K, 0.82), faint: mix('#069494', K, 0.45), audio: mix('#BE5103', W, 0.14), mod: '#FFCE1B', line: mix('#FFCE1B', W, 0.6) },
  { id: 'electric-kiwi', name: 'electric kiwi', swatch: ['#CCFF00', '#FFFF00', '#DFFF00', '#000000'], bg: '#000000', faint: mix('#CCFF00', K, 0.74), audio: '#CCFF00', mod: '#FFFF00', line: mix('#DFFF00', W, 0.55) },
  { id: 'salt-and-pepper', name: 'salt and pepper', swatch: ['#FFFFFF', '#D4D4D4', '#B3B3B3', '#2B2B2B'], bg: mix('#2B2B2B', K, 0.3), faint: mix('#2B2B2B', '#B3B3B3', 0.22), audio: '#FFFFFF', mod: '#B3B3B3', line: '#D4D4D4' },
  { id: 'night-sands', name: 'night sands', swatch: ['#CBBD93', '#FAE8B4', '#80775C', '#574A24'], bg: mix('#574A24', K, 0.62), faint: '#574A24', audio: '#FAE8B4', mod: mix('#80775C', '#CBBD93', 0.45), line: '#CBBD93' },
  { id: 'breakfast-tea', name: 'breakfast tea', swatch: ['#FFD3AC', '#CCBEB1', '#664C36', '#331C08'], bg: '#331C08', faint: '#664C36', audio: '#FFD3AC', mod: '#CCBEB1', line: mix('#FFD3AC', W, 0.45) },
  { id: 'island-oasis', name: 'island oasis', swatch: ['#CCFF00', '#FFF37E', '#9DE05A', '#FFAE25'], bg: mix('#9DE05A', K, 0.86), faint: mix('#9DE05A', K, 0.6), audio: '#FFAE25', mod: '#CCFF00', line: '#FFF37E' },
  { id: 'harvest-moon', name: 'harvest moon', swatch: ['#800020', '#FFCE1B', '#A52A2A', '#BE5103'], bg: mix('#800020', K, 0.64), faint: mix('#800020', K, 0.12), audio: mix('#BE5103', W, 0.12), mod: '#FFCE1B', line: mix('#FFCE1B', W, 0.6) },
  { id: 'blue-eclipse', name: 'blue eclipse', swatch: ['#272757', '#8686AC', '#505081', '#0F0E47'], bg: '#0F0E47', faint: mix('#272757', '#505081', 0.5), audio: mix('#8686AC', W, 0.35), mod: '#8686AC', line: mix('#8686AC', W, 0.72) },
  { id: 'mossy-hollow', name: 'mossy hollow', swatch: ['#636B2F', '#BAC095', '#D4DE95', '#3D4127'], bg: mix('#3D4127', K, 0.45), faint: mix('#3D4127', '#636B2F', 0.5), audio: '#D4DE95', mod: mix('#636B2F', '#BAC095', 0.55), line: mix('#D4DE95', W, 0.5) },
  { id: 'green-juice', name: 'green juice', swatch: ['#4CBB17', '#48872B', '#39542C', '#293325'], bg: mix('#293325', K, 0.35), faint: '#39542C', audio: '#4CBB17', mod: mix('#48872B', W, 0.32), line: mix('#4CBB17', W, 0.72) },
  { id: 'chili-spice', name: 'chili spice', swatch: ['#CD1C18', '#FFA896', '#9B1313', '#38000A'], bg: '#38000A', faint: mix('#9B1313', '#38000A', 0.45), audio: mix('#CD1C18', W, 0.2), mod: '#FFA896', line: mix('#FFA896', W, 0.6) },
  { id: 'chocolate-truffle', name: 'chocolate truffle', swatch: ['#713600', '#C05800', '#FDFBD4', '#38240D'], bg: mix('#38240D', K, 0.35), faint: mix('#713600', '#38240D', 0.4), audio: mix('#C05800', W, 0.14), mod: mix('#FDFBD4', '#C05800', 0.35), line: '#FDFBD4' },
  { id: 'burnt-sienna', name: 'burnt sienna', light: true, swatch: ['#E35336', '#F5F5DC', '#F4A460', '#A0522D'], bg: '#F5F5DC', faint: mix('#F5F5DC', '#A0522D', 0.28), audio: '#E35336', mod: '#A0522D', line: mix('#A0522D', K, 0.55) },
  { id: 'hydrangea', name: 'hydrangea', swatch: ['#FF8DA1', '#FFC2BA', '#FF9CE9', '#AD56C4'], bg: mix('#AD56C4', K, 0.82), faint: mix('#AD56C4', K, 0.5), audio: '#FF8DA1', mod: '#FF9CE9', line: '#FFC2BA' },
];

export const DEFAULT_THEME = 'night';

export function themeById(id: string): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** Repaints everything: the canvas's colours, the page's CSS variables, and the browser chrome. */
export function applyTheme(theme: Theme): void {
  const panelBase = mix(theme.bg, theme.faint, 0.25);
  Object.assign(COLORS, {
    bg: theme.bg,
    line: theme.line,
    dim: rgba(theme.line, theme.light ? 0.62 : 0.55),
    faint: theme.faint,
    audio: theme.audio,
    mod: theme.mod,
    cut: theme.audio,
    panel: rgba(panelBase, 0.97),
    raised: mix(theme.bg, theme.faint, 0.4),
  });
  const root = document.documentElement.style;
  root.setProperty('--bg', theme.bg);
  root.setProperty('--plum', theme.faint);
  root.setProperty('--line', theme.line);
  root.setProperty('--dim', COLORS.dim);
  root.setProperty('--audio', theme.audio);
  root.setProperty('--mod', theme.mod);
  root.setProperty('--cut', theme.audio);
  root.setProperty('--panel', panelBase);
  root.setProperty('color-scheme', theme.light ? 'light' : 'dark');
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme.bg);
}

/** WCAG contrast ratio between two colours, for checking that every theme stays readable. */
export function contrast(a: string, b: string): number {
  const lum = (c: string): number => {
    const [r, g, bl] = rgb(c).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
