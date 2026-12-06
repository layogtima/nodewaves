import { describe, expect, it } from 'vitest';
import { degreeSemitones, validatePatch } from '../src/model';
import { buildTracePatch, fft, findRoot, guessWave, loopLength, nearestDegree, traceAudio, type Wave } from '../src/trace';

const SR = 44100;
const midiHz = (m: number): number => 440 * 2 ** ((m - 69) / 12);

/** A band-limited waveform at `hz`, sample `i`. */
function wave(kind: Wave, hz: number, t: number): number {
  if (kind === 'sine') return Math.sin(2 * Math.PI * hz * t);
  let s = 0;
  for (let h = 1; h * hz < SR / 2 && h <= 30; h++) {
    const a = kind === 'saw' ? 1 / h : h % 2 ? (kind === 'square' ? 1 / h : (((h - 1) / 2) % 2 ? -1 : 1) / (h * h)) : 0;
    s += a * Math.sin(2 * Math.PI * hz * h * t);
  }
  return s * (kind === 'saw' ? 0.55 : 0.7);
}

/** A melody: one note per beat, each plucked (decay seconds) or held (null). */
function melody(midis: number[], rate: number, kind: Wave, decay: number | null, seconds: number, gain = 0.5): Float32Array {
  const out = new Float32Array(Math.floor(SR * seconds));
  const beat = 1 / rate;
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const b = Math.floor(t / beat);
    const hz = midiHz(midis[b % midis.length]);
    const local = t - b * beat;
    const env = decay === null ? Math.min(1, local / 0.005) : Math.min(1, local / 0.003) * Math.exp(-local / decay);
    phase += hz / SR;
    out[i] += gain * env * (kind === 'sine' ? Math.sin(2 * Math.PI * phase) : wave(kind, 1, phase));
  }
  return out;
}

describe('trace tools', () => {
  it('finds the frequency of a sine with the FFT', () => {
    const re = new Float64Array(1024).map((_, i) => Math.sin((2 * Math.PI * 64 * i) / 1024));
    const im = new Float64Array(1024);
    fft(re, im);
    const mags = Array.from(re, (r, i) => Math.hypot(r, im[i])).slice(0, 512);
    expect(mags.indexOf(Math.max(...mags))).toBe(64);
  });

  it('maps semitones to the nearest scale degree and back', () => {
    for (let d = 0; d <= 10; d++) expect(nearestDegree(degreeSemitones(d))).toBe(d);
    expect(nearestDegree(4)).toBeLessThanOrEqual(2);
  });

  it('finds the root of a minor pentatonic tune', () => {
    expect(findRoot([57, 60, 62, 64, 67, 69, 57, 60])).toBe(9); // A
    expect(findRoot([62, 65, 67, 69, 72, 62, 62])).toBe(2); // D
  });

  it('finds the loop a sequence keeps repeating', () => {
    expect(loopLength([0, 2, 3, 5, 0, 2, 3, 5, 0, 2, 3, 5])).toBe(4);
    expect(loopLength([0, 2, 3, 5, 4, 3, 2, 1, 0, 2, 3, 5, 4, 3, 2, 1])).toBe(8);
    expect(loopLength([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 9, 8, 7, 6, 5, 4, 3])).toBe(16);
  });

  it('tells waveforms apart by their harmonics', () => {
    const levels = (kind: Wave): number[] =>
      Array.from({ length: 8 }, (_, i) => {
        const h = i + 1;
        if (kind === 'sine') return h === 1 ? 1 : 0;
        if (kind === 'saw') return 1 / h;
        if (kind === 'square') return h % 2 ? 1 / h : 0;
        return h % 2 ? 1 / (h * h) : 0;
      });
    for (const kind of ['sine', 'triangle', 'square', 'saw'] as Wave[]) expect(guessWave(levels(kind))).toBe(kind);
  });
});

