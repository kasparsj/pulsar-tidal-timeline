"""Pin and render unchanged Phase 5 scores using the candidate offline compiler."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "arrangement"))
from score import HELPERS, compile_program
from render import render

PINS = {
    "00-setup.tidal": "b529cba099bfdb7cc25c3f85df4190b5a36437e3f959dc0d08a0ae630b649e00",
    "01.tidal": "389d01f8fc9fde2cd4989d4e3b3dd4f8640db7623a784572e11be167427db48a",
    "02.tidal": "85f6db0f53579f6583098e9e50ec5a330581062c6df82c2bac1f8ab5762330af",
    "03.tidal": "f6ac0da3f2a6a85d19b4d604d6d713ec7de161f2546c5c230b88d08cd270f44d",
    "04.tidal": "b75bbffbcc9525f32c4ef4879272fe86421ee68afa9116e5bb34c8a8b90a482a",
}
RANGES = {
    "01.tidal": [(0, 160)],
    "02.tidal": [(160, 320), (0, 160)],
    "03.tidal": [(320, 480)],
    "04.tidal": [(468, 512)],
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def diagnostic(exc):
    # Keep compiler reason and identifier/statement kind, excluding private source.
    detail = str(exc)
    if detail.startswith("unknown pure identifier: "):
        return detail
    match = re.match(r"unsupported (do )?statement: ['\"]([a-zA-Z0-9_]+)", detail)
    if match:
        return f"unsupported {match.group(1) or ''}statement: {match.group(2)}"
    return type(exc).__name__ + ": " + detail.split(":", 1)[0].splitlines()[0]


def run(source_root, artist_home, profile):
    for name in sorted(HELPERS):
        dest = profile / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(artist_home / name, dest)
    db = Path(".ghc/aarch64-darwin-9.6.7/package.conf.d")
    shutil.copytree(artist_home / db, profile / db)
    os.environ["HOME"] = str(profile)
    tempfile.tempdir = str(profile)

    sources = {}
    for name, expected in PINS.items():
        data = (source_root / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise RuntimeError(f"source pin mismatch: {name}")
        sources[name] = data.decode("utf-8")
    helpers = {name: sha(profile / name) for name in HELPERS}
    if helpers != HELPERS:
        raise RuntimeError("helper pin mismatch")
    rows = []
    for name, ranges in RANGES.items():
        score = sources[name]
        setup = sources["00-setup.tidal"]
        try:
            _, entries = compile_program(score, setup)
            # Authored one-shots are cues and repeated stops share a lane.
            # The render below verifies their schedule and exact layout.
            lanes = list(dict.fromkeys(key for key, _, _ in entries if key != "once"))
        except (ValueError, RuntimeError, OSError) as exc:
            rows.append(dict(score=name, compile="unsupported", error=diagnostic(exc),
                             ranges=[dict(start=a, end=b, render="blocked by compile") for a,b in ranges]))
            continue
        row = dict(score=name, compile="success", lanes=list(lanes), ranges=[])
        for a,b in ranges:
            started = time.monotonic()
            result = dict(start=a, end=b)
            try:
                tracks = render(score, setup, a, b-a)
                if set(tracks) != set(lanes):
                    raise RuntimeError("lane mismatch")
                result.update(render="success", event_counts={k: len(v) for k,v in tracks.items()})
            except (ValueError, RuntimeError, OSError) as exc:
                result.update(render="error", error=diagnostic(exc))
            result["elapsed_ms"] = round((time.monotonic() - started) * 1000, 1)
            row["ranges"].append(result)
        rows.append(row)
    after = {name: sha(source_root / name) for name in PINS}
    helper_after = {name: sha(artist_home / name) for name in HELPERS}
    if after != PINS or helper_after != HELPERS:
        raise RuntimeError("artist input changed during preflight")
    return dict(score_sha256_before=PINS, score_sha256_after=after,
                helper_sha256=helpers, helper_sha256_after=helper_after,
                authored_overlap=dict(scores=["03.tidal", "04.tidal"], start=468, end=480, cycles=12),
                scores=rows)


def main():
    home = Path.home()
    source_root = home / "Work2/TidalCycles/projects/homo_deus/chaoslab14/ten-sections"
    owner = ROOT / ".omx"
    owner.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="p5-preflight.", dir=owner) as temporary:
        result = run(source_root, home, Path(temporary))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
