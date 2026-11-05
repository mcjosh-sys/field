"""Scene composer: turns a free-text scene description into a *score*.

The score is a plain JSON-serialisable dict describing layered synthesized
sound sources, a musical system (root + mode), spatial character and a
visual palette. The browser's Web Audio engine renders it in real time;
nothing here touches audio directly.

Parsing is deterministic: the same text always yields the same score
(a seed is derived from the normalised text), which makes scenes
shareable and testable.
"""
from __future__ import annotations

import hashlib
import random
import re

# ---------------------------------------------------------------- taxonomy
# Environment keyword -> layer weights. Weights are relative; they are
# blended when several environments match, then normalised per layer.
_ENVIRONMENTS: dict[str, dict] = {
    "rain": {
        "words": ["rain", "rainfall", "drizzle", "downpour", "shower", "monsoon", "raindrops"],
        "layers": {"rain": 1.0, "wind": 0.35, "pad": 0.5, "motes": 0.4},
        "space": 0.45, "brightness": 0.45, "palette": ["#0d1417", "#5b7a84", "#9db8bf", "#d8e2dd"],
    },
    "storm": {
        "words": ["storm", "thunder", "lightning", "tempest", "hurricane"],
        "layers": {"rain": 0.8, "wind": 0.9, "thunder": 1.0, "rumble": 0.7, "pad": 0.55},
        "space": 0.6, "brightness": 0.3, "palette": ["#0b0e13", "#44506b", "#8b9bb4", "#e8e4d2"],
    },
    "ocean": {
        "words": ["ocean", "sea", "beach", "shore", "coast", "waves", "surf", "tide", "seaside", "bay", "lagoon"],
        "layers": {"ocean": 1.0, "wind": 0.45, "pad": 0.55, "motes": 0.5, "birds": 0.25},
        "space": 0.5, "brightness": 0.55, "palette": ["#08141a", "#1f4d5a", "#4f8d96", "#d9e8d8"],
    },
    "forest": {
        "words": ["forest", "woods", "woodland", "jungle", "rainforest", "grove", "trees", "canopy"],
        "layers": {"leaves": 0.8, "wind": 0.5, "birds": 0.8, "insects": 0.4, "pad": 0.5, "motes": 0.45, "stream": 0.25},
        "space": 0.4, "brightness": 0.5, "palette": ["#0a120c", "#2c4a30", "#6d9160", "#e4e3c2"],
    },
    "river": {
        "words": ["river", "stream", "brook", "creek", "waterfall", "cascade", "spring"],
        "layers": {"stream": 1.0, "birds": 0.35, "pad": 0.5, "motes": 0.55, "leaves": 0.3},
        "space": 0.35, "brightness": 0.6, "palette": ["#0a1512", "#2e5d50", "#6fae9c", "#e6ecd8"],
    },
    "meadow": {
        "words": ["meadow", "field", "prairie", "grassland", "pasture", "garden", "valley"],
        "layers": {"wind": 0.5, "leaves": 0.5, "birds": 0.9, "insects": 0.55, "pad": 0.6, "motes": 0.6},
        "space": 0.3, "brightness": 0.7, "palette": ["#101409", "#4c5d2a", "#93a85c", "#f0e9c8"],
    },
    "desert": {
        "words": ["desert", "dune", "dunes", "sahara", "arid", "canyon", "mesa"],
        "layers": {"wind": 1.0, "pad": 0.6, "rumble": 0.25, "motes": 0.35, "chimes": 0.3},
        "space": 0.55, "brightness": 0.5, "palette": ["#171008", "#7a5426", "#c19a5b", "#f2e3c2"],
    },
    "mountain": {
        "words": ["mountain", "alpine", "peak", "summit", "cliff", "highland", "glacier"],
        "layers": {"wind": 0.95, "pad": 0.65, "rumble": 0.3, "motes": 0.4, "birds": 0.2},
        "space": 0.7, "brightness": 0.55, "palette": ["#0c1116", "#3f5568", "#7e9db3", "#eef2ec"],
    },
    "cave": {
        "words": ["cave", "cavern", "grotto", "underground", "tunnel", "catacomb"],
        "layers": {"drips": 1.0, "rumble": 0.65, "pad": 0.6, "wind": 0.25, "motes": 0.3},
        "space": 0.95, "brightness": 0.2, "palette": ["#07080a", "#2b3138", "#5d6a72", "#c9d4cf"],
    },
    "night": {
        "words": ["night", "midnight", "nocturnal", "moonlight", "starry", "stars", "dusk", "twilight"],
        "layers": {"insects": 0.75, "pad": 0.7, "motes": 0.5, "wind": 0.3, "chimes": 0.35},
        "space": 0.6, "brightness": 0.3, "palette": ["#060a12", "#24314d", "#5d729c", "#e6e9d8"],
    },
    "dawn": {
        "words": ["dawn", "sunrise", "morning", "daybreak", "sunset", "golden hour", "evening"],
        "layers": {"birds": 0.95, "pad": 0.7, "motes": 0.65, "wind": 0.3, "insects": 0.25, "leaves": 0.3},
        "space": 0.4, "brightness": 0.7, "palette": ["#140f0a", "#7d4b2a", "#c98d55", "#f4e7c6"],
    },
    "snow": {
        "words": ["snow", "winter", "frozen", "ice", "arctic", "blizzard", "frost"],
        "layers": {"wind": 0.8, "pad": 0.65, "chimes": 0.55, "motes": 0.4},
        "space": 0.65, "brightness": 0.65, "palette": ["#0d1216", "#4b6472", "#93b3be", "#f2f4ee"],
    },
    "fire": {
        "words": ["fire", "campfire", "fireplace", "hearth", "bonfire", "embers", "cabin"],
        "layers": {"fire": 1.0, "pad": 0.55, "wind": 0.25, "insects": 0.3, "motes": 0.35},
        "space": 0.3, "brightness": 0.4, "palette": ["#130a06", "#6e3218", "#b96a35", "#f2dcbc"],
    },
    "city": {
        "words": ["city", "urban", "street", "downtown", "traffic", "rooftop", "station", "subway"],
        "layers": {"city": 1.0, "rumble": 0.5, "pad": 0.5, "motes": 0.35, "rain": 0.2},
        "space": 0.5, "brightness": 0.4, "palette": ["#0c0d10", "#3d4350", "#7d8794", "#e8dfc8"],
    },
    "space": {
        "words": ["space", "orbital", "station", "cosmos", "nebula", "interstellar", "spaceship", "void"],
        "layers": {"pad": 0.9, "rumble": 0.7, "motes": 0.6, "chimes": 0.45, "wind": 0.2},
        "space": 0.9, "brightness": 0.45, "palette": ["#05070c", "#26314a", "#5f7196", "#e3e8d8"],
    },
    "underwater": {
        "words": ["underwater", "submerged", "abyss", "deep sea", "beneath the waves"],
        "layers": {"ocean": 0.7, "rumble": 0.6, "drips": 0.5, "pad": 0.7, "motes": 0.45},
        "space": 0.85, "brightness": 0.25, "palette": ["#04100f", "#14504c", "#3d8a80", "#d4e8d8"],
    },
    "temple": {
        "words": ["temple", "monastery", "shrine", "cathedral", "chapel", "zen", "sanctuary"],
        "layers": {"chimes": 0.9, "pad": 0.8, "wind": 0.3, "birds": 0.3, "motes": 0.5},
        "space": 0.85, "brightness": 0.5, "palette": ["#100e09", "#5d4f2e", "#a28c58", "#f0e8d0"],
    },
    "volcano": {
        "words": ["volcano", "volcanic", "lava", "magma", "geothermal", "hot spring"],
        "layers": {"rumble": 1.0, "fire": 0.6, "wind": 0.6, "stream": 0.4, "pad": 0.5},
        "space": 0.55, "brightness": 0.3, "palette": ["#120706", "#5e2418", "#a8522f", "#f0dcc0"],
    },
}

