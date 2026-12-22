"""All school traffic is replaced with deterministic responses, even for HTTP tests."""
import http.client
import json
import threading
import unittest
from unittest.mock import Mock, patch

import requests

from jwxt import core
from jwxt.web import server
from jwxt.web.service import JWXTWebService
from jwxt.web.smart_read import SmartReadError

SEARCH = "/api/courses/search"
CLASSES = "/api/classes"
TABLE = "/api/timetable"
FILTERS = {"hasCapacity": ["1"], "timeConflict": ["0"]}


def listing(n, code=None):
    code = code or f"C{n}"
    return dict(kch_id=code, kcmc="课程" + code, xf="2.0", jxb_id=f"j{n}", yxzrs="7")


def detail(n):
    return dict(jxb_id=f"j{n}", do_jxb_id=f"choose-{n}", jxbmc=f"课程-{n:05}",
                sksj="星期二第1-2节{1-8周}", jxbrl="20", jsxx="1/教师甲")


def answer(data, status=200):
    response = requests.Response()
    response.status_code = status
    response.encoding = "utf-8"
    response._content = json.dumps(data, ensure_ascii=False).encode() if not isinstance(data, str) else data.encode()
    return response


class SmartReadTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(JWXTWebService, "_start_scheduler"))
        for attr, value in (
            ("is_authenticated", True), ("STUDENT_NUMBER", "mock-reader"),
            ("sess", Mock(verify=True)), ("request_logger", None),
            ("current_credit_display", None), ("max_credit_limit", 20),
            ("execute_choose", Mock(side_effect=AssertionError("write"))),
            ("execute_withdraw", Mock(side_effect=AssertionError("write"))),
            ("fetch_choosed_list", Mock(return_value=[])),
        ):
            self.enterContext(patch.object(core, attr, value))
        s = self.s = JWXTWebService()
        s.big_list_cache = [("主修课程", "A", "term", "g", "p")]
        self.source = [listing(n) for n in range(351)]
        self.class_rows = [detail(1)]
        self.cap = 100
        self.pages = []
        self.detail_requests = 0
        self.session = s._smart_session
        core.sess.request.side_effect = self.upstream
        self.start()

    def tearDown(self):
        core.execute_choose.assert_not_called()
        core.execute_withdraw.assert_not_called()
        self.assertIsNone(core.smart_read_timeout.get())

    def upstream(self, method, url, data, timeout, **kwargs):
        if "ZzxkYzbPartDisplay" in url:
            start, end = int(data["kspage"]), int(data["jspage"])
            self.pages.append((start, end))
            return answer({"tmpList": self.source[start-1:min(end, start-1 + self.cap)]})
        if "JxbWithKch" in url:
            self.detail_requests += 1
            return answer(self.class_rows)
        raise AssertionError("Unexpected upstream lookup")

    def start(self, scan="first", mode="preview"):
        self.scan = scan
        self.mode = mode
        return self.read(TABLE)

    def read(self, path, **params):
        return self.s.smart_read(path, self.mode, self.session, self.scan, lambda: False, **params)

    def page(self, n=1, filters=FILTERS):
        return self.read(SEARCH, category_id=0, page=n, filters=filters)

    def all_pages(self):
        result = []
        for n in range(1, 120):
            page = self.page(n)
            result.extend(page["courseIds"])
            if not page["hasMore"]:
                return result
        self.fail("Pagination did not terminate")

    def classes(self, code="C1", refresh=False):
        return self.read(CLASSES, category_id=0, kch_id=code, refresh=refresh)

    def issue(self, code, call):
        with self.assertRaises(SmartReadError) as error:
            call()
        self.assertEqual(error.exception.code, code)

    def test_large_page_split_and_repeat_cost(self):
        self.assertEqual(self.all_pages(), [f"C{i}" for i in range(351)])
        self.assertEqual(self.pages, [(1, 100), (101, 200), (201, 300), (301, 400)])
        self.assertEqual(self.classes()["classes"][0]["doJxbId"], "choose-1")
        self.start("second")
        self.assertTrue(self.page()["cached"])
        self.assertEqual(len(self.all_pages()), 351)
        self.assertTrue(self.classes()["cached"])
        self.assertEqual((len(self.pages), self.detail_requests), (4, 1))
        self.assertEqual(self.s.course_info_cache, {})
        self.assertEqual(self.s.course_search_cache, {})
        self.assertEqual(self.s.class_cache, {})
        self.assertEqual(core.fetch_choosed_list.call_count, 2)

    def test_server_caps_50_and_duplicate_course_split_over_boundary(self):
        self.source = [listing(i, "shared") for i in range(101)]
        self.class_rows = [detail(100), detail(0), detail(89)]
        self.cap = 50
        self.all_pages()
        self.assertEqual(self.pages, [(1, 100), (51, 100), (101, 150)])
        self.assertEqual({c["jxbId"] for c in self.classes("shared")["classes"]}, {"j0", "j89", "j100"})

    def grouped(self, groups, cap=100):
        def respond(method, url, data, timeout, **kwargs):
            if "ZzxkYzbPartDisplay" not in url:
                return self.upstream(method, url, data, timeout, **kwargs)
            start, end = int(data["kspage"]), int(data["jspage"])
            self.pages.append((start, end))
            batch = groups[start-1:min(end, start-1+cap)]
            return answer({"tmpList": [row for group in batch for row in group]})
        core.sess.request.side_effect = respond

    def test_course_window_can_expand_to_hundreds_of_section_rows(self):
        groups = [[listing(3*i+j, f"C{i}") for j in range(3)] for i in range(147)]
        self.grouped(groups)
        first = self.page()
        self.assertEqual((first["pageUnit"], first["courseCount"], first["count"]), ("course", 100, 300))
        self.assertTrue(first["hasMore"])
        self.assertEqual(self.all_pages(), [f"C{i}" for i in range(147)])
        self.assertEqual(self.pages, [(1, 100), (101, 200)])
        self.class_rows = [detail(n) for n in (302, 300, 301)]
        self.assertEqual({c["jxbId"] for c in self.classes("C100")["classes"]}, {"j300", "j301", "j302"})
        self.assertEqual(len(self.s._smart_active[0].rows["C146"]), 3)

    def test_fewer_than_a_hundred_courses_with_over_a_hundred_rows(self):
        groups = [[listing(2*i+j, f"M{i}") for j in range(2)] for i in range(62)]
        self.grouped(groups)
        self.assertEqual(self.all_pages(), [f"M{i}" for i in range(62)])
        self.assertEqual(self.pages, [(1, 100)])
        self.assertEqual(sum(map(len, self.s._smart_active[0].rows.values())), 124)

    def test_course_cap_at_50_even_when_section_count_looks_like_a_normal_page(self):
        for sections in (1, 2, 3):
            with self.subTest(sections=sections):
                self.start("group-cap", "live")
                self.pages.clear()
                groups = [[listing(i*sections+j, f"M{i}") for j in range(sections)] for i in range(113)]
                self.grouped(groups, cap=50)
                self.assertEqual(self.all_pages(), [f"M{i}" for i in range(113)])
                self.assertEqual(self.pages, [(1, 100)] + ([(51, 51)] if sections == 2 else [])
                                 + [(51, 100), (101, 150)])
                self.assertEqual(sum(map(len, self.s._smart_active[0].rows.values())), sections*113)

    def test_section_based_50_distinct_100_rows_does_not_skip_or_repeat_a_window(self):
        self.source = [listing(i, f"M{i//2}") for i in range(215)]
        self.assertEqual(self.all_pages(), [f"M{i}" for i in range(108)])
        self.assertEqual(self.pages, [(1, 100), (51, 51), (101, 200), (201, 300)])
        self.assertEqual(sum(map(len, self.s._smart_active[0].rows.values())), 215)

    def test_ambiguous_75_rows_under_a_course_cap_or_last_section_page(self):
        groups = [[listing(i, f"M{i}")] for i in range(58)]
        for i in range(25):
            groups[i].append(listing(100 + i, f"M{i}"))
        self.grouped(groups, cap=50)
        self.assertEqual(self.all_pages(), [f"M{i}" for i in range(58)])
        self.assertEqual(self.pages, [(1, 100), (51, 51), (51, 100)])
        self.start("by-row", "live")
        self.pages.clear()
        core.sess.request.side_effect = self.upstream
        self.source = [row for group in groups[:50] for row in group]
        self.assertEqual(self.all_pages(), [f"M{i}" for i in range(50)])
        self.assertEqual(self.pages, [(1, 100), (51, 51), (76, 175)])

    def test_changed_boundary_is_not_treated_as_a_new_course(self):
        self.source = [listing(i, f"M{i//2}") for i in range(210)]
        self.page()
        self.source[50]["jxb_id"] = "changed"
        self.issue("smart_pagination", lambda: self.page(2))
        self.assertEqual(len(self.s._smart_active[0].rows), 50)
        self.source[50]["jxb_id"] = "j50"
        self.assertEqual(self.page(2)["courseIds"][0], "M50")

    def test_same_sections_with_new_labels_are_not_counted_again(self):
        self.page()
        repeated = [row | {"jxbmc": "updated"} for row in self.source[:100]]
        self.source[100:200] = repeated
        self.issue("smart_pagination", lambda: self.page(2))
        self.source[199] = listing(199, "C1")
        self.assertEqual(self.page(2)["courseIds"], ["C1"])
        self.class_rows = [detail(1), detail(199)]
        self.assertEqual([c["jxbId"] for c in self.classes()["classes"]], ["j1", "j199"])

    def test_integer_and_string_codes_are_grouped_before_counting(self):
        self.source = [listing(i, "23") | {"kch_id": code} for i, code in enumerate((23, "23", " 23 "), 1)]
        self.assertEqual(self.page()["courseIds"], ["23"])
        self.class_rows = [detail(1), detail(2), detail(3)]
        self.assertEqual(len(self.classes("23")["classes"]), 3)

    def test_more_distinct_courses_than_requested_preserves_all_and_detects_stuck_server(self):
        def overshoot(**kwargs):
            return answer({"tmpList": self.source[:139]})
        core.sess.request.side_effect = overshoot
        self.assertEqual(len(self.page()["courses"]), 139)
        self.issue("smart_pagination", lambda: self.page(2))
        self.assertEqual(len(self.s._smart_active[0].rows), 139)
        core.sess.request.side_effect = self.upstream
        self.assertEqual(self.classes()["classes"][0]["jxbId"], "j1")

    def test_inconsistent_metadata_keeps_the_successful_prefix(self):
        self.page()
        for change in ({"page": 1}, {"count": 3}):
            payload = {"page": 2, "count": 1, "courses": {"C100": [listing(100)]}} | change
            with patch.object(core, "fetch_small_list", return_value=payload):
                self.issue("smart_pagination", lambda: self.page(2))
                self.assertEqual(len(self.s._smart_active[0].rows), 100)
        self.assertEqual(self.page(2)["courses"][0]["kchId"], "C100")

    def test_live_bypasses_reuse_and_ordinary_pages_stay_at_50(self):
        self.all_pages()
        self.classes()
        self.start("next", "live")
        self.all_pages()
        self.assertFalse(self.classes()["cached"])
        self.assertEqual((len(self.pages), self.detail_requests), (8, 2))
        self.s.search_courses(0, 2, FILTERS)
        self.assertEqual(self.pages[-1], (51, 100))
        self.assertEqual(core.sess.request.call_args.kwargs["timeout"], core.REQ_TIMEOUT["small_list"])
        self.start("later")
        self.assertFalse(self.page()["cached"])

    def test_fresh_preview_reads_successful_prefix_without_cache_but_live_requires_all_pages(self):
        self.all_pages()
        self.classes()
        self.start("force", "fresh")
        self.assertFalse(self.page()["cached"])
        with patch.object(core.sess, "request", side_effect=requests.ReadTimeout()):
            self.issue("smart_timeout", lambda: self.page(2))
        self.assertFalse(self.classes()["cached"])
        self.assertFalse(self.classes()["cached"])
        self.issue("smart_scan_changed", lambda: self.classes("C100"))
        self.assertEqual(self.s._smart_catalogs, {})
        self.start("check", "live")
        self.assertFalse(self.page()["cached"])
        self.issue("smart_scan_changed", self.classes)
        self.all_pages()
        self.assertEqual(self.classes()["classes"][0]["jxbId"], "j1")

    def test_retry_reloads_incomplete_category_after_rows_shift(self):
        self.page()
        with patch.object(core.sess, "request", side_effect=requests.ReadTimeout()):
            self.issue("smart_timeout", lambda: self.page(2))
        self.assertTrue(self.page()["cached"])
        self.source.pop(0)
        self.start("retry")
        self.assertFalse(self.page()["cached"])
        self.assertEqual(self.all_pages(), [f"C{i}" for i in range(1, 351)])
        self.assertEqual(self.pages[:2], [(1, 100), (1, 100)])
        self.start("retry-again")
        self.assertTrue(self.page()["cached"])

    def test_cache_windows_and_matching_filter(self):
        self.all_pages()
        self.classes()
        catalog = self.s._smart_catalogs[0]
        value, stamp = catalog.classes["C1"]
        catalog.classes["C1"] = value, stamp - 16
        self.assertFalse(self.classes()["cached"])
        self.assertFalse(self.classes(refresh=True)["cached"])
        catalog.created -= 46
        self.start("expired")
        self.assertFalse(self.page()["cached"])
        self.start("other")
        self.assertFalse(self.page(filters={"keyword": "course"})["cached"])

    def test_changed_snapshot_or_new_login_cannot_reuse(self):
        self.page()
        self.s.timetable_cache["currentCredit"] = 5
        self.issue("smart_scan_changed", lambda: self.page(2))
        self.start("other")
        self.scan = "first"
        self.issue("smart_scan_changed", self.page)
        self.s._new_smart_session()
        self.assertEqual(self.s._smart_catalogs, {})
        self.issue("smart_session_changed", self.page)
        self.session = self.s._smart_session
        self.start("fresh")
        self.assertFalse(self.page()["cached"])

    def test_throttling_and_auth_are_not_generic_gateway_failures(self):
        for status in (403, 429):
            core.sess.request.side_effect = lambda **kw: answer("denied", status)
            with self.assertRaises(SmartReadError) as error:
                self.page()
            self.assertEqual(error.exception.status, status)
        core.sess.request.side_effect = lambda **kw: answer("denied", 401)
        with self.assertRaises(core.SessionExpiredError):
            self.page()
        self.assertFalse(core.is_authenticated)
        self.assertEqual(core.sess.request.call_count, 3)

    def test_expired_stops_on_real_login_page(self):
        core.sess.request.side_effect = lambda **kw: answer('<form action="login_slogin.html"></form>')
        with self.assertRaises(core.SessionExpiredError):
            self.page()
        self.assertFalse(core.is_authenticated)

    def test_empty_malformed_and_denied_are_distinct(self):
        for invalid in ([], {}, {"tmpList": None}, {"tmpList": [{}]}, {"tmpList": [listing(1) | {"kcmc": ""}]},
                        "<html>loading...</html>"):
            with self.subTest(invalid=invalid):
                core.sess.request.side_effect = lambda **kw: answer(invalid)
                self.issue("smart_format", self.page)
        core.sess.request.side_effect = lambda **kw: answer({"tmpList": [], "success": False})
        with self.assertRaisesRegex(core.JwxtError, "拒绝"):
            self.page()
        core.sess.request.side_effect = lambda **kw: answer({"tmpList": []})
        self.assertFalse(self.page()["hasMore"])

    def test_repeated_page_is_rejected_while_successful_prefix_is_readable(self):
        self.page()
        self.issue("smart_pagination", lambda: self.page(3))
        self.source[100:200] = self.source[:100]
        self.issue("smart_pagination", lambda: self.page(2))
        self.assertEqual(self.classes()["classes"][0]["jxbId"], "j1")
        self.start("next")
        self.assertFalse(self.page()["cached"])

    def test_timeouts_release_lock_and_failed_page_can_be_retried(self):
        self.page()
        self.assertEqual(core.sess.request.call_args.kwargs["timeout"], (4, 10))
        for error, name in [(requests.ReadTimeout(), "smart_timeout"),
                            (requests.ConnectionError("test"), "smart_network")]:
            core.sess.request.side_effect = error
            self.issue(name, lambda: self.page(2))
        core.sess.request.side_effect = self.upstream
        self.assertEqual(self.page(2)["page"], 2)
        self.assertEqual(self.pages, [(1, 100), (101, 200)])
        self.all_pages()
        core.sess.request.side_effect = requests.ReadTimeout()
        self.issue("smart_timeout", self.classes)
        self.assertIsNone(core.smart_read_timeout.get())

    def test_classes_cannot_join_unrelated_rows_by_position(self):
        self.all_pages()
        self.class_rows = [detail(22)]
        self.issue("smart_format", self.classes)
        self.class_rows = {}
        self.issue("smart_format", self.classes)
        self.class_rows = []
        self.assertEqual(self.classes()["classes"], [])

    def test_lock_contention_and_abort_do_not_start_more_requests(self):
        with patch.object(self.s, "lock") as lock:
            lock.acquire.return_value = False
            self.issue("smart_busy", self.page)
            lock.acquire.assert_called_once_with(timeout=2)
            lock.release.assert_not_called()
        self.issue("smart_cancelled", lambda: self.s.smart_read(
            SEARCH, "preview", self.session, self.scan, lambda: True, category_id=0, page=1, filters=FILTERS))
        core.sess.request.assert_not_called()

    def test_http_headers_force_smart_paths_with_structured_errors(self):
        with patch.object(server, "SERVICE", self.s), server.ThreadingHTTPServer(("127.0.0.1", 0), server.RequestHandler) as web:
            thread = threading.Thread(target=web.serve_forever, args=(0.01,), daemon=True)
            thread.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", web.server_port, timeout=2)
                headers = {"Origin": f"http://127.0.0.1:{web.server_port}", "Content-Type": "application/json",
                           "X-Smart-Session": self.session, "X-Smart-Mode": self.mode, "X-Smart-Scan": self.scan}
                body = json.dumps({"categoryId": 0, "page": 1, "filters": FILTERS})
                conn.request("GET", TABLE + "?refresh=1", headers=headers)
                with conn.getresponse() as res:
                    self.assertEqual(res.status, 200)
                    self.assertIn("elapsedMs", json.load(res))
                conn.request("POST", SEARCH, body, headers)
                with conn.getresponse() as res:
                    self.assertEqual(res.status, 200)
                    self.assertEqual(len(json.load(res)["courses"]), 100)
                conn.request("GET", CLASSES + "?category_id=0&kch_id=C1&refresh=0", headers=headers)
                with conn.getresponse() as res:
                    self.assertEqual(res.status, 200)
                    self.assertEqual(json.load(res)["classes"][0]["jxbId"], "j1")
                headers["X-Smart-Session"] = "other"
                conn.request("POST", SEARCH, body, headers)
                with conn.getresponse() as res:
                    self.assertEqual(res.status, 409)
                    self.assertEqual(json.load(res)["code"], "smart_session_changed")
                conn.close()
            finally:
                web.shutdown()
                thread.join(2)

