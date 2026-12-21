# Isolated installation

Supported local target: Darwin arm64, Pulsar 1.133.1, tidalcycles 4.3.0 default interpreter, GHCi 9.6.7 (direct or through a verified immediate supervisor) and one of the following verified Tidal and tidal-core package pairs.

- Tidal 1.10.1 and tidal-core 1.10.1, `tdl-1.10.1-77a62669` and `tdl-cr-1.10.1-51f917de`.
- Tidal 1.10.3 and tidal-core 1.10.2, `tdl-1.10.3-8cd927fe` and `tdl-cr-1.10.2-ae81ecd8`.

The interpreter must expose a normal GHC2021 + OverloadedStrings context with the full Prelude in scope. Use the existing GHC environment. The host's `ghc-pkg` alone may report another version. Do not mix package IDs across pairs. The selected environment must expose both packages without an additional `:set -package tidal-core` command, which can load an ambiguous second core module in a host with multiple versions.

Use a **disposable** home, package tree and config. Do not boot your everyday routing during testing. From the directory containing local archives and SHA256SUMS, in Bash:

```bash
set -eu
shasum -a 256 -c SHA256SUMS
profile=$(mktemp -d "${TMPDIR%/}/tidal.XXXXXXXX")
packages="$profile/.pulsar/packages"
mkdir -p "$packages"
cp -R "$HOME/.pulsar/packages/tidalcycles" "$packages/"
unpack() {
  mkdir "$packages/$1"
  tar -xzf "$1-0.2.0-rc.1.tgz" --strip-components 1 -C "$packages/$1"
}
unpack tidal-timeline
# Optional: unpack pulsar-tidal-clock
export GHC_ENVIRONMENT="${GHC_ENVIRONMENT:-$HOME/.ghc/aarch64-darwin-9.6.7/environments/default}"
isolated() {
  HOME="$profile" TMPDIR="$profile/" ATOM_HOME="$profile/.pulsar" PULSAR_HOME="$profile/.pulsar" \
    TIDAL_PULSAR_CLOCK_DIR="$profile/ipc" /Applications/Pulsar.app/Contents/MacOS/Pulsar \
    --user-data-dir="$profile/data" --new-window
}
isolated
```

1. Check that the copied tidalcycles 4.3.0 uses its default interpreter. In disposable settings only, use the direct GHCi 9.6.7 and an ordinary silent boot script you have reviewed. Disable SuperDirt autostart, OSC evaluation, event highlighting, control listening, external Link and separate OSC senders. Use no target addresses. A minimal independent test boot is:

   ```haskell
   :set -XOverloadedStrings
   import Sound.Tidal.Context
   tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []
   let d1 = streamReplace tidal 1 . (|< orbit 0)
   let hush = streamHush tidal
   :set prompt "tidal> "
   ```

2. Boot once in a `.tidal` editor. Choose **Packages → Tidal Timeline → Enable Auto-Start**, **Toggle Timeline**, then **Diagnostics**. Try the [example](../README.md) once attachment connects.
3. **Disable Auto-Start** stops detection of future sessions and keeps the current publisher running. Evaluate `timelineStop` to stop that publisher and `timelineRestart` to start it again. These commands do not change playback.
4. Quit the disposable interpreter, then use `isolated` again from the same shell to retain the setting. Run with the saved enabled setting to attach to the next valid session.

Timeline does not change the configured interpreter, user's boot or scripts. A supervised GHCi can attach when it is the actual immediate child of the configured supervisor, which is itself the renderer's current child. Timeline proves this through a nonce-correlated GHCi process-ID response and exact process checks. Existing older installed files and any old settings remain untouched. If an earlier package selected managed paths, check the normal interpreter and boot in the disposable profile before using this version. Save that profile for restoration. For removal, see [recovery](troubleshooting.md#removal). No live clearance.
