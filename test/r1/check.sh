#!/bin/bash
# Run from Timeline. "capture" uses copies for authoring the two documentation images.
set -euo pipefail
if [[ $1 != --inside ]]; then
  mkdir "$2"
  out=$(cd "$2" && pwd -P)
  for mode in "${@:3}"; do
    bash test/isolated-profile.sh env R1_OUT="$out" bash "$0" --inside "$1" "$mode"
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
suite() {
  local log="$R1_OUT/$3-$1.log"
  (cd "$driver" && R1_MODE=$1 pulsar --test "$2") > "$log" 2>&1 || { tail -35 "$log"; exit 1; }
  grep -E "1 test, $4 assertions?, 0 failures, 0 skipped" "$log" || { tail -35 "$log"; exit 1; }
}
names=(tidal-timeline pulsar-tidal-clock)
case "$3" in
  clock) names=(pulsar-tidal-clock);;
  alone) names=(tidal-timeline);;
  first|last) ;;
  *) exit 2;;
esac
if [[ $3 == last && $2 != capture ]]; then
  for name in "${names[@]}"; do
    mkdir "$base/$name"
    if [[ $name == tidal-timeline ]]; then
      git -C "${TIMELINE_HISTORY:?last requires the separate pre-RC repository}" archive 5da67340872c65f457ee7e7fa7bbfc62e4710785 package.json lib haskell menus styles
    else
      git -C ../pulsar-tidal-clock archive b3cf5e6d588182e33df874a3dd10ca0477853a17 package.json lib clock.tidal menus styles
    fi | tar -xf - -C "$base/$name"
  done
  suite previous window-spec.js "$3" 1
  for name in "${names[@]}"; do mv "$base/$name" "$HOME/old-$name"; done
fi
for name in "${names[@]}"; do
  mkdir "$base/$name"
  if [[ $2 == capture ]]; then
    if [[ $name == tidal-timeline ]]; then
      cp -R package.json lib haskell menus styles "$base/$name/"
    else
      cp -R ../pulsar-tidal-clock/{package.json,lib,clock.tidal,menus,styles} "$base/$name/"
    fi
  else
    archive="$name-0.2.0-rc.1.tgz"
    cp "$2/$archive" "$HOME/$archive"
    (cd "$HOME" && shasum -a 256 "$archive") > "$R1_OUT/$3-$name.archive"
    grep -Fx -f "$R1_OUT/$3-$name.archive" "$2/SHA256SUMS"
    tar -xzf "$HOME/$archive" --strip-components 1 -C "$base/$name"
    (cd "$base/$name" && find . -type f -exec shasum -a 256 {} +) > "$R1_OUT/$3-$name.files"
    diff <(sed 's|  package/|  ./|' "$2/$name.inventory" | sort) <(sort "$R1_OUT/$3-$name.files")
  fi
done
if [[ $3 == clock ]]; then
  test ! -e "$base/tidal-timeline"
  sed -e "s|require('../menus/|require('../.pulsar/packages/pulsar-tidal-clock/menus/|" \
      -e "s|path.resolve(__dirname, '..')|path.resolve(__dirname, '../.pulsar/packages/pulsar-tidal-clock')|" \
      -e "s|'BootTidal.hs'|'../.pulsar/packages/pulsar-tidal-clock/docs/Silent.hs'|" \
      ../pulsar-tidal-clock/spec/clock-spec.js > "$driver/clock-spec.js"
  suite standalone clock-spec.js "$3" 102
else
  suite prepare window-spec.js "$3" 1
  suite "$3" window-spec.js "$3" 1
fi
for name in "${names[@]}"; do
  mv "$base/$name" "$HOME/retired-$name"
  test ! -e "$base/$name"
  echo "Removed $name from $3" >> "$R1_OUT/removal.log"
done
