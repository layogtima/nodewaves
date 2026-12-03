import { validatePatch, type Patch } from './model';

const KEY = 'nodewaves.patch.v1';

export function loadLocal(): Patch | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? validatePatch(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveLocal(patch: Patch): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(patch));
  } catch {
    // Storage full or blocked (private mode): the patch still lives in memory.
  }
}

/** Downloads the patch as a JSON file. */
export function download(patch: Patch): void {
  const blob = new Blob([JSON.stringify(patch, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
  a.href = url;
  a.download = `patch-${stamp}.nodewaves.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Loads a patch from a file dropped anywhere on the window. */
export function installDrop(onPatch: (patch: Patch) => void, onError: (message: string) => void): void {
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    file
      .text()
      .then((text) => onPatch(validatePatch(JSON.parse(text))))
      .catch(() => onError('not a nodewaves patch'));
  });
}
