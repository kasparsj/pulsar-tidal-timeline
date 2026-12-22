"""One complete offline arrangement per isolated GHCi invocation."""
import argparse
import json
import math
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

import score

MAX_OUTPUT = 8 * 1024 * 1024
# Apply limits before exec without running Python preexec_fn in a threaded host.
_LAUNCH = """
import os, resource, sys
for kind, cap in [(resource.RLIMIT_CPU, 25), (resource.RLIMIT_CORE, 0),
                  (resource.RLIMIT_FSIZE, int(sys.argv[1]))]:
    resource.setrlimit(kind, (cap, cap))
os.execv(sys.argv[2], sys.argv[2:])
"""


class Cancelled(RuntimeError):
    pass


def _check(deadline, cancel):
    if cancel is not None and cancel.is_set():
        raise Cancelled("render cancelled")
    if time.monotonic() >= deadline:
        raise TimeoutError("render deadline exceeded")


def _run(script, timeout=30, cancel=None):
    """Private trusted harness only. Never pass score text here."""
    deadline = time.monotonic() + timeout
    _check(deadline, cancel)
    ghci = shutil.which("ghci")
    if not ghci or not os.path.isabs(ghci):
        raise RuntimeError("expected installed ghci on an absolute PATH")
    with tempfile.TemporaryDirectory(prefix="arrangement-") as work:
        root = Path(work)
        env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()),
                   TMPDIR=work, LANG="en_US.UTF-8", GHC_ENVIRONMENT="-")
        with (root / "input").open("w+b") as inp, (root / "output").open("w+b") as out, \
                (root / "errors").open("w+b") as err:
            inp.write(script.encode())
            inp.seek(0)
            proc = subprocess.Popen(
                [sys.executable, "-I", "-S", "-c", _LAUNCH, str(MAX_OUTPUT),
                 ghci, "-ignore-dot-ghci", "-v0", "-package-env", "-",
                 "+RTS", "-M384m", "-K16m", "-RTS"],
                cwd=work, env=env, stdin=inp, stdout=out, stderr=err,
                start_new_session=True)
            try:
                while proc.poll() is None:
                    _check(deadline, cancel)
                    time.sleep(0.01)
            finally:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait()
            _check(deadline, cancel)
            if any(os.fstat(f.fileno()).st_size >= MAX_OUTPUT for f in (out, err)):
                raise RuntimeError("worker output limit exceeded")
            err.seek(0)
            diagnostic = err.read(1500).decode(errors="replace").strip()
            if proc.returncode or diagnostic:
                raise RuntimeError(f"GHCi failed ({proc.returncode}) {diagnostic}")
            out.seek(0)
            return out.read().decode()


_HEADER = r"""
:set -XOverloadedStrings -XNoMonomorphismRestriction
import Sound.Tidal.Context
import qualified Data.Map.Strict as M
import qualified Data.List as L
import qualified Data.Ratio as R
let arrArray xs = "[" ++ L.intercalate "," xs ++ "]"
let arrTime x = arrArray [show (R.numerator x), show (R.denominator x)]
let arrArc (Arc a b) = arrArray [arrTime a, arrTime b]
let arrPair k v = arrArray [show (k :: String),v]
:{
let arrVal (VS x) = arrPair "VS" (show x)
    arrVal (VI x) = arrPair "VI" (show x)
    arrVal (VF x) = arrPair "VF" (show x)
    arrVal (VN x) = arrPair "VN" (show (unNote x))
    arrVal (VR x) = arrPair "VR" (arrTime x)
    arrVal (VB x) = arrPair "VB" (if x then "true" else "false")
    arrVal _ = error "unsupported control"
:}
let arrEvent e = arrArray [maybe "null" arrArc (whole e), arrArc (part e), arrArray [arrPair k (arrVal v) | (k,v) <- M.toAscList (value e)]]
let arrLane k a p = putStrLn (arrPair k (arrArray (map arrEvent (queryArc (p :: ControlPattern) a))))
"""


def _reject_constant(value):
    raise ValueError(f"nonfinite control: {value}")


def render(source, setup, start, cycles, *, timeout=30, cancel=None):
    """Return all lanes or raise. cancel may be a threading.Event."""
    if type(start) is not int or not 0 <= start <= 10**9:
        raise ValueError("start must be an integer in 0..1000000000")
    if type(cycles) is not int or not 1 <= cycles <= 4096:
        raise ValueError("cycles must be an integer in 1..4096")
    if not math.isfinite(timeout) or not 0 < timeout <= 30:
        raise ValueError("timeout must be in (0,30]")
    deadline = time.monotonic() + timeout
    _check(deadline, cancel)
    definitions, lanes = score.compile_score(source, setup)
    commands = [_HEADER, *definitions]
    for lane, expr in lanes.items():
        commands.append(f'arrLane "{lane}" (Arc {start} {start + cycles}) ({expr})')
    commands.append('putStrLn "DONE"')
    rows = _run("\n".join(commands) + "\n", deadline - time.monotonic(), cancel).splitlines()
    if len(rows) != len(lanes) + 1 or rows[-1] != "DONE":
        raise RuntimeError("incomplete arrangement")
    result = {}
    for expected, line in zip(lanes, rows):
        lane, events = json.loads(line, parse_constant=_reject_constant)
        if lane != expected:
            raise RuntimeError("unexpected worker lane")
        result[lane] = [dict(whole=w, part=p, controls=dict(c)) for w, p, c in events]
        _check(deadline, cancel)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("score", type=Path)
    parser.add_argument("--setup", type=Path)
    parser.add_argument("--start", type=int, default=0)
    parser.add_argument("--cycles", type=int, required=True)
    parser.add_argument("--timeout", type=float, default=30)
    args = parser.parse_args()
    cancel = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: cancel.set())
    try:
        tracks = render(score.read_text(args.score),
                        score.read_text(args.setup) if args.setup else "",
                        args.start, args.cycles, timeout=args.timeout, cancel=cancel)
        print(json.dumps(dict(start=args.start, cycles=args.cycles, tracks=tracks),
                         allow_nan=False, separators=(",", ":")))
    except (ValueError, RuntimeError, OSError) as exc:
        parser.exit(1, f"render error: {exc}\n")


if __name__ == "__main__":
    main()