describe('tracing a sound', () => {
  // A minor pentatonic, from A3: A C D E G E D C.
  const tune = [57, 60, 62, 64, 67, 64, 62, 60];

  it('hears the tempo, the key and the melody of a plucked saw line', () => {
    const trace = traceAudio(melody(tune, 2, 'saw', 0.12, 8.5), SR);
    expect(trace.rate).toBe(2);
    expect(trace.root).toBe(9);
    expect(trace.lead).not.toBeNull();
    const lead = trace.lead!;
    expect(lead.length).toBe(8);
    // The steps hold the tune as degrees above A3, starting wherever the loop was picked up.
    const want = tune.map((m) => nearestDegree(m - 57));
    const got = lead.steps.slice(0, 8);
    const rotations = want.map((_, r) => want.slice(r).concat(want.slice(0, r)).filter((d, i) => d === got[i]).length);
    expect(Math.max(...rotations)).toBeGreaterThanOrEqual(7);
    expect(Math.abs(12 * Math.log2(lead.base / midiHz(57)))).toBeLessThan(0.5);
    expect(lead.wave).toBe('saw');
    expect(lead.pluck).not.toBeNull();
  });

  it("does not hear a melody's low notes as a separate bass", () => {
    expect(traceAudio(melody(tune, 2, 'saw', 0.12, 8.5), SR).bass).toBeNull();
  });

  it('hears a held sine as a drone', () => {
    const trace = traceAudio(melody([69, 72, 74, 76], 1, 'sine', null, 8.5), SR);
    expect(trace.lead?.wave).toBe('sine');
    expect(trace.lead?.pluck).toBeNull();
  });

  it('hears noisy hits as hats', () => {
    const seconds = 6;
    const out = new Float32Array(SR * seconds);
    let seed = 1;
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < out.length; i++) {
      const local = (i / SR) % 0.25; // eight hits a second... no: four
      out[i] = 0.4 * rand() * Math.exp(-local / 0.02);
    }
    const trace = traceAudio(out, SR);
    const hats = trace.drums?.hats;
    expect(hats).toBeTruthy();
    expect(hats!.hits.map((h) => h.rate)).toContain(4);
    expect(hats!.decay).toBeLessThan(0.1);
    // White noise bursts are not a kick or a snare.
    expect(trace.drums!.kick).toBeNull();
    expect(trace.drums!.snare).toBeNull();
    // Separate hits, not a steady bed: no wind under the hats.
    expect(trace.wash).toBeNull();
  });

  it('hears wind as bands of noise that gust when it did, not a tune', () => {
    // Noise darkened by a resonant lowpass whose cutoff and level drift with slow gusts.
    const seconds = 12;
    const out = new Float32Array(SR * seconds);
    let seed = 7;
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    let lp1 = 0;
    let lp2 = 0;
    let bp = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      const gust = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.2 * t) * Math.sin(2 * Math.PI * 0.07 * t + 1);
      const fc = 250 + 500 * gust;
      const a = 1 - Math.exp((-2 * Math.PI * fc) / SR);
      lp1 += a * (rand() - lp1);
      lp2 += a * (lp1 - lp2);
      // A whistle: a little resonance near the cutoff, which a pitch tracker half-believes.
      bp += 0.02 * (lp2 - bp);
      out[i] = (0.6 + 0.6 * gust) * (lp2 * 2 + (lp2 - bp) * 1.5);
    }
    const trace = traceAudio(out, SR);
    expect(trace.lead).toBeNull();
    expect(trace.bass).toBeNull();
    const wash = trace.wash!;
    expect(wash).not.toBeNull();
    expect(wash.bands.length).toBeGreaterThanOrEqual(4);
    expect(wash.loop).toBeCloseTo(seconds, 0);
    // The loudest band rises and falls with the gusts, when they happened.
    const main = wash.bands.reduce((a, b) => (b.gain * b.depth > a.gain * a.depth ? b : a));
    const gusts = main.curve.map((_, p) => {
      const t = ((p + 0.5) / main.curve.length) * wash.loop;
      return 0.6 + 0.6 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.2 * t) * Math.sin(2 * Math.PI * 0.07 * t + 1));
    });
    const corr = (a: number[], b: number[]): number => {
      const ma = a.reduce((s, v) => s + v, 0) / a.length;
      const mb = b.reduce((s, v) => s + v, 0) / b.length;
      let ab = 0;
      let aa = 0;
      let bb = 0;
      a.forEach((v, i) => {
        ab += (v - ma) * (b[i] - mb);
        aa += (v - ma) ** 2;
        bb += (b[i] - mb) ** 2;
      });
      return ab / Math.sqrt(aa * bb);
    };
    expect(corr(main.curve, gusts)).toBeGreaterThan(0.6);

    const patch = buildTracePatch(trace);
    expect(validatePatch(patch)).toBeTruthy();
    const types = patch.nodes.map((n) => n.type);
    expect(types).not.toContain('steps');
    const contours = patch.nodes.filter((n) => n.type === 'contour');
    expect(contours).toHaveLength(wash.bands.length);
    // Each contour opens a noise, which feeds a bandpass; the bank sits in a fold.
    for (const c of contours) {
      const into = patch.wires.find((w) => w.from === c.id && w.port === 'gain');
      expect(patch.nodes.find((n) => n.id === into?.to)?.type).toBe('noise');
      expect(c.group).toBeDefined();
      expect(c.params.time).toBeCloseTo(wash.loop, 6);
    }
  });

  it('hears a bass line under a melody as its own part', () => {
    // A darker bass (triangle), as most basses are; a bright full saw louder than the
    // melody hides it from single-line pitch tracking, which the README says plainly.
    const lead = melody(tune, 2, 'saw', 0.12, 8.5, 0.4);
    const bass = melody([33, 33, 36, 31], 2, 'triangle', 0.3, 8.5, 0.6);
    for (let i = 0; i < lead.length; i++) lead[i] += bass[i];
    const trace = traceAudio(lead, SR);
    expect(trace.lead).not.toBeNull();
    expect(trace.bass).not.toBeNull();
    expect(trace.bass!.base).toBeLessThan(80);
    expect(trace.lead!.base).toBeGreaterThan(150);
  });

  it('hears chords as chords: a bass on the heard bass notes, and voices in the scale they need', () => {
    // A minor key with its major fifth chord (G#, outside the pentatonic): Am, F, G, E, two seconds each,
    // as soft triangle triads over a bass, with a melody-ish top note so it is not just blocks.
    const prog = [
      { notes: [57, 60, 64], bass: 45 }, // Am
      { notes: [53, 57, 60], bass: 41 }, // F
      { notes: [55, 59, 62], bass: 43 }, // G
      { notes: [56, 59, 64], bass: 40 }, // E (G#)
    ];
    const secs = 24;
    const out = new Float32Array(SR * secs);
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      const c = prog[Math.floor(t / 2) % prog.length];
      let v = 0;
      for (const m of c.notes) v += wave('triangle', midiHz(m), t);
      v += 1.4 * Math.sin(2 * Math.PI * midiHz(c.bass) * t);
      out[i] = 0.12 * v;
    }
    const trace = traceAudio(out, SR);
    expect(trace.chords).not.toBeNull();
    // The loop, whichever chord it starts on.
    const names = trace.chords!;
    expect(names).toHaveLength(4);
    expect([...names].sort()).toEqual(['Am', 'E', 'F', 'G']);
    expect(trace.root).toBe(9); // home on A
    expect(trace.pads).toHaveLength(3);
    // G# and G both sound, so some voice needs a scale beyond the pentatonic.
    expect(trace.pads.some((p) => p.scale !== 'pentatonic')).toBe(true);
    // Chords change every two seconds: the chord voices step about half a time a second.
    expect(trace.pads[0].rate! * 2).toBeCloseTo(1, 1);
    // The bass follows the roots: A, F, G, E in some rotation (semitones above A: 0, 8, 10, 7).
    const bass = trace.bass!;
    const semis = bass.steps.slice(0, bass.length).map((d) => degreeSemitones(d, bass.scale) % 12);
    expect(new Set(semis)).toEqual(new Set([0, 8, 10, 7]));
    const patch = buildTracePatch(trace);
    expect(validatePatch(JSON.parse(JSON.stringify(patch))).nodes.filter((n) => n.type === 'steps')).toHaveLength(4);
  }, 30000); // twenty-four seconds of chords: close to the default limit on a busy machine

  it('hears a drum kit: kick on one and three, snare on two and four, hats on the eighths', () => {
    const bps = 110 / 60;
    const b = 1 / bps;
    const secs = 16;
    const out = new Float32Array(SR * secs);
    let seed = 3;
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    let lowSnare = 0;
    let topSnare = 0;
    let lowHat = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      const beatAt = Math.floor(t / b);
      const local = t - beatAt * b;
      const n = rand();
      let v = 0;
      if (beatAt % 2 === 0) {
        // Kick: a sine whose pitch falls from about 110 to 55 Hz.
        const phase = 2 * Math.PI * 55 * (local + 0.03 * (1 - Math.exp(-local / 0.03)));
        v += 0.9 * Math.sin(phase) * Math.exp(-local / 0.15);
      } else {
        // Snare: noise in the middle band.
        lowSnare += 0.03 * (n - lowSnare);
        topSnare += 0.5 * (n - lowSnare - topSnare);
        v += 1.2 * topSnare * Math.exp(-local / 0.09);
      }
      // Hats: the top of the noise, every half beat.
      lowHat += 0.6 * (n - lowHat);
      v += 0.3 * (n - lowHat) * Math.exp(-(t % (b / 2)) / 0.02);
      out[i] = 0.5 * v;
    }
    const trace = traceAudio(out, SR);
    expect(trace.beat).toBeCloseTo(bps, 1);
    const { kick, snare, hats } = trace.drums!;
    const half = (h: { rate: number }): boolean => Math.abs(h.rate - bps / 2) < 0.05;
    expect(kick?.hits).toHaveLength(1);
    expect(half(kick!.hits[0]) && kick!.hits[0].shift === 0).toBe(true);
    expect(snare?.hits).toHaveLength(1);
    expect(half(snare!.hits[0]) && snare!.hits[0].shift === 0.5).toBe(true);
    expect(hats!.hits.some((h) => Math.abs(h.rate - bps * 2) < 0.05)).toBe(true);
    // The kit builds as pulses with those shifts, folded together.
    const patch = buildTracePatch(trace);
    // The kit's pulses (those opening a noise or the kick's sine) share one fold.
    const opens = (id: string): string | undefined => patch.nodes.find((n) => n.id === patch.wires.find((w) => w.from === id && w.port === 'gain')?.to)?.type;
    const kit = patch.nodes.filter((n) => n.type === 'pulse' && (opens(n.id) === 'noise' || opens(n.id) === 'sine'));
    expect(kit.map((p) => p.params.shift)).toContain(0.5);
    expect(new Set(kit.map((p) => p.group)).size).toBe(1);
    expect(kit[0].group).toBeDefined();
  });

  it('hears two melodies at their own paces, a slow bass and an echo, as separate parts', () => {
    // As pluck garden plays: a bell-ish sine at two notes a second (an eight-step loop), a plucked
    // triangle at three (a six-step loop) an octave up, an A bass every two seconds, and an echo.
    const seconds = 12;
    const dry = new Float32Array(SR * seconds);
    const add = (midis: number[], rate: number, kind: Wave, decay: number, gain: number): void => {
      const m = melody(midis, rate, kind, decay, seconds, gain);
      for (let i = 0; i < dry.length; i++) dry[i] += m[i];
    };
    add([57, 62, 64, 69, 64, 62, 67, 62], 2, 'sine', 0.3, 0.35);
    add([69, 76, 81, 76, 74, 79], 3, 'triangle', 0.16, 0.25);
    add([45], 0.5, 'saw', 0.9, 0.25);
    const delay = Math.round(0.375 * SR);
    const out = new Float32Array(dry.length);
    const wet = new Float32Array(dry.length);
    for (let i = 0; i < out.length; i++) {
      wet[i] = i >= delay ? dry[i - delay] + 0.4 * wet[i - delay] : 0;
      out[i] = dry[i] + 0.6 * wet[i];
    }
    const trace = traceAudio(out, SR);
    const parts = [trace.lead, ...trace.voices].filter((l) => !!l);
    expect(parts.map((l) => l!.rate).sort()).toEqual([2, 3]);
    const two = parts.find((l) => l!.rate === 2)!;
    const three = parts.find((l) => l!.rate === 3)!;
    expect(two.length).toBe(8);
    expect(three.length).toBe(6);
    expect(two.pluck).not.toBeNull();
    expect(three.pluck!).toBeLessThan(two.pluck!);
    // The same notes, whichever step the loop was heard to start on.
    const semis = (l: NonNullable<typeof two>): number[] =>
      l.steps.slice(0, l.length).map((d) => Math.round(12 * Math.log2(l.base / midiHz(57))) + degreeSemitones(d, l.scale));
    const sameLoop = (got: number[], want: number[]): boolean => want.some((_, r) => want.every((w, i) => got[(i + r) % got.length] === w - 57));
    expect(sameLoop(semis(two), [57, 62, 64, 69, 64, 62, 67, 62])).toBe(true);
    expect(sameLoop(semis(three), [69, 76, 81, 76, 74, 79])).toBe(true);
    expect(trace.bass?.rate).toBe(0.5);
    expect(trace.echo?.time).toBeCloseTo(0.375, 1);
    // Plucked notes on the beat are no snare.
    expect(trace.drums?.snare ?? null).toBeNull();
    const patch = validatePatch(buildTracePatch(trace));
    expect(patch.nodes.filter((n) => n.type === 'steps')).toHaveLength(3);
    expect(patch.nodes.some((n) => n.type === 'echo')).toBe(true);
  });

  it('hears one sine bending another as a bell, and builds it that way', () => {
    // FM as the engine does it: the modulator, 1.5 times the note, moves the pitch by a share of it; both fade together.
    const notes = [57, 62, 64, 69, 64, 62, 67, 62];
    const out = new Float32Array(SR * 10);
    let phase = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      const b = Math.floor(t * 2);
      const local = t - b / 2;
      const hz = midiHz(notes[b % notes.length]);
      const env = Math.min(1, local / 0.003) * Math.exp(-local / 0.3);
      phase += (hz * (1 + 0.8 * env * Math.sin(2 * Math.PI * hz * 1.5 * t))) / SR;
      out[i] = 0.4 * env * Math.sin(2 * Math.PI * phase);
    }
    const trace = traceAudio(out, SR);
    expect(trace.lead?.fm?.ratio).toBe(1.5);
    expect(trace.lead?.wave).toBe('sine');
    // At its own octave (its lowest note is A3), not the side tone an octave below.
    const lowest = Math.min(...trace.lead!.steps.slice(0, trace.lead!.length).map((d) => degreeSemitones(d, trace.lead!.scale)));
    expect(trace.lead!.base * 2 ** (lowest / 12)).toBeCloseTo(220, 0);
    const patch = validatePatch(buildTracePatch(trace));
    const sines = patch.nodes.filter((n) => n.type === 'sine');
    expect(sines).toHaveLength(2);
    // One sine wired into the other's pitch, both played by the same steps.
    expect(patch.wires.some((w) => w.port === 'freq' && sines.some((a) => a.id === w.from) && sines.some((b) => b.id === w.to))).toBe(true);
    expect(patch.groups.some((g) => g.name === 'bell')).toBe(true);
  });

  it('does not hear plain waveforms as bells', () => {
    for (const kind of ['sine', 'triangle', 'saw', 'square'] as Wave[]) {
      const trace = traceAudio(melody(tune, 2, kind, 0.2, 8.5), SR);
      expect(trace.lead?.fm, kind).toBeUndefined();
    }
  });

  it('traces a long sound in reasonable time', () => {
    const long = melody(tune, 2, 'saw', 0.12, 45);
    const t0 = performance.now();
    traceAudio(long, SR);
    // Generous: the other test files run alongside and share the machine.
    expect(performance.now() - t0).toBeLessThan(15000);
  }, 30000);

  it('builds a valid patch from what it heard', () => {
    const trace = traceAudio(melody(tune, 2, 'saw', 0.12, 8.5), SR);
    const patch = buildTracePatch(trace);
    expect(validatePatch(JSON.parse(JSON.stringify(patch))).wires).toHaveLength(patch.wires.length);
    const types = patch.nodes.map((n) => n.type);
    expect(types).toContain('steps');
    expect(types).toContain('saw');
    const steps = patch.nodes.find((n) => n.type === 'steps')!;
    const osc = patch.nodes.find((n) => n.type === 'saw')!;
    expect(patch.wires.some((w) => w.from === steps.id && w.to === osc.id && w.port === 'freq')).toBe(true);
  });
});
