# What can Timeline know about a rhythm?

**Research status.** Keep ordinary Tidal writers under the musician's control. The existing helper preview is useful for inspecting a short interval. A wider view of arbitrary live code still needs a safe way to obtain the pattern Tidal accepted and the state used to resolve it.

Imagine two patterns that play exactly the same first 80 cycles. At cycle 80, one plays five hits and the other plays seven. A test produced this difference by changing a value captured at installation. Even a perfect record of the first 80 cycles cannot decide which rhythm to draw next. Expanding the visible range to 160 cycles only changes the scale.

## What the different views mean

| Evidence | What it can show | Where it stops |
| --- | --- | --- |
| Written score | Sections, lane assignments and references supplied by a score author | It cannot confirm which replacements succeeded. |
| Current-state query | Tidal events in a requested interval under a particular control snapshot | Future control changes, state progression and scheduler timing can change the result. |
| Scheduled events | Events already resolved by the scheduler, if an observer is available | This covers a short horizon. It cannot confirm delivery or audible output. |
| Forecast | A conditional projection from a verified definition, phase and state | A changed or unsupported input invalidates affected results. |

A queried rest is an interval with no events. A held fragment started earlier. A missing interval is unknown. A truncated observation is partial. Keep simultaneous hits and offsets distinct. A logical event span says nothing about a sample's audio decay.

## Approaches tested

1. **Dedicated helpers.** [The bounded preview](https://github.com/kasparsj/pulsar-tidal-timeline/commit/655f4aebf68aa764c839c9c09bdf09f231f4ba6e) tracks accepted helper writes. The [feed reader](../../lib/timeline-feed.js) accepts at most 32 lane-cycles per frame across all tracks. Ten equally allocated lanes can show three cycles each. A new editor submission alone supplies no receipt.
2. **Rebinding ordinary writers.** A [rehearsal experiment](https://github.com/kasparsj/pulsar-tidal-timeline/commit/36ae559eb4055e498612edd6b9ac73b9d7654f38) temporarily shadowed the sixteen writer names after explicit activation. Its standard replacement could bypass custom behavior. Earlier aliases and direct writes could bypass capture. This approach cannot reliably follow arbitrary sessions.
3. **Querying further ahead in the live interpreter.** A worker can ask Tidal about its installed patterns directly. Lazy evaluation can still make playback wait on work started by the preview. Rejecting a late result cannot recover the time already lost.
4. **Observing scheduler output.** A disposable native observer reused the scheduler's query after state resolution. Tidal 1.10.3 exposed no post-start subscription. With a 300 ms lead, 128 BPM and four beats per cycle, the horizon is about 0.16 cycles. Forcing extra fields, even a sample name, can introduce new work. A global transform can also overwrite the lane ID.
5. **Forecasting in another process.** The worker reconstructed native patterns from a finite description supplied by a synthetic producer. This allowed captured values to cross the process boundary as data. It did not extract arbitrary functions from an existing GHCi session. Never replay a user's program in another interpreter to reconstruct those values.

## Measurements from local experiments

These are historical synthetic observations on Darwin arm64. The synchronization and forecast trials used GHC 9.6.7, Tidal 1.10.3 and tidal-core 1.10.2. The streams had no output targets, control listener or Link. No artist performance was measured.

| Experiment | Observation | Interpretation |
| --- | --- | --- |
| Paired same-interpreter stress test | Nine replacements per arm. With preview off, on and off again, the 250 ms transport publisher skipped 0, 7 and 0 ticks. Longest intervals were 251, 716 and 266 ms. | A deliberately expensive synthetic pattern exposed contention. These are counts from unequal-duration trials, not audio drop rates. |
| Isolated worker, 16 lanes over 160 cycles | Three trials received the first cycle in 1.9–2.5 ms and all cycles in 70–74 ms. No cycle mismatches in the compared fields. | The two processes used the same limited vocabulary. Timing excludes live capture, validation, painting and concurrent playback. |
| Query partition sensitivity | A pattern branching on query width returned 320 onsets for whole cycles and 640 for smaller slices. | Reproducing the function alone may still be insufficient. The state and query intervals matter. |

## Reproduce the pattern checks

From the repository root, with Tidal and tidal-core visible to GHC, run the [standalone checks](../../test/research/Forecast.hs).

```sh
runghc test/research/Forecast.hs
```

The program prints six PASS lines and exits unsuccessfully on a failed assertion. It constructs synthetic patterns in memory without starting a stream or loading a boot script. Tested with GHC 9.6.7 and both Tidal/core pairs 1.10.1/1.10.1 and 1.10.3/1.10.2.

- Compare the first 240 events of two patterns, then query cycle 80 to see the captured rates diverge.
- Query the same 160 cycles as whole cycles and as 40 equal slices per cycle. The regular rhythm preserves its onsets. The pattern that inspects the requested interval changes its rhythm.
- Rotate a pattern by an eighth of a cycle and compare absolute onset times.
- Carry control state across queries, then reset it at each cycle and count the changed values.

These checks exercise Tidal query semantics. They do not measure worker throughput, emulate actual clock ticks or verify which pattern a live stream accepted.

## Conditions for another prototype

Use separate labels for a written score, a current query, scheduled history and a forecast. A safe producer would need to capture a supported definition once, bind it to the accepted write, and make unsupported regions unknown. Avoid a second query of future material on the playback heap.

- Verify the stream generation, ordered lane revisions, installation time, absolute phase, control state and global transform. Test edits, failed groups with an accepted prefix, writes outside the tracker, mute, solo, hush, rollback, restart and disconnect.
- Compare native event timing and control values at section boundaries. Include simultaneous hits, held events, stateful patterns and changed query intervals. Report observation loss and ambiguous attribution.
- Bound pending work, cancel obsolete requests and check identity and expiry before displaying each chunk. Reject stale results even if they match the previous rhythm.
- Benchmark against preview-off controls under simultaneous playback and transport load. Require zero new stalls or drops, less than 2 ms additional reader latency at p99, no stale acceptance, first useful display within 500 ms and all 160 ordinary cycles within 5 seconds.

The worker timing alone clears none of these end-to-end gates.
