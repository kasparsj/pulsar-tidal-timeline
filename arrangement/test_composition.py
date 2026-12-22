"""Integration with local scores. All edits stay in memory."""
from fractions import Fraction
import unittest

import render
from test_parity import SCORE, digest


def onset(event):
    return Fraction(*event["part"][0])


class Composition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scores = [(SCORE / f"0{i}.tidal").read_text() for i in range(1, 5)]
        cls.setup = (SCORE / "00-setup.tidal").read_text()

    def combined(self, start, cycles):
        return render.arrangement(self.scores[0], self.setup, start, cycles, scores=self.scores)

    def test_manual_itinerary_and_overlap(self):
        full = self.combined(0, 512)
        tracks, cues = full["tracks"], full["cues"]
        self.assertEqual(len(tracks), 10)
        self.assertEqual(sorted(c["cycle"] for c in cues if c["action"] == "once"),
                         [0, 16, 488, 504, 512, 512])
        shots = [c["events"][0]["controls"] for c in cues if c["action"] == "once"]
        self.assertEqual([x["gain"][1] for x in shots], [0, 0.6, 0.5, 0.4, 0, 0])
        self.assertEqual(shots[0]["windrq"], ["VF", 0.4])
        self.assertEqual(shots[1]["hdcolor"], ["VI", 65280])
        self.assertEqual(shots[3]["fade"], ["VI", 6])
        for number, cycle in enumerate([318, 322, 313, 326, 328, 315, 331, 336, 340, 344], 1):
            lane = f"d{number}"
            self.assertTrue(any(c.get("lane") == lane and c["cycle"] == cycle for c in cues))
            self.assertTrue(all(onset(e) < (512 if lane == "d8" else 480) for e in tracks[lane]))
        self.assertEqual({c["lane"] for c in cues if c["cycle"] == 480 and c["action"] == "stop"},
                         tracks.keys() - {"d8"})
        self.assertTrue(any(c["cycle"] == 512 and c["action"] == "stop" and c["lane"] == "d8"
                            for c in cues))
        self.assertEqual(len([e for e in tracks["d8"] if onset(e) >= 468]), 76)
        for lane in ["d1", "d2", "d8"]:
            self.assertTrue(any(468 <= onset(e) < 480 for e in tracks[lane]))
        tail = self.combined(468, 44)
        for lane, events in tracks.items():
            self.assertEqual(digest(tail["tracks"][lane]), digest([e for e in events if onset(e) >= 468]))

    def test_one_shot_edits_and_rejection(self):
        source = self.scores[3].replace("gain 0.5", "gain 0.37").replace("legato 2", "legato 3")
        result = render.arrangement(source.replace("d8 z", "d8 silence"), self.setup, 468, 44)
        self.assertEqual(result["tracks"]["d8"][0]["controls"]["legato"], ["VF", 3])
        shots = [c for c in result["cues"] if c["action"] == "once"]
        self.assertEqual([c["events"][0]["controls"]["gain"][1] for c in shots],
                         [0.37, 0.4, 0, 0])
        for bad in [source + '\nonce $ s "extra"', source.replace("d8 z", "d8 $ readFile 1"),
                    source.replace("once $", "once $ putStrLn $", 1)]:
            with self.assertRaises(ValueError):
                render.arrangement(bad, self.setup, 468, 44)

    def test_machine_state(self):
        for start in [0, 320]:
            tracks = render.render(self.scores[2], self.setup, start, 160)
            self.assertEqual(len(tracks["d1"]), 598)
            hits = sorted(tracks["d1"], key=onset)
            values = [e["controls"]["hdfrom"] for e in hits if e["whole"][0] == e["part"][0]]
            self.assertEqual(values, [["VF", i % 14] for i in range(len(values))])
            self.assertGreater(len(values), 14)

    def test_state_identity_and_query_order(self):
        ordinary = 'let unused = hdfromseq 1 4\nd1 $ s "hdfromseq"'
        ordinary += '\nd2 $ s "foo hdfromseq bar"' + "".join(f"\nd{i} z" for i in range(3, 11))
        self.assertEqual(len(render.render(ordinary, "", 5000, 1)["d1"]), 1)
        lane = 'd1 $ s "[x*4,y*2]"'
        mixed = render.render(lane + '\nd2 $ s "bd" # hdfromseq 0 2', "", 0, 2)
        self.assertEqual(mixed["d1"], render.render(lane, "", 0, 2)["d1"])

    def test_machine_title_and_crop(self):
        source = self.scores[2]
        reference = render.render(source, self.setup, 320, 4)
        crop = render.render("\n-- rehearsal\n" + source, self.setup, 322, 2)
        self.assertEqual(crop["d1"], [e for e in reference["d1"] if onset(e) >= 322])
        for bad in [source.replace("MACHINE", "PULSE"), source.split("\n", 1)[1], "-- PULSE · test\n" + source]:
            with self.assertRaises(ValueError):
                render.render(bad, self.setup, 320, 1)
