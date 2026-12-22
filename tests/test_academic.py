"""Offline academic records and account lifecycle checks using synthetic responses."""

import unittest
from unittest.mock import Mock, patch

import requests

from jwxt import core
from jwxt.web import service


PAGE = """
<input value="student&amp;id" name="xh_id"><input id="cjlrxn" value="2025">
<a name="showGpa"><font style="color: red">3.75</font></a>
计划总课程&nbsp;7&nbsp;通过&nbsp;3&nbsp;未通过&nbsp;1&nbsp;未修&nbsp;2&nbsp;在读&nbsp;1
计划外通过&nbsp;2&nbsp;未通过&nbsp;0&nbsp;
<li id="liR" sfmjd="0">
  <p yqzdxf="8" id="pR" sftg="0" class="active title1" yxxf="2.25">
    <b>培养方案</b>&nbsp;要求学分:8</p><span id="showKcR"></span></li>
<li id='liA' fxfyqjd_id='R' sfmjd='1' jdkcsx='1'>
  <p class='title1' id='pA' yxxf='2.25' yqzdxf='2.25' sftg='1'>基础课</p>
  <span id='showKcA'></span></li>
<input id='thztA' value='2'>
"""
COURSE = {"KCH": "X1", "KCMC": "基础课", "XF": 2.25, "XDZT": 4}
LOGIN = """
<form action="login_slogin.html"><input name="yhm"><input type="password" id="mm">
<input value="token&amp;value" name="csrftoken"></form>
"""
KEY = {"modulus": "example", "exponent": "example"}


def reply(data=None, *, text="", status=200):
    response = Mock(status_code=status, text=text, headers={})
    response.json.return_value = data
    return response


class OfflineService(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(service.JWXTWebService, "_start_scheduler"))
        self.enterContext(patch.object(service, "LOGIN_URL", "https://example.invalid"))
        self.enterContext(patch.multiple(
            core, is_authenticated=True, STUDENT_NUMBER="12345678", PASSWORD="",
            base_url=service.LOGIN_URL, request_logger=None, reset_runtime_state=Mock(),
            sess=Mock(verify=True, cookies=requests.cookies.RequestsCookieJar()),
            rsa_encryption=Mock(return_value=b"dummy"),
        ))
        self.enterContext(patch.object(core, "CREDENTIALS_FILE", create=True))
        self.enterContext(patch.object(core.time, "sleep"))
        self.get = self.enterContext(patch.object(core, "http_get", return_value=reply(text=PAGE)))
        self.post = self.enterContext(patch.object(core, "http_post", return_value=reply([COURSE])))
        self.service = service.JWXTWebService()


