# Pulsar Tidal Timeline

Inspect the rolling TidalCycles preview on a resizable timeline in Pulsar. Zoom into individual hits or see where the preview falls within a full pass. Hatched regions have no known pattern data.

**Unreleased event preview candidate** · [GPL-3.0-only](LICENSE) · [Notices](NOTICE.md) · optional `pulsar-tidal-clock` 0.2.0-rc.1 · service v1. [Changes](CHANGELOG.md)

![Silent Clock dashboard above three Timeline rows](docs/combined-dark.png)

## Quick start

Build the candidate from this checkout using [DEVELOPMENT.md](https://github.com/kasparsj/pulsar-tidal-timeline/blob/main/DEVELOPMENT.md). The earlier [0.2.0-rc.1 release](https://github.com/kasparsj/pulsar-tidal-timeline/releases/tag/v0.2.0-rc.1) predates Auto-Start. Follow [isolated installation](docs/installation.md) and boot Tidal with an ordinary GHCi stream. Choose **Packages → Tidal Timeline → Enable Auto-Start**. The saved setting detects the current session and subsequent sessions once per GHCi. Choose **Toggle Timeline** to display the panel and **Diagnostics** to confirm the publisher. **Disable Auto-Start** leaves the current publisher running and stops future attachment.

Evaluate these lines separately in a `.tidal` editor:

```haskell
t1 $ s "bd*2"
t2 $ s "sd" # gain 0.8
t3 $ fast 2 $ s "hh"
```

For an existing composition, change only the writer in the expression, for example from `d1` to `t1`. The sixteen helpers take ordinary control patterns. There is no replay. Only future deliberate evaluations can populate rows. Ordinary replacements, a changed global transform, hush or transitions can withdraw every row. The next deliberate helper evaluation can start a fresh snapshot.

The panel shows the current cycle and up to 31 future cycles, sharing a 32-cycle query budget across active rows. Unsampled regions and unsupported cycles show `?`. A dash indicates a queried rest. A hold continues an earlier event. Timing marks give onset offsets, including simultaneous layers. A label such as `bd*4` describes evenly spaced sample hits. Detail shows the original sound name and offsets. Sample indices and other controls are omitted. This is a snapshot of pattern events with current controls. It cannot establish audibility or predict future control changes.

## Navigate the preview

- **Set length** accepts 0.25–512 cycles or equivalent minutes (`1.5` or `01:30`) while connected. Enter applies and Escape cancels. Set 160 cycles for a ten-section overview and enter `16` under **Sections**. Use space-separated whole numbers for unequal sections. Clear the field and press **Sections** to remove the guides.
- **Full** restores the whole pass. **−** and **+** zoom. Browse with **‹**, **›**, a horizontal scroll or Shift and the scroll wheel. Inspecting a cell pins the view. **Follow** returns to the playhead at the current zoom. These controls never seek playback or request more events.
- **Tab** to the grid. Use arrows to inspect cycles and tracks, **Home** to return to the current pass, and **Escape** to leave the grid. Hover or select a cell to read its sample names and timing. Identical adjacent cycles can share a block. The coverage count compares visible known cycles with all known cycles in that track's current snapshot.
- Drag the top separator or focus it and use **Up**, **Down**, **Home** or **End** to resize. **Fit tracks** uses the available space. Scroll vertically for additional rows.

**Optional Tidal Clock:** start Clock after Timeline attaches to the same GHCi. If Clock is already running, Timeline remains standalone until you stop and start Clock explicitly. When the length button reads **Clock**, use Clock’s gear to edit the set. Stop Clock to return to your own Timeline length. Neither package requires the other.

![The same Silent score with the light theme](docs/combined-light.png)

The historical images show the same-stream Silent score with Clock length set to 32 cycles. [Attachment and syntax](docs/boot-integration.md) · [Recovery and removal](docs/troubleshooting.md)

## Limits

Auto-Start is a local candidate for isolated use. It requires the supported GHCi and Tidal versions and a positively verified existing stream. It preserves the user's boot routing, including any external targets that the user's boot itself enables. A Timeline row cannot confirm that audio is silent or audible. The Timeline controls do not hush or alter the stream.

R1's separate standalone packet test recorded 6/17 late packets at seven beats per cycle and 0.32 s latency.

Phase 6 was accepted for isolated use with limitations. Formal timing qualification remains **inconclusive**. The dense CPU budget was exceeded and late events occurred during tempo changes. Phase 7's standalone seven-beat, 0.32 s packet check had 5/17 late packets. One earlier standalone default-settings listening run sounded correct to the owner. Restoration failed in that window and passed a separate silent recheck. The new attachment workflow has restricted silent verification only, with no live clearance.
