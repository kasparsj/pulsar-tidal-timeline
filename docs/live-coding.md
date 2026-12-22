# Pulse live coding · Phase 4 review

**Automatic refresh after evaluation is blocked.** The arrangement reports the last offline render and current source edits. Live lanes stay unknown, even when a pattern sounds identical or the playhead moves. A confirmed state cannot be reached with the installed interfaces.

## Why the panel cannot confirm d2

In the installed TidalCycles 4.3.0 package, `lib/repl.js:69–107` sends a multiline expression to GHCi and immediately flashes success. `lib/process.js:24–58` batches stdout and stderr independently for 50 ms. Neither exposes an accepted write tied to an editor revision. A later successful print can follow a compile error. One action in a group can run before a later action throws. A custom writer may ignore, transform or redirect a pattern. A changed play map cannot identify which source caused it.

Clock 0.2.0-rc.2 service v1 exposes transport and Clock command acknowledgements. It has no lane receipts. Confirmation needs an interpreter and stream identity, source and shared-definition revisions, ordered per-lane commit results including partial groups, and invalidation on unobserved writes or lifecycle gaps. Until then no result ordering can safely promote an edit. Timeline neither wraps ordinary writers nor replays cues or queries future arcs on the playback heap.

## What to check

1. Run `bash test/preload-host.sh --review`. In the isolated window open the copied 02.tidal and run **Tidal Timeline: Preload Arrangement**. Check 0–160, ten lanes and rests on d4, d5, d9 and d10. This manual window is offline.
2. Replace line 14 with `  d2 $ pulseShake # pan "0.4 0.6"`. Keep the indentation. Check that d2 alone says Edited, the arrangement stays visible and clicks cannot jump to outdated source. Change the shared hpf value on line 6 and check all lanes. Undo the shared edit.
3. Preload again for a full offline render. The rhythm is unchanged. Check the pan values in `result.tracks.d2` via the developer console described in the README. Quit the isolated window.
4. Run `bash test/preload-host.sh` for the automated silent rehearsal. Inspect the edited screenshot for the gold Clock line and pass. Artist judgement of playhead feel and manual live improvisation remains outstanding. Do not rely on the panel for confirmation.

The line follows sampled absolute cycles in [start, start + cycles). It never wraps on span alone. Pass comes from the matching Clock position. Missing, expired, conflicting or mismatched samples hide the line. Preload binds the existing interpreter or waits for the first valid Clock if none is present. Preload again after a restart. Matching uses installed Clock internals alongside the facade, so changes to those fields can disable the overlay. A Clock session identifies transport only and cannot establish which score is playing.

## Local evidence

The packed package ran in Pulsar 1.133.1 with copies of the SHA-checked Pulse score and setup. The offline renderer uses the isolated GHC package database (Tidal 1.9.5). The silent stream uses a copy of the installed default package environment (Tidal 1.10.3, tidal-link 1.2.0). The offline database alone lacks Sound.Tidal.Clock.

The test uses test/BootTidal.hs with empty targets, control listening and Link disabled, reviewed helper definitions and the original do group. It runs the installed Clock script, bridge, position and transport in private IPC. Package lookup and the Clock owner are fixtures. The harness writes directly to disposable GHCi, bypassing normal editor commands. Test-only markers inside groups witness control flow and never feed the panel. The test exercises a d2 change, undefined name, partial failure, seek, reset and disconnect. Manual offline re-render verifies both pan values and deep equality of the other nine lanes across 1,664 events. Node fixtures cover stale and reordered frames, restart and range boundaries.

No normal profile, artist boot, audible output, external OSC, peers or hardware were exercised. Phase 3 artist acceptance and Phase 5 qualification remain outside this result.
