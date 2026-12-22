"""Bounded offline arrangements in an isolated GHCi process."""
import argparse
from contextlib import contextmanager
import json
import math
from fractions import Fraction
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
    with interpreter() as execute:
        return execute(script, deadline, cancel)


@contextmanager
def interpreter():
    """Sequential trusted scripts only. Retire on interpreter failure."""
    ghci = shutil.which("ghci")
    if not ghci or not os.path.isabs(ghci):
        raise RuntimeError("expected installed ghci on an absolute PATH")
    with tempfile.TemporaryDirectory(prefix="arrangement-") as work:
        root = Path(work)
        env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()),
                   TMPDIR=work, LANG="en_US.UTF-8", GHC_ENVIRONMENT="-")
        with (root / "output").open("w+b") as out, (root / "errors").open("w+b") as err:
            proc = subprocess.Popen(
                [sys.executable, "-I", "-S", "-c", _LAUNCH, str(MAX_OUTPUT),
                 ghci, "-ignore-dot-ghci", "-v0", "-package-env", "-",
                 "+RTS", "-M384m", "-K16m", "-RTS"],
                cwd=work, env=env, stdin=subprocess.PIPE, stdout=out, stderr=err,
                start_new_session=True)

            initialized = False

            def execute(script, deadline, cancel):
                nonlocal initialized
                if script.startswith(_HEADER):
                    if initialized:
                        script = script[len(_HEADER):]
                    initialized = True
                _check(deadline, cancel)
                # Rewind the shared descriptor only after the flush barrier.
                out.seek(0)
                out.truncate()
                marker = root / "finished"
                marker.unlink(missing_ok=True)
                (root / "input").write_text(script, encoding="utf-8")
                proc.stdin.write(b':script input\nimport qualified System.IO as ArrIO\n'
                                 b'ArrIO.hFlush ArrIO.stdout >> writeFile "finished" ""\n')
                proc.stdin.flush()
                while proc.poll() is None and not marker.exists():
                    _check(deadline, cancel)
                    time.sleep(0.005)
                _check(deadline, cancel)
                if any(os.fstat(f.fileno()).st_size >= MAX_OUTPUT for f in (out, err)):
                    raise RuntimeError("worker output limit exceeded")
                if proc.poll() is not None or os.fstat(err.fileno()).st_size:
                    err.seek(0)
                    diagnostic = err.read(1500).decode(errors="replace").strip()
                    raise RuntimeError(f"GHCi failed ({proc.returncode}) {diagnostic}")
                out.seek(0)
                return out.read().decode()

            try:
                yield execute
            finally:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait()
                proc.stdin.close()


_HEADER = r"""
:set -XOverloadedStrings -XNoMonomorphismRestriction
import Sound.Tidal.Context
import qualified System.IO as ArrIO
ArrIO.hSetBuffering ArrIO.stdout (ArrIO.BlockBuffering Nothing)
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
"""


def _reject_constant(value):
    raise ValueError(f"nonfinite control: {value}")


# Reviewed cue identities. Group numbers refer to flat do blocks, and the
# occurrence order distinguishes the repeated actions in the ending.
_AUTHORED = ("EMERGENCE", "PULSE", "MACHINE", "DISSOLUTION")
_LAYOUTS = (
    [("once", 0), ("once", 0)] + [(f"d{i}", 0) for i in (10, 7, 2, 1, 6, 3, 4, 5, 8, 9)],
    [(f"d{i}", 1) for i in (2, 1, 3, 6, 7, 8, 4, 5, 9, 10)],
    [(f"d{i}", 0) for i in range(1, 11)],
    [(f"d{i}", 1) for i in (3, 4, 5, 6, 7, 9, 10)] +
    [("d8", 0), ("d1", 2), ("d2", 2), ("once", 0), ("once", 0),
     ("d8", 3), ("once", 3), ("once", 3)],
)
_MACHINE_SWAPS = dict(zip((f"d{i}" for i in range(1, 11)),
                          (318, 322, 313, 326, 328, 315, 331, 336, 340, 344)))


def _authored(source, entries, uses_state, expected=None):
    kind = None
    for line in source.splitlines():
        title = line.strip()
        if title and not title.startswith("--"):
            break
        for i, name in enumerate(_AUTHORED):
            if title.startswith(f"-- {name} ·"):
                if kind is not None:
                    raise ValueError("ambiguous authored score title")
                kind = i
    layout = [(key, group) for key, _, group in entries]
    if kind != 2 and layout == _LAYOUTS[2] and uses_state:
        raise ValueError("expected Machine title for state replay")
    if expected is not None and kind != expected:
        raise ValueError(f"expected authored score {expected + 1}")
    if kind is not None and (expected is not None or kind in (0, 2, 3)):
        if layout != _LAYOUTS[kind]:
            raise ValueError("ambiguous authored cue layout")
        if kind == 3:
            for index in (0, 1, 2, 3, 4, 5, 6, 8, 9, 12):
                if entries[index][1] not in ("z", "silence"):
                    raise ValueError("authored stop must be silence")
        shots = [expr for key, expr, _ in entries if key == "once"]
        samples = ["hd_wind", "hd_crickets", "hd_crickets", "hd_wind"]
        if any(not (expr == f's "{sample}"' or expr.startswith(f's "{sample}" # '))
               or 's' in expr[len(f's "{sample}"'):].split()
               for expr, sample in zip(shots, samples)):
            raise ValueError("ambiguous authored one-shot identity")
    return kind


