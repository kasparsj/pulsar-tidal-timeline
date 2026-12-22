# Offline Tidal arrangement

From the checkout root on this POSIX host, use Python 3.9+ and the existing GHCi 9.6.7 with Tidal 1.9.5 on PATH.

```sh
D="$HOME/Work2/TidalCycles/projects/homo_deus/chaoslab14/ten-sections"
python3 -B arrangement/render.py "$D/02.tidal" --setup "$D/00-setup.tidal" --start 0 --cycles 160
python3 -B -m unittest discover -s arrangement -v
```

Set `--start 160` for the absolute version. Standard output is one JSON object with start, cycles and tracks. Each assigned d1–d16 key holds an array, empty for an explicit rest. Unassigned lanes are absent. The query covers [start, start + cycles) in absolute cycles. Each event has whole (nullable) and part arcs with two [numerator, denominator] endpoints, plus controls keyed by name with [Tidal constructor, value] pairs. VS, VI, VF, VN, VB and VR represent string, integer, float, note, Boolean and rational. Preserve coincident events and fragments. The array follows stock query order. Errors exit nonzero without returning a partial arrangement.

The parser accepts a finite subset of Tidal. Use single assignments at top level or in a flat do block, preceding simple let bindings, the setup sec form, quoted mini-notation and the vocabulary in score.py. It recognizes and discards complete resetCycles and specific numeric transport/setup statements. Unknown forms, ambiguous repeated lanes and helper drift are errors. The numbered composition has a reviewed cue map for its statement order and groups. Keep each identifying title in the leading comment block. Blank lines and other comments may precede it. Use `z` or `silence` for the ending stops. Active expressions supply the sounds and controls. Comments and optional alternatives do not schedule events. All five local helper files listed in score.HELPERS are required and checked by SHA-256 on every run. Only reviewed functions, grids, constants and parameter constructors are regenerated. Changes to those files require manual review and updated pins. No startup or artist scripts are loaded. The tests require the original local score and setup and make edits in memory.

Use Ctrl-C or SIGTERM to cancel the CLI, or pass a threading.Event as cancel to render.render. The worker runs in a temporary directory and separate process group with startup scripts disabled. The supervisor enforces a 30-second maximum render deadline (lower with --timeout), 25 CPU seconds per worker process, 384 MiB GHC heap, 16 MiB stack and 8 MiB per output file. Inputs are limited to 256 KiB each and spans to 1–4096 whole cycles. Dense scores may hit limits. Use a trusted local interpreter, package database and PATH. This is process isolation with a closed source vocabulary, without an OS sandbox or a total host memory guarantee. The private _run function executes trusted harness code only. No live stream, playback or hardware behavior is tested.

## Preview the four scores

```sh
python3 -B arrangement/render.py "$D/01.tidal" --setup "$D/00-setup.tidal" --composition --start 0 --cycles 512
```

For individual previews omit `--composition` and use the relevant file. Use 160 cycles starting at 0 for Emergence, 0 or 160 for Pulse, and 0 or 320 for Machine. For Dissolution use 44 cycles starting at 468. A standalone window shows the score on its own. The combined preview assumes each manual swap happens at the intended cycle, so its stateful kick begins at 318 and its values at 320 can differ from a fresh Machine start.

The optional `cues` array lists manual actions by cycle. A `replace` or `stop` identifies a lane. A `once` carries a one-shot query in `events`. No one-shot becomes a repeating lane. The final stop and two atmosphere changes at 512 remain visible at the right boundary of the ending window. The preview does not predict actual submission time, synth tails, or the state of a running interpreter.

## Warm Eval refresh

Pulsar sends one JSON line at a time to a private Python supervisor. It reuses an isolated GHCi process, flushes each response before reading it and retires the interpreter after 12 requests or eight accumulated seconds of request work, whichever comes first. The next request pays startup again. The CPU cap applies across that interpreter’s lifetime. Cancellation, input invalidation and disposal stop the supervisor. An interpreter failure leaves the last valid preview visible and the next Eval starts a fresh worker.

Each submission recompiles the bounded score and checks helper pins. Only stateless single-score previews reuse rows from the last successful render. Keys include the generated query, absolute arc and referenced local definitions, including indirect dependencies. Reused rows count toward the output limit. Stateful queries replay together from empty state. Preload Composition remains manual and always renders the complete requested itinerary.
