"""Private sequential JSON-lines bridge for Pulsar. Run with -I -S -B."""
import json
from pathlib import Path
from contextlib import ExitStack
import signal
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render


def main():
    cancel = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: cancel.set())
    # At most six bounded UTF-8 inputs, six JSON bytes per source byte.
    limit = 36 * render.score.MAX_SOURCE_BYTES + 1024
    cache = {}
    with ExitStack() as stack:
        execute = None
        elapsed = count = 0
        while not cancel.is_set():
            raw = sys.stdin.buffer.readline(limit + 1)
            if not raw or cancel.is_set():
                return
            if len(raw) > limit:
                raise ValueError("oversized preload request")
            data = json.loads(raw.decode("utf-8"))
            started = time.monotonic()
            if execute is None:
                execute = stack.enter_context(render.interpreter())
            try:
                result = render.arrangement(
                    data["source"], data["setup"], data["start"], data["cycles"],
                    scores=data.get("scores"), cancel=cancel, execute=execute, cache=cache)
            except ValueError as exc:
                result = {"error": f"Preload failed: {exc}"}
            print(json.dumps(result, allow_nan=False, separators=(",", ":")), flush=True)
            count += 1
            elapsed += time.monotonic() - started
            # Bound accumulated bindings and CPU under the process limit.
            if count >= 12 or elapsed >= 8 or "scores" in data:
                stack.close()
                execute = None
                elapsed = count = 0


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, KeyError, TypeError) as exc:
        sys.exit(f"Preload failed: {exc}")
