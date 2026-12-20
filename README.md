# Pulsar Tidal Timeline

A standalone Pulsar bottom panel for TidalCycles. Preview absolute sample events around the playhead. In Clock Passes mode the panel follows the current display window and counts down its remaining cycles.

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

### Use existing d1–d16 scores in rehearsal

After Tidal finishes booting, choose **Packages → Tidal Timeline → Enable for This Session** and confirm. Wait for the panel to open, then evaluate your next cue normally. You can leave Auto-Start off. Auto-Start alone never replaces your writers.

**Experimental.** Preview can delay playback under load. This command shadows all sixteen writers, including custom definitions, for new evaluations. It uses standard replacement with default orbits 0–11 on lanes 1–12 and no default on lanes 13–16. Earlier aliases, direct `p` calls and existing music stay untouched. Hiding the panel does not stop preview. Evaluate `timelineStop` to stop the publisher and route subsequent calls to the captured writers. After `timelineRestart`, run the command again. If binding is uncertain or the definitions changed, boot a fresh interpreter without replaying cues.

### Use the t helpers

The sixteen helpers take ordinary control patterns. There is no replay. Only future deliberate evaluations can populate rows. Ordinary replacements, a changed global transform, hush or transitions can withdraw every row. The next deliberate helper evaluation can start a fresh snapshot.

The panel shows the current cycle and up to 31 future cycles, sharing a 32-cycle query budget across active rows. Unsampled regions and unsupported cycles show `?`. A dash indicates a queried rest. A hold continues an earlier event. Timing marks give onset offsets, including simultaneous layers. A label such as `bd*4` describes evenly spaced sample hits. Detail shows the original sound name and offsets. Sample indices and other controls are omitted. This is a snapshot of pattern events with current controls. It cannot establish audibility or predict future control changes.

Set length accepts 0.25–512 cycles or equivalent minutes (`1.5` or `01:30`) while connected. Enter applies, Escape cancels. Minutes convert once at the current tempo. Tab to a track and use the arrow keys to inspect labels, or hover a block.

**Optional Tidal Clock:** start Clock after Timeline attaches to the same GHCi. If Clock is already running, Timeline remains standalone until you stop and start Clock explicitly. When the length button reads **Clock**, use Clock’s gear to edit the set. Stop Clock to return to your own Timeline length. Neither package requires the other.

![The same Silent score with the light theme](docs/combined-light.png)

The historical images show the same-stream Silent score with Clock length set to 32 cycles. [Attachment and syntax](docs/boot-integration.md) · [Recovery and removal](docs/troubleshooting.md)

## Limits

Auto-Start is a local candidate for isolated use. It requires the supported GHCi and Tidal versions and a positively verified existing stream. It preserves the user's boot routing, including any external targets that the user's boot itself enables. A Timeline row cannot confirm that audio is silent or audible. The Timeline controls do not hush or alter the stream.

R1's separate standalone packet test recorded 6/17 late packets at seven beats per cycle and 0.32 s latency.

Phase 6 was accepted for isolated use with limitations. Formal timing qualification remains **inconclusive**. The dense CPU budget was exceeded and late events occurred during tempo changes. Phase 7's standalone seven-beat, 0.32 s packet check had 5/17 late packets. One earlier standalone default-settings listening run sounded correct to the owner. Restoration failed in that window and passed a separate silent recheck. The new attachment workflow has restricted silent verification only, with no live clearance.
