# nodewaves

**[nodewaves.layogtima.com](https://nodewaves.layogtima.com)**

A gesture-first modular synth sketchpad for the browser. Tap to add a sound, drag to connect it, and listen. The screen never shows more than the sound you are building.

It runs entirely in the browser on the Web Audio API. There is no server and no runtime dependency.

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
| `Cmd/Ctrl` + `C` / `V` / `D` | Copy, paste (under the mouse), duplicate |
| `Backspace` or `X` | Delete the selected node |
| `Cmd/Ctrl+Z`, `Shift+Cmd/Ctrl+Z` | Undo, redo |
| `M` | Mute everything, and back |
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
| Top left | Your patches, in a modal: each one drawn as a round node holding a map of itself. Rename the open one, start a new one, open a file, download, and examples |
| Top right | Settings, in a modal: volume, theme, what to show (waveforms, grid, hints), the speaker guard, the tour, keys, and credits |
| Bottom left | The tour's lesson card, then undo and redo once there is something to undo |
| Bottom right | Frame-the-patch when some of it is off screen; the X while a node is held or selected |

### Patches

Patches save themselves in the browser as you play, each under its own name. Switching between them dissolves one into the next, with the sound dipping briefly so the change never clicks. A new patch (the dashed **+** circle) keeps the old one in the list, so nothing is lost; an empty patch you leave is not kept. Deleting a patch from the list asks twice. **Download** saves the open patch as a `.nodewaves.json` file, and **open file** (or dropping a file on the window) adds one to the library. The examples, starting with `examples/pluck-garden.nodewaves.json`, open as new copies.

### Nodes

Glyphs are tinted by purpose: coral makes sound, gold moves a setting, cream shapes sound.

| Node | What it does |
|---|---|
| `sine` `tri` `saw` `sqr` | Oscillators. `freq` settles on notes of A minor pentatonic, so any two sound good together. |
|  | Every oscillator, `pulse` and `steps` has a **quantize** switch under its controls. Switch it off and pitch or rate sweeps freely, shown to four digits; switch it back on and the value settles on the nearest note or beat. Holding Shift while sweeping skips the snapping for that one sweep. |
| `noise` | White noise. |
| `pulse` | A repeating beat. Wire it into a `gain` port to turn a drone into plucks. |
| `steps` | A melody, one note per beat. Wire it into an oscillator's `freq`; draw across its bars to write a tune, or shuffle. |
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
- The tools this is built and tested with: [Vite](https://vite.dev), [TypeScript](https://www.typescriptlang.org), [Vitest](https://vitest.dev), [Playwright](https://playwright.dev) and Cloudflare's [`cf`](https://developers.cloudflare.com/cf/).

nodewaves is an independent project. It shares no code with Auraglyph and is not affiliated with or endorsed by its author.

## License

Copyright (C) 2026 Amit

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, version 3.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

The full text is in [LICENSE](LICENSE).

The Zen Dots font in `src/fonts/` is Copyright 2021 The Dots Project Authors and is licensed separately, under the SIL Open Font License 1.1. Its licence is in [public/licenses/ZenDots-OFL.txt](public/licenses/ZenDots-OFL.txt) and is published with the site.
