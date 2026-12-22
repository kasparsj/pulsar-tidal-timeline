"""Compare Pulse against independent stock Tidal query results."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import unittest

import render


SCORE = Path.home() / "Work2/TidalCycles/projects/homo_deus/chaoslab14/ten-sections"
SCORE_SHA = "85f6db0f53579f6583098e9e50ec5a330581062c6df82c2bac1f8ab5762330af"
SETUP_SHA = "b529cba099bfdb7cc25c3f85df4190b5a36437e3f959dc0d08a0ae630b649e00"

# SHA-256 per lane from independent, handwritten stock Tidal queries.
# Sorting retains coincident events and duplicates without requiring worker order.
EXPECTED = json.loads(Path(__file__).with_name("pulse-parity.json").read_text())


def digest(events):
    ordered = sorted(json.dumps(event, sort_keys=True) for event in events)
    return hashlib.sha256(json.dumps(ordered).encode()).hexdigest()


class PulseParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        score = (SCORE / "02.tidal").read_bytes()
        setup = (SCORE / "00-setup.tidal").read_bytes()
        if hashlib.sha256(score).hexdigest() != SCORE_SHA:
            raise AssertionError("02.tidal changed: revalidate handwritten oracle")
        if hashlib.sha256(setup).hexdigest() != SETUP_SHA:
            raise AssertionError("00-setup.tidal changed: revalidate handwritten oracle")
        cls.source = score.decode("utf-8")
        cls.setup = setup.decode("utf-8")

    def assert_parity(self, actual, expected):
        for lane, fingerprint in expected.items():
            with self.subTest(lane=lane):
                self.assertIn(lane, actual)
                self.assertEqual(digest(actual[lane]), fingerprint)
        for lane in actual.keys() - expected.keys():
            self.assertEqual(actual[lane], [], f"unexpected events on {lane}")

    def test_pulse_full_span_at_both_starts(self):
        rendered = {}
        for start in (0, 160):
            with self.subTest(start=start):
                actual = render.render(self.source, self.setup, start, 160)
                self.assert_parity(actual, EXPECTED[str(start)])
                for lane in ("d1", "d2", "d3", "d6", "d7", "d8"):
                    self.assertTrue(actual[lane])
                for lane in ("d4", "d5", "d9", "d10"):
                    self.assertEqual(actual[lane], [])
                self.assertTrue(any(count > 1 for count in Counter(
                    tuple(map(tuple, event["part"])) for event in actual["d7"]
                ).values()))
                rendered[start] = actual
        # The absolute start must reach the underlying continuous control pattern.
        self.assertNotEqual(
            [event["controls"]["hdfrom"] for event in rendered[0]["d1"]],
            [event["controls"]["hdfrom"] for event in rendered[160]["d1"]],
        )

    def test_user_pan_edit(self):
        source = self.source.replace("  d2 pulseShake\n", '  d2 $ pulseShake # pan "0.4 0.6"\n', 1)
        self.assertNotEqual(source, self.source)
        actual = render.render(source, self.setup, 160, 160)
        self.assert_parity(actual, EXPECTED["160-pan"])
        self.assertEqual({event["controls"]["pan"][1] for event in actual["d2"]}, {0.4, 0.6})
