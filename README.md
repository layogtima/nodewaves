# nodewaves

A gesture-first modular synth sketchpad for the browser. Tap to add a sound, drag to connect it, and listen. The screen never shows more than the sound you are building.

It runs entirely in the browser on the Web Audio API. There is no server and no runtime dependency.

## Run it

Needs Node 20.19 or newer and pnpm.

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

Glyphs are tinted by purpose: green makes sound, violet moves a setting, white shapes sound.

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

Wires are live oscilloscopes of their source: green carries sound, violet moves a setting.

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

`pnpm build` writes a static site to `dist/`. Upload that folder to any static host. Asset paths are relative, so it works at a domain root or in a subfolder.

- Build command: `pnpm build`
- Output directory: `dist`
- Node version: 22 (see `.node-version`)

The page must be served over HTTPS (or from localhost), because the `pulse` and `steps` nodes use audio worklets, which browsers only allow in secure contexts.