# Mood words nudge the musical system and global character.
_MOODS: dict[str, dict] = {
    "calm": {"words": ["calm", "peaceful", "serene", "gentle", "quiet", "still", "tranquil", "soft"],
             "density": -0.25, "motion": -0.3, "mode_pref": ["lydian", "major_pent", "dorian"]},
    "dark": {"words": ["dark", "eerie", "haunted", "ominous", "foreboding", "gloomy", "somber"],
             "density": -0.1, "brightness": -0.2, "mode_pref": ["aeolian", "phrygian", "minor_pent"]},
    "bright": {"words": ["bright", "sunny", "warm", "golden", "radiant", "joyful", "uplifting"],
               "brightness": 0.2, "density": 0.1, "mode_pref": ["major_pent", "lydian", "mixolydian"]},
    "melancholy": {"words": ["melancholy", "melancholic", "sad", "lonely", "wistful", "nostalgic", "forgotten", "abandoned"],
                   "density": -0.15, "mode_pref": ["dorian", "aeolian", "minor_pent"]},
    "wild": {"words": ["wild", "raging", "violent", "fierce", "howling", "turbulent"],
             "density": 0.3, "motion": 0.4, "intensity": 0.35},
    "vast": {"words": ["vast", "endless", "infinite", "expansive", "immense", "boundless"],
             "space": 0.25, "motion": -0.2},
    "intimate": {"words": ["intimate", "cosy", "cozy", "small", "sheltered", "hushed"],
                 "space": -0.25, "density": -0.1},
}

