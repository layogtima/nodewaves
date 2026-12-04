import { validatePatch, type Patch } from './model';

/** A patch name as a safe file name. */
function fileStem(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patch';
}

/** Downloads the patch as a JSON file. */
export function download(patch: Patch, name: string): void {
  const blob = new Blob([JSON.stringify(patch, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileStem(name)}.nodewaves.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The name a patch file suggests: its file name without the extensions. */
export function nameFromFile(fileName: string): string {
  return fileName.replace(/(\.nodewaves)?\.json$/i, '').replace(/[-_]+/g, ' ').trim();
}

/** Reads a patch file; rejects if it is not one. */
export async function readPatchFile(file: File): Promise<Patch> {
  return validatePatch(JSON.parse(await file.text()));
}

/** Loads a patch from a file dropped anywhere on the window. */
export function installDrop(onPatch: (patch: Patch, name: string) => void, onError: (message: string) => void): void {
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    readPatchFile(file)
      .then((patch) => onPatch(patch, nameFromFile(file.name)))
      .catch(() => onError('not a nodewaves patch'));
  });
}
