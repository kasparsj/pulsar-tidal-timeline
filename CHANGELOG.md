# 0.2.0-rc.4 · Offline arrangements

Preview a supported score and refresh submitted lanes with ordinary TidalCycles Eval. The renderer reuses a bounded interpreter and unchanged stateless queries. Compare onsets and fragments in each lane. The four-score view follows manual cue groups across 512 cycles and stays open across unchanged numbered tabs. Changes to the score require an explicit composition reload. Submissions do not confirm playback. Use a silent, isolated profile only.

# 0.2.0-rc.3 · Observed clip history

Pan back within the current pass to inspect up to 512 previous cycles. Underlined clips show the last observed samples and rests, including live edits. Skipped forecasts stay unknown. Hush clears the current preview while earlier observations remain visible. Timeline makes no additional Tidal queries. Isolated rehearsal only.

# 0.2.0-rc.2 · Event preview

Evaluate `t1`–`t16` to see sample names, onset offsets, holds and rests on the existing stream. The rolling preview shares 32 cycles across tracks. Zoom, Follow and section guides change the view while playback continues. The [first run](README.md) includes current silent Pulsar captures. Isolated use only.

## Auto-Start

M1 Auto-Start attaches to an existing verified Tidal stream using the current Pulsar GHCi. The saved setting detects each session once. Timeline maintains native transport, structural proof and optional Clock v1 matching. Clock started before Timeline requires an explicit Clock restart to link. Timeline publishes independently of panel visibility and can be stopped or restarted in GHCi.

The previous boot generator, launcher and integration settings have been retired. Existing installed files and configuration remain to be managed separately by the operator.

Formal timing qualification and live clearance remain outstanding.

# 0.2.0-rc.1 · Release candidate

Since 0.1.0: optional Clock v1 discovery, same-stream proof, linked length and native fallback. Regenerate the launcher and boot together. Silent remains the default. Includes the three source modules for local compilation.
