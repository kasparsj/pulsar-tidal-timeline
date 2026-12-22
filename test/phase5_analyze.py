"""Validate the paired no-target scheduler traces and summarize the measured interval."""
import argparse
import csv
import json
import math
from pathlib import Path
import re
import statistics

CYCLE_END = 160.0
DURATION_MS = 300_000
FRAME_US = 50_000
FRAME_CYCLES = FRAME_US / 1_000_000 * 128 / 60 / 4
ARC_TOLERANCE = 2e-6
EVENT_TOLERANCE_MS = 10
COLUMNS = ["arc_start", "arc_end", "deadline_us", "done_us", "bpm", "epoch_ms"]


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def number(value):
    require(not isinstance(value, bool), "boolean numeric field")
    result = float(value)
    require(math.isfinite(result), "nonfinite numeric field")
    return result


def percentile(values, proportion):
    ordered = sorted(values)
    return ordered[max(0, math.ceil(len(ordered) * proportion) - 1)]


def load_frames(path):
    with path.open(newline="") as file:
        reader = csv.DictReader(file)
        require(reader.fieldnames == COLUMNS, "unexpected scheduler header")
        rows = []
        for row in reader:
            require(set(row) == set(COLUMNS), "malformed scheduler row")
            rows.append({key: number(value) for key, value in row.items()})
    return rows


def frame_metrics(rows):
    require(rows and abs(rows[0]["arc_start"]) < ARC_TOLERANCE,
            "trace does not begin at reset")
    interval = [r for r in rows if r["arc_start"] < CYCLE_END - ARC_TOLERANCE]
    require(len(interval) == 6000, "expected 6000 scheduler frames in 160 cycles")
    require(interval[-1]["arc_end"] >= CYCLE_END - ARC_TOLERANCE,
            "trace does not cover cycle 160")
    for previous, row in zip([None, *rows[:-1]], rows):
        require(abs(row["bpm"] - 128) < 1e-6, "tempo drift")
        width = row["arc_end"] - row["arc_start"]
        require(abs(width - FRAME_CYCLES) < ARC_TOLERANCE, "unexpected scheduler arc width")
        if previous:
            require(abs(row["arc_start"] - previous["arc_end"]) < ARC_TOLERANCE,
                    "scheduler arc discontinuity")
            require(abs(row["deadline_us"] - previous["deadline_us"] - FRAME_US) <= 2,
                    "scheduler deadline discontinuity")
            require(row["done_us"] >= previous["done_us"] and row["epoch_ms"] >= previous["epoch_ms"],
                    "clock regressed")
    # Clock time and POSIX time are different domains, so compare elapsed time.
    for row in (rows[-1], interval[-1]):
        relative_clock = (row["done_us"] - rows[0]["done_us"]) / 1000
        relative_epoch = row["epoch_ms"] - rows[0]["epoch_ms"]
        require(abs(relative_clock - relative_epoch) < 1000, "clock-domain correlation drift")
    margins = [(r["deadline_us"] - r["done_us"]) / 1000 for r in interval]
    return dict(frames=len(interval), missed=sum(m < 0 for m in margins),
                worst_margin_ms=min(margins), median_margin_ms=statistics.median(margins),
                p01_margin_ms=percentile(margins, .01),
                scheduler_span_ms=(interval[-1]["deadline_us"] - interval[0]["deadline_us"])/1000)


def load_jsonl(path):
    with path.open() as file:
        result = [json.loads(line) for line in file]
    require(result and all(isinstance(row, dict) for row in result), f"empty or invalid {path.name}")
    return result


