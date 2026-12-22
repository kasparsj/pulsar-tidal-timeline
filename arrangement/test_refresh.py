"""Exercise the same framed supervisor used by Pulsar, including retirement."""
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

import render


class RefreshTests(unittest.TestCase):
    def test_dependency_changes_and_order(self):
        cache = {}
        scripts = []
        with render.interpreter() as run:
            def capture(script, *args):
                scripts.append(script)
                return run(script, *args)

            def request(source, start=0):
                return render.arrangement(source, "", start, 2, execute=capture, cache=cache)

            original = 'let tone = s "hh"\nlet alias = tone\nd1 alias\nd2 $ s "bd"'
            first = request(original)
            changed = original.replace('"hh"', '"sn"')
            second = request(changed)
            self.assertIn("let arrQuery0 =", scripts[-1])
            self.assertNotIn("let arrQuery1 =", scripts[-1])
            self.assertNotEqual(first["tracks"]["d1"], second["tracks"]["d1"])
            self.assertEqual(first["tracks"]["d2"], second["tracks"]["d2"])
            with self.assertRaises(ValueError):
                request('d1 alias')
            self.assertEqual(second, request(changed))
            self.assertNotIn("let arrQuery", scripts[-1])
            # Cached rows count toward the same whole-request byte limit.
            with patch.object(render, 'MAX_OUTPUT', 32), self.assertRaisesRegex(RuntimeError, "output limit"):
                request(changed)
            shifted = request(changed, 2)
            self.assertIn("let arrQuery1 =", scripts[-1])
            self.assertEqual(shifted, render.arrangement(changed, "", 2, 2))

    def test_framing_retirement_failure_and_restart(self):
        def run(lines, success):
            data = "".join(json.dumps(dict(source=line, setup="", start=0, cycles=1)) + "\n"
                           for line in lines)
            proc = subprocess.run([sys.executable, "-I", "-S", "-B",
                                   str(Path(__file__).with_name("preload.py"))],
                                  input=data, capture_output=True, text=True, timeout=40)
            self.assertEqual(proc.returncode == 0, success, proc.stderr)
            return [json.loads(row) for row in proc.stdout.splitlines()]

        a = 'let tone = s "hh"\nd1 tone'
        b = a.replace('"hh"', '"bd"')
        rows = run([a, b] * 7 + ['d1 tone', a], True)
        self.assertEqual(len(rows), 16)
        self.assertNotEqual(rows[0], rows[1])
        self.assertEqual(rows[:14], rows[:2] * 7)
        self.assertIn("unknown pure identifier", rows[14]["error"])
        self.assertEqual(rows[15], rows[0])
        self.assertEqual(run([a, 'd1 $ gain'], False), rows[:1])
        self.assertEqual(run([b], True), [rows[1]])
