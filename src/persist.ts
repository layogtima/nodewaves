import { validatePatch, type Patch } from './model';

/** A patch name as a safe file name. */
export function fileStem(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patch';
}

/** Hands a file to the browser to save. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads the patch as a JSON file. */
export function download(patch: Patch, name: string): void {
  saveBlob(new Blob([JSON.stringify(patch, null, 2)], { type: 'application/json' }), `${fileStem(name)}.nodewaves.json`);
}

const AUDIO_EXT = /\.(mp3|wav|wave|ogg|oga|opus|m4a|aac|flac|aif|aiff|webm)$/i;

/** True for a sound file (by type, or by name when the browser gives no type). */
export function isAudioFile(file: { name: string; type: string }): boolean {
  return file.type.startsWith('audio/') || AUDIO_EXT.test(file.name);
}

/** A sound file's name without its extension, for naming its trace. */
export function soundName(fileName: string): string {
  return fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim() || 'sound';
}

/** The name a patch file suggests: its file name without the extensions. */
export function nameFromFile(fileName: string): string {
  return fileName.replace(/(\.nodewaves)?\.json$/i, '').replace(/[-_]+/g, ' ').trim();
}

/** Reads a patch file; rejects if it is not one. */
export async function readPatchFile(file: File): Promise<Patch> {
  return validatePatch(JSON.parse(await file.text()));
}

/** Loads a patch, or traces a sound, from a file dropped anywhere on the window. */
export function installDrop(
  onPatch: (patch: Patch, name: string) => void,
  onError: (message: string) => void,
  onAudio: (file: File) => void,
): void {
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    if (isAudioFile(file)) {
      onAudio(file);
      return;
    }
    readPatchFile(file)
      .then((patch) => onPatch(patch, nameFromFile(file.name)))
      .catch(() => onError('not a nodewaves patch'));
  });
}
