# Pulsar Tidal Timeline

See where the kick, snare and hats land against the moving playhead in Pulsar. Timeline samples current controls to preview patterns you send through its track helpers. It can’t tell you what you hear.

![Three tracks over ten cycles. The hats alternate between four hits and a rest. Hatching marks cycles with unknown pattern data.](docs/tracks.png)

*Captured in Pulsar with a silent stream, four cycles per section and one zoom step. Try the three lines below to get this view.*

## Before you install

**Isolated rehearsal only.** Use a disposable Pulsar profile with a silent boot, no targets and Link off. Timeline keeps your boot’s routing. Evaluating a pattern really replaces music on that stream. Timing remains [unqualified for live use](docs/musical-boot.md).

You need working **tidalcycles 4.3.0** in Pulsar 1.133.1 on Apple silicon macOS. Use the default interpreter with **GHCi 9.6.7**, directly or under one verified supervisor, and a stream named `tidal`. Both Tidal and tidal-core must be **1.10.1 or later**. Keep GHC2021, OverloadedStrings and the full Prelude. The standalone listener is unsupported.

[RC4](https://github.com/kasparsj/pulsar-tidal-timeline/releases/tag/v0.2.0-rc.4) adds offline arrangements and refresh on ordinary editor Eval.

## Preload an offline arrangement

Open a named `.tidal` score beside `00-setup.tidal` and run **Tidal Timeline: Preload Arrangement** in the command palette. No Tidal boot is needed. The command reads the current score and open setup buffers, including unsaved edits. A closed setup comes from disk. The five local helper files must match the reviewed versions. See the [renderer requirements and supported syntax](arrangement/README.md).

Set **Arrangement Start** and **Arrangement Cycles** in package settings (defaults 0 and 160). Once loaded, the offline arrangement panel shows all assigned tracks across the full span, with absolute cycle markers at 16-cycle boundaries, event density, sample names where available, and explicit rest lanes. Zoom in to inspect event fragments and scroll to navigate. Fit the span or tracks to the available space. Click an event or its lane label to locate the corresponding assignment in the active score.

For the four numbered scores, **Tidal Timeline: Preload Composition** reads 01–04 together from the same directory. Set start to 0 and cycles to 512 for the whole itinerary. Manual cues show the intended changes, including the staggered handover, one-shots and final stops. The command does not send anything to Tidal. Switch among the four unchanged tabs without losing the manual plan. Eval marks a submission and leaves this plan intact. After a score edit, use **Reload composition** to render all four inputs again. The cue strip highlights the nearest group to the visible cyan clock line or the zoomed viewport center. Gold marks manual actions. At 480, stop d3–7, d9 and d10 first, then d1 and d2. Keep d8 until 512. The clock line disappearing sends no stop. Lane counts show onsets / fragments. Use the individual arrangement command for automatic refresh and source navigation.

After one successful single-score preload, editing the score keeps the prior render visible and marks it Edited. Use your ordinary TidalCycles Eval command to submit a lane, multiline expression, selection or supported `do` block. Timeline automatically refreshes the submitted composition across the existing span. Shared definition submissions also recalculate the affected lanes. Edits that have not been submitted stay out of automatic renders. The panel retains its zoom, scroll and Clock playhead.

**Playback unverified** applies to every rendered lane. After a single-score refresh the arrangement describes the most recent composition submitted through the supported editor Eval path and successfully rendered offline. GHCi acceptance, custom writer side effects and audible output are unverified. If a submission cannot be rendered, the prior arrangement stays visible with an error. Submit a corrected expression to try again.

Assignment navigation remains disabled while the displayed source differs from the editor. Changing score, path, setup, helper revision, range or established Tidal session invalidates the arrangement. Preload again for the new inputs. Use **Tidal Timeline: Cancel Preload** to cancel a pending render.

Inspect the result in Pulsar’s developer console with `atom.packages.getActivePackage('tidal-timeline').mainModule.getArrangement()`. Check `status`, `refreshing`, `error` and `result.tracks`. A rest has an empty event array. Results stay in memory and power the offline panel without controlling playback.

### Isolated Pulse review

From the checkout root, run `bash test/preload-host.sh --review` for offline-only manual review. This prepares a disposable local package, GHC database and helper copies, then opens a copy of the Pulse score in an isolated Pulsar window. With the copied `02.tidal` active, run **Tidal Timeline: Preload Arrangement**. Review the full 160-cycle span and zoomed detail. Click an event to inspect its lane assignment. Try editing and preloading the copied score. Quit the isolated Pulsar instance to remove the disposable profile.

Run `bash test/preload-host.sh` without the flag to execute the automated silent Eval rehearsal and capture images in `phase4-live-evidence/`. The test activates the copied TidalCycles 4.3.0 package, dispatches normal editor commands into a disposable silent Tidal stream and uses a private Clock bridge. See [Phase 4B rehearsal and limits](docs/live-coding.md).

## From boot to your first track

1. [Prepare a disposable shell and silent boot](docs/installation.md). For the exact RC4 build, follow [archive installation](docs/installation.md#rc4-archives-instead-of-ppm) instead of running ppm. For the latest development branch, run this in the disposable shell only.

   ```sh
   ppm install kasparsj/pulsar-tidal-timeline -b main
   ```

2. Start or restart the isolated Pulsar with `isolated`. Use the `Score.tidal` file it opens. Choose **Packages → TidalCycles → Boot TidalCycles** and wait for boot to finish without errors in the Tidal console.
3. Under **Packages → Tidal Timeline**, choose **Enable Auto-Start** once, then **Toggle Timeline** to show the panel. When the cycle advances, open **Diagnostics** to confirm GHCi and Tidal are verified. Zero rows is normal so far.
4. Type this line, put the cursor on it and choose **Packages → TidalCycles → Eval**.

   ```haskell
   t1 $ s "bd*2"
   ```

Look for **d1** with **bd*2** (two evenly spaced hits per cycle). Open **Diagnostics** again to check for `Rows: 1`.

![First evaluation in the silent Pulsar session. The d1 row shows bd*2 with 19 of 32 known cycles visible.](docs/first.png)

To try your own pattern, change just the writer. For example, replace `d1 $ s "bd*2"` with `t1 $ s "bd*2"`. Evaluate only the new line when you want to replace track 1. The helpers `t1` through `t16` accept ordinary control patterns. Timeline never replays your file or imports earlier evaluations.

Add these lines and **Eval each separately**.

```haskell
t2 $ s "sd ~ sd cp"

t3 $ s "<hh*4 ~>"
```

## Read and explore

- **—** means a queried rest. **?** or hatching means unknown. **hold** continues an earlier event. Hover or select a block for sample names and onset offsets within the cycle. Hits can coincide. Identical cycles may share a block.
- Underlined clips show the last sample taken while that cycle was current, including edits and queried rests. Pan back within the current pass to inspect up to 512 previous cycles. Skipped cycles stay hatched even if they appeared in a preview. This is a history of sampled controls, not an audio recording. A rewind, pass change, length change, expired feed or new session clears history.
- The preview starts with the current cycle. One track can show up to 31 cycles ahead. Three tracks get up to ten cycles each from the shared 32-cycle budget. The known count compares visible cycles with all sampled, known cycles on that track. Controls can change after sampling. Sample indices and other controls are omitted.
- To match the top image, keep the default 20 cycles, type `4` beside **Sections**, click **Sections**, then **+**. Try **−** to zoom out or **Full** for the whole pass. A longer view won’t fetch more events.
- Use **‹** and **›**, horizontal scrolling or Shift + wheel to browse. Selecting a cell pins the view. **Follow** brings back the playhead at your zoom. Tab to the grid, use arrows to inspect, Home for the current pass and Escape to leave.
- Drag the top edge or focus the separator and use Up, Down, Home or End. **Fit tracks** uses available space. Scroll vertically for more tracks.

For a longer set, click **Set length** while connected. Choose **Cycles** (0.25–512) or **Minutes** (e.g. `1.5` or `01:30`, within the same cycle limits). Minutes convert to cycles once at the current tempo and meter. Enter applies and Escape cancels. Try 160 cycles with `16` under **Sections** for ten sections. Enter `8 16 8` for repeating unequal widths or clear the field and click **Sections** to remove guides. These controls only change the display. They never seek or stop playback.

## If tracks disappear

Check **Diagnostics** and the Tidal console. An ordinary writer such as `d1`, hush, a transition or a changed global transform can clear **all** previews. Earlier observations remain until history clears. Missing rows don’t mean silence. Once the normal transform is back, evaluate only the helpers you want to play again. For failed attachment, correct the boot or version issue and start a fresh GHCi. [Troubleshooting and removal](docs/troubleshooting.md)

Auto-Start defaults to off. Enabling it checks this session and future boots once per interpreter. **Disable Auto-Start** leaves the current publisher running. Hiding the panel does too. Evaluate `timelineStop` or `timelineRestart` to stop or resume publishing without changing playback.

## Optional Tidal Clock

Neither package requires the other. To use both, install [Clock RC2](https://github.com/kasparsj/pulsar-tidal-clock/releases/tag/v0.2.0-rc.2) in the same disposable profile before launching Pulsar. Follow the Timeline setup above.

Once Timeline connects, choose **Packages → Tidal Clock → Start Clock** in the same window and interpreter. If Clock started first (including automatically), choose **Stop Clock**, then **Start Clock**. Until verified, Timeline uses its own timing.

When **Set length** reads **Clock**, choose **Packages → Tidal Clock → Toggle Dashboard** if hidden and use the gear beside **Position (cycle)** to edit the shared length. In **Passes**, Timeline also follows Clock’s sections. Stop Clock to restore your standalone length. [Connection details and limits](docs/boot-integration.md#optional-clock)

[Attachment and event details](docs/boot-integration.md) · [Development](https://github.com/kasparsj/pulsar-tidal-timeline/blob/main/DEVELOPMENT.md) · [Changes](CHANGELOG.md) · [GPL-3.0-only](LICENSE) · [Notices](NOTICE.md)
