# Pulsar Tidal Timeline

A standalone Pulsar bottom panel for TidalCycles. Tracks repeat independently under one playhead. **Next in** shows cycles remaining in each section. **Silent** is the default.

**[Download `tidal-timeline` 0.2.0-rc.1](https://github.com/kasparsj/pulsar-tidal-timeline/releases/tag/v0.2.0-rc.1)** · [Changes](CHANGELOG.md) · [GPL-3.0-only](LICENSE) · [Notices](NOTICE.md)

![Silent Clock dashboard above three Timeline rows](docs/combined-dark.png)

## Quick start

Follow [isolated installation](docs/installation.md), then **Packages → Tidal Timeline → Show Timeline**. Evaluate these lines separately in a `.tidal` editor:

```haskell
t1 "<bd!8 bd*2!4 [bd sd]!8>"
t2 "<cp!4 hh!4>"
t3 "<arpy!8 sn!8>"
```

The periods are 20, 8 and 16 cycles. Ordinary `d1`–`d16` work, but **any ordinary replacement can invalidate all structure**, even on a different track. Re-evaluate the `t` lines to restore them. Rows describe sampled structure, not audibility.

Set length accepts 0.25–512 cycles or equivalent minutes (`1.5` or `01:30`) while connected. Enter applies, Escape cancels. Minutes convert once at the current tempo. Tab to a track and use the arrow keys to inspect labels, or hover a block.

**Optional Tidal Clock:** after booting the [matching generated pair](docs/boot-integration.md#optional-clock), choose **Tidal Clock → Start Clock** in the same window. When the length button reads **Clock**, use Clock’s gear to edit the set. Stop Clock to return to your own Timeline length. Neither package requires the other.

![The same Silent score with the light theme](docs/combined-light.png)

Both images show the same-stream Silent setup, with Clock length set to 32 cycles. [Boot and syntax](docs/boot-integration.md) · [Recovery and removal](docs/troubleshooting.md)

## Limits

R1's separate standalone packet test recorded 6/17 late packets at seven beats per cycle and 0.32 s latency.

Phase 6 was accepted for isolated use with limitations; formal timing qualification remains **inconclusive**. The dense CPU budget was exceeded and late events occurred during tempo changes. Phase 7's standalone seven-beat, 0.32 s packet check had 5/17 late packets. One earlier standalone default-settings listening run sounded correct to the owner; restoration failed in that window and passed a separate silent recheck. Combined service testing is Silent only. No live clearance. The separate [musical profile](docs/musical-boot.md) sends loopback packets and requires separate authorization.