def resource_metrics(rows, start, end, required_pids):
    selected = [r for r in rows if start <= number(r["monoMs"]) <= end]
    require(len(selected) >= 280, "missing resource samples")
    stamps = [number(row["monoMs"]) for row in selected]
    gaps = [b-a for a,b in zip([start, *stamps], [*stamps, end])]
    require(min(gaps) >= 0 and max(gaps) <= 5000, "resource sample gap exceeds 5s")
    rss_totals = []
    cpu_totals = []
    for row in selected:
        processes = row["processes"]
        pids = {p["pid"] for p in processes}
        require(required_pids <= pids and len(pids) == len(processes),
                "missing or duplicate processes")
        rss = [number(p["rssKiB"]) for p in processes]
        cpu = [number(p["cpu"]) for p in processes]
        require(min(rss) >= 0 and min(cpu) >= 0, "invalid resource measurement")
        rss_totals.append(sum(rss))
        cpu_totals.append(sum(cpu))
    return dict(samples=len(stamps), max_gap_ms=max(gaps),
                peak_tree_rss_mib=max(rss_totals) / 1024,
                median_tree_rss_mib=statistics.median(rss_totals) / 1024,
                peak_tree_cpu_percent=max(cpu_totals),
                median_tree_cpu_percent=statistics.median(cpu_totals),
                note="ps sampled process-tree RSS sums shared pages repeatedly. CPU is ps %cpu, not per-interval utilization.")


def interpreter_metrics(path):
    stderr = (path/"ghci.stderr").read_text()
    stdout = (path/"ghci.stdout").read_text()
    for marker in ("GROUP_RETURNED", "P5_STARTED", "P5_PAN_RETURNED", "P5_BURST_RETURNED",
                   "P5_SHARED_RETURNED", "P5_RECOVERY_RETURNED"):
        require(marker in stdout, f"missing interpreter marker {marker}")
    skips = len(re.findall(r"^skip:", stderr, re.MULTILINE))
    require(skips == 0, f"scheduler reported {skips} skips")
    diagnostics = re.findall(r"(?im)^.*\berror:.*$", stderr)
    require(len(diagnostics) == 1 and "notDefinedPhaseFive" in stderr,
            "unexpected or absent interpreter error")
    require(not re.search(r"Failed to Stream.doTick|Return to previous pattern|exception|Failed to send", stderr, re.I),
            "scheduler or interpreter exception")
    return dict(skip_diagnostics=skips, expected_invalid_diagnostics=len(diagnostics))


SCHEDULE = {"cold": 5000, "warm": 25000, "pan": 50000, "burst-group": 100000,
            "burst-final": 100000, "shared": 150000, "invalid": 210000,
            "recovery": 235000}
SUBMISSIONS = ["pan", "burst-group", "burst-final", "shared", "invalid", "recovery"]
VISIBLE = ["cold", "warm", "pan", "burst-final", "shared", "invalid", "recovery"]


def event_one(rows, kind, edit=None):
    matched = [r for r in rows if r.get("kind") == kind and
               (edit is None or r.get("edit") == edit)]
    require(len(matched) == 1, f"expected one {kind} {edit or ''} event")
    return matched[0]


def worker_intervals(events):
    intervals = []
    running = {}
    for row in events:
        if row.get("kind") != "worker":
            continue
        pid = row["pid"]
        if row["active"] is True:
            require(pid not in running, "duplicate worker start")
            running[pid] = number(row["epochMs"])
        elif row["active"] is False:
            require(pid in running, "worker end without start")
            a,b = running.pop(pid), number(row["epochMs"])
            require(a <= b, "worker time reversed")
            intervals.append((a,b))
        else:
            raise ValueError("invalid worker state")
    require(not running, "unclosed worker interval")
    return intervals


def overlap_count(frames, intervals):
    return sum(any(a <= r["epoch_ms"] <= b for a,b in intervals)
               for r in frames if r["arc_start"] < CYCLE_END - ARC_TOLERANCE)


def valid_pid(value):
    return type(value) is int and value > 0


