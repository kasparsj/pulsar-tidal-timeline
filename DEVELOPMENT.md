# Silent checks

Use the [installation prerequisites](docs/installation.md), Node 24, Python 3.14 and Bash on macOS. Run from this checkout with the [Clock RC2 source](https://github.com/kasparsj/pulsar-tidal-clock/tree/v0.2.0-rc.2) at `../pulsar-tidal-clock`. The isolated wrapper copies the installed tidalcycles package into temporary homes. Use a temporary path without spaces.

```bash
set -eu
npm pack --dry-run
git diff --check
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

Run the gates separately if one fails. Run `python3 -B -m unittest discover -s arrangement -v` and `bash test/preload-host.sh` separately with the pinned local inputs. The host test uses a disposable home and silent stream. Set `GHC_ENVIRONMENT` explicitly when the default differs from the supported pair. Check that `-package tidal-core` selects the same core. If multiple builds of that version exist, use a private copy of the package database with only the matching build, run `ghc-pkg recache` on that copy and point a copied environment file at it.

## README captures

Use the [silent profile](docs/installation.md) and actual TidalCycles Eval commands. Capture the panel after the first row appears, then after all three evaluations with a 20-cycle pass, Sections set to 4 and one click on +. Check the moving cycle, row labels, rests and unknown regions. Keep paths and console output out of images.

## Research

[What Timeline can know about a rhythm](docs/research/tidal-visualization.md) covers writer capture, scheduling, forecast experiments and the remaining playback checks.
