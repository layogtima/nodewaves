# Plan: tracing that listens back

Status (2026-12-05): paused for playtesting. See [playtest.md](playtest.md) for what to listen for.

- **Built:** phase 1 (the matching loop), plus what testing on real recordings asked for:
  - a `contour` node and a band-bank trace for textures (wind)
  - chords, drums and air
  - note-by-note listening (`src/notes.ts`): several melodies each at their own pace, echo detection, and FM bells
  - the instrument shelf, and copying whole folds
- **Changed since the plan was written:**
  - nodewaves stays a sketchpad, and tracing is a teacher, not a 1:1 replicator.
  - The card no longer shows a closeness percentage, because it agreed too little with ears. The tuner still uses the score internally.
- **Open:**
  - "Trace a loop, not a song": follow tempo drift, pick the most repeated 1 to 8 bars, sketch only those, and loop the same stretch of the original for the A/B. Proposed after Hanoi 6, not yet agreed or built.
  - Phases 2 to 4 below.
  - The tracer building more of the shelf's instruments (pad, organ, lead) when it hears them.

## Where we are

Tracing works in one direction. It analyses the recording, guesses a patch, and stops. It never hears its own sketch, so it can't notice that a sketch sounds like surf when the recording was wind.

## The idea: analysis by synthesis

The tracer should listen to its own result and correct it, the way a person tunes a patch by ear. This is the classic sound-matching approach: Horner's FM matching in the 1990s, SynthBot in 2008, and DDSP in 2020 in a differentiable form.

1. **Propose.** Today's tracer builds the starting patch, which sets the structure: which nodes and which wires.
2. **Render.** Play the sketch offline through our own engine, with `OfflineAudioContext` running the same `build()` and worklets, for a short window (4 to 8 s). This is faster than real time and makes no sound.
3. **Compare.** Score the sketch against the original:
   - **Spectrum:** a multi-resolution log spectrogram distance at three FFT sizes, so it judges both timing and tone.
   - **Loudness:** the distance between the two loudness envelopes.
   - **Brightness and noisiness:** distance between the curves of centroid and peak share (`tonal`) over time.
   - **Rhythm:** correlation of the two onset envelopes.
4. **Nudge.** Change the parameters and keep what improves the score. Use CMA-ES, a robust black-box optimiser in about 150 lines with no dependencies, over every number in the patch, in each parameter's own scale (log for frequencies, as the knobs already work). Steps stay fixed; they come from pitch tracking.
5. **Try other structures.** Optionally run a few alternative proposals and keep the best. Examples: a lowpass bed versus a bandpass one, with or without whistles, plucked or held.

## Running it in the browser

- **Main thread only.** `OfflineAudioContext` isn't available in workers, so rendering stays on the main thread. Each render is asynchronous and short, so the canvas keeps moving.
- **The budget.** Roughly 150 renders of 6 s each, at an estimated 50 to 100 times real time, is 10 to 20 s. Scoring runs in the trace worker.
- **The card.** It shows progress while refining ("tuning the sketch… 62% close"), then how close it got. The card could also offer "keep tuning" for another round.

## What to borrow instead of build

nodewaves is GPL-3.0, which shapes what we can take.

| Library | What it would give us | Licence | Verdict |
|---|---|---|---|
| [Basic Pitch](https://github.com/spotify/basic-pitch-ts) (`@spotify/basic-pitch`, Spotify) | Polyphonic note transcription, a neural model on TF.js | Apache-2.0 (compatible) | **Yes, later:** much better melody and bass lines than our YIN, and it hears chords. A few MB, loaded only when tracing. Releases have slowed, so check its status first. |
| [onnxruntime-web](https://onnxruntime.ai) + an HT-Demucs export ([demucs-onnx](https://pypi.org/project/demucs-onnx/), [demucs-web](https://github.com/timcsy/demucs-web)) | Split a song into drums, bass, vocals and other, then trace each stem | runtime MIT, Demucs MIT | **Optional, much later:** hundreds of MB of model, slow on WASM, faster on WebGPU. It belongs behind an explicit "split song" button. |
| [Essentia.js](https://essentia.upf.edu/essentiajs) | A huge C++ audio-analysis library compiled to WASM: tempo, key, onsets, timbre | AGPL-3.0; models are non-commercial | **No:** combining it would pull the site under the AGPL, and its pre-trained models are non-commercial. Its algorithms are well documented, so we can borrow ideas instead. |
| aubio (C, WASM builds exist) | Onsets, pitch, tempo | GPL-3.0 (compatible) | Possible, but it overlaps what we already have. Not worth the weight. |
| Faust (`faustwasm`) | Write DSP in Faust and compile it to WASM worklets | compiler GPL; generated code can carry our licence | **Maybe:** for future nodes, not for tracing. |
| Rust → WASM (`rustfft`, our own scorer) | A 2 to 5 times faster FFT and scoring loop | MIT/Apache | **Only if profiling says so.** The FFT is a small share of time; rendering dominates, and that's already native code inside the browser. |

### The takeaway

- **Rendering:** the browser's own engine is already compiled C++, so the matching loop needs no WASM there.
- **What's worth borrowing is knowledge, not speed:** Basic Pitch first, Demucs if we want whole songs.

## Phases

1. **Matching loop.** Score, CMA-ES and the offline renderer, with the "how close" readout on the card. Tests use synthetic targets made by our own patches with known settings, so the loop has to rediscover them.
2. **Structure search.** Two to four alternative proposals per trace, keeping the best.
3. **Basic Pitch.** Replace the YIN melody and bass tracking. Let chords become two or three `steps` lines.
4. **Stem splitting**, if wanted: a "split, then trace" option for whole songs.

## Risks

- **Scores and ears can disagree.** A sketch can score well and sound wrong. The multi-resolution spectral loss used by DDSP and others is the best-tested choice, and the A/B card stays as the final judge.
- **Too many knobs.** Matching works best with tens of parameters, not hundreds. Optimise one layer at a time (bed, then whistles, then lead) to keep it tractable.
- **Noise isn't repeatable.** Two renders of the same noise patch differ. Compare smoothed spectra and envelopes, not raw waveforms.
