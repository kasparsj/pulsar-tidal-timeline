# A separate musical boot

Use a [disposable installation](installation.md). This phase covers packet capture only. Only loopback play messages are supported, without handshake or bus negotiation. Do not boot the musical profile against a live destination during isolated verification.

1. Close the disposable interpreter. In Pulsar **Settings → Packages → tidal-timeline → Settings**, choose the profile and values below. Keep the default tidalcycles interpreter, SuperDirt autostart and OSC evaluation off. Use the qualified compiler environment described in [installation](installation.md).
2. **Packages → Tidal Timeline → Setup Boot** probes GHCi, compiles a private versioned build or reuses a matching one. It leaves both editor paths alone. Check the notification for profile, meter and, when musical, destination and latency.
3. If a pair is already selected, choose **Restore Boot** first. **Select Boot** explicitly saves the old paths and sets the prepared pair. If the generated content has changed, run Setup Boot again before selecting. After closing the window, use a fresh one: tidalcycles caches its launcher. Boot once, show Timeline and use ordinary editor evaluation as in the [example](../README.md).
4. To switch back, close the interpreter, choose **Restore Boot**, then prepare and select Silent, or simply use the restored paths in a fresh window. **Remove Setup** also restores and removes matching owned files. See [recovery](troubleshooting.md). Keep custom scripts and their launchers together.

| Setting | Default | Accepted |
|---|---|---|
| Profile | Silent | Silent (no targets), SuperDirt (one play target) |
| Destination | 127.0.0.1 | This literal only |
| Port | 57120 | integer 1024–65535; tests use a privately bound ephemeral port |
| Beats Per Cycle | 4 | integer 1–64; both profiles |
| Latency | 0.2 | finite seconds 0–2; target latency, not end-to-end delay |

Meter affects the stream and displayed BPM (`cps × beats × 60`). Target settings do not enable output in Silent. Settings alone never retarget a selected boot. One `openForBoot` stream supplies d1–16 and t1–12, including transport, history and mute/solo operations. d1–12 and helpers default to orbits 0–11; d13–16 add no orbit. The panel observes structure, not flags or delivery. Ordinary edits may invalidate every row. A missing helper can fall back to one ordinary stream with the **same destination**; publisher failure, hiding, disabling or removing the panel is not a mute command.

Use the defaults for the proposed listening check. The accepted input ranges are **not timing guarantees**. The 7-beat, 0.32 s trial produced late packets. Increasing target latency is not a proven fix for late dispatch.

The generated boot does not migrate custom imports, scripts, extra targets, Link, control listeners or panic hooks. Keep custom boots separate.
