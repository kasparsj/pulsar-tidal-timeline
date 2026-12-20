# Pulsar Tidal Timeline

A standalone Pulsar bottom panel for TidalCycles. Tracks repeat independently under one playhead. **Next in** shows cycles remaining in each section.

**Unreleased Auto-Start candidate** · [GPL-3.0-only](LICENSE) · [Notices](NOTICE.md) · optional `pulsar-tidal-clock` 0.2.0-rc.1 · service v1. [Changes](CHANGELOG.md)

![Silent Clock dashboard above three Timeline rows](docs/combined-dark.png)

## Quick start

Build the candidate from this checkout using [DEVELOPMENT.md](https://github.com/kasparsj/pulsar-tidal-timeline/blob/main/DEVELOPMENT.md). The earlier [0.2.0-rc.1 release](https://github.com/kasparsj/pulsar-tidal-timeline/releases/tag/v0.2.0-rc.1) predates Auto-Start. Follow [isolated installation](docs/installation.md) and boot Tidal with an ordinary GHCi stream. Choose **Packages → Tidal Timeline → Enable Auto-Start**. The saved setting detects the current session and subsequent sessions once per GHCi. Choose **Toggle Timeline** to display the panel and **Diagnostics** to confirm the publisher. **Disable Auto-Start** leaves the current publisher running and stops future attachment.

Evaluate these lines separately in a `.tidal` editor:

```haskell
t1 "<bd!8 bd*2!4 [bd sd]!8>"
t2 "<cp!4 hh!4>"
t3 "<arpy!8 sn!8>"
```

The periods are 20, 8 and 16 cycles. Ordinary `d1`–`d16` retain their existing meaning. **Any ordinary replacement can invalidate all structure**, even on a different track. Re-evaluate the `t` lines to restore them. Rows describe sampled structure, not audibility.

Set length accepts 0.25–512 cycles or equivalent minutes (`1.5` or `01:30`) while connected. Enter applies, Escape cancels. Minutes convert once at the current tempo. Tab to a track and use the arrow keys to inspect labels, or hover a block.

**Optional Tidal Clock:** start Clock after Timeline attaches to the same GHCi. If Clock is already running, Timeline remains standalone until you stop and start Clock explicitly. When the length button reads **Clock**, use Clock’s gear to edit the set. Stop Clock to return to your own Timeline length. Neither package requires the other.

![The same Silent score with the light theme](docs/combined-light.png)

The historical images show the same-stream Silent score with Clock length set to 32 cycles. [Attachment and syntax](docs/boot-integration.md) · [Recovery and removal](docs/troubleshooting.md)

## Limits

Auto-Start is a local candidate for isolated use. It requires the supported GHCi and Tidal versions and a positively verified existing stream. It preserves the user's boot routing, including any external targets that the user's boot itself enables. A Timeline row cannot confirm that audio is silent or audible. The Timeline controls do not hush or alter the stream.

R1's separate standalone packet test recorded 6/17 late packets at seven beats per cycle and 0.32 s latency.

Phase 6 was accepted for isolated use with limitations. Formal timing qualification remains **inconclusive**. The dense CPU budget was exceeded and late events occurred during tempo changes. Phase 7's standalone seven-beat, 0.32 s packet check had 5/17 late packets. One earlier standalone default-settings listening run sounded correct to the owner. Restoration failed in that window and passed a separate silent recheck. The new attachment workflow has restricted silent verification only, with no live clearance.
