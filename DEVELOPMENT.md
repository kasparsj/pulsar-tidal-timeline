# Silent checks

Use the [installation prerequisites](docs/installation.md), Node 24, Python 3.14 and Bash on macOS. Run from this checkout with the matching Clock checkout at `../pulsar-tidal-clock`. The isolated wrapper copies the installed tidalcycles package into temporary homes. Use a temporary path without spaces.

```bash
set -eu
bash test/isolated-profile.sh node --test --test-concurrency=1 test/*.test.js test/events/ui.test.js test/phase7/clock-link.test.js
bash test/isolated-profile.sh pulsar --test test/timeline-controls-spec.js
bash test/isolated-profile.sh pulsar --test test/navigation-spec.js
out=$(mktemp -d)
python3 test/r1/build.py "$out/build"
python3 test/r1/build.py "$out/repeat"
diff -r "$out/build" "$out/repeat"
(cd "$out/build" && shasum -a 256 -c SHA256SUMS)
bash test/r1/check.sh "$out/build" "$out/check" alone first last
python3 test/r1/audit.py "$out/build" "$out/check"
```

The archive checks run Timeline alone and with Clock in both activation orders. Use the resulting archives in `$out/build` for [isolated installation](docs/installation.md). Keep logs, session data and captures private. These checks do not qualify live timing.

## Research

[What Timeline can know about a rhythm](docs/research/tidal-visualization.md) covers writer capture, scheduling, forecast experiments and the remaining playback checks.