def _uses_state(definitions, entries):
    # Local definitions are emitted in dependency order. TOKEN keeps quoted
    # mini-notation intact, even if a sample happens to name a helper.
    names = {"hdfromseq"}
    for line in definitions:
        if line.startswith("let arrLocal_") and not names.isdisjoint(score.TOKEN.findall(line)):
            names.add(line.split()[1])
    return any(not names.isdisjoint(score.TOKEN.findall(expr)) for _, expr, _ in entries)


def _range(start, cycles, timeout):
    if type(start) is not int or not 0 <= start <= 10**9:
        raise ValueError("start must be an integer in 0..1000000000")
    if type(cycles) is not int or not 1 <= cycles <= 4096:
        raise ValueError("cycles must be an integer in 1..4096")
    if not math.isfinite(timeout) or not 0 < timeout <= 30:
        raise ValueError("timeout must be in (0,30]")


def _event(w, p, c):
    return dict(whole=w, part=p, controls=dict(c))


def _clip(event, start, end):
    lo, hi = (Fraction(*point) for point in event["part"])
    lo, hi = max(lo, start), min(hi, end)
    if lo >= hi:
        return None
    return dict(event, part=[[lo.numerator, lo.denominator], [hi.numerator, hi.denominator]])


def _dependencies(expr, definitions):
    needed = set(score.TOKEN.findall(expr))
    used = []
    for line in reversed(definitions):
        if line.startswith("let arrLocal_") and line.split()[1] in needed:
            used.append(line)
            needed.update(score.TOKEN.findall(line))
    return tuple(used)


