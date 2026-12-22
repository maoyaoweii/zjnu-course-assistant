"""Offline checks for timetable reads and course-selection acknowledgements."""

import time
import unittest
from unittest.mock import Mock, patch

from jwxt import core
from jwxt.web.service import JWXTWebService


def response(data, status=200):
    result = Mock(status_code=status, text="", headers={})
    result.json.return_value = data
    return result


def teaching_class(course, number):
    return {
        "classNo": number,
        "jxbId": f"{course}-{number}",
        "doJxbId": f"submit-{course}-{number}",
        "selectedCount": 1,
        "capacity": 10,
        "slots": [[1, 1 if course == "A" else 2, 3]],
    }


class Transactions(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(JWXTWebService, "_start_scheduler"))
        self.enterContext(patch.object(core, "set_request_logger"))
        self.enterContext(patch.object(core, "is_authenticated", True))
        self.enterContext(patch.object(core, "current_credit_display", 7.5))
        self.enterContext(patch.object(core, "max_credit_limit", 32.0))
        self.get = self.enterContext(patch.object(core, "http_get"))
        self.post = self.enterContext(patch.object(core, "http_post", return_value=response([])))
        self.choose = self.enterContext(patch.object(core, "execute_choose", return_value=None))
        self.withdraw = self.enterContext(patch.object(core, "execute_withdraw", return_value=None))
        self.service = JWXTWebService()
        self.service.big_list_cache = [("分类", "cat", "term", "grade", "subject")]
        self.operation = {"categoryId": 0, "kchId": "A", "doJxbId": "submit-A-1"}

    def plan(self, mode="select", courses=("A", "B")):
        service = self.service
        service._ensure_schedule_state()
        service.course_info_cache[0] = {}
        for course in courses:
            service.course_info_cache[0][course] = [{"kcmc": course, "xf": "2"}]
            service.schedule_candidates[course] = {
                "key": course,
                "kchId": course,
                "categoryId": 0,
                "courseName": course,
                "credits": 2,
                "required": True,
                "pinnedClassNos": [],
                "classesLoadedAt": time.time(),
                "classes": [teaching_class(course, n) for n in ("1", "2")],
            }
        result = service.solve_schedule()
        return {"mode": mode, "planId": result["planId"], "index": 0}

    def test_refresh_uses_current_rows_including_zero_and_fraction(self):
        self.post.side_effect = [
            response([{"xf": 0, "jxbxf": 3}, {"xf": "2.25"}, {"jxbxf": "1.5"}]),
            response([]),
            response([{"xf": ""}]),
        ]
        table = self.service.fetch_timetable()
        self.assertEqual(table["currentCredit"], 3.75)
        self.assertEqual([entry["creditText"] for entry in table["entries"]], ["0.0", "2.25", "1.5"])
        self.assertEqual(core.get_course_credit_text([{"xf": 0, "jxbxf": 3}]), "0.0")
        self.assertEqual(self.service.fetch_timetable(refresh=True)["currentCredit"], 0)
        self.assertEqual(self.service.fetch_timetable(refresh=True)["currentCredit"], 7.5)

    def test_refresh_homepage_keeps_explicit_zero(self):
        self.enterContext(patch.object(core, "bh_id", "already-initialized"))
        self.get.return_value.text = "<input id='xkzgxf' value='0'><input value='0' id='zxfs'>"
        core.fetch_big_list(Mock(), Mock())
        self.post.return_value = response([{"xf": "1"}, {"xf": "NaN"}])
        timetable = self.service.fetch_timetable()
        self.assertEqual(timetable["maxCredit"], 0)
        self.assertEqual(timetable["currentCredit"], 0)

    def test_failed_read_does_not_replace_cached_timetable(self):
        self.post.return_value = response([{"kch_id": "A", "xf": 2}])
        existing = self.service.fetch_timetable()
        self.post.side_effect = [TimeoutError(), response({}), response([], 503), response([None])]
        for _ in range(4):
            with self.assertRaises(core.JwxtError):
                self.service.fetch_timetable(refresh=True)
            self.assertIs(self.service.timetable_cache, existing)

    def test_incomplete_identifiers_cannot_submit(self):
        for invalid in ({"kchId": None}, {"doJxbId": ""}, {"doJxbId": "  "}):
            for action in (self.service.choose_class, self.service.withdraw_class):
                with self.assertRaises(ValueError):
                    action(self.operation | invalid)
        with self.assertRaises(ValueError):
            self.service.choose_class(self.operation | {"categoryId": -1})
        self.choose.assert_not_called()
        self.withdraw.assert_not_called()

    def test_only_explicit_flags_are_definitive(self):
        for flag, success in (("1", True), (3, True), (0, False)):
            self.choose.return_value = response({"flag": flag})
            result = self.service.choose_class(self.operation)
            self.assertIs(result["ok"], success)
            self.assertFalse(result["uncertain"])
        html = response({})
        html.json.side_effect = ValueError("not JSON")
        for reply in (None, html, response({}), response({"flag": "?"}), response({"flag": 1}, 503)):
            self.withdraw.return_value = reply
            result = self.service.withdraw_class(self.operation)
            self.assertFalse(result["ok"])
            self.assertTrue(result["uncertain"])
            self.assertIn("核对课表", result["message"])

    def test_submit_requires_an_explicit_current_plan(self):
        plan = self.plan()
        for key in plan:
            with self.assertRaises(ValueError):
                self.service.execute_schedule({k: v for k, v in plan.items() if k != key})
        for invalid in ({"index": False}, {"mode": "typo"}, {"maxCourses": 0}):
            with self.assertRaises(ValueError):
                self.service.execute_schedule(plan | invalid)
        self.service.schedule_candidates["A"]["required"] = False
        with self.assertRaises(ValueError):
            self.service.execute_schedule(plan)
        self.choose.assert_not_called()
        self.assertFalse(self.service.grab_tasks)

    def test_current_class_is_not_resubmitted(self):
        self.post.return_value = response([{"kch_id": "A", "jxb_id": "A-1", "sxbj": "1"}])
        self.choose.return_value = response({"flag": "1"})
        self.service.execute_schedule(self.plan())
        self.choose.assert_called_once()
        self.assertEqual(self.choose.call_args.args[1], "B")

    def test_unconfirmed_batch_stops_before_alternates_or_further_courses(self):
        plan = self.plan()
        result = self.service.execute_schedule(plan)
        self.assertTrue(result["uncertain"])
        self.assertFalse(result["ok"])
        self.assertEqual(len(result["results"]), 1)
        with self.assertRaises(ValueError):
            self.service.execute_schedule(plan)
        self.choose.assert_called_once()

    def test_failure_after_submission_clears_snapshot_and_stops_batch(self):
        plan = self.plan()
        self.choose.return_value = response({"flag": 1})
        self.post.side_effect = TimeoutError()
        result = self.service.execute_schedule(plan)
        self.assertTrue(result["uncertain"])
        self.assertIn("已返回成功", result["results"][0]["message"])
        self.assertIsNone(self.service.timetable_cache)
        self.choose.assert_called_once()

    def test_task_stops_after_uncertain_submission(self):
        task_id = self.service.execute_schedule(self.plan("grab"))["task"]["id"]
        self.service.fetch_classes = Mock(
            return_value={"classes": [teaching_class("A", "1"), teaching_class("A", "2")]}
        )
        self.service._scheduler_tick()
        task = self.service.grab_tasks[task_id]
        self.assertEqual(task["status"], "failed")
        self.assertIn("核对课表", task["lastError"])
        task["lastTickAt"] = 0
        self.service._scheduler_tick()
        self.choose.assert_called_once()
