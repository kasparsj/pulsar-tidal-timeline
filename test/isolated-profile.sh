#!/bin/bash
# Run one test command with private Pulsar configuration and package copies.
set -eu
profile=$(mktemp -d "${TMPDIR:-/tmp}/timeline-profile.XXXXXXXX")
trap 'rm -rf "$profile"' EXIT
profile=$(cd "$profile" && pwd -P)
export GHC_ENVIRONMENT="${GHC_ENVIRONMENT:-$HOME/.ghc/aarch64-darwin-9.6.7/environments/default}"
for dir in "$profile" "$profile/other"; do
  mkdir -p "$dir/.pulsar/packages"
  cp -R "$HOME/.pulsar/packages/tidalcycles" "$dir/.pulsar/packages/"
  echo '"*": {}' > "$dir/.pulsar/config.cson"
  touch "$dir/.timeline-disposable"
done
export HOME="$profile" TMPDIR="$profile/" TIDAL_PULSAR_CLOCK_DIR="$profile"
export ATOM_HOME="$profile/.pulsar" PULSAR_HOME="$profile/.pulsar"
"$@"