def arrangement(source, setup, start, cycles, *, scores=None, timeout=30, cancel=None,
                execute=None, cache=None):
    """Render a bounded single preview or the reviewed four-score itinerary."""
    _range(start, cycles, timeout)
    deadline = time.monotonic() + timeout
    end = start + cycles
    combined = scores is not None
    if combined and (not isinstance(scores, list) or len(scores) != 4 or
                     not all(isinstance(item, str) for item in scores)):
        raise ValueError("composition requires four score sources")
    programs = []
    stateful = False
    for index, text in enumerate(scores if combined else [source]):
        _check(deadline, cancel)
        definitions, entries = score.compile_program(text, setup)
        uses_state = _uses_state(definitions, entries)
        stateful |= uses_state
        kind = _authored(text, entries, uses_state, index if combined else None)
        if not combined and kind not in (0, 3):
            seen = set()
            for key, _, _ in entries:
                if key == "once" or key in seen:
                    raise ValueError("ambiguous statement without authored cue schedule")
                seen.add(key)
        programs.append((definitions, entries, kind))

    # Each query is tagged with a unique row identifier and captured before
    # another score can bind a shared definition with the same name.
    commands = [_HEADER]
    queries = []
    # Only reuse raw rows from the last successful independent preview.
    # Recheck definitions even when none of their callers changed.
    reuse = cache is not None and not combined and not stateful
    keys = {}
    hits = {}
    tracks = {}
    cues = []

    def query(expr, lo, hi, *, cue=None, lane=None):
        if lane is not None:
            tracks.setdefault(lane, [])
        if hi - lo > 4096:
            raise ValueError("state replay exceeds 4096 cycles")
        ident = f"arrQuery{len(queries)}"
        command = (f'let {ident} = queryArc ({expr} :: ControlPattern) (Arc {lo} {hi})'
                   if hi > lo else f'let {ident} = const ([] :: [Event ValueMap]) ({expr} :: ControlPattern)')
        if reuse:
            key = (command, _dependencies(expr, programs[0][0]))
            keys[ident] = key
            if key in cache:
                hits[ident] = cache[key]
        if ident not in hits:
            commands.append(command)
        queries.append((ident, lane, cue))

    def action(cycle, kind, lane=None, expr=None):
        if not (start <= cycle < end or cycle == 512 == end):
            if expr is not None:
                query(f"rotR {cycle} ({expr})", cycle,
                      cycle + 1 if stateful and cycle < start else cycle)
            return
        cue = dict(cycle=cycle, action=kind)
        if lane is not None:
            cue["lane"] = lane
        if expr is not None:
            cue["events"] = []
            query(f"rotR {cycle} ({expr})", cycle, cycle + 1, cue=cue)
        cues.append(cue)

    for definitions, entries, kind in programs:
        commands.extend(definitions)
        once_index = 0
        for index, (lane, expr, _) in enumerate(entries):
            if lane == "once":
                cycle = ((0, 16) if kind == 0 else (488, 504, 512, 512))[once_index]
                once_index += 1
                action(cycle, "once", expr=expr)
                continue
            if kind == 3:
                tracks.setdefault(lane, [])
                if index == 7:
                    lo, hi = 468, 512
                    action(lo, "replace", lane)
                else:
                    action(512 if index == 12 else 480, "stop", lane)
                    continue
            elif combined:
                if kind == 0:
                    lo, hi = 0, 160
                elif kind == 1:
                    lo, hi = 160, _MACHINE_SWAPS[lane]
                    action(lo, "replace" if expr not in ("z", "silence") else "stop", lane)
                else:
                    lo, hi = _MACHINE_SWAPS[lane], 468 if lane == "d8" else 480
                    action(lo, "replace" if expr not in ("z", "silence") else "stop", lane)
            else:
                lo = 320 if kind == 2 and start >= 320 else 0
                hi = end
            lo = lo if stateful else max(lo, start)
            query(expr, lo, min(end, hi), lane=lane)

    if stateful:
        # Stock resolveState consumes events in their supplied order. Sort by
        # part onset across lanes so a shared state key advances in time.
        commands.append(r"let arrTagged = L.sortOn (\(_, e) -> case part e of Arc a _ -> a) (concat [" +
                        ",".join(f'zip (zip (repeat "{ident}") [0 :: Int ..]) {ident}' for ident, _, _ in queries) + "])")
        commands.append("let arrResolved = L.sortOn fst (zip (map fst arrTagged) (snd (resolveState M.empty (map snd arrTagged))))")
    for ident, _, _ in queries:
        if ident in hits:
            continue
        events = f'map snd (filter ((== "{ident}") . fst . fst) arrResolved)' if stateful else ident
        commands.append(f'putStrLn (arrPair "{ident}" (arrArray (map arrEvent ({events}))))')
    commands.append('putStrLn "DONE"')
    script = "\n".join(commands) + "\n"
    raw = (execute(script, deadline, cancel) if execute else
           _run(script, deadline - time.monotonic(), cancel))
    if len(raw.encode()) + sum(len(line.encode()) + 1 for line in hits.values()) >= MAX_OUTPUT:
        raise RuntimeError("worker output limit exceeded")
    rows = raw.splitlines()
    if len(rows) + len(hits) != len(queries) + 1 or rows[-1] != "DONE":
        raise RuntimeError("incomplete arrangement")
    fresh = iter(rows)
    updated = {}
    for expected, lane, cue in queries:
        line = hits[expected] if expected in hits else next(fresh)
        if reuse:
            updated[keys[expected]] = line
        ident, events = json.loads(line, parse_constant=_reject_constant)
        if ident != expected:
            raise RuntimeError("unexpected worker query")
        if cue is not None:
            cue["events"] = [_event(*event) for event in events]
        elif lane is not None:
            tracks[lane].extend(clipped for event in events
                                if (clipped := _clip(_event(*event), start, end)) is not None)
        _check(deadline, cancel)
    result = dict(start=start, cycles=cycles, tracks=tracks)
    if cues or combined or programs[0][2] in (0, 3):
        result["cues"] = sorted(cues, key=lambda cue: cue["cycle"])
    if cache is not None:
        cache.clear()
        cache.update(updated)
    return result


def render(source, setup, start, cycles, *, timeout=30, cancel=None):
    """Return all lanes or raise. cancel may be a threading.Event."""
    return arrangement(source, setup, start, cycles, timeout=timeout, cancel=cancel)["tracks"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("score", type=Path)
    parser.add_argument("--setup", type=Path)
    parser.add_argument("--composition", action="store_true", help="render 01–04 siblings as one itinerary")
    parser.add_argument("--start", type=int, default=0)
    parser.add_argument("--cycles", type=int, required=True)
    parser.add_argument("--timeout", type=float, default=30)
    args = parser.parse_args()
    cancel = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: cancel.set())
    try:
        scores = None
        if args.composition:
            if args.score.name != "01.tidal":
                raise ValueError("--composition requires 01.tidal")
            scores = [score.read_text(args.score.with_name(f"{i:02}.tidal")) for i in range(1, 5)]
        result = arrangement(score.read_text(args.score),
                             score.read_text(args.setup) if args.setup else "",
                             args.start, args.cycles, scores=scores, timeout=args.timeout, cancel=cancel)
        print(json.dumps(result,
                         allow_nan=False, separators=(",", ":")))
    except (ValueError, RuntimeError, OSError) as exc:
        parser.exit(1, f"render error: {exc}\n")


if __name__ == "__main__":
    main()
