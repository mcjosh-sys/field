# FIELD — Generative Soundscape Engine

Describe a place in words. FIELD composes it into a layered ambient
soundscape and synthesizes every sound live in your browser with the
Web Audio API. There are no recordings and no loops — rain is filtered
noise with wandering patter, birdsong is frequency-swept sine syllables,
the harmonic bed is detuned oscillators moving through slow chord
changes, and the reverb is a generated impulse response. A scene can
play forever without repeating.

## Run it

Requires Python 3.10+ (standard library only — nothing to install).

```bash
cd /workspace
python3 server.py
```

Then open <http://localhost:8000> in a browser. Headphones recommended.
Use a different port with `PORT=9000 python3 server.py`.

## How it works

| Piece | Role |
|---|---|
| [composer.py](composer.py) | Parses scene text → a deterministic *score* (seeded by the text): matched terrains (rain, ocean, cave, desert, city, orbit…), moods, a musical root + mode, layer levels/pans, spatial character and a colour palette. The same description always composes the same score. |
| [server.py](server.py) | Stdlib HTTP server. Serves the frontend and the JSON API (`POST /api/compose`, presets, saved scenes persisted to `data/scenes.json`). |
| [static/audio.js](static/audio.js) | The synthesis engine: 15 layer types (weather, water, fauna, fire, city hum, pad, melodic motes, bells, sub rumble…), generated-impulse convolution reverb, feedback delay, master compressor, random-walk modulation so nothing sits still. |
| [static/app.js](static/app.js) | UI wiring, per-layer mixer with live level dots, and a canvas visualisation (spectrum strata + drifting motes) driven by the real analyser output and the scene palette. |

Writing tips: combine a place, weather, time and mood —
*"snowfall in a silent pine forest, muted and still"*,
*"rainy city rooftop at midnight, traffic hum far below"*.
Intensity words (`heavy`, `distant`, `faint`…) and mood words
(`calm`, `eerie`, `vast`, `melancholy`…) all bend the result.

Controls: **Density** (how often events happen), **Brightness**
(master tone), **Space** (reverb size), **Motion** (how fast the
weather wanders), a 10-second fade-out for sleep, and Space to
play/pause.

The mixer lists every layer actually sounding. Each has a level and
mute, a **TUNE** panel (per-layer Tone, Activity — how busy/alive it
is — its own reverb Space, and Pan), and a **PIN**: pinned layers keep
your settings and survive scene changes, so you can carry, say, a
campfire into a rainstorm. Composing a new scene while playing never
cuts the audio — shared layers morph in place, new layers fade in
staggered, old ones fade out over the **Scene blend** time (0–20s).
Grabbing any control of a fading-out layer keeps it.

## Tests

```bash
python3 -m unittest discover -s tests -v   # composer / score logic
node tests/engine_smoke.js                 # audio engine vs a fake Web Audio API
                                           # (layers, per-layer controls, scene blending)
```
