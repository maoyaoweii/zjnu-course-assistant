"""All calls are local mocks. No student account or live JWXT endpoint is used."""

import json
import unittest
from unittest.mock import Mock, patch

import requests

from jwxt import core
from jwxt.web.service import JWXTWebService


COURSE = {
    "kcmc": "示例课", "kch": "A1", "kch_id": "A1-ID", "xf": 2.5,
    "cj": 87, "jd": "3.60", "kcxzmc": "必修", "ksxzmc": "正常考试",
    "xnm": "2024", "xqm": "3", "xh": "synthetic", "xm": "private-name",
}


def reply(data=None, *, status=200, text=""):
    response = Mock(status_code=status, headers={}, text=text)
    response.json.return_value = data
    return response


class Grades(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(JWXTWebService, "_start_scheduler"))
        self.enterContext(patch.multiple(
            core, base_url="https://example.invalid", STUDENT_NUMBER="synthetic",
            is_authenticated=True, request_logger=None, sess=Mock(verify=True),
            PASSWORD="", http_get=Mock(side_effect=AssertionError("unexpected GET")),
        ))
        self.post = self.enterContext(patch.object(core, "http_post", return_value=reply({"items": [COURSE]})))
        self.service = JWXTWebService()

    def test_paginated_read_only_personal_records_and_cache(self):
        self.post.side_effect = [
            reply({"items": [COURSE], "totalResult": 2, "currentPage": 1}),
            reply({"items": [COURSE | {"xqm": "12", "ksxzmc": "重修", "sfjg": 1}],
                   "totalResult": "2", "currentPage": "2"}),
        ]
        data = self.service.fetch_grades()
        self.assertEqual(data["source"], "transcript")
        self.assertFalse(data["fromCache"])
        self.assertNotIn("synthetic", json.dumps(data))
        self.assertNotIn("private-name", json.dumps(data))
        a, b = data["items"]
        self.assertEqual((a["academicYear"], a["term"], b["term"]), ("2024-2025", "1", "2"))
        self.assertEqual((a["creditValue"], a["gradePoint"], a["scoreValue"]), (2.5, 3.6, 87))
        self.assertEqual((a["statusType"], b["statusType"]), ("recorded", "passed"))
        self.assertEqual(b["examType"], "重修")
        for page, call in enumerate(self.post.call_args_list, 1):
            self.assertIn("/cjcx/cjcx_cxDgXscj.html?doType=query", call.args[0])
            self.assertEqual(call.kwargs["data"]["queryModel.currentPage"], str(page))
            self.assertNotIn("synthetic", str(call))
        self.assertTrue(self.service.fetch_grades()["fromCache"])
        self.assertEqual(self.post.call_count, 2)

    def test_zeroes_are_values_but_unknown_and_missing_are_not_passes(self):
        self.post.return_value = reply({"items": [
            COURSE | {"cj": 0, "jd": "0", "xf": 0, "sfjg": 0},
            COURSE | {"cj": "优秀", "jd": None, "xf": "NaN"},
            COURSE | {"cj": "未开放", "jd": "Infinity", "xf": -1, "sfjg": "1"},
            COURSE | {"cj": "115", "sfjg": "其它"},
            {"KCMC": "大写", "KCH": "C", "CJ": "合格", "XNMMC": "2023-2024", "XQMMC": "2"},
        ]})
        zero, text, closed, unclear, upper = self.service.fetch_grades()["items"]
        self.assertEqual((zero["score"], zero["scoreValue"], zero["gradePoint"], zero["creditValue"]),
                         ("0", 0, 0, 0))
        self.assertEqual(zero["statusType"], "failed")
        self.assertEqual(text["statusType"], "recorded")
        for entry in (text, closed):
            self.assertIsNone(entry["gradePoint"])
            self.assertIsNone(entry["scoreValue"])
            self.assertIsNone(entry["creditValue"])
        self.assertEqual((closed["statusType"], unclear["statusType"]), ("unknown", "unknown"))
        self.assertIsNone(unclear["scoreValue"])
        self.assertEqual((upper["name"], upper["term"], upper["score"]), ("大写", "2", "合格"))

    def test_incomplete_refresh_keeps_last_good_results_and_marks_stale(self):
        first = self.service.fetch_grades()
        for bad in [None, {}, {"items": [{}]}, {"items": [None]}, {"items": []},
                    {"items": [{"kcmc": "missing score keys"}]}, {"items": [], "error": "private"},
                    {"items": [COURSE], "totalResult": "invalid"},
                    {"items": [COURSE], "currentPage": 3}]:
            with self.subTest(bad=bad):
                self.post.return_value = reply(bad)
                data = self.service.fetch_grades(refresh=True)
                self.assertTrue(data["fromCache"])
                self.assertIn("上次", data["warning"])
                self.assertEqual(data["updatedAt"], first["updatedAt"])
                self.assertEqual(data["items"], first["items"])
        self.post.side_effect = [reply({"items": [COURSE], "totalResult": 2})] * 2
        self.assertTrue(self.service.fetch_grades(refresh=True)["warning"])
        self.post.side_effect = [reply({"items": [COURSE | {"cj": "90"}]})]
        result = self.service.fetch_grades(refresh=True)
        self.assertFalse(result["warning"])
        self.assertEqual(result["items"][0]["score"], "90")

    def test_missing_last_page_and_hidden_scores(self):
        self.post.side_effect = [
            reply({"totalPage": 2, "items": [COURSE]}),
            reply({"totalPage": 2, "items": []}),
            reply({"items": [
                COURSE | {"cj": "<font color='red'>59.5</font>", "sfjg": "否"},
                COURSE | {"cj": "未开放", "sfjg": "1"},
            ]}),
        ]
        self.assertEqual(self.service.fetch_grades()["source"], "academic")
        numeric, closed = self.service.fetch_grades(refresh=True)["items"]
        self.assertEqual(numeric["scoreValue"], 59.5)
        self.assertEqual(closed["statusType"], "unknown")
        self.assertIsNone(closed["gradePoint"])

    def test_unavailable_endpoint_reuses_only_cached_completed_and_failed_courses(self):
        self.post.side_effect = requests.Timeout("private timeout details")
        result = self.service.fetch_grades()
        self.assertEqual(result["source"], "academic")
        self.assertNotIn("private", result["warning"])
        self.assertTrue(result["partial"])
        self.assertEqual(result["items"], [])
        plan = {"KCMC": "示例", "KCH": "K1", "XDZT": 4, "XF": 2, "MAXCJ": "优秀", "JYXDXQMC": "2"}
        course = core.normalize_academic_course(plan)
        self.service.academic_status_cache = {
            "nodes": [{"id": "root", "children": [
                {"id": "A", "courses": [course, course]}, {"id": "B", "courses": [course]},
            ]}],
            "rawHtml": "private", "updatedAt": 42, "complete": False,
        }
        self.service.academic_node_courses_cache["B"] = [
            core.normalize_academic_course(plan | {"XDZT": status, "KCH": str(status), "CJ": 0})
            for status in (1, 2, 3, 5, 10, 90)
        ]
        data = self.service.fetch_grades()
        self.post.assert_called_once()
        self.assertEqual(data["updatedAt"], 42)
        self.assertNotIn("private", json.dumps(data))
        passed, failed = sorted(data["items"], key=lambda row: row["statusType"], reverse=True)
        self.assertEqual((passed["score"], passed["examType"]), ("优秀", "最高成绩"))
        self.assertTrue(passed["termUncertain"])
        self.assertEqual((failed["score"], failed["statusType"]), ("0", "failed"))

    def test_expired_session_and_wrong_account_never_use_cached_data(self):
        for response in (reply(status=401), reply(text='<form action="login_slogin.html">'),
                         reply({"items": [COURSE | {"xh": "different"}]})):
            core.is_authenticated = True
            self.post.side_effect = [reply({"items": [COURSE]}), response]
            self.service.fetch_grades()
            with self.assertRaises(core.SessionExpiredError):
                self.service.fetch_grades(refresh=True)
            self.assertIsNone(self.service.grades_cache)
            with self.assertRaises(PermissionError):
                self.service.fetch_grades()

    def test_account_reset_removes_cache(self):
        self.service.fetch_grades()
        self.service._reset_account_data()
        self.assertIsNone(self.service.grades_cache)
        with self.assertRaises(PermissionError):
            self.service.fetch_grades()
        self.post.assert_called_once()
