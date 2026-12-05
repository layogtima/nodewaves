// Preferences that belong to the person, not the patch. Kept in the browser.

export interface Settings {
  /** Overall loudness, after the patch's own output level. 0..1. */
  volume: number;
  /** Draw each wire as a live waveform. Off draws plain lines, which is lighter on old machines. */
  scopes: boolean;
  /** The dot grid behind the patch. */
  grid: boolean;
  /** The small hints along the bottom of the canvas. */
  hints: boolean;
  /** Colour theme id (see themes.ts). */
  theme: string;
  /** The speaker guard's loudness cap, rumble filter and cut-off. */
  guard: boolean;
  /** What the record button saves. */
  recordFormat: 'mp3' | 'wav';
}

export const DEFAULT_SETTINGS: Settings = { volume: 1, scopes: true, grid: true, hints: true, theme: 'night', guard: true, recordFormat: 'mp3' };

const KEY = 'nodewaves.settings.v1';

export function loadSettings(storage: Storage | null): Settings {
  const s = { ...DEFAULT_SETTINGS };
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return s;
    const v = JSON.parse(raw) as Partial<Record<keyof Settings, unknown>>;
    if (typeof v.volume === 'number' && Number.isFinite(v.volume)) s.volume = Math.min(1, Math.max(0, v.volume));
    for (const key of ['scopes', 'grid', 'hints', 'guard'] as const) if (typeof v[key] === 'boolean') s[key] = v[key];
    if (typeof v.theme === 'string') s.theme = v.theme;
    if (v.recordFormat === 'mp3' || v.recordFormat === 'wav') s.recordFormat = v.recordFormat;
  } catch {
    // Unreadable: defaults.
  }
  return s;
}

export function saveSettings(storage: Storage | null, s: Settings): void {
  try {
    storage?.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage blocked: the settings last for this visit.
  }
}