class Academic(OfflineService):
    def test_mixed_html_attributes_hierarchy_and_summary(self):
        data = core.parse_academic_page(PAGE)
        self.assertEqual(data["params"]["xh_id"], "student&id")
        self.assertEqual(data["summary"], {
            "serverGpa": "3.75", "planTotalCourses": 7, "planPassedCourses": 3,
            "planFailedCourses": 1, "planUnstartedCourses": 2, "planStudyingCourses": 1,
            "outsidePassedCourses": 2, "outsideFailedCourses": 0,
        })
        root, = data["nodes"]
        child, = root["children"]
        self.assertEqual(root["name"], "培养方案")
        self.assertEqual(root["creditStatus"], "not_full")
        self.assertEqual(root["earnedCredit"], "2.25")
        self.assertEqual(root["requiredCredit"], "8.0")
        self.assertTrue(child["isLeaf"])
        self.assertEqual(child["creditStatus"], "full")
        self.assertEqual(child["substituteStatus"], "internal_course")

    def test_zero_scores_and_unavailable_credits(self):
        course = core.normalize_academic_course(COURSE | {"XF": 0, "CJ": 0, "JD": 0, "MAXCJ": 0})
        self.assertEqual(course["creditValue"], 0)
        for key in ("score", "gradePoint", "maxScore"):
            self.assertEqual(course[key], "0")
        for missing in ("NaN", "Infinity", ""):
            self.assertIsNone(core.normalize_academic_course({"XF": missing})["creditValue"])
            tree = core.parse_academic_page(PAGE.replace('yxxf="2.25"', f'yxxf="{missing}"'))
            self.assertEqual(tree["nodes"][0]["creditStatus"], "unknown")

    def test_tree_cache_upgrades_to_full_detail_and_refresh_invalidates_courses(self):
        first = self.service.fetch_academic_status()
        self.assertEqual(first["cacheStatus"], "miss")
        self.assertNotIn("params", first)
        self.assertFalse(first["complete"])
        self.assertTrue(self.service.fetch_academic_status()["fromCache"])
        self.get.assert_called_once()
        self.post.assert_not_called()
        full = self.service.fetch_academic_status(tree_only=False)
        self.assertTrue(full["complete"])
        self.assertTrue(self.service.fetch_academic_status(tree_only=False)["fromCache"])
        self.assertEqual(self.get.call_count, 2)
        self.post.assert_called_once()
        self.assertIn("xfyqKcxx.html", self.post.call_args.args[0])
        self.assertEqual(self.post.call_args.kwargs["data"]["xh_id"], "student&id")
        course, = full["nodes"][0]["children"][0]["courses"]
        self.assertEqual(course["kchId"], "X1")
        self.assertEqual(course["creditValue"], 2.25)
        self.assertEqual(course["statusType"], "passed")
        self.service.fetch_academic_node_courses("A")
        self.assertEqual(self.service.fetch_academic_status(refresh=True)["cacheStatus"], "refresh")
        self.assertFalse(self.service.academic_node_courses_cache)

    def test_failed_refresh_preserves_both_caches(self):
        first = self.service.fetch_academic_status()
        courses = self.service.fetch_academic_node_courses("A")
        self.get.side_effect = [reply(text="<html>unavailable</html>"), reply(status=503), reply(status=503)]
        for _ in range(2):
            with self.assertRaises(core.JwxtError):
                self.service.fetch_academic_status(refresh=True)
            self.assertEqual(self.service.fetch_academic_status()["updatedAt"], first["updatedAt"])
            self.assertEqual(self.service.fetch_academic_node_courses("A"), courses)
        self.post.assert_called_once()

    def test_retry_transient_read_and_reject_expired_session(self):
        self.get.side_effect = [requests.Timeout(), reply(text=PAGE)]
        self.service.fetch_academic_status()
        self.assertEqual(self.get.call_count, 2)
        self.post.return_value = reply(text=LOGIN)
        with self.assertRaises(core.SessionExpiredError):
            self.service.fetch_academic_node_courses("A")
        self.assertFalse(core.is_authenticated)
        with self.assertRaises(PermissionError):
            self.service.fetch_academic_status()

    def test_detail_timeout_keeps_previous_full_snapshot(self):
        first = self.service.fetch_academic_status(tree_only=False)
        self.post.side_effect = requests.Timeout()
        with self.assertRaises(core.JwxtError):
            self.service.fetch_academic_status(tree_only=False, refresh=True)
        cached = self.service.fetch_academic_status(tree_only=False)
        self.assertTrue(cached["fromCache"])
        self.assertEqual(cached["nodes"], first["nodes"])

    def test_malformed_details_do_not_replace_cached_courses(self):
        self.service.fetch_academic_status()
        cached = self.service.fetch_academic_node_courses("A")
        for data in ({}, {"error": "failed"}, [None], [{}], [{"error": "failed"}], None):
            with self.subTest(data=data):
                self.post.return_value = reply(data)
                with self.assertRaises(core.JwxtError):
                    self.service.fetch_academic_node_courses("A", refresh=True)
                self.assertEqual(self.service.fetch_academic_node_courses("A"), cached)
        self.post.return_value = reply([])
        self.assertEqual(self.service.fetch_academic_node_courses("A", refresh=True), [])

    def test_full_load_distinguishes_failed_nodes_from_empty_nodes(self):
        self.post.side_effect = [reply({}), reply([]), reply(text=LOGIN)]
        first = self.service.fetch_academic_status(tree_only=False)
        self.assertTrue(first["nodes"][0]["children"][0]["loadFailed"])
        self.assertTrue(first["partial"])
        self.assertFalse(first["complete"])
        second = self.service.fetch_academic_status(tree_only=False)
        self.assertTrue(second["complete"])
        self.assertFalse(second["partial"])
        self.assertFalse(second["nodes"][0]["children"][0].get("loadFailed"))
        with self.assertRaises(core.SessionExpiredError):
            self.service.fetch_academic_status(tree_only=False, refresh=True)

    def test_gpa_uses_page_identity_and_rejects_malformed_payloads(self):
        self.service.fetch_academic_status()
        self.post.return_value = reply({"items": [{"gpa": 0, "hdxf": 2.25, "year": "2025"}]})
        entry, = self.service.fetch_academic_gpa_detail()
        self.assertEqual(self.post.call_args.kwargs["data"]["xh_id"], "student&id")
        self.assertEqual(entry["gpa"], 0)
        self.assertEqual(entry["credits"], 2.25)
        for data in ({"items": []}, {"totalResult": 0}):
            self.post.return_value = reply(data)
            self.assertEqual(self.service.fetch_academic_gpa_detail(), [])
        for data in ({}, {"items": {}}, {"items": [None]}, {"items": [{"error": "failed"}]}):
            self.post.return_value = reply(data)
            with self.assertRaises(core.JwxtError):
                self.service.fetch_academic_gpa_detail()

    def test_course_basic_info_checks_http_status(self):
        page = "<td>课程中文名称</td><th><b>基础课</b></th>课程学时：32"
        self.post.side_effect = [reply(text=page), reply(status=503)]
        info = self.service.fetch_academic_course_basic_info("X1")
        self.assertEqual(info["name"], "基础课")
        self.assertEqual(info["totalHours"], "32")
        with self.assertRaisesRegex(core.JwxtError, "503"):
            self.service.fetch_academic_course_basic_info("X1")