_MODES: dict[str, list[int]] = {
    "major_pent": [0, 2, 4, 7, 9],
    "minor_pent": [0, 3, 5, 7, 10],
    "dorian": [0, 2, 3, 5, 7, 9, 10],
    "aeolian": [0, 2, 3, 5, 7, 8, 10],
    "lydian": [0, 2, 4, 6, 7, 9, 11],
    "mixolydian": [0, 2, 4, 5, 7, 9, 10],
    "phrygian": [0, 1, 3, 5, 7, 8, 10],
    "hirajoshi": [0, 2, 3, 7, 8],
}
_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

_LAYER_LABELS = {
    "rain": "Rain", "ocean": "Ocean swell", "wind": "Wind", "stream": "Stream",
    "thunder": "Thunder", "birds": "Birdsong", "insects": "Insects",
    "leaves": "Leaves", "fire": "Fire", "drips": "Drips", "city": "City hum",
    "pad": "Pad / drone", "motes": "Melodic motes", "chimes": "Chimes",
    "rumble": "Sub rumble",
}

_INTENSITY_WORDS = {
    "heavy": 0.3, "intense": 0.3, "strong": 0.25, "distant": -0.2,
    "faint": -0.3, "light": -0.2, "gentle": -0.15, "soft": -0.15,
}

PRESETS = [
    "Heavy rain on a forest canopy at night, distant thunder",
    "Ocean waves at dawn, gulls far away, warm and calm",
    "A mountain summit above the clouds, vast wind, thin air",
    "Deep cave with slow water drips and a low earth rumble",
    "Summer meadow at dusk — crickets, birds settling, gentle breeze",
    "Desert dunes at midday, endless wind and heat shimmer",
    "Snowfall in a silent pine forest, muted and still",
    "Campfire by a river under a starry sky",
    "Underwater abyss, slow pressure, distant whale-like tones",
    "A stone temple in the mountains, wind chimes, morning birds",
    "Rainy city rooftop at midnight, traffic hum far below",
    "Orbital station drifting through a nebula, vast and quiet",
]


def _clamp(value: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, value))


def _seed_for(text: str) -> int:
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return int(digest[:12], 16)


def _title(text: str) -> str:
    clean = re.sub(r"\s+", " ", text).strip(" .,-—")
    return (clean[:1].upper() + clean[1:]) if clean else "Untitled scene"


