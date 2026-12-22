# Pulse live coding · Phase 4B

**Automatic arrangement refresh on ordinary TidalCycles Eval is supported after one preload. Playback remains unverified.** The arrangement previews the latest supported submitted composition rendered offline. Editing the editor alone keeps the previous render visible and marks the affected lanes Edited.

## Submitted composition

Timeline observes the expression and range passed through the installed TidalCycles 4.3.0 editor Eval path. This includes a line, selection, multiline statement and supported `do` group. It captures the submitted editor revision and merges submitted lane expressions and shared definitions into the prior rendered composition. Unsubmitted edits are excluded. The bounded offline renderer evaluates the full submitted composition to recalculate dependent lanes, preserving unrelated tracks. The panel retains the prior arrangement while rendering and when rendering fails. Submit a corrected expression through ordinary Eval to recover.

All preview tracks span the configured cycle interval (0–160 by default for Pulse). Ordinary d1–d16 and custom writers continue to be called by TidalCycles. Timeline does not send replacement patterns, rerun cues or query patterns on the playback interpreter. Direct interpreter input and other writers' side effects fall outside the editor submission preview. OSC Eval also invokes the installed REPL Eval method, but remote inputs and foreign packages are outside the supported and tested workflow. Unsupported score syntax produces a render error. Changing score, setup, range, helper revision or established interpreter session requires another preload.

## Why playback is unverified

In TidalCycles 4.3.0, `lib/repl.js:69–107` sends the multiline expression to GHCi and immediately flashes success. `lib/process.js:24–58` batches stdout and stderr independently for 50 ms. Neither exposes an accepted write tied to an editor revision. A later successful print can follow a compile error. One action in a group can run before a later action throws. A custom writer may ignore, transform or redirect a pattern.

Clock 0.2.0-rc.2 service v1 provides transport and Clock command acknowledgements. It has no lane receipts. A moving playhead and a successful offline refresh establish positions and submitted composition only. They cannot establish playback success.

The playhead follows sampled absolute cycles in [start, start + cycles). It never wraps on span alone. Pass comes from the matching Clock position. Missing, expired, conflicting or mismatched samples hide the line. Preload binds the existing interpreter or waits for the first valid Clock if none is present. Preload again after a restart. Matching uses installed Clock internals alongside the facade, so changes to those fields can disable the overlay.

## Isolated rehearsal

1. Run `bash test/preload-host.sh --review` for offline visual review. Open the copied 02.tidal and run **Tidal Timeline: Preload Arrangement**. Check the full 0–160 span, ten lanes, 1,664 events and rests on d4, d5, d9 and d10. This manual window is offline. Quit it when finished.
2. Run `bash test/preload-host.sh` for automated real Eval rehearsal. It captures images in `phase4-live-evidence/`.
3. With the Phase 4B package in an isolated rehearsal profile and a silent Tidal session with the supported helper definitions already available, open the score and preload once. Use ordinary Eval on complete assignments or selections. Edit the kick without submitting it, change d2 to `d2 $ pulseShake # pan "0.4 0.6"` and use ordinary Eval on d2. Inspect the panel and `result.tracks.d2` in the developer console. The kick render should still match its earlier submission.
4. Submit a selected multiline kick edit, then a changed shared definition. Try a supported `do` group followed immediately by another kick edit. Check the latest submitted kick, the other submitted lane, untouched tracks, zoom, scroll and playhead. Try an unsupported expression, check that the prior render remains visible with an error, then submit a corrected expression. The panel always indicates Playback unverified.

## Host verification

The host script checks the score SHA-256 and copies the score and setup before opening them. The offline renderer uses the isolated GHC package database (Tidal 1.9.5). The silent stream uses a copy of the installed default package environment (Tidal 1.10.3, tidal-link 1.2.0). The offline database alone lacks Sound.Tidal.Clock.

The harness activates the copied installed TidalCycles 4.3.0 package with SuperDirt, event highlighting and OSC Eval disabled. It connects the package's actual REPL to a disposable GHCi started with `test/BootTidal.hs`, empty targets, control listening and Link disabled. The initial helpers and original do group are prepared in that private interpreter. Clock uses its installed script, bridge, position and transport in private IPC with a fixture package owner. Improvisation submissions are sent through real Pulsar TidalCycles commands. Test-only markers and Clock transport commands never feed the arrangement renderer.

Artist judgement of playhead feel and manual live improvisation remains outstanding. The rehearsal excludes the normal Pulsar profile, artist boot, audible output, external OSC, peers and hardware. Phase 3 artist acceptance and Phase 5 qualification remain outside this result.
