#!/bin/bash
# Smoke the current local archives in separate disposable Pulsar profiles.
set -euo pipefail
if [[ $1 != --inside ]]; then
  archives=$(cd "$1" && pwd -P)
  mkdir "$2"
  out=$(cd "$2" && pwd -P)
  for mode in "${@:3}"; do
    bash test/isolated-profile.sh env R1_OUT="$out" bash "$0" --inside "$archives" "$mode"
  done
  exit
fi
test -f "$HOME/.timeline-disposable"
test "$ATOM_HOME" = "$HOME/.pulsar"
base=$ATOM_HOME/packages
export TIDAL_PULSAR_CLOCK_DIR="$HOME/clock"
driver=$HOME/driver
mkdir "$driver"
echo '{"name":"r1-driver","version":"1.0.0","engines":{"atom":">=1.0.0"}}' > "$driver/package.json"
cp test/panel.js test/r1/window-spec.js "$driver/"
names=(tidal-timeline)
case "$3" in
  alone) ;;
  first|last) names+=(pulsar-tidal-clock);;
  *) exit 2;;
esac
for name in "${names[@]}"; do
  mkdir "$base/$name"
  version=0.2.0-rc.2
  if [[ $name == tidal-timeline ]]; then version=0.2.0-rc.3; fi
  archive="$name-$version.tgz"
  cp "$2/$archive" "$HOME/$archive"
  (cd "$HOME" && shasum -a 256 "$archive") > "$R1_OUT/$3-$name.archive"
  grep -Fx -f "$R1_OUT/$3-$name.archive" "$2/SHA256SUMS"
  tar -xzf "$HOME/$archive" --strip-components 1 -C "$base/$name"
  (cd "$base/$name" && find . -type f -exec shasum -a 256 {} +) > "$R1_OUT/$3-$name.files"
  diff <(sed 's|  package/|  ./|' "$2/$name.inventory" | sort) <(sort "$R1_OUT/$3-$name.files")
done
log="$R1_OUT/$3.log"
(cd "$driver" && R1_MODE="$3" R1_GHCI="$(command -v ghci)" pulsar --test window-spec.js) > "$log" 2>&1 || { tail -60 "$log"; exit 1; }
grep -E "1 test, 1 assertion, 0 failures, 0 skipped" "$log"