def compose(text: str) -> dict:
    """Parse free text into a renderable score. Deterministic per text."""
    raw = text.strip()
    norm = re.sub(r"\s+", " ", raw.lower())
    if not norm:
        raise ValueError("describe a scene first")
    rng = random.Random(_seed_for(norm))

    # --- environment matching (word-boundary, supports multi-word) --------
    matched: list[tuple[str, dict, int]] = []
    for name, env in _ENVIRONMENTS.items():
        hits = sum(1 for w in env["words"]
                   if re.search(r"\b" + re.escape(w) + r"\b", norm))
        if hits:
            matched.append((name, env, hits))
    if not matched:  # unknown scene → a generic open-air nocturne
        matched = [("night", _ENVIRONMENTS["night"], 1),
                   ("forest", _ENVIRONMENTS["forest"], 1)]
    matched.sort(key=lambda m: -m[2])

    weights: dict[str, float] = {}
    space = bright = 0.0
    total_hits = sum(h for _, _, h in matched)
    for _, env, hits in matched:
        share = hits / total_hits
        space += env["space"] * share
        bright += env["brightness"] * share
        for layer, w in env["layers"].items():
            weights[layer] = max(weights.get(layer, 0.0), w) if layer in weights else w * (0.65 + 0.35 * share)

    # --- mood + intensity modifiers ---------------------------------------
    density, motion, intensity = 0.5, 0.5, 0.6
    mode_pool: list[str] = []
    moods_hit: list[str] = []
    for mood, spec in _MOODS.items():
        if any(re.search(r"\b" + re.escape(w) + r"\b", norm) for w in spec["words"]):
            moods_hit.append(mood)
            density += spec.get("density", 0.0)
            motion += spec.get("motion", 0.0)
            intensity += spec.get("intensity", 0.0)
            bright += spec.get("brightness", 0.0)
            space += spec.get("space", 0.0)
            mode_pool += spec.get("mode_pref", [])
    for word, delta in _INTENSITY_WORDS.items():
        if re.search(r"\b" + word + r"\b", norm):
            intensity += delta

    # --- musical system ------------------------------------------------------
    mode = rng.choice(mode_pool) if mode_pool else rng.choice(
        ["dorian", "lydian", "minor_pent", "hirajoshi", "major_pent"])
    root_midi = rng.choice([45, 47, 48, 50, 52, 53])  # A2..F3 region
    root_name = _NOTE_NAMES[root_midi % 12]

    # --- layers: drop whisper-quiet ones, give each its own character -------
    layers = []
    for kind, w in sorted(weights.items(), key=lambda kv: -kv[1]):
        level = _clamp(w * _clamp(intensity + 0.4) * rng.uniform(0.9, 1.05))
        if level < 0.12:
            continue
        layers.append({
            "kind": kind,
            "label": _LAYER_LABELS[kind],
            "level": round(level, 3),
            "pan": round(rng.uniform(-0.35, 0.35), 3),
            "rate": round(rng.uniform(0.85, 1.15), 3),   # per-layer time feel
            "tone": round(_clamp(bright + rng.uniform(-0.1, 0.1)), 3),
        })
    layers = layers[:8]  # strongest eight — a clear mix beats a crowded one
    if not any(l["kind"] == "pad" for l in layers):  # always a harmonic bed
        layers.append({"kind": "pad", "label": _LAYER_LABELS["pad"], "level": 0.45,
                       "pan": 0.0, "rate": 1.0, "tone": round(_clamp(bright), 3)})

    primary = matched[0][1]
    return {
        "title": _title(raw),
        "text": raw,
        "seed": _seed_for(norm),
        "environments": [name for name, _, _ in matched],
        "moods": moods_hit,
        "music": {
            "root_midi": root_midi, "root_name": root_name,
            "mode": mode, "scale": _MODES[mode],
            "chord_every_s": round(rng.uniform(18, 34), 1),
        },
        "character": {
            "space": round(_clamp(space), 3),
            "brightness": round(_clamp(bright), 3),
            "density": round(_clamp(density), 3),
            "motion": round(_clamp(motion), 3),
            "intensity": round(_clamp(intensity), 3),
        },
        "palette": primary["palette"],
        "layers": layers,
    }