class Account(OfflineService):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(self.service, "fetch_categories", return_value={"items": []}))
        self.enterContext(patch.object(self.service, "fetch_timetable", return_value={"entries": []}))
        self.payload = {"studentNumber": "12345678", "password": "dummy-password"}

    def test_login_gets_form_and_key_then_confirms_identity(self):
        self.get.side_effect = [reply(text=LOGIN), reply(KEY), reply(text='href="?xh_id=12345678"')]
        self.post.return_value = reply(status=302)
        self.assertTrue(self.service.login(self.payload)["ok"])
        page, key, identity = self.get.call_args_list
        self.assertIn("login_slogin.html", page.args[0])
        self.assertIn("login_getPublicKey.html", key.args[0])
        self.assertIn("index_cxYhxxIndex.html", identity.args[0])
        self.post.assert_called_once()
        self.assertEqual(self.post.call_args.args[0], page.args[0])
        form = self.post.call_args.kwargs["data"]
        self.assertEqual(form["csrftoken"], "token&value")
        self.assertEqual(form["mm"], "ZHVtbXk=")
        self.assertEqual(core.PASSWORD, "")
        self.assertEqual(self.service.bootstrap()["accountLabel"], "12****78")
        core.CREDENTIALS_FILE.exists.assert_not_called()

    def test_bad_form_or_key_prevents_submission(self):
        self.get.side_effect = [reply(text="error"), reply(text=LOGIN), reply({})]
        for _ in range(2):
            self.assertFalse(self.service.login(self.payload)["ok"])
            self.assertEqual(core.PASSWORD, "")
        self.post.assert_not_called()

    def test_uncertain_login_or_wrong_identity_never_resubmits(self):
        self.get.side_effect = [reply(text=LOGIN), reply(KEY)] * 2 + [reply(text='xh_id=other')]
        self.post.side_effect = [requests.Timeout(), reply(status=302)]
        for count in (1, 2):
            self.assertFalse(self.service.login(self.payload)["ok"])
            self.assertEqual(self.post.call_count, count)
            self.assertFalse(core.is_authenticated)
            self.assertEqual(core.PASSWORD, "")
            self.assertEqual(self.service.bootstrap()["accountLabel"], "")

    def test_logout_clears_account_cookies_caches_and_plans(self):
        self.service.fetch_academic_status()
        self.service.fetch_academic_node_courses("A")
        self.service.timetable_cache = {"entries": [COURSE]}
        self.service._ensure_schedule_state()
        self.service.schedule_candidates["X1"] = COURSE
        self.service.schedule_plans["plan"] = {}
        core.sess.cookies.set("example", "value")
        self.assertTrue(self.service.logout()["ok"])
        self.assertFalse(core.sess.cookies)
        self.assertFalse(core.is_authenticated)
        self.assertEqual(core.STUDENT_NUMBER, "")
        self.assertEqual(self.service.bootstrap()["accountLabel"], "")
        self.assertIsNone(self.service.timetable_cache)
        self.assertIsNone(self.service.academic_status_cache)
        self.assertFalse(self.service.academic_node_courses_cache)
        self.assertFalse(self.service.schedule_candidates)
        self.assertFalse(self.service.schedule_plans)
        core.reset_runtime_state.assert_called_once()
