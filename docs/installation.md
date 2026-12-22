# Isolated installation

Supported local target: Darwin arm64, Pulsar 1.133.1, tidalcycles 4.3.0 default interpreter, GHCi 9.6.7 (direct or through a verified immediate supervisor) and Tidal and tidal-core each at version 1.10.1 or later. The interpreter must expose a normal GHC2021 + OverloadedStrings context with the full Prelude in scope. Use the existing GHC environment. The host's `ghc-pkg` alone may report another version.

The steps below set up the rolling preview. Offline arrangements also require the [pinned helpers and renderer environment](../arrangement/README.md). For an isolated offline session, the [Pulse review](../README.md#isolated-pulse-review) script in the source checkout copies the helpers and GHC package database into a disposable home.

## Prepare a disposable shell

Open a fresh Bash terminal. Confirm `command -v ghci` points to the supported interpreter and `ghci --numeric-version` prints 9.6.7. Select your matching GHC environment with `GHC_ENVIRONMENT` before proceeding if the default differs. If another tidal-core wins when loading `-package tidal-core`, stop and use an isolated package database with only the matching core. Never change your everyday environment to run this test.

The following assumes a working copy of tidalcycles in the standard package directory. It copies only that package. Keep this shell open for all commands, including restarts. Close it when finished to leave the temporary environment.

```bash
set -eu
profile=$(mktemp -d)
profile=$(cd "$profile" && pwd -P)
packages="$profile/.pulsar/packages"
mkdir -p "$packages"
cp -R "$HOME/.pulsar/packages/tidalcycles" "$packages/"
export GHC_ENVIRONMENT="${GHC_ENVIRONMENT:-$HOME/.ghc/aarch64-darwin-9.6.7/environments/default}"
export HOME="$profile" TMPDIR="$profile/" ATOM_HOME="$profile/.pulsar" PULSAR_HOME="$profile/.pulsar"
export TIDAL_PULSAR_CLOCK_DIR="$profile/ipc"
cd "$profile"
cat > BootTidal.hs <<'BOOT'
:set -package tidal-core
:set -XOverloadedStrings
import Sound.Tidal.Context
tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []
let d1 = streamReplace tidal 1 . (|< orbit 0)
let hush = streamHush tidal
:set prompt "tidal> "
BOOT
cat > "$ATOM_HOME/config.cson" <<CONFIG
"*":
  tidalcycles:
    interpreter: "default"
    ghciPath: "$(command -v ghci)"
    ghciWorkingDirectory: "$profile"
    bootTidalPath: "$profile/BootTidal.hs"
    superDirt:
      autostart: false
    oscEval:
      enable: false
    eventHighlighting:
      enable: false
CONFIG
isolated() {
  /Applications/Pulsar.app/Contents/MacOS/Pulsar --user-data-dir="$profile/data" --new-window "$profile/Score.tidal"
}
```

Return to [the first track](../README.md#from-boot-to-your-first-track) for the ppm command. Check that ppm installed into `$ATOM_HOME/packages/tidal-timeline`. Before booting, confirm the test window uses this temporary boot and GHCi, SuperDirt autostart, OSC evaluation and highlighting are disabled, and no separate OSC senders are running. Never boot everyday routing here.

## RC4 archives instead of ppm

Download `tidal-timeline-0.2.0-rc.4.tgz` and `SHA256SUMS` from [Timeline RC4](https://github.com/kasparsj/pulsar-tidal-timeline/releases/tag/v0.2.0-rc.4). Keep them together in their own folder. In the disposable shell above, change directory to that folder and run the following. Stop if verification fails. The same commands work with [local builds](https://github.com/kasparsj/pulsar-tidal-timeline/blob/main/DEVELOPMENT.md).

```bash
shasum -a 256 -c SHA256SUMS
unpack() {
  mkdir "$packages/$1"
  tar -xzf "$1-$2.tgz" --strip-components 1 -C "$packages/$1"
}
unpack tidal-timeline 0.2.0-rc.4
cd "$profile"
```

For optional [Clock RC2](https://github.com/kasparsj/pulsar-tidal-clock/releases/tag/v0.2.0-rc.2), download its package and checksum in a separate folder. Change to that folder, run `shasum -a 256 -c SHA256SUMS`, then `unpack pulsar-tidal-clock 0.2.0-rc.2` and `cd "$profile"`. Return to [step 2](../README.md#from-boot-to-your-first-track) to launch with `isolated`.

## During the session

1. Boot once in a `.tidal` editor. Choose **Packages → Tidal Timeline → Enable Auto-Start**, **Toggle Timeline**, then **Diagnostics**. Try the [example](../README.md) once attachment connects.
2. **Disable Auto-Start** stops detection of future sessions and keeps the current publisher running. Evaluate `timelineStop` to stop that publisher and `timelineRestart` to start it again. These commands do not change playback.
3. To test another boot, leave Auto-Start enabled or re-enable it. Quit the disposable Pulsar app, run `isolated` again in the same shell and boot Tidal. Timeline should attach automatically.

Timeline does not change the configured interpreter, user's boot or scripts. A supervised GHCi can attach when it is the actual immediate child of the configured supervisor, which is itself the renderer's current child. Timeline proves this through a nonce-correlated GHCi process-ID response and exact process checks. Existing older installed files and any old settings remain untouched. If an earlier package selected managed paths, check the normal interpreter and boot in the disposable profile before using this version. Save that profile for restoration. For removal, see [recovery](troubleshooting.md#removal). No live clearance.
