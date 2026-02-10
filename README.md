# ListenToLines

Sheet music to audio, entirely in your browser.

Drop in a MusicXML, MIDI, or PDF file and hear it played back with SoundFont-quality instruments. Nothing leaves your machine.

## Features

- **MusicXML support** -- `.xml`, `.musicxml`, `.mxl` (compressed). Full notation coverage: notes, rests, chords, ties, slurs, tuplets, grace notes, dynamics, articulations, tempo markings, key/time signatures, repeats, voltas, ornaments (trills, turns, mordents, tremolo), transposition, multi-part/multi-voice scores, percussion
- **MIDI support** -- `.mid`, `.midi`. Format 0, 1, and 2. All channel messages, tempo changes, program changes, multi-track
- **PDF support** -- Renders PDF sheet music pages for visual reference. Extracts embedded MusicXML metadata when available
- **128 General MIDI instruments** -- Piano, strings, brass, woodwinds, synths, percussion, and more via MusyngKite SoundFont samples
- **Transport controls** -- Play, pause, stop, seek. Keyboard shortcuts (Space, Escape)
- **Per-part mute/solo** -- Toggle individual instrument parts on and off
- **Tempo and volume** -- Adjustable playback speed (25% to 250%) and volume
- **WAV export** -- Render the full score to a downloadable WAV file
- **Local processing** -- Zero server calls. All parsing and synthesis happen client-side
- **Minimalist UI** -- Clean black and white interface, no clutter

## Supported Notation

| Category | Elements |
|---|---|
| Notes | Pitches, rests, chords, unpitched percussion |
| Durations | 1024th through maxima, dotted, double-dotted |
| Tuplets | Any ratio (triplets, quintuplets, etc.) |
| Grace notes | Acciaccatura, appoggiatura, steal-time |
| Dynamics | pppppp through ffffff, sfz, fp, rfz, and more |
| Articulations | Staccato, accent, marcato, tenuto, spiccato, etc. |
| Ornaments | Trill, mordent, turn, inverted turn, tremolo |
| Structure | Repeats, forward/backward, voltas |
| Expression | Crescendo/decrescendo wedges, fermata |
| Instruments | All 128 GM programs, percussion channel |
| Score | Multiple parts, voices, staves, transposition |
| Key/Time | All key signatures, all time signatures |
| Tempo | Metronome markings, mid-score tempo changes |

## Usage

1. Open [the site](https://nagusame.cs.github.io/ListenToLines/) (or serve locally)
2. Drop a file or click Choose File
3. Press play

Keyboard: Space to play/pause, Escape to stop.

## Local Development

Serve the project root with any static server:

```
npx serve .
```

Or open `index.html` directly (some browsers require a server for ES module imports).

## File Format Notes

- **Best results**: MusicXML exported from MuseScore, Finale, Sibelius, Dorico, or Noteflight
- **MIDI**: Works well but lacks some notation detail (dynamics, articulations)
- **PDF**: Displayed visually. For playback from PDF sheet music, re-export from your notation software as MusicXML or MIDI

## License

MIT