# Silent checks

Use the [installation prerequisites](docs/installation.md), Node 24, Python 3.14 and Bash on macOS. Run from this checkout with the matching Clock checkout at `../pulsar-tidal-clock`. The isolated wrapper copies the installed tidalcycles package into temporary homes. Use a temporary path without spaces.

```bash
set -eu
bash test/isolated-profile.sh node --test --test-concurrency=1 test/*.test.js test/phase7/clock-link.test.js
out=$(mktemp -d)
python3 test/r1/build.py "$out/build"
python3 test/r1/build.py "$out/repeat"
diff -r "$out/build" "$out/repeat"
(cd "$out/build" && shasum -a 256 -c SHA256SUMS)
bash test/r1/check.sh "$out/build" "$out/check" alone clock first
```

The last command tests each archive alone and Timeline activated first. The full R1 upgrade test also needs the original pre-RC Timeline repository (not included here) and Clock history. With `TIMELINE_HISTORY` exported as the absolute path to that repository, use a new output directory:

```bash
bash test/r1/check.sh "$out/build" "$out/full" alone clock first last
python3 test/r1/audit.py "$out/build" "$out/full"
```

`last` restores and removes the previous setup before testing Clock activated first. Restart uses saved fixture values, not normal GUI persistence. Keep logs, session data and captures private. These checks do not qualify live timing.
