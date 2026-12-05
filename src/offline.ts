// Playing a patch silently, faster than real time: the same voices the live
// engine builds, in an OfflineAudioContext. Used to hear a traced sketch while
// tuning it. Noise and rooms are seeded, so the same settings always render
// the same sound and two renders can be compared fairly.

import { buildVoice, WORKLETS, type Voice } from './audio';
import type { Patch } from './model';

let workletUrl: string | null = null;

/** A small repeatable random generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** True where this browser can render offline. */
export function canRenderOffline(): boolean {
  return typeof OfflineAudioContext !== 'undefined';
}

/** Renders `seconds` of a patch, mono, at `sampleRate`, from the start of its beat grid. */
export async function renderPatch(patch: Patch, seconds: number, sampleRate: number, seed = 1): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.round(seconds * sampleRate)), sampleRate);
  let worklets = false;
  if (ctx.audioWorklet) {
    workletUrl ??= URL.createObjectURL(new Blob([WORKLETS], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      worklets = true;
    } catch {
      // Pulses and steps stay silent, as they would live.
    }
  }
  const env = { sink: null, main: ctx.destination, record: null, worklets, random: seeded(seed) };
  const voices = new Map<string, Voice>();
  for (const node of patch.nodes) voices.set(node.id, buildVoice(ctx, node, env));
  for (const w of patch.wires) {
    const src = voices.get(w.from)?.out;
    const dest = voices.get(w.to)?.ports[w.port];
    if (!src || !dest) continue;
    if (dest instanceof AudioParam) src.connect(dest);
    else src.connect(dest);
  }
  // As live: a node whose gain port is driven rests silent until its driver opens it.
  for (const w of patch.wires) {
    const vca = w.port === 'gain' ? voices.get(w.to)?.vca : undefined;
    if (vca) vca.value = 0;
  }
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0).slice();
}

/** A stretch of a decoded sound as mono at `sampleRate`: the browser resamples it. */
export async function resampleMono(buffer: AudioBuffer, from: number, seconds: number, sampleRate: number): Promise<Float32Array> {
  const length = Math.max(1, Math.round(Math.min(seconds, buffer.duration - from) * sampleRate));
  const ctx = new OfflineAudioContext(1, length, sampleRate);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  // Mono: a one-channel destination mixes the channels down.
  source.connect(ctx.destination);
  source.start(0, Math.max(0, from));
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0).slice();
}
