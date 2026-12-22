import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

import render


class WorkerTests(unittest.TestCase):
    def test_scale_and_choose_in_note_and_octave_controls(self):
        source = (
            'd8 $ s "juno*5" # note (scale "minPent" (irand 5)) # octave (choose [4,5,6])\n'
            'd9 $ s "juno*5" # note (scale "minPent" "0 1 2 3 4")'
        )
        tracks = render.render(source, "", 468, 1)
        notes = [0, 3, 5, 7, 10]
        self.assertEqual([e["controls"]["note"][1] for e in tracks["d9"]], notes)
        self.assertEqual(len(tracks["d8"]), 5)
        for event in tracks["d8"]:
            self.assertIn(event["controls"]["note"][1], notes)
            self.assertIn(event["controls"]["octave"][1], (4, 5, 6))

    def assert_stopped(self, failure, **kwargs):
        launched = []
        popen = subprocess.Popen

        def observe(*args, **opts):
            proc = popen(*args, **opts)
            launched.append((proc, Path(opts["cwd"])))
            return proc

        with patch.object(subprocess, "Popen", observe), self.assertRaises(failure):
            render._run("print (sum [1..] :: Integer)\n", **kwargs)
        [(proc, work)] = launched
        self.assertIsNotNone(proc.returncode)
        with self.assertRaises(ProcessLookupError):
            os.killpg(proc.pid, 0)
        self.assertFalse(work.exists())

    def test_no_source_io(self):
        with tempfile.TemporaryDirectory() as work, patch.object(render, "_run") as worker:
            sentinel = Path(work) / "unexpected"
            for prefix in ("", "resetCycles >> ", "d2 $ "):
                with self.assertRaises(ValueError):
                    render.render(f'd1 z\n{prefix}writeFile "{sentinel}" "bad"', "", 0, 1)
            worker.assert_not_called()
            self.assertFalse(sentinel.exists())

    def test_deadline(self):
        self.assert_stopped(TimeoutError, timeout=0.15)

    def test_cancel_running(self):
        cancel = threading.Event()
        timer = threading.Timer(0.25, cancel.set)
        timer.start()
        try:
            self.assert_stopped(render.Cancelled, cancel=cancel)
        finally:
            timer.cancel()
            timer.join()

    def test_limits(self):
        with patch.object(render, "MAX_OUTPUT", 65536), self.assertRaisesRegex(
                RuntimeError, "output limit"):
            render._run("putStrLn (replicate 100000 'x')\n")
        for start, cycles in [(-1, 1), (0, 0), (0, 4097), (0.25, 1)]:
            with self.assertRaises(ValueError):
                render.render('d1 $ s "bd"', "", start, cycles)

    def test_nonfinite_controls_abort_entire_render(self):
        for ratio in ("0/0", "1/0", "(-1)/0"):
            with self.subTest(ratio=ratio), self.assertRaisesRegex(ValueError, "nonfinite"):
                render.render(f'd1 $ s "bd"\nd2 $ s "hh" # gain ({ratio})', "", 0, 1)

    def test_no_partial_success(self):
        with self.assertRaises(RuntimeError):
            render.render('d1 $ s "bd"\nd16 $ gain', "", 0, 1)

    def test_nonfixture(self):
        lanes = render.render('d16 $ s "hh*2" # pan 0.25', "", 7, 2)
        events = lanes["d16"]
        self.assertEqual(len(events), 4)
        self.assertEqual(events[0]["part"], [[7, 1], [15, 2]])
        self.assertEqual(events[-1]["controls"]["pan"], ["VF", 0.25])
