# nodewaves

**[nodewaves.layogtima.com](https://nodewaves.layogtima.com)**

A gesture-first modular synth sketchpad for the browser. Tap to add a sound, drag to connect it, and listen. The screen never shows more than the sound you are building.

It runs entirely in the browser on the Web Audio API. There is no server. The one runtime dependency is an MP3 encoder, loaded only the first time you record.

## Run it

Needs Node 22.18 or newer and pnpm.

```sh
pnpm install
pnpm dev        # http://localhost:5173
```

## Play it

| Do this | To get this |
|---|---|
| Tap empty canvas | The picker unfurls; tap a node type to place it |
| Drag from a node's edge to another node | A wire; drop it on one of the ports that fan out |
| Tap a node | Its controls; drag a row to sweep it (Shift for fine control) |
| Drag from a node's centre | Move it |
| Slash across a wire | Cut it |
| Drag a node onto the X (bottom right) | Delete it |
| Draw a loop around two or more nodes or folds | Fold them into one; folds can hold folds. Tap a fold to reach what is inside; expand unfolds one level |
| Drag a wire onto a fold | Every input inside fans out around it, grouped by node; drop on the one you want |
| Drag from a fold's rim | Its nodes appear around it; the one you pull out through is where the wire comes from |
| Two-finger scroll, or Space + drag | Pan |
| Pinch, or Ctrl/Cmd + wheel | Zoom |

### Keyboard

| Keys | What they do |
|---|---|
| `W` `A` `S` `D` (or arrows, with nothing selected) | Glide around the board; Shift goes faster |
| `Q` / `E` | Zoom out / in (`+` and `-` too) |
| `F` | Show the whole patch |
| `N` or `Enter` | Open the picker under the mouse; arrows choose, `Enter` places, `1`–`9` pick directly |
| `Tab` / `Shift+Tab` | Select the next / previous node |
| `Up` / `Down` | With a node selected, pick one of its controls |
| `Left` / `Right` | Change it: the next note or beat when quantized; Shift for finer steps |
| `Enter` | Flip a switch, shuffle a melody, or open a group member |
| `Alt` + arrows | Nudge the selected node (Shift: further) |
| `I` | Instruments: slide the shelf out or away |
| `Cmd/Ctrl` + `C` / `V` / `D` | Copy, paste (under the mouse), duplicate: a node, or a whole fold with everything inside it |
| `Backspace` or `X` | Delete the selected node |
| `Cmd/Ctrl+Z`, `Shift+Cmd/Ctrl+Z` | Undo, redo |
| `M` | Mute everything, and back |
| `R` | Record, and stop and save |
| `Cmd/Ctrl+O`, `Cmd/Ctrl+,`, `?` | Patches, settings, the list of keys |
| `Cmd/Ctrl+S` | Save now (patches also save themselves) |
| `Esc` | Close whatever is open |

### The tour

A first visit starts with a single sine and a card in the bottom-left corner. Above each lesson a small scene loops, showing the gesture it asks for; the scenes are drawn live, so they follow the theme. Each lesson asks for one thing, such as wiring the sine to the speaker or sweeping its pitch, and doing it unlocks the next part of the instrument: more oscillators, then rhythm, filters, melody, effects, folding and finally the patch library. There are 12 lessons. Cutting wires, deleting nodes and undo by keyboard work from the start, so a mistake can always be fixed.

Settings has a button to unlock everything at once, and one to take the tour again on a fresh patch. Anyone who already had a patch saved from before the tour existed starts with everything unlocked.

### The corners

Each corner holds one family of tools. Most appear only when there is something for them to do.

| Corner | What lives there |
|---|---|
| Top left | Your patches, in a modal: each one drawn as a round node holding a map of itself. Rename the open one, start a new one, open a file, download, and examples. Under it, the instrument shelf |
| Top right | Record (with the time while recording), then settings, in a modal: volume, theme, what to show (waveforms, grid, hints), the speaker guard, what to record as, the tour, keys, and credits |
| Bottom left | The tour's lesson card, then undo and redo once there is something to undo |
| Bottom right | Frame-the-patch when some of it is off screen; the X while a node is held or selected |

### Patches

Patches save themselves in the browser as you play, each under its own name. Switching between them dissolves one into the next, with the sound dipping briefly so the change never clicks. A new patch (the dashed **+** circle) keeps the old one in the list, so nothing is lost; an empty patch you leave is not kept. Deleting a patch from the list asks twice. **Download** saves the open patch as a `.nodewaves.json` file, and **open file** (or dropping a file on the window) adds one to the library. The examples, starting with `examples/pluck-garden.nodewaves.json`, open as new copies.

### Instruments and copying

Under the patches button sits the **shelf** button. It slides a list of ready-made instruments out beside the canvas (not a modal: the canvas stays live, and a tap on it, or `Esc`, puts the shelf away):

- **Drums:** kick, snare, clap, closed hat, open hat.
- **Tones:** pluck, bell, bass, pad, organ, lead, wind.
- **Yours:** folds you have kept.

Each is a fold of ordinary nodes that plays on its own: its own beat and, for pitched ones, its own little tune. Picking one adds it to the open patch, wired to the speaker, so you hear it straight away. Open it to see how it is made: the bell is one sine bending another, the kick is a sine whose pitch falls as it fades. Change its pattern or tune, or wire your own beat into it.

To keep a fold of your own, select it, open the shelf and press **+ keep a fold**, then name it. The fold takes that name on the canvas too. Your shelf is saved in the browser, and the **×** beside an entry takes it off again (it asks twice).

Copying works on whole folds too: select a fold and press `Cmd/Ctrl` + `C`. Its nodes, the folds inside it, and the wires between them all come along. The copy stays held when you switch patches, so an instrument built in one patch can be pasted into another. It also goes on the system clipboard as text, so you can paste it into another tab or send it to someone. Each paste is a fresh copy and one undo step.

### Nodes

Glyphs are tinted by purpose: coral makes sound, gold moves a setting, cream shapes sound.

| Node | What it does |
|---|---|
| `sine` `tri` `saw` `sqr` | Oscillators. `freq` settles on notes of the patch's key and scale: A minor pentatonic unless you change it, so any two sound good together. |
|  | Every oscillator, `pulse` and `steps` has a **quantize** switch under its controls. Switch it off and pitch or rate sweeps freely, shown to four digits; switch it back on and the value settles on the nearest note or beat. Holding Shift while sweeping skips the snapping for that one sweep. |
| `noise` | White noise: the raw material for hats, snares, wind and texture. See the recipes below. |
| `pulse` | A repeating beat. Wire it into a `gain` port to turn a drone into plucks. `shift` moves its hits later by part of a beat (it snaps to eighths and thirds), so two pulses at the same rate can play the one and the off-beat: a kick on one and three, and a snare on two and four. |
| `steps` | A melody, one note per beat. Wire it into an oscillator's `freq`; draw across its bars to write a tune, or shuffle. It starts in the patch's scale (minor pentatonic unless you changed it); tap its scale row for another: minor, harmonic minor, major, major pentatonic, dorian, blues, or chromatic. In pentatonic any note sounds good, so drawing anywhere is safe; the others hold more of real music. Changing scale keeps each note as close as it can. |
| `contour` | A drawn shape that loops every `time` seconds, from 0 up to its `gain`. Into a `gain` port it swells a sound up and down (a gust, a breath, a fade); into a filter's `freq` it sweeps it. Draw across it to reshape it. |
| `lp` `hp` `bp` | Lowpass, highpass and bandpass filters. They need something wired into `input`. |
| `drive` | Grit, from warm to fuzzy. |
| `echo` | Repeats what passes through it. |
| `space` | Reverb. |

Wires are live oscilloscopes of their source: coral carries sound, gold moves a setting.

Modulation is relative, so gains stay small:

- into an oscillator's `freq`, 1 swings the pitch by the oscillator's own frequency
- into a filter's `freq`, 1 opens the cutoff by two octaves
- into `gain`, the incoming signal becomes the volume

All `pulse` and `steps` nodes share one clock, so rates such as 2 and 3 lock together.

### Key, scale, and the speaker

The speaker stands for the whole patch, so two things live on it.

**Its face is the sound.** While anything is playing, the speaker shows the wave that is reaching your speakers: every part of the patch summed into one line. It is as tall as the sound is loud, so it shrinks as you turn the volume down, and the speaker icon comes back in silence, when muted, or with waveforms switched off in settings.

**Its inspector holds the patch's key and scale.** Tap the speaker, then tap `key` or `scale` (or use the arrow keys) to change them:

- **Scale:** quantized pitches settle on the nearest note of the new scale. Melodies that were in the old scale move with it, each note as close as it can stay; a `steps` node you set to some other scale by hand is left alone. New `steps` nodes start in the patch's scale.
- **Key:** every quantized pitch moves by the same interval, the shorter way round, so the whole patch moves together and tunes keep their shape.
- Nodes with quantize off are never moved. Both changes are one undo step, and both are saved with the patch.

A traced patch opens in the key that was heard.

### Noise recipes

Noise on its own is a hiss; shaped by a filter and opened by a pulse, it becomes percussion and air. The **noise garden** example (in the patches menu) has all three of these:

- **Hats:** noise into a highpass around 7 kHz, with a fast pulse (rate 8, decay about 0.04) wired into the noise's `gain`.
- **Snare-ish hit:** noise into a bandpass around 1.8 kHz, with a slower pulse (rate 1, decay about 0.12).
- **Wind:** noise into a narrow bandpass (Q about 8) whose `freq` a very slow triangle (0.1 Hz) sweeps, then into space.

Noise also makes a good modulator: wired into a filter's `freq` with a little gain, it adds a restless, breathy edge.

### Recording

The dot in the top-right corner (or `R`) records what the patch plays; press it again to stop, and the file downloads, named after the patch. It is MP3 by default; settings can switch it to WAV.

The recording takes the patch's own output, so your volume slider and mute do not change it. It is cleaned the way the speaker guard cleans the sound for your speakers (rumble removed, peaks kept under full scale), but not turned down. MP3s are encoded while you record, in the background, so memory holds only the finished file. A take stops itself after twenty minutes.

### Tracing a sound

Drop an MP3, WAV or other sound file on the window (or open one from the patches menu) and nodewaves listens to it and sketches it with its own parts. It hears:

- the tempo, snapped to the shared beat grid
- the key, and for each line the smallest scale that holds its notes
- chords, when the music is made of them: the notes sounding together are matched against every major and minor chord, smoothed over about a second (so arpeggios still count as chords), and timed by the grid their changes land on. They become a bass on the notes heard in the bass, and three voices that each take one note of every chord, moving to the nearest note of the next, as a player's hands would
- melodies and a bass line, note by note, written onto `steps`. At each moment something starts, it looks for the notes that just began, several at once when parts start together. It then splits them into parts by pace, so a tune at two notes a second against one at three comes out as two `steps` lines at their own rates, not one muddled line. Each part keeps its own loop length (six steps, eight, one), and a part that starts between beats gets its pulse `shift`ed
- an echo: when most notes come back quieter at the same pitch after the same delay, those repeats become an `echo` node rather than extra notes
- the tone: which waveform it is closest to, and whether it is filtered darker. A bell-like tone, with partials halfway between the harmonics, is heard as one sine bending another (FM) and built that way, as the shelf's bell is, in a fold named "bell"
- whether notes are plucked or held, and how quickly they fade, and the chords' own rhythm when they are plucked
- the beat, and drums: kick, snare and hats, each told apart by where its energy jumps when it hits, folded onto a bar and written as one or two shifted pulses (kick on one and three, snare on two and four)
- air: the top of a recording (cymbal wash, sparkle, the room) as a few noise bands above 2.5 kHz that swell when it did
- a reverb tail, as `space`
- textures with no notes in them (wind, rain, surf, hiss), told apart from tunes because their pitch glides between notes instead of sitting on a tuning grid. They become a bank of noise bands, after a channel vocoder: each band is noise through a bandpass, its loudness driven by a `contour` drawn from that band's loudness in the recording, so gusts come when they came. Whistles the sound half-sings ride on top as narrow bands that glide on slow wobbles. The bank sits in a fold.

The sketch opens as a new patch, "trace of …", and a card at the bottom lets you flip between the **original** and the **sketch** while you tweak. The original is never saved with the patch.

Then it **tunes the sketch by ear**, for about half a minute, while you listen. It plays the sketch silently (faster than real time, through the same engine), compares it with the original the way a listener would, and nudges the knobs, keeping what helps:

- **What it compares:**
  - the spectrum's shape and overall level
  - the spread of loudness
  - how often it swells and pulses
  - brightness
  - how much is tone and how much noise
  - what happens when
- **How it tunes:** measured bands are first levelled one by one against the recording. Then it balances the instruments like a mixer, one loudness per fold, and last searches the finer knobs, with CMA-ES for both searches.
- **What it leaves alone:** the parts and wiring, and anything written from the recording itself: the melody, the beat, the contours.
- **Its limits on purpose:** a room never goes past 4 seconds or 40% wet, and air never rises much above what was measured. Reverb and hiss are the easiest way to look like a recording to a measure, and they sound distant and noisy.

Each part starts at the loudness measured for it in the recording, so the mix begins balanced. When tuning is done, the card draws the original and the sketch side by side across eight bands, named by ear: sub, boom, warmth, body, middle, presence, bite and air. Under the chart it says in words where they are furthest apart, for example "not enough sub", or "the original's middle is mostly hits; the sketch's is steady". Hits against held notes is told apart the way a listener does, by separating what is steady in time (notes) from what is sudden and broad (hits).

The tuning arrives as one change, so undo hears the first guess. The card gives no score: a single number for "how close" agreed too little with ears to be worth showing, so the band chart and its notes say where the two differ instead. If you edit the sound while it works, your edits win. "tune again" runs it on whatever the patch is now, so you can change the parts and have it fit the numbers.

Each instrument opens as one named circle (melody, counter-melody, bass, chords, drums, air) that you can open to see how it is made. Tracing is a way to learn how a sound could be built, and a starting point for your own; it is not a copy.

- **Chords:** it hears major and minor chords, but not richer ones; sevenths and the like become their nearest triad.
- **Melodies:** it hears up to four parts when each keeps its own pace or register. Two instruments playing the same rhythm in the same range blur into one, and a busy mix can hide a quiet part.
- **Drums:** patterns are one bar long, and fills are lost.
- **Playing:** loose, live timing is heard as a steady beat.
- **What it listens to:** the loudest 45 seconds, since songs often open quietly.

### Themes

Eighteen colour themes, each a four-colour palette mapped onto the roles the canvas draws with: background, structure, sound wires, control wires, and text. Night is the default; spiced chai and burnt sienna are light. Pick one from the swatches in settings. `src/themes.ts` holds them, and a unit test checks every theme keeps text at 4.5:1 contrast or better and wires at 3:1.

### Speaker guard

The last stage before the speakers is a guard, on by default. Hover its row in settings to see what it does; switching it off asks first, and the speaker node then reads "guard off". Catching invalid signals stays on either way.

- **Loudness cap.** Over about a third of a second, the output never gets louder than -12 dBFS RMS, roughly the loudness of a streamed song at the same volume setting. A louder patch is turned down smoothly, with a few milliseconds of look-ahead so a sudden blast is caught before it is heard. Peaks stay under -0.5 dBFS. When the guard is turning the patch down by 3 dB or more, the speaker node shows a coral arc and by how much.
- **Rumble filter.** Everything below about 20 Hz is removed. Speakers cannot play it, but it still pushes their cones around; a `pulse` or `steps` wired straight to the speaker is exactly that.
- **Invalid signals.** If anything produces a NaN or infinite sample, as an unstable filter can, the guard silences it at once and the patch is rebuilt, and the sound fades back in.
- **Cut-off.** If a patch keeps the guard turning it down by 9 dB or more for 15 seconds, the sound stops and a notice offers to resume, or to resume at a lower volume.
- **System pauses.** If the computer suspends audio after it has been playing (a headphone change, sleep), a notice says so; tapping anywhere brings it back.

The guard works on what the page sends out. It cannot see the computer's own volume, so a loud system volume is still loud.

## Develop

```sh
pnpm test       # unit tests (vitest)
pnpm build      # typecheck, then bundle to dist/
pnpm smoke      # drives the built app in headless Chrome and checks the audio
pnpm verify     # all three
```

`pnpm smoke` needs Google Chrome installed, and a fresh `pnpm build`.

The patch document in `src/model.ts` is the single source of truth. `src/audio.ts` mirrors it as a Web Audio graph, and `src/render.ts` draws it on one canvas. `src/layout.ts` holds the geometry both drawing and hit-testing share, and `src/gestures.ts` decides what a freehand stroke means.

Around the canvas:

- `src/corners.ts` runs the four corners: the patches and settings panels, the lesson card, and when each tool shows.
- `src/tour.ts` defines the lessons: what each asks for, how completing it is recognised from the store's actions, and what it unlocks.
- `src/library.ts` keeps the list of patches in `localStorage`.
- `src/settings.ts` holds the preferences.

For debugging, open the page with `?debug` to get a `window.__nodewaves` handle on the store, audio engine, interface state, library, tour and settings. It is always present under `pnpm dev`. To see the tour again in a browser that has finished it, use **take the tour again** in settings, or clear the `nodewaves.tour.v1` key.

## Deploy

`pnpm build` writes a static site to `dist/`. Asset paths are relative, so it works at a domain root or in a subfolder, on any static host.

The page must be served over HTTPS (or from localhost), because the `pulse` and `steps` nodes use audio worklets, which browsers only allow in secure contexts.

### Cloudflare

The project is set up for Cloudflare with the [`cf` CLI](https://developers.cloudflare.com/cf/), installed as a dev dependency. `cloudflare.config.ts` names the Worker `nodewaves`; the site is uploaded as static assets with no server code.

```sh
pnpm exec cf auth login   # once, opens the browser
pnpm cf:check             # build, then preview the upload without sending anything
pnpm cf:deploy            # build, run every test, then deploy dist/
```

It deploys to `nodewaves.layogtima.com`, set as `domains` in `cloudflare.config.ts`; that zone has to be on the Cloudflare account you sign in with. The same address is written into the link-preview tags in `index.html`, `public/robots.txt` and `public/sitemap.xml`, so change all four together if it ever moves.

In CI, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` instead of signing in.

The icons and the link-preview image in `public/` are generated: `pnpm build && pnpm images` re-renders them from the running app, then build again to include them.

### Anywhere else

- Build command: `pnpm build`
- Output directory: `dist`
- Node version: 22 (see `.node-version`)

## Thanks

nodewaves exists because of other people's work.

- **[Auraglyph](https://spencersalazar.com/auraglyph)** by Spencer Salazar is the direct inspiration: a sketch-based modular synthesizer for the iPad where you draw nodes, pull wires between them, and watch the signal move along each wire. Seeing it is what started this project.
- **[Sketching Sound](https://spencersalazar.com/sketchingsound/)**, Salazar's dissertation on Auraglyph, shaped what nodewaves does differently. Its candid evaluation of what users struggled with is the reason for in-scale pitches, a shared beat clock, and undo.
- **[TouchDesigner](https://derivative.ca)**, whose live, node-based way of building things showed how good it feels when every connection is visibly alive.
- The long line of patching environments and modular instruments that made "connect boxes with wires to make sound" a way of thinking, among them **[Pure Data](https://puredata.info)**, **[Max](https://cycling74.com/products/max)**, the reacTable and hardware modular synthesizers.
- The **Web Audio API** and the browser engineers behind it, which make all of the sound here possible with no audio code shipped beyond a few small worklets.
- **[Zen Dots](https://fonts.google.com/specimen/Zen+Dots)** by The Dots Project Authors, the typeface used throughout.
- **[LAME](https://lame.sourceforge.io)**, the MP3 encoder, through its JavaScript port [lamejs](https://github.com/zhuker/lamejs) (in the maintained [@breezystack/lamejs](https://www.npmjs.com/package/@breezystack/lamejs) fork).
- The tools this is built and tested with: [Vite](https://vite.dev), [TypeScript](https://www.typescriptlang.org), [Vitest](https://vitest.dev), [Playwright](https://playwright.dev) and Cloudflare's [`cf`](https://developers.cloudflare.com/cf/).

nodewaves is an independent project. It shares no code with Auraglyph and is not affiliated with or endorsed by its author.

## License

Copyright (C) 2026 Amit

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, version 3.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

The full text is in [LICENSE](LICENSE).

The MP3 encoder, `@breezystack/lamejs`, is licensed under the GNU LGPL 3.0 and is bundled unmodified into the recording worker.

The Zen Dots font in `src/fonts/` is Copyright 2021 The Dots Project Authors and is licensed separately, under the SIL Open Font License 1.1. Its licence is in [public/licenses/ZenDots-OFL.txt](public/licenses/ZenDots-OFL.txt) and is published with the site.