def validate_event_times(events, host, start, end):
    start_time, end_time = number(start["monoMs"]), number(end["monoMs"])
    stamps = [(number(row["monoMs"]), number(row["epochMs"])) for row in events]
    require(all(b[0] >= a[0] and b[1] >= a[1] for a,b in zip(stamps, stamps[1:])),
            "event timestamp order regressed")
    require(events[0] is host and events[1] is start and events[-1] is end
            and number(host["monoMs"]) <= start_time <= end_time, "invalid host/rehearsal order")
    for row in events:
        if row is host:
            continue
        stamp = number(row["monoMs"])
        require(start_time <= stamp <= end_time, "event outside rehearsal interval")
        if row["kind"] != "worker":
            require(abs(number(row["offsetMs"]) - (stamp - start_time)) <= EVENT_TOLERANCE_MS,
                    f"inconsistent {row['kind']} offset")
    return end_time - start_time


def observed_latency(start, end):
    duration = number(end["monoMs"]) - number(start["monoMs"])
    require(duration >= 0 and abs(number(end["elapsedMs"]) - duration) <= EVENT_TOLERANCE_MS,
            f"inconsistent {end['kind']} elapsed time")
    return duration


def event_metrics(events, frames, mode):
    host = event_one(events, "host")
    require(host["mode"] == mode, "mode mismatch")
    require(isinstance(host["pulsar"], str) and bool(host["pulsar"].strip()), "invalid host version")
    require(valid_pid(host["browserPid"]) and valid_pid(host["rendererPid"]), "invalid host PID")
    start = event_one(events, "start", "rehearsal")
    end = event_one(events, "end", "rehearsal")
    require(valid_pid(start["childPid"]), "invalid interpreter PID")
    duration = validate_event_times(events, host, start, end)
    require(duration >= DURATION_MS and number(end["cycle"]) >= CYCLE_END,
            "rehearsal ended before 160 cycles / 300 wall-clock seconds")
    require(0 <= number(start["cycle"]) < 1, "host not aligned to measured reset")
    require(abs(number(start["epochMs"]) - frames[0]["epoch_ms"]) < 2500,
            "host start not correlated with scheduler epoch")
    require(abs(number(end["epochMs"]) - frames[-1]["epoch_ms"]) < 2500,
            "host end not correlated with scheduler epoch")
    actions = {}
    for edit, expected in SCHEDULE.items():
        kind = "control" if mode == "baseline" and edit in {"cold", "warm"} else "dispatch"
        action = event_one(events, kind, edit)
        offset = number(action["monoMs"]) - number(start["monoMs"])
        require(expected <= offset <= expected + 1000, f"{edit} outside schedule")
        actions[edit] = dict(action, offsetMs=offset)
    expected_dispatch = len(SCHEDULE) if mode == "active" else len(SUBMISSIONS)
    require(sum(r.get("kind") == "dispatch" for r in events) == expected_dispatch,
            "unexpected dispatch count")
    intervals = worker_intervals(events)
    overlap = overlap_count(frames, intervals)
    metrics = dict(duration_ms=duration, end_cycle=number(end["cycle"]),
                   worker_intervals=len(intervals), overlapping_scheduler_frames=overlap)
    if mode == "active":
        require(overlap > 0, "no actual callback/renderer overlap")
        visibility = {}
        for edit in VISIBLE:
            seen = event_one(events, "visible", edit)
            latency = observed_latency(actions[edit], seen)
            require(latency < 40000,
                    f"invalid {edit} visibility latency")
            require(bool(seen["error"]) == (edit == "invalid"), f"unexpected {edit} result error")
            require(seen["reused"] is (edit == "warm"), f"unexpected {edit} cache reuse")
            require(len(seen["tracks"]) == 10, f"missing {edit} tracks")
            visibility[edit] = dict(latency_ms=latency, reused=seen["reused"],
                                    status=seen["status"], tracks=seen["tracks"],
                                    error=bool(seen["error"]))
        coalesced = event_one(events, "coalesced", "burst-group")
        require(coalesced["finalEdit"] == "burst-final", "burst coalescing mismatch")
        metrics["visibility"] = visibility
        metrics["coalesced"] = dict(edit="burst-group", final_edit="burst-final",
                                    completion_ms=observed_latency(actions["burst-group"], coalesced))
    else:
        require(not intervals and not any(r.get("kind") == "visible" for r in events),
                "baseline contains arrangement activity")
    return metrics, actions, start, end, host


