# Arrangement protocol v1

Timeline may display a written score and compare it with the current cycle of a composition. The optional publisher uses the existing selected interpreter and its private launch directory. Normal track preview remains available when no arrangement publisher is registered.

## Local integration

Register a trusted local provider with the activated package's main module before starting Auto-Start or attaching to an interpreter:

```js
timelineMain.registerArrangement({score: describeScore, sourceLine: readVerifiedLine})
```

With a preloaded publisher and no score enrichment, register an empty object. Only this explicit registration enables hook discovery. The publisher must preload a function named `startTimelineArrangementV1` accepting the attached Tidal stream and launch directory. Timeline invokes the function once after its regular attachment and accepted-marker verification. It never evaluates source supplied by a frame. The provider may read local composition metadata, with its own integrity checks.

## Frames

Publish UTF-8 JSON atomically to `arrangement.json` in the accepted launch directory, mode 0600. The ordered array has twelve entries.

| Index | Content |
| --- | --- |
| 0 | Existing selected session token |
| 1 | Millisecond wall-clock sample time |
| 2 | Absolute transport cycle |
| 3 | Array of MIDI control values (0–127) |
| 4 | Boolean marking active XY control |
| 5 | Lane rows |
| 6 | Anchors |
| 7 | Publisher epoch and installed generation as decimal strings separated by a colon |
| 8 | Scheduled runs for each lane |
| 9 | Descriptor |
| 10 | Integer protocol version 1 |
| 11 | Explicit local loop `[origin,width]` or null |

The descriptor is `[title,length,repeating,laneNames,controlLabels]`. Lane IDs are one-based integers in order. The first two controls are labeled X and Y. Each anchor is `[name,x,y]` with a distinct integer MIDI coordinate pair.

A row is `[id,windows,writtenHits,performedHits,[scheduled,effective,held],status]`. Windows are ordered disjoint half-open integer intervals `[start,end,band]`. Scheduled runs `[start,end,anchorIndex]` exactly tile each declared window. Both hit arrays report fractions within the current cycle. Anchor indices are zero-based, with -1 for no active anchor. Status is score, override or off. Outside a lane’s scheduled windows neither written nor performed hits may occur. Off rows may retain written hits inside their authored windows, but have no performed hits or active anchors. An effective anchor may differ from its scheduled anchor during XY control.

Every lane is checked at the mapped transport position. Repeated scores without a loop use modulo score length. Explicit loops are allowed only for repeating scores and must match a window in every lane. The displayed position is origin plus transport modulo loop width. The written grid remains complete.

A generation must change when any descriptor, anchor, row status, window, run or loop changes, including an otherwise identical restart of the installed score. Frames must be less than one second old, with no future timestamps. Frame sizes, lane and span counts and string lengths are bounded.

## Commands

Timeline writes one exclusive `arrangement-command` slot with the Haskell-readable tuple `(session,generation,[integers])`. Empty values reset the composition controls, two MIDI values select XY, and one integer requests a seek. Repeating seeks address the current transport phrase within the displayed bounds, including the loop origin. Finite seeks address the absolute score and include its endpoint. The publisher must claim the slot and recheck session, installed generation and stream identity before applying a command under its tracker lock. It must discard commands after one second of monotonic time since the last publication for the selected generation and session.

## Provider

The optional score callback receives every accepted frame and returns an object with version 1, title, length, lanes, cues and optional seconds per cycle and revision. Each lane contains id (d followed by the lane number), label, and spans. Every span keeps the published start, end and band, and has phrase, kind (pattern, rest, unknown or section), optional label, notation and source. Pattern spans also carry an ID. A source is a file label, positive line and SHA-256 hash. The source callback must verify these references against trusted local metadata before returning text. Cue entries contain an integer at and a label. If source verification expires the provider can return unknown spans and no cues with the same structural map.
