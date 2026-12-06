# Playtest notes

What to try, what each thing is meant to do, and what is worth writing down when it doesn't. Notes like "the bass in X came out an octave low" or "kept fold lost its wires" are the most useful kind: the file or patch, what you expected, what you heard.

## Tracing

Drop a sound file on the window. The card says what it heard; flip between **original** and **sketch**.

| Try | Meant to happen | Known weak spots |
|---|---|---|
| A recording of pluck garden | Three folds (bell, melody, bass) at 2, 3 and 0.5 steps a second, plus an echo node near 0.375 s | The bell's depth and the bass's fade are approximate; echo feedback is a fixed guess (0.35) |
| A recording of noise garden, or another patch of your own | Parts you can recognise | Drums made of noise, a drifting wind band: untested as a round trip |
| A simple loop: one or two instruments, steady tempo | Notes and rhythm right, tone roughly right | Two instruments on the same rhythm in the same range blur into one |
| Chords (a strummed or pad progression) | Chord names on the card, a bass and three voices | Sevenths become triads |
| A full song (Hanoi 6 was the test) | A rough impression at best | Live tempo drift smears drums; the melody is fragments. This is what "trace a loop, not a song" would address |
| Wind, rain, surf | Noise bands that swell when the sound did | |

Worth noting for each: which part is most wrong (notes, rhythm, tone, loudness, too much room or hiss), and whether **tune by ear** made it better or worse to your ear. The band chart on the card names where the sketch and original differ most.

## The shelf

The button under the patches button, or `I`.

- Add each instrument once and listen. Which sound wrong, thin, too loud or too quiet next to the others?
- Add a few together (kick, snare, closed hat, bass). Do they sit in time and in balance?
- Open one and change its pattern or tune. Is it obvious which node to change?
- Select a fold, **+ keep a fold**, name it, reload the page: is it still under "yours"? Add it to a different patch.
- The shelf covers the left of the canvas while open. Is that in the way?

## Key, scale, and the speaker's wave

- Play any patch and watch the speaker: it should show the combined wave, shrink as the volume goes down, and go back to the icon when muted (`M`).
- Tap the speaker, then `scale`: do melodies and pitches move sensibly? Which scales sound wrong on which patches?
- Tap `key` a few times: the whole patch should move together, tunes intact.
- Is the speaker the place you would look for key and scale?

## Copying

- Select a fold, `Cmd/Ctrl` + `C`, switch patch, `Cmd/Ctrl` + `V`: the fold arrives with its inside wired, not wired to the speaker.
- Copy in one browser tab, paste in another.
- `Cmd/Ctrl` + `D` on a fold duplicates it beside itself.

## Not built yet

- Tracing a chosen loop of a song, with the original looping in step.
- The tracer using shelf instruments other than the bell.
- Dragging an instrument from the shelf to a spot on the canvas (it lands near the middle of the view).
- Renaming a fold without keeping it.
