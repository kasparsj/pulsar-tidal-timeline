"""Regression cases for scheduler evidence acceptance."""
import unittest
from pathlib import Path
from unittest.mock import patch

from phase5_analyze import (FRAME_CYCLES, FRAME_US, SCHEDULE, compare_actions,
                            event_metrics, frame_metrics, overlap_count, verdict, worker_intervals, wrapper_exit)


def frames():
    return [
        dict(arc_start=i * FRAME_CYCLES, arc_end=(i+1) * FRAME_CYCLES,
             deadline_us=1_000_000 + i*FRAME_US, done_us=700_000 + i*FRAME_US,
             bpm=128, epoch_ms=1_000_000_000 + i*50)
        for i in range(6001)
    ]


class SchedulerEvidence(unittest.TestCase):
    def test_complete_zero_misses(self):
        result = frame_metrics(frames())
        self.assertEqual(result["missed"], 0)
        self.assertEqual(result["frames"], 6000)
        self.assertEqual(result["worst_margin_ms"], 300)

    def test_late_frames_count_once(self):
        rows = frames()
        rows[-1]["done_us"] = rows[-1]["deadline_us"] + 1  # outside interval
        rows[-2]["done_us"] = rows[-2]["deadline_us"] + 1
        self.assertEqual(frame_metrics(rows)["missed"], 1)

    def test_incomplete_coverage(self):
        with self.assertRaisesRegex(ValueError, "6000"):
            frame_metrics(frames()[:500])

    def test_missing_frame(self):
        rows = frames()
        del rows[400]
        with self.assertRaisesRegex(ValueError, "6000"):
            frame_metrics(rows)

    def test_discontinuous_arc(self):
        rows = frames()
        rows[400]["arc_start"] += 0.1
        rows[400]["arc_end"] += 0.1
        with self.assertRaisesRegex(ValueError, "discontinuity"):
            frame_metrics(rows)

    def test_tempo_changed(self):
        rows = frames()
        rows[400]["bpm"] = 129
        with self.assertRaisesRegex(ValueError, "tempo"):
            frame_metrics(rows)

    def test_pair_gate_fails_only_on_additional_misses(self):
        baseline = {"scheduler": {"missed": 1}}
        self.assertIn("no-go", verdict(baseline, {"scheduler": {"missed": 2}})["verdict"])
        self.assertIn("meets", verdict(baseline, {"scheduler": {"missed": 1}})["verdict"])

    def test_matched_schedule_and_expression(self):
        left = {edit: {"offsetMs": offset, "command": "eval", "expression": edit}
                for edit, offset in SCHEDULE.items()}
        right = {key: value.copy() for key,value in left.items()}
        self.assertEqual(max(compare_actions(left, right).values()), 0)
        right["pan"]["expression"] = "different"
        with self.assertRaisesRegex(ValueError, "unmatched expression"):
            compare_actions(left, right)
        right["pan"]["expression"] = "pan"
        right["pan"]["offsetMs"] += 1001
        with self.assertRaisesRegex(ValueError, "offset"):
            compare_actions(left, right)

    def test_worker_overlap_is_actual_scheduler_epoch(self):
        rows = frames()
        events = [
            {"kind": "worker", "pid": 42, "active": True, "epochMs": rows[50]["epoch_ms"]},
            {"kind": "worker", "pid": 42, "active": False, "epochMs": rows[53]["epoch_ms"]}
        ]
        self.assertEqual(overlap_count(rows, worker_intervals(events)), 4)
        self.assertEqual(overlap_count(rows, []), 0)
        with self.assertRaisesRegex(ValueError, "unclosed"):
            worker_intervals(events[:1])

    def rehearsal_events(self):
        epoch = frames()[0]["epoch_ms"]
        events = [
            {"kind": "host", "mode": "active", "pulsar": "1.133.1", "browserPid": 1,
             "rendererPid": 2, "monoMs": -1},
            {"kind": "start", "edit": "rehearsal", "offsetMs": 0, "monoMs": 0,
             "cycle": 0, "childPid": 3}
        ]
        for edit, offset in SCHEDULE.items():
            events.append({"kind": "dispatch", "edit": edit, "offsetMs": offset,
                           "monoMs": offset})
            if edit != "burst-group":
                events.append({"kind": "visible", "edit": edit, "monoMs": offset + 500,
                               "offsetMs": offset + 500, "elapsedMs": 500,
                               "error": edit == "invalid", "reused": edit == "warm",
                               "status": "loaded", "tracks": {f"d{i}": 1 for i in range(1,11)}})
        events.extend([
            {"kind": "worker", "pid": 42, "active": True, "monoMs": 5000},
            {"kind": "worker", "pid": 42, "active": False, "monoMs": 5500},
            {"kind": "coalesced", "edit": "burst-group", "finalEdit": "burst-final",
             "monoMs": 100501, "offsetMs": 100501, "elapsedMs": 501},
            {"kind": "end", "edit": "rehearsal", "offsetMs": 300000,
             "monoMs": 300000, "cycle": 160}
        ])
        for row in events:
            row["epochMs"] = epoch + row["monoMs"]
        return sorted(events, key=lambda row: row["monoMs"])

    def test_complete_rehearsal_evidence_and_no_overlap(self):
        rows = frames()
        events = self.rehearsal_events()
        metrics, *_ = event_metrics(events, rows, "active")
        self.assertEqual(metrics["overlapping_scheduler_frames"], 11)
        no_workers = [r for r in events if r["kind"] != "worker"]
        with self.assertRaisesRegex(ValueError, "overlap"):
            event_metrics(no_workers, rows, "active")
        events[-1]["monoMs"] -= 1
        with self.assertRaisesRegex(ValueError, "ended before"):
            event_metrics(events, rows, "active")

    def test_reject_inconsistent_event_offset_and_elapsed(self):
        events = self.rehearsal_events()
        action = next(row for row in events if row.get("edit") == "pan" and row["kind"] == "dispatch")
        action["offsetMs"] += 11
        with self.assertRaisesRegex(ValueError, "offset"):
            event_metrics(events, frames(), "active")
        action["offsetMs"] -= 11
        seen = next(row for row in events if row.get("edit") == "pan" and row["kind"] == "visible")
        seen["elapsedMs"] += 11
        with self.assertRaisesRegex(ValueError, "elapsed"):
            event_metrics(events, frames(), "active")
        seen["elapsedMs"] -= 11
        coalesced = next(row for row in events if row["kind"] == "coalesced")
        coalesced["elapsedMs"] += 11
        with self.assertRaisesRegex(ValueError, "elapsed"):
            event_metrics(events, frames(), "active")

    def test_reject_event_order_and_containment(self):
        events = self.rehearsal_events()
        events[2], events[3] = events[3], events[2]
        # Their initial timestamps coincide; displace one so they regress.
        events[2]["monoMs"] += 1
        with self.assertRaisesRegex(ValueError, "timestamp order"):
            event_metrics(events, frames(), "active")
        events = self.rehearsal_events()
        events.insert(1, {"kind": "worker", "monoMs": -0.5,
                          "epochMs": events[0]["epochMs"] + 0.5, "pid": 99, "active": True})
        with self.assertRaisesRegex(ValueError, "rehearsal order|outside"):
            event_metrics(events, frames(), "active")

    def test_reject_missing_host_metadata(self):
        events = self.rehearsal_events()
        del events[0]["pulsar"]
        with self.assertRaises(KeyError):
            event_metrics(events, frames(), "active")

    def test_wrapper_exit_receipt_requires_zero(self):
        with patch.object(Path, "read_text", return_value="0\n"):
            self.assertEqual(wrapper_exit(Path("arm")), 0)
        with patch.object(Path, "read_text", return_value="1\n"):
            with self.assertRaisesRegex(ValueError, "nonzero"):
                wrapper_exit(Path("arm"))
        with patch.object(Path, "read_text", side_effect=FileNotFoundError):
            with self.assertRaises(FileNotFoundError):
                wrapper_exit(Path("arm"))


if __name__ == "__main__":
    unittest.main()
