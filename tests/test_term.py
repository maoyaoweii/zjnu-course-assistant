"""Offline tests of the student's published courses and exams."""

import json
import unittest
from unittest.mock import Mock, patch

import requests

from jwxt import core
from jwxt.web.service import JWXTWebService
from jwxt.web.term import _weeks


def response(data=None, *, text=None, status=200):
    reply = requests.Response()
    reply.status_code = status
    reply.encoding = "utf-8"
    reply._content = (text if text is not None else json.dumps(data)).encode()
    return reply


COURSE = {
    "kcmc": "大学英语", "kch": "ENG01", "xm": "甲<br/>乙", "xqj": "3",
    "zcd": "1-8周(单),10-16周(双)", "jc": "3-4节", "cdmc": "教学楼 203",
    "xqmc": "测试校区", "xh": "PRIVATE", "jsxx": "PRIVATE",
}
EXAM = {
    "kcmc": "大学英语", "kssj": "2027-01-10(09:00-11:00)", "cdxqmc": "测试校区",
    "cdmc": "教学楼 203", "zwh": "007", "ksfs": "笔试", "ksmc": "期末",
    "bz1": "带证件", "xm": "PRIVATE", "xh_id": "PRIVATE",
}


class WeekTests(unittest.TestCase):
    def test_disjoint_ranges_and_parity_are_independent(self):
        self.assertEqual(_weeks("1-8周(单),10-16周(双)"), [1, 3, 5, 7, 10, 12, 14, 16])
        self.assertEqual(_weeks("第２至５周（单周），7、10~12周;14周"), [3, 5, 7, 10, 11, 12, 14])
        self.assertEqual(_weeks("1-4周,4-5周,10,21周"), [1, 2, 3, 4, 5, 10, 21])

    def test_never_guess_or_partially_expand_invalid_weeks(self):
        for value in ("", "待安排", "1 3周", "1-4周,待定", "5-2周", "0-4周", "1-999999周"):
            with self.subTest(value=value):
                self.assertEqual(_weeks(value), [])


class TermTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(JWXTWebService, "_start_scheduler"))
        self.enterContext(patch.multiple(core, is_authenticated=True, request_logger=None,
                                        base_url="https://example.invalid", sess=Mock(verify=True),
                                        STUDENT_NUMBER="PRIVATE", PASSWORD=""))
        self.post = self.enterContext(patch.object(core, "http_post"))
        self.service = JWXTWebService()

    def test_timetable_reads_only_the_term_query_and_keeps_irregular_courses(self):
        self.post.return_value = response({
            "kbList": [COURSE, {"KCMC": "答疑", "XQJMC": "星期日", "ZCD": "另行通知", "JCS": "7-8"}],
            "sjkList": [{"qtkcgs": "专业实践"}], "xsxx": {"XH": "PRIVATE"},
        })
        result = self.service.fetch_term_timetable("2026", "1")
        self.post.assert_called_once()
        call = self.post.call_args
        self.assertEqual(call.args[0], "https://example.invalid/jwglxt/kbcx/xskbcx_cxXsKb.html?gnmkdm=N2151")
        self.assertEqual(call.kwargs["data"], {"xnm": "2026", "xqm": "3"})
        self.assertIsNone(self.service.timetable_cache)
        self.assertNotIn("PRIVATE", str(result))
        course, irregular, practical = result["items"]
        self.assertEqual(course["weeks"], [1, 3, 5, 7, 10, 12, 14, 16])
        self.assertEqual((course["periods"], course["teacher"], course["weekday"]), ("3-4节", "甲、乙", 3))
        self.assertEqual((irregular["weekday"], irregular["weeks"], irregular["weeksText"]), (7, [], "另行通知"))
        self.assertEqual((practical["name"], practical["weekday"]), ("专业实践", 0))

    def test_exams_use_student_query_and_keep_time_location_seat_and_notes(self):
        self.post.return_value = response({"items": [
            EXAM, {"kcmc": "待排"}, {"kcmc": "数学", "kssj": "2027年1月3日 8:00", "zwh": 0},
        ], "totalResult": "3"})
        result = self.service.fetch_exams("2026", "2")
        call = self.post.call_args
        self.assertIn("/jwglxt/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105", call.args[0])
        form = call.kwargs["data"]
        self.assertEqual((form["xnm"], form["xqm"]), ("2026", "12"))
        self.assertNotIn("PRIVATE", str(call))
        self.assertNotIn("PRIVATE", str(result))
        self.assertFalse(result["partial"])
        math, english, pending = result["items"]
        self.assertEqual(math["seat"], "0")
        self.assertEqual(english["time"], EXAM["kssj"])
        self.assertEqual((english["location"], english["campus"]), ("教学楼 203", "测试校区"))
        self.assertEqual((english["seat"], english["note"], english["method"]), ("007", "带证件", "笔试"))
        self.assertEqual(pending["time"], "")

    def test_empty_results_differ_from_truncated_results(self):
        self.post.side_effect = [
            response({"totalResult": "0"}), response({"kbList": []}),
            response({"items": [EXAM], "totalResult": "2", "totalPage": 2}),
        ]
        self.assertEqual(self.service.fetch_exams("2026", "1")["items"], [])
        self.assertEqual(self.service.fetch_term_timetable("2026", "1")["items"], [])
        self.assertTrue(self.service.fetch_exams("2026", "1", True)["partial"])
        self.assertEqual(self.post.call_count, 3)

    def test_only_valid_terms_are_queried(self):
        for year, term in [("", "1"), ("2026", "12"), ("2026-27", "2"), ("2026", ""), ("２０２６", "1")]:
            with self.subTest(year=year, term=term), self.assertRaises(ValueError):
                self.service.fetch_term_timetable(year, term)
        self.post.assert_not_called()

    def test_cache_is_per_account_kind_year_and_term(self):
        self.post.side_effect = [response({"items": [EXAM]}) for _ in range(3)] + [
            response({"kbList": [COURSE]}), response({"items": []}),
        ]
        self.service.fetch_exams("2026", "1")
        self.assertTrue(self.service.fetch_exams("2026", "1")["fromCache"])
        self.service.fetch_exams("2026", "2")
        self.service.fetch_exams("2025", "1")
        self.service.fetch_term_timetable("2026", "1")
        self.assertEqual(self.service.fetch_exams("2026", "1", True)["items"], [])
        self.assertEqual(self.post.call_count, 5)
        self.service._reset_account_data()
        self.assertFalse(self.service.term_cache)
        with self.assertRaises(PermissionError):
            self.service.fetch_exams("2025", "1")
        self.assertEqual(self.post.call_count, 5)

    def test_invalid_refresh_never_overwrites_valid_cache(self):
        load = self.service.fetch_term_timetable
        self.post.return_value = response({"kbList": [COURSE]})
        valid = load("2026", "1")
        for failed in [response({}), response({"kbList": [{}]}), response({"kbList": [None]}),
                       response({"kbList": [], "success": False}), response(status=503),
                       response(text="<html>维护中</html>"), requests.Timeout()]:
            with self.subTest(failed=failed):
                self.post.side_effect = [failed]
                with self.assertRaises(core.JwxtError):
                    load("2026", "1", True)
                self.assertEqual(load("2026", "1"), {**valid, "fromCache": True})

    def test_invalid_exam_responses_and_expired_session(self):
        for data in ([], {}, {"items": [None]}, {"error": "failed", "items": []}, {"items": [{}]}):
            with self.subTest(data=data), self.assertRaises(core.JwxtError):
                self.post.return_value = response(data)
                self.service.fetch_exams("2026", "1")
        self.post.return_value = response(text='<form action="login_slogin.html"></form>')
        with self.assertRaises(core.SessionExpiredError):
            self.service.fetch_exams("2026", "1")
        self.assertFalse(core.is_authenticated)
        self.assertFalse(self.service.term_cache)

    def test_reject_other_accounts_and_clear_in_memory_data(self):
        for load, payload in (
            (self.service.fetch_term_timetable, {"kbList": [COURSE], "xsxx": {"XH": "OTHER"}}),
            (self.service.fetch_exams, {"items": [EXAM, EXAM | {"xh": "OTHER"}]}),
        ):
            with self.subTest(load=load.__name__):
                core.is_authenticated = True
                self.post.side_effect = [response({"items": [EXAM]}), response(payload)]
                self.service.fetch_exams("2025", "1")
                with self.assertRaises(core.SessionExpiredError):
                    load("2026", "1")
                self.assertFalse(core.is_authenticated)
                self.assertFalse(self.service.term_cache)
