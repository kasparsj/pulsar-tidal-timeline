"""Reader regressions, independent of the renderer subprocess."""

from pathlib import Path
import tempfile
import unittest

import score


SCORE_DIR = Path.home() / "Work2/TidalCycles/projects/homo_deus/chaoslab14/ten-sections"


class ScoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = score.read_text(SCORE_DIR / "02.tidal")
        cls.setup = score.read_text(SCORE_DIR / "00-setup.tidal")

    def test_actual_score(self):
        definitions, lanes = score.compile_score(self.source, self.setup)
        self.assertEqual(set(lanes), {"d" + str(i) for i in range(1, 11)})
        self.assertIn("let arrLocal_sec xs = sections 16 xs", definitions)
        self.assertEqual(lanes["d2"], "arrLocal_pulseShake")
        self.assertIn("arrLocal_sec", lanes["d1"])
        self.assertEqual({lanes[key] for key in ("d4", "d5", "d9", "d10")}, {"z"})
        self.assertNotIn("resetCycles", "\n".join(definitions))

    def test_edits_and_dependencies(self):
        modified = self.source.replace("  d2 pulseShake", '  d2 $ pulseShake # pan "0.4 0.6"')
        setup = self.setup.replace("sections 16 xs", "sections 8 xs")
        definitions, lanes = score.compile_score(modified, setup)
        self.assertEqual(lanes["d2"], 'arrLocal_pulseShake # pan "0.4 0.6"')
        self.assertIn("let arrLocal_sec xs = sections 8 xs", definitions)
        self.assertIn("let broken = \"~ 1 ~ 1 ~ ~ ~ 1\" :: Pattern Bool", definitions)
        with self.assertRaisesRegex(ValueError, "unknown pure identifier: sec"):
            score.compile_score(self.source, "")

    def test_local_definition_and_d16(self):
        definitions, lanes = score.compile_score(
            'let kick = s "bd"\ndo\n  d16 $ kick # gain 0.5\n  d11 z', ""
        )
        self.assertIn('let arrLocal_kick = s "bd"', definitions)
        self.assertEqual(lanes, {"d16": "arrLocal_kick # gain 0.5", "d11": "z"})

    def test_unknown_or_effectful_source_rejected(self):
        examples = (
            'd1 $ putStrLn "text"',
            'd1 unknown',
            'd1 (s "bd")\n:load another.hs',
            'do\n  d1 z\n  hush',
            'd1 z\nresetCycles >> print 5',
            'd1 z\nsetLength "05:00" >> hush',
            'd1 (s "bd"; print 5)',
            'let x = readFile "file"\nd1 x',
            'let gain = s "bd"\nd1 gain',
            'd1 (s "bd"\n',
            'd1 z\nd1 s "cp"',
            'd1 $ s "bd" --> s "hh"',
            'd1 $ s "bd" # gain 1--+2',
            'let where = s "bd"\nd1 where',
            'let case = s "bd"\nd1 case',
            r'd1 $ s "bd" --\ gain 0',
            'd17 z',
            'd1 s "bd"',
            'd1 z\n  d2 z',
            'do\n  d1 z\n d2 z',
            'do\n',
            'd1 z\ndo\n',
            'do\nd1 z',
            'd1 s "bd\n  cp"',
            'd1 $ s "bd" # gain 1s "cp"',
            'd1 z\nresetCycles >> putStrLn "text"',
        )
        for source in examples:
            with self.subTest(source=source), self.assertRaises(ValueError):
                score.compile_score(source, self.setup)

    def test_comments_are_ignored_only_outside_strings(self):
        _, lanes = score.compile_score('d1 $ s "a--b" -- keep literal', "")
        self.assertEqual(lanes["d1"], 's "a--b"')

    def test_bounded_reads_and_hash_mismatch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "score"
            path.write_bytes(b"x" * (score.MAX_SOURCE_BYTES + 1))
            with self.assertRaisesRegex(ValueError, "bounded regular"):
                score.read_text(path)
            link = root / "link"
            link.symlink_to(path)
            with self.assertRaises(ValueError):
                score.read_text(link)
            path = root / next(iter(score.HELPERS))
            path.parent.mkdir(parents=True)
            path.write_text("changed")
            with self.assertRaisesRegex(ValueError, "unsupported helper revision"):
                score._helper_commands(root)


if __name__ == "__main__":
    unittest.main()
