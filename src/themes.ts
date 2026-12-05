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

function luminance(c: string): number {
  const [r, g, b] = rgb(c).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * A palette colour made just readable on `bg`: pushed further the way it
 * already leans (lighter if it is lighter than the background, darker if
 * darker), only as far as it takes to reach `min` contrast. If that way cannot
 * get there, it goes the other way. Colours that already read are untouched.
 */
export function fit(color: string, bg: string, min: number): string {
  if (contrast(color, bg) >= min) return color;
  const reach = (toward: string): { c: string; t: number } | null => {
    for (let t = 0.04; t <= 1.0001; t += 0.04) {
      const c = mix(color, toward, t);
      if (contrast(c, bg) >= min) return { c, t };
    }
    return null;
  };
  const lighter = luminance(color) >= luminance(bg);
  const first = reach(lighter ? W : K);
  if (first) return first.c;
  return reach(lighter ? K : W)?.c ?? (lighter ? K : W);
}

/**
 * A theme from palette colours. The background is used as given; text and
 * wires are palette colours, nudged only as much as readability needs.
 */
function theme(
  id: string,
  name: string,
  swatch: Theme['swatch'],
  roles: { bg: string; faint: string; audio: string; mod: string; line: string },
): Theme {
  const { bg } = roles;
  return {
    id,
    name,
    swatch,
    bg,
    faint: roles.faint,
    audio: fit(roles.audio, bg, 3.2),
    mod: fit(roles.mod, bg, 3.2),
    line: fit(roles.line, bg, 4.8),
    light: luminance(bg) > 0.3,
  };
}

export const THEMES: Theme[] = [
  theme('night', 'night', ['#1E104E', '#452E5A', '#FF653F', '#FFC85C'], { bg: '#1E104E', faint: '#452E5A', audio: '#FF653F', mod: '#FFC85C', line: '#FFE4AE' }),
  theme('spiced-chai', 'spiced chai', ['#FDFBD4', '#D47E30', '#8D5A2B', '#825E34'], { bg: '#FDFBD4', faint: mix('#FDFBD4', '#D47E30', 0.3), audio: '#D47E30', mod: '#825E34', line: '#8D5A2B' }),
  theme('tuscan-sunset', 'tuscan sunset', ['#E35336', '#FFD3AC', '#9988A1', '#8A2B0E'], { bg: '#8A2B0E', faint: mix('#8A2B0E', '#E35336', 0.45), audio: '#FFD3AC', mod: '#9988A1', line: mix('#FFD3AC', W, 0.4) }),
  theme('freshly-squeezed', 'freshly squeezed', ['#FFBF00', '#F2CF7E', '#FFE642', '#FF7900'], { bg: '#FFBF00', faint: '#F2CF7E', audio: '#FF7900', mod: '#FFE642', line: '#FF7900' }),
  theme('retro-sunset', 'retro sunset', ['#BE5103', '#FFCE1B', '#069494', '#B7410E'], { bg: '#BE5103', faint: '#B7410E', audio: '#FFCE1B', mod: '#069494', line: mix('#FFCE1B', W, 0.55) }),
  theme('electric-kiwi', 'electric kiwi', ['#CCFF00', '#FFFF00', '#DFFF00', '#000000'], { bg: '#CCFF00', faint: mix('#CCFF00', K, 0.12), audio: '#000000', mod: mix('#DFFF00', K, 0.55), line: '#000000' }),
  theme('salt-and-pepper', 'salt and pepper', ['#FFFFFF', '#D4D4D4', '#B3B3B3', '#2B2B2B'], { bg: '#FFFFFF', faint: '#D4D4D4', audio: '#2B2B2B', mod: '#B3B3B3', line: '#2B2B2B' }),
  theme('night-sands', 'night sands', ['#CBBD93', '#FAE8B4', '#80775C', '#574A24'], { bg: '#574A24', faint: '#80775C', audio: '#FAE8B4', mod: '#CBBD93', line: mix('#FAE8B4', W, 0.35) }),
  theme('breakfast-tea', 'breakfast tea', ['#FFD3AC', '#CCBEB1', '#664C36', '#331C08'], { bg: '#664C36', faint: '#331C08', audio: '#FFD3AC', mod: '#CCBEB1', line: mix('#FFD3AC', W, 0.5) }),
  theme('island-oasis', 'island oasis', ['#CCFF00', '#FFF37E', '#9DE05A', '#FFAE25'], { bg: '#FFF37E', faint: '#9DE05A', audio: '#FFAE25', mod: '#9DE05A', line: '#9DE05A' }),
  theme('harvest-moon', 'harvest moon', ['#800020', '#FFCE1B', '#A52A2A', '#BE5103'], { bg: '#800020', faint: '#A52A2A', audio: '#BE5103', mod: '#FFCE1B', line: mix('#FFCE1B', W, 0.55) }),
  theme('blue-eclipse', 'blue eclipse', ['#272757', '#8686AC', '#505081', '#0F0E47'], { bg: '#272757', faint: '#0F0E47', audio: '#8686AC', mod: '#505081', line: mix('#8686AC', W, 0.65) }),
  theme('mossy-hollow', 'mossy hollow', ['#636B2F', '#BAC095', '#D4DE95', '#3D4127'], { bg: '#636B2F', faint: '#3D4127', audio: '#D4DE95', mod: '#BAC095', line: mix('#D4DE95', W, 0.5) }),
  theme('green-juice', 'green juice', ['#4CBB17', '#48872B', '#39542C', '#293325'], { bg: '#39542C', faint: '#293325', audio: '#4CBB17', mod: '#48872B', line: mix('#4CBB17', W, 0.7) }),
  theme('chili-spice', 'chili spice', ['#CD1C18', '#FFA896', '#9B1313', '#38000A'], { bg: '#CD1C18', faint: '#9B1313', audio: '#FFA896', mod: '#38000A', line: mix('#FFA896', W, 0.6) }),
  theme('chocolate-truffle', 'chocolate truffle', ['#713600', '#C05800', '#FDFBD4', '#38240D'], { bg: '#713600', faint: '#38240D', audio: '#C05800', mod: '#FDFBD4', line: '#FDFBD4' }),
  theme('burnt-sienna', 'burnt sienna', ['#E35336', '#F5F5DC', '#F4A460', '#A0522D'], { bg: '#F4A460', faint: mix('#F4A460', '#A0522D', 0.3), audio: '#E35336', mod: '#A0522D', line: '#A0522D' }),
  theme('hydrangea', 'hydrangea', ['#FF8DA1', '#FFC2BA', '#FF9CE9', '#AD56C4'], { bg: '#AD56C4', faint: mix('#AD56C4', '#FF9CE9', 0.3), audio: '#FF9CE9', mod: '#FFC2BA', line: mix('#FFC2BA', W, 0.55) }),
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
