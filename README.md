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
| Tap a node | Its controls; drag a row to sweep it (Shift for fine, unsnapped) |
| Drag from a node's centre | Move it |
| Slash across a wire | Cut it |
| Drag a node onto the X | Delete it |
| Draw a loop around two or more nodes | Collapse them into a group; tap the group to reach its members |
| Two-finger scroll, or Space + drag | Pan |
| Pinch, or Ctrl/Cmd + wheel | Zoom |

Keys: `Cmd/Ctrl+Z` undo, `Shift+Cmd/Ctrl+Z` redo, `F` frame the whole patch, `+` / `-` zoom, `Esc` dismiss, `Backspace` delete the selected node.

Patches autosave in the browser. The button at top left downloads the patch as a file; drop a patch file on the window to load it. Try `examples/pluck-garden.nodewaves.json`.

### Nodes

Glyphs are tinted by purpose: coral makes sound, gold moves a setting, cream shapes sound.

| Node | What it does |
|---|---|
| `sine` `tri` `saw` `sqr` | Oscillators. `freq` settles on notes of A minor pentatonic, so any two sound good together. |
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

## Develop

```sh
pnpm test       # unit tests (vitest)
pnpm build      # typecheck, then bundle to dist/
pnpm smoke      # drives the built app in headless Chrome and checks the audio
pnpm verify     # all three
```

`pnpm smoke` needs Google Chrome installed, and a fresh `pnpm build`.

The patch document in `src/model.ts` is the single source of truth. `src/audio.ts` mirrors it as a Web Audio graph, and `src/render.ts` draws it on one canvas. `src/layout.ts` holds the geometry both drawing and hit-testing share, and `src/gestures.ts` decides what a freehand stroke means.

For debugging, open the page with `?debug` to get a `window.__nodewaves` handle on the store, audio engine and interface state. It is always present under `pnpm dev`.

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
- The long line of patching environments and modular instruments that made "connect boxes with wires to make sound" a way of thinking, among them Pure Data, Max, the reacTable and hardware modular synthesizers.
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
