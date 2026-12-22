"""Private stdin bridge for the packed Pulsar command. Run with -I -S -B."""
import json
from pathlib import Path
import signal
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render


def main():
    cancel = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: cancel.set())
    # Two bounded UTF-8 inputs, at most six JSON bytes per source byte.
    limit = 12 * render.score.MAX_SOURCE_BYTES + 1024
    raw = sys.stdin.buffer.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("oversized preload request")
    data = json.loads(raw.decode("utf-8"))
    start, cycles = data["start"], data["cycles"]
    tracks = render.render(data["source"], data["setup"], start, cycles, cancel=cancel)
    result = dict(start=start, cycles=cycles, tracks=tracks)
    print(json.dumps(result, allow_nan=False, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, KeyError, TypeError) as exc:
        sys.exit(f"Preload failed: {exc}")
