import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from composer import PRESETS, compose  # noqa: E402

KNOWN_LAYERS = {
    "rain", "ocean", "wind", "stream", "thunder", "birds", "insects",
    "leaves", "fire", "drips", "city", "pad", "motes", "chimes", "rumble",
}


def kinds(score):
    return {layer["kind"] for layer in score["layers"]}


class ComposeTests(unittest.TestCase):
    def test_deterministic(self):
        text = "Heavy rain on a forest canopy at night, distant thunder"
        self.assertEqual(compose(text), compose(text))

    def test_empty_raises(self):
        with self.assertRaises(ValueError):
            compose("   ")

    def test_rain_storm_layers(self):
        score = compose("a violent storm with heavy rain and thunder")
        self.assertIn("rain", kinds(score))
        self.assertIn("thunder", kinds(score))
        self.assertIn("storm", score["environments"])

    def test_ocean_layers(self):
        score = compose("ocean waves on a quiet beach at dawn")
        self.assertIn("ocean", kinds(score))
        self.assertIn("birds", kinds(score))

    def test_cave_is_spacious_and_dark(self):
        score = compose("deep dark cave, water dripping")
        self.assertIn("drips", kinds(score))
        self.assertGreater(score["character"]["space"], 0.75)
        self.assertLess(score["character"]["brightness"], 0.45)

    def test_unknown_scene_still_renders(self):
        score = compose("purple ziggurat of forgotten Tuesdays")
        self.assertGreaterEqual(len(score["layers"]), 3)
        self.assertIn("pad", kinds(score))

    def test_every_layer_is_renderable_and_bounded(self):
        for preset in PRESETS:
            score = compose(preset)
            self.assertTrue(kinds(score) <= KNOWN_LAYERS, preset)
            for layer in score["layers"]:
                self.assertTrue(0 < layer["level"] <= 1, layer)
                self.assertTrue(-1 <= layer["pan"] <= 1, layer)
            for value in score["character"].values():
                self.assertTrue(0 <= value <= 1)
            self.assertEqual(len(score["palette"]), 4)
            self.assertTrue(score["music"]["scale"])

    def test_mood_changes_music(self):
        bright = compose("bright sunny joyful meadow")
        dark = compose("dark eerie haunted meadow")
        self.assertIn("bright", bright["moods"])
        self.assertIn("dark", dark["moods"])
        self.assertGreater(
            bright["character"]["brightness"], dark["character"]["brightness"])

    def test_no_false_word_matches(self):
        # "training" must not match "rain"; "seaside" should match ocean.
        score = compose("training montage montage")
        self.assertNotIn("rain", score["environments"])
        self.assertIn("ocean", compose("a seaside town")["environments"])


if __name__ == "__main__":
    unittest.main()