def wrapper_exit(path):
    status = (path/"wrapper.exit").read_text().strip()
    require(status == "0", "outer wrapper exit status missing or nonzero")
    return 0


def arm(path, mode):
    result, errors, actions = {}, [], None
    def collect(label, operation):
        try:
            value = operation()
            result[label] = value
            return value
        except (ValueError, KeyError, TypeError, OSError, csv.Error) as exc:
            errors.append(f"{label}: {exc}")
            return None

    frames = collect("raw_frames", lambda: load_frames(path/"frames.csv"))
    if frames is not None:
        result["raw_frames"] = dict(total=len(frames),
            first_arc_start=frames[0]["arc_start"] if frames else None,
            last_arc_end=frames[-1]["arc_end"] if frames else None,
            late_rows=sum(row["done_us"] > row["deadline_us"] for row in frames))
        collect("scheduler", lambda: frame_metrics(frames))
    events = collect("raw_events", lambda: load_jsonl(path/"events.jsonl"))
    if events is not None:
        result["raw_events"] = {"total": len(events)}
        if frames:
            timing = collect("rehearsal", lambda: event_metrics(events, frames, mode))
            if timing is not None:
                result["rehearsal"], actions, start, end, host = timing
                result["pulsar"] = host["pulsar"]
                collect("resources", lambda: resource_metrics(load_jsonl(path/"resources.jsonl"),
                        number(start["monoMs"]), number(end["monoMs"]),
                        {host["browserPid"], host["rendererPid"], start["childPid"]}))
    collect("interpreter", lambda: interpreter_metrics(path))

    def receipt():
        passed = json.loads((path/"passed.json").read_text())
        require(passed["mode"] == mode, "invalid pass receipt")
        require(passed["pulsar"] == result.get("pulsar"), "host version differs from pass receipt")
        return passed

    collect("receipt", receipt)
    collect("wrapper_exit", lambda: wrapper_exit(path))
    return result, errors, actions


def verdict(baseline, active):
    difference = active["scheduler"]["missed"] - baseline["scheduler"]["missed"]
    return dict(verdict="no-go: additional missed silent frames" if difference > 0 else
                "observed silent pair meets no-additional-missed-frame gate",
                additional_missed_frames=difference)


def compare_actions(baseline, active):
    differences = {}
    for edit in SCHEDULE:
        left, right = baseline[edit], active[edit]
        if edit in SUBMISSIONS:
            require(left["command"] == right["command"] and left["expression"] == right["expression"],
                    f"unmatched expression or command: {edit}")
        differences[edit] = abs(number(left["offsetMs"]) - number(right["offsetMs"]))
        require(differences[edit] <= 1000, f"unmatched offset: {edit}")
    return differences


def analyze(root):
    result = dict(scope="single matched no-target Pulse pair", verdict="inconclusive",
                  errors=[], arms={})
    actions = {}
    for mode in ("baseline", "active"):
        metrics, errors, actions[mode] = arm(root/mode, mode)
        result["arms"][mode] = metrics
        result["errors"].extend(f"{mode}: {error}" for error in errors)
    if not result["errors"]:
        try:
            require(result["arms"]["baseline"]["pulsar"] == result["arms"]["active"]["pulsar"],
                    "host version mismatch")
            result["matched_offset_deltas_ms"] = compare_actions(actions["baseline"], actions["active"])
            result.update(verdict(result["arms"]["baseline"], result["arms"]["active"]))
        except (ValueError, KeyError, TypeError) as exc:
            result["errors"].append(f"pair: {exc}")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    args = parser.parse_args()
    print(json.dumps(analyze(args.evidence), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
