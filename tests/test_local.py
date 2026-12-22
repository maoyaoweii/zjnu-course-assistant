"""Run the checked-out service against in-memory fixtures, without a server."""
import sys
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch

def offline(event, args):
    if event.startswith("socket."):
        raise AssertionError("network blocked: " + event)

if __name__ == "__main__":
    sys.addaudithook(offline)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from jwxt.web.service import JWXTWebService
from jwxt import core

NOW = 1900000000.0

def fixture(i):
    return {
        "courseName": f"Mock {i}", "courseKey": f"test-{i}",
        "categoryId": 1, "kchId": f"mock-{i}", "required": False,
        "alternates": [], "chosen": {
            "classNo": f"0{i}", "margin": i, "teacherName": "Fixture",
            "sksj": "", "doJxbId": f"token-{i}", "jxbId": f"key-{i}",
            "selectedCount": 1, "capacity": 10, "slots": [],
        }
    }

class TestLocalOnly(unittest.TestCase):
    def setUp(self):
        self.clock = self.enterContext(patch.object(time, "time", return_value=NOW))
        self.enterContext(patch.object(core, "is_authenticated", True))
        self.enterContext(patch.object(JWXTWebService, "_start_scheduler"))
        s = self.s = JWXTWebService()
        s.big_list_cache = [("A","a","x",1,"d"), ("B","b","y",1,"d")]
        for cat in [0, 1]:
            s.course_info_cache[cat] = {"mock-1": [{"kcmc": "Mock 1", "xf": "1"}]}
            s.class_cache[(cat, "mock-1")] = [(
                {"jxbh":"01","jxb_id":"key-1","do_jxb_id":"token-1","jxbrl":"10"},
                {"yxzrs":"1","kch_id":"mock-1"},
            )]
        s.fetch_timetable = Mock(return_value={"entries": []})
        s.fetch_classes = Mock(return_value={"classes": [fixture(1)["chosen"]]})
        s.choose_class = Mock(return_value={"ok": True})
        self.s._ensure_schedule_state()
        solver = Mock()
        solver.plan_items.return_value = ([fixture(1), fixture(2)], [])
        s.schedule_plans["offline"] = {"planId": "offline", "solver": solver,
                                       "families": [{"solution": "mock"}]}

    def create(self, mode="scheduled", at=NOW+60, cat=1):
        if isinstance(at, float):
            at = datetime.fromtimestamp(at, tz=timezone.utc).isoformat().replace("+00:00", "Z")
        rule = {"type":"course", "categoryId":str(cat), "kchId":"mock-1"}
        return self.s.create_grab_task({
            "context":{"type":"selection", "selection":{"includes":[rule], "excludes":[]}},
            "expression": f'((course.categoryId == "{cat}" and course.id == "mock-1")) and class.has_capacity and class.not_conflicts',
            "startMode":mode, "startAt":at,
        })["task"]["id"]

    def assert_runs_on_time(self):
        tid = self.create()
        s = self.s
        self.assertEqual(s.grab_tasks[tid]["candidateClassCount"], 1)
        self.clock.return_value = NOW + 59
        s._scheduler_tick()
        self.assertEqual(s.grab_tasks[tid]["status"], "waiting")
        s.fetch_classes.assert_not_called()
        s.choose_class.assert_not_called()
        self.clock.return_value = NOW + 60
        s._scheduler_tick()
        self.assertEqual(s.grab_tasks[tid]["startedAt"], NOW + 60)
        self.clock.return_value = NOW + 61
        s._scheduler_tick()
        self.assertEqual(s.grab_tasks[tid]["status"], "success")
        self.clock.return_value = NOW + 65
        s._scheduler_tick()
        s.choose_class.assert_called_once()
        self.assertEqual(s.choose_class.call_args.args[0]["doJxbId"], "token-1")

    def test_future_start_and_stop_after_success(self):
        self.assert_runs_on_time()

    def test_manual_does_not_block_scheduled(self):
        tid = self.create("manual", None)
        self.assert_runs_on_time()
        self.assertEqual(self.s.grab_tasks[tid]["status"], "waiting")

    def test_first_category(self):
        tid = self.create(cat=0)
        self.assertEqual(self.s.grab_tasks[tid]["candidateClassCount"], 1)

    def test_invalid_time_creates_no_tasks(self):
        for date in (None, "", "invalid", NOW-60, NOW, "inf", "NaN"):
            with self.subTest(date=date):
                with self.assertRaises(ValueError):
                    self.create(at=date)
                self.assertEqual(self.s.grab_tasks, {})
        self.s.choose_class.assert_not_called()

    def test_no_matches_and_invalid_modes_rejected(self):
        with self.assertRaises(ValueError):
            self.create(mode="unknown")
        self.s.class_cache[(1,"mock-1")] = []
        with self.assertRaises(ValueError):
            self.create()
        self.assertEqual(self.s.grab_tasks, {})
        self.s.choose_class.assert_not_called()

    def test_full_class_does_not_submit(self):
        tid = self.create()
        self.s.fetch_classes.return_value["classes"][0]["selectedCount"] = 10
        for step in (60, 61):
            self.clock.return_value = NOW + step
            self.s._scheduler_tick()
        self.assertEqual(self.s.grab_tasks[tid]["tickCount"], 1)
        self.s.choose_class.assert_not_called()

    def test_stopped_before_deadline(self):
        tid = self.create()
        self.s.stop_grab_task({"id":tid})
        self.clock.return_value = NOW + 90
        self.s._scheduler_tick()
        self.assertEqual(self.s.grab_tasks[tid]["status"], "stopped")
        self.s.choose_class.assert_not_called()

    def test_expired_session(self):
        tid = self.create()
        core.is_authenticated = False
        self.clock.return_value = NOW + 90
        self.s._scheduler_tick()
        self.assertEqual(self.s.grab_tasks[tid]["status"], "failed")
        self.s.choose_class.assert_not_called()

    def test_batch_two_ordered_submissions(self):
        result = self.s.execute_schedule({"planId":"offline", "index":0, "mode":"select"})
        self.assertTrue(result["ok"])
        self.assertEqual(len(result["results"]), 2)
        self.assertEqual([c.args[0]["doJxbId"] for c in self.s.choose_class.call_args_list],
                         ["token-1", "token-2"])

    def test_plan_stops_after_success_without_repeating_a_course(self):
        import json
        self.s.course_info_cache[1]["mock-2"] = [{"kcmc":"Mock 2","xf":"1"}]
        result = self.s.execute_schedule({"planId":"offline", "index":0, "mode":"grab"})
        task = self.s.grab_tasks[result["task"]["id"]]
        self.assertEqual([row["classIds"] for row in task["candidateCourses"]], [["01"], ["02"]])
        closed = dict(fixture(2)["chosen"], selectedCount=10)
        self.s.fetch_classes.side_effect = [
            {"classes":[fixture(1)["chosen"],fixture(1)["chosen"]]},
            {"classes":[closed]}, {"classes":[fixture(2)["chosen"]]},
        ]
        self.s._scheduler_tick()
        self.assertEqual(self.s.choose_class.call_count, 1)
        self.clock.return_value = NOW + 4
        self.s._scheduler_tick()
        self.assertEqual(task["status"], "success")
        self.clock.return_value = NOW + 12
        self.s._scheduler_tick()
        self.assertEqual([c.args[0]["doJxbId"] for c in self.s.choose_class.call_args_list],
                         ["token-1", "token-2"])
        json.dumps(self.s.list_grab_tasks())

    def test_batch_partial_failure_is_reported(self):
        self.s.choose_class.side_effect = [{"ok":False, "message":"offline no seats"}, {"ok":True}]
        result = self.s.execute_schedule({"planId":"offline", "index":0, "mode":"select"})
        self.assertFalse(result["ok"])
        self.assertEqual([row["ok"] for row in result["results"]], [False, True])
        self.assertEqual(self.s.choose_class.call_count, 2)

if __name__ == "__main__":
    unittest.main(verbosity=2)
