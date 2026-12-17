# Isolated installation

Qualified here: Darwin arm64, Pulsar 1.133.1, tidalcycles 4.3.0 default interpreter, ghcup GHCi 9.6.7 with object code. Setup expects the ghcup layout, `ghci` on PATH and an absolute `GHC_ENVIRONMENT` or the standard arm64 9.6.7 default environment. The loaded package IDs must be `tdl-1.10.1-77a62669` and `tdl-cr-1.10.1-51f917de`. The host's `ghc-pkg` alone reports an unsuitable version.

Use a **disposable** home, package tree and config. Do not point the procedure at an existing editor session or your everyday boot. Download the Timeline `.tgz` and `SHA256SUMS` from the [Timeline release](https://github.com/kasparsj/pulsar-tidal-timeline/releases/tag/v0.2.0-rc.1). For optional Clock integration, save the [Clock release](https://github.com/kasparsj/pulsar-tidal-clock/releases/tag/v0.2.0-rc.1) archive and its own `SHA256SUMS` in a separate `clock/` subdirectory. From the Timeline download directory, in Bash:

```bash
set -eu
grep '  tidal-timeline-0\.2\.0-rc\.1\.tgz$' SHA256SUMS | shasum -a 256 -c -
profile=$(mktemp -d "${TMPDIR%/}/tidal.XXXXXXXX")
packages="$profile/.pulsar/packages"
mkdir -p "$packages"
cp -R "$HOME/.pulsar/packages/tidalcycles" "$packages/"
unpack() {
  mkdir "$packages/$1"
  tar -xzf "$1-0.2.0-rc.1.tgz" --strip-components 1 -C "$packages/$1"
}
unpack tidal-timeline
# Optional:
# (cd clock && shasum -a 256 -c SHA256SUMS && unpack pulsar-tidal-clock)
export GHC_ENVIRONMENT="${GHC_ENVIRONMENT:-$HOME/.ghc/aarch64-darwin-9.6.7/environments/default}"
isolated() {
  HOME="$profile" TMPDIR="$profile/" ATOM_HOME="$profile/.pulsar" PULSAR_HOME="$profile/.pulsar" \
    TIDAL_PULSAR_CLOCK_DIR="$profile/ipc" /Applications/Pulsar.app/Contents/MacOS/Pulsar \
    --user-data-dir="$profile/data" --new-window
}
isolated
```

1. Confirm the disposable config directory, default interpreter and copied tidalcycles 4.3.0. Disable SuperDirt autostart, OSC evaluation and event highlighting. Do not boot yet.
2. In package settings confirm **Silent** (default), then in **Packages → Tidal Timeline**, choose **Setup Boot**. Setup probes a separate compiler, verifies the actual loaded packages and object modules, then creates a private versioned build under the profile's `tidal-timeline/`. A repeat reuses an intact matching build. Setup alone changes no editor paths. See [musical boot](musical-boot.md) for the separate local OSC profile.
3. Choose **Select Boot** once. This records the previous `tidalcycles.ghciPath` and `tidalcycles.bootTidalPath` and sets both to the verified pair. It does not modify a prior boot file. Use a fresh window because tidalcycles caches its GHCi path at activation.
4. In a `.tidal` editor choose **Tidalcycles: Boot** once. Show Timeline and try the [example](../README.md). The launcher and boot must stay together. Use **Diagnostics** to check the build, interpreter and publication ages.

Use `isolated` again in the same shell after quitting to keep the same profile. For upgrade, Stop Clock, quit the test interpreter, **Restore Boot**, then **Remove Setup** before quitting that editor. Move old package directories outside `packages`, unpack replacements into empty directories and repeat setup and selection. For rollback repeat with saved copies. Keep the original paths and profile until restoration is verified. Do not run setup and removal in parallel. For reversal, see [removal](troubleshooting.md#removal).
