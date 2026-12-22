#!/bin/bash
# Run from the checkout root. Only disposable helper copies are mutated.
set -euo pipefail
unset P5_MODE
mode="${1:-}"
case "$mode" in
    baseline|active)
        [[ "${P5_OUT:-}" = "$PWD/"* && -d "$P5_OUT" ]]
        [[ "$(cd "$P5_OUT" && pwd -P)" = "$P5_OUT" && -z "$(ls -A "$P5_OUT")" ]]
        export P5_MODE="$mode"
        ;;
    ""|--review) ;;
    *) echo "Unknown host mode: $mode" >&2; exit 2 ;;
esac
mkdir -p .omx
profile=$(mktemp -d "$PWD/.omx/preload.XXXXXXXX")
cleanup() {
    if [[ -n "${P5_MODE:-}" ]]; then
        for file in frames.csv passed.json; do
            if [[ -f "$profile/$file" ]]; then cp "$profile/$file" "$P5_OUT/$file"; fi
        done
        shasum -a 256 -c "$profile/before" || { rm -rf "$profile"; exit 1; }
    fi
    rm -rf "$profile"
}
trap cleanup EXIT
export PRELOAD_SCORE="$HOME/Work2/TidalCycles/projects/homo_deus/chaoslab14/ten-sections/02.tidal"
score_hash=85f6db0f53579f6583098e9e50ec5a330581062c6df82c2bac1f8ab5762330af
setup="$(dirname "$PRELOAD_SCORE")/00-setup.tidal"
echo "$score_hash  $PRELOAD_SCORE" | shasum -a 256 -c -
if [[ -n "${P5_MODE:-}" ]]; then
    echo "b529cba099bfdb7cc25c3f85df4190b5a36437e3f959dc0d08a0ae630b649e00  $setup" | shasum -a 256 -c -
fi
shasum -a 256 "$PRELOAD_SCORE" "$setup" > "$profile/before"
python3 -B arrangement/render.py "$PRELOAD_SCORE" --setup "$setup" --cycles 160 > "$profile/reference.json"
python3 -B - "$profile" <<'PY'
from arrangement.score import HELPERS
import json, pathlib, shutil, sys
assert json.loads(pathlib.Path("arrangement/helpers.json").read_text()) == HELPERS
for name in HELPERS:
    dest = pathlib.Path(sys.argv[1]) / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(pathlib.Path.home() / name, dest)
PY
mkdir -p "$profile/.ghc/aarch64-darwin-9.6.7" "$profile/.pulsar/packages" "$profile/tmp"
cp -R "$HOME/.ghc/aarch64-darwin-9.6.7/package.conf.d" "$profile/.ghc/aarch64-darwin-9.6.7/"
archive=$(npm pack --silent --offline --ignore-scripts --pack-destination "$profile")
tar -xzf "$profile/$archive" -C "$profile"
mkdir -p "$profile/score"
cp "$setup" "$(dirname "$PRELOAD_SCORE")"/0{1,2,3,4}.tidal "$profile/score/"
export PRELOAD_SCORE="$profile/score/02.tidal"
echo "$score_hash  $PRELOAD_SCORE" | shasum -a 256 -c -
if [[ "${1:-}" != "--review" ]]; then
    tidal="$HOME/.pulsar/packages/tidalcycles"
    node -e 'if (require(process.argv[1]).version !== "4.3.0") process.exit(1)' "$tidal/package.json"
    cp -R "$tidal" "$profile/.pulsar/packages/tidalcycles"
    cp "$HOME/.ghc/aarch64-darwin-9.6.7/environments/default" "$profile/live.env"
    clock="$HOME/.pulsar/packages/pulsar-tidal-clock"
    cp "$clock/clock.tidal" "$clock/lib/"{bridge,position,transport}.js "$profile/"
    (cd "$profile" && shasum -a 256 -c - <<'HASH'
76b0cbc52ddbdc809616579ed20c0c778b1949a7f96bd69dda0a838195f581fa  clock.tidal
37a75a76438286f5b118c4a392969da6691b250527b01284ce026153622948bd  transport.js
845fba1416ee75d2531a2962f65e4f73238d8fe33be2279a66cdfa1fd32137c6  bridge.js
967e96c86ef53f3e63e06b9fd062d639613188a6d78f217d116e185acbff7ae2  position.js
HASH
    )
    python3 -B - "$profile" "$mode" <<'PYTHON'
from arrangement.score import compile_score
from pathlib import Path
import sys
root = Path(sys.argv[1])
source = (root/'score/02.tidal').read_text()
definitions, lanes = compile_score(source,(root/'score/00-setup.tidal').read_text())
assert len(lanes) == 10
# Only the pinned do group, never the artist reset or setup actions.
group = source[source.index("\ndo\n")+1:]
boot = Path('test/BootTidal.hs').read_text()
if sys.argv[2] in ('baseline', 'active'):
    start = 'tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []'
    assert boot.count(start) == 1
    boot = boot.replace(start, Path('test/phase5.ghci').read_text())
(root/'silent.ghci').write_text("\n".join([
    ':set -XNoMonomorphismRestriction', boot,
    *definitions, 'let sec = arrLocal_sec', 'let pulseShake = arrLocal_pulseShake',
    ':{', group, '  putStrLn "GROUP_RETURNED"', ':}']))
PYTHON
fi
export HOME="$profile" ATOM_HOME="$profile/.pulsar" PULSAR_HOME="$profile/.pulsar" TMPDIR="$profile/tmp/"
export PRELOAD_PROFILE="$profile"
if [[ "${1:-}" == "--review" ]]; then
    mv "$profile/package" "$profile/.pulsar/packages/tidal-timeline"
    /Applications/Pulsar.app/Contents/MacOS/Pulsar \
        --user-data-dir="$profile/data" --new-window "$profile/score/02.tidal"
    exit
fi
export PRELOAD_CAPTURE="$PWD/phase4-live-evidence"
mkdir -p "$PRELOAD_CAPTURE"
pulsar --test test/preload-spec.js
cat "$profile/passed.json"
shasum -a 256 -c "$profile/before"
