"""Offline smart enrollment checks. Never call the real school or use credentials."""

import unittest
from unittest.mock import Mock, patch

from jwxt import core
from jwxt.web.service import JWXTWebService


class TimeTests(unittest.TestCase):
    def test_multiple_meetings_week_lists_and_per_range_parity(self):
        slots, complete = core.parse_sksj_details(
            "星期一第1,3-4节{1-4周(单), 5-8周（双）}<br />周日第10-11节{第1周、3周}"
        )
        self.assertTrue(complete)
        self.assertEqual(set(slots), {(w, 1, p) for w in (1, 3, 6, 8) for p in (1, 3, 4)}
                         | {(w, 7, p) for w in (1, 3) for p in (10, 11)})

    def test_invalid_segments_do_not_hide_valid_conflicts(self):
        for text in (
            "星期一第1节{1周}，待定",
            "未确定；星期一第1节{1周}",
            "星期一第1节{1周、xx}",
            "星期一第1节{1周},星期二第3节{5-2周}",
            "星期一第1节{1周}<br>星期天第1-999999节{1-3周}",
        ):
            with self.subTest(text=text):
                self.assertEqual(core.parse_sksj_details(text), ([(1, 1, 1)], False))
                self.assertEqual(core.parse_sksj_to_slots(text), [(1, 1, 1)])
        for text in ("", "--", None, "星期一第1节{0周}", "星期一第1节{2周(单)}"):
            self.assertEqual(core.parse_sksj_details(text), ([], False))

    def test_full_width_and_adjacent_meetings(self):
        slots, complete = core.parse_sksj_details("星期二第７－８节｛1-2周｝星期二第７节{1周}")
        self.assertTrue(complete)
        self.assertEqual(slots, [(1, 2, 7), (1, 2, 8), (2, 2, 7), (2, 2, 8)])


class SmartGuardTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(JWXTWebService, "_start_scheduler"))
        for attr, value in (
            ("is_authenticated", True), ("STUDENT_NUMBER", "fixture-user"),
            ("PASSWORD", ""), ("max_credit_limit", 8), ("current_credit_display", None),
            ("sess", Mock(verify=True)),
        ):
            self.enterContext(patch.object(core, attr, value))
        for method in ("set_request_logger", "http_get", "http_post", "fetch_choosed_list",
                       "fetch_small_list", "fetch_class_detail_and_plan", "execute_choose",
                       "execute_withdraw", "reset_runtime_state", "do_login", "fetch_big_list"):
            self.enterContext(patch.object(core, method))
        core.http_get.side_effect = AssertionError("network")
        core.http_post.side_effect = AssertionError("network")
        core.fetch_big_list.return_value = [("主修课程", "cat", "term", "grade", "subject")]
        core.do_login.return_value = True
        self.enrolled = dict(kch_id="X", kcmc="原有课", xf="3.5", jxb_id="prior",
                             do_jxb_id="first", jxbmc="原有课-10001", sksj="星期二第3节{1-8周(单)}")
        self.course = dict(kch_id="A", kcmc="新课", xf="2.5", jxb_id="target", yxzrs="22")
        self.section = dict(kch_id="A", jxb_id="target", do_jxb_id="second", jxbrl="30",
                            jxbmc="新课-10002", jsxx="a/教师甲/讲师", jxdd="1-1",
                            sksj="星期二第3节{1-8周(双)}")
        core.fetch_choosed_list.return_value = [self.enrolled]
        core.fetch_small_list.return_value = {"courses":{"A":[self.course]}}
        core.fetch_class_detail_and_plan.return_value = [self.section]
        result = Mock(status_code=200, text="", headers={})
        result.json.return_value = {"flag":"1"}
        core.execute_choose.return_value = result
        self.service = JWXTWebService()
        self.expected = dict(session=self.service.bootstrap()["smartSession"], classNo="10002",
                             teacherName="教师甲", location="1-1", sksj=self.section["sksj"],
                             creditValue=2.5, currentCredit=3.5,
                             enrolled=["X|10001|" + self.enrolled["sksj"]])
        self.payload = dict(categoryId=0, kchId="A", doJxbId="second", courseName="新课",
                            smartSelection=self.expected)

    def blocked(self, **changes):
        with self.assertRaises(ValueError):
            self.service.choose_class(self.payload | changes)
        core.execute_choose.assert_not_called()
        core.execute_withdraw.assert_not_called()

    def test_success_under_lock_and_refresh_before_submit(self):
        def reply(*args):
            self.assertTrue(self.service.lock._is_owned())
            self.assertEqual(core.fetch_choosed_list.call_count, 2)
            core.fetch_small_list.assert_called_once()
            core.fetch_class_detail_and_plan.assert_called_once()
            return core.execute_choose.return_value
        core.execute_choose.side_effect = reply
        self.assertTrue(self.service.choose_class(self.payload)["ok"])
        core.execute_choose.assert_called_once()
        core.execute_withdraw.assert_not_called()

    def test_changed_eligibility_note_blocks_submission(self):
        self.section["xkbz"] = "仅限指定专业"
        self.blocked(smartSelection=self.expected | {"remark": ""})

    def test_invalid_preview_fields_block_before_submit(self):
        for patch_data in (None, False, {}, {"session":"old"}, self.expected | {"enrolled":"X"},
                           self.expected | {"teacherName":None}, self.expected | {"session":None},
                           self.expected | {"creditValue":True}, self.expected | {"currentCredit":float("nan")}):
            self.blocked(smartSelection=patch_data)

    def test_switch_same_user_cookie_and_logout_invalidate_preview(self):
        auth = dict(studentNumber="fixture-user", password="test-only", baseUrl=core.base_url)
        token = self.service.login(auth)["smartSession"]
        self.assertTrue(token)
        self.assertNotEqual(token, self.expected["session"])
        self.assertEqual(self.service.bootstrap()["smartSession"], token)
        self.blocked()
        self.expected["session"] = token
        core.http_get.side_effect = None
        core.http_get.return_value.text = "xh_id=fixture-user&ok=1"
        token2 = self.service.login_with_cookie({"cookies":"tmp=fixture"})["smartSession"]
        self.assertNotEqual(token, token2)
        self.blocked()
        self.service.logout()
        self.assertFalse(self.service.bootstrap()["smartSession"])

    def test_account_and_competing_grabs_block(self):
        for status in ("waiting","running"):
            self.service.grab_tasks = {1: {"status":status}}
            self.blocked()
        self.service.grab_tasks.clear()
        core.STUDENT_NUMBER = "other-user"
        self.blocked()
        self.assertFalse(self.service.bootstrap()["smartSession"])

    def test_stale_enrolled_or_current_credit(self):
        self.blocked(smartSelection=self.expected | {"enrolled":[]})
        self.blocked(smartSelection=self.expected | {"currentCredit":2})
        self.enrolled["xf"] = None
        self.blocked(smartSelection=self.expected | {"currentCredit":0})
        core.fetch_class_detail_and_plan.assert_not_called()

    def test_class_changes_and_id_mismatch(self):
        for field, value in (("sksj","未知"),("teacherName","换老师"),("location","新楼"),
                              ("classNo","10003"),("creditValue",3)):
            self.blocked(smartSelection=self.expected | {field:value})
        self.blocked(doJxbId="unknown")
        self.blocked(courseName="另一门")
        self.blocked(kchId="B")
        self.course["jxb_id"] = "wrong-class"
        self.blocked()

    def test_no_stale_capacity_or_ambiguous_rows(self):
        self.service.course_info_cache = {0:{"A":[self.course.copy()]}}
        self.course["yxzrs"] = "30"
        self.blocked()
        self.course["yxzrs"] = "?"
        self.blocked()
        self.course["yxzrs"] = "2"
        core.fetch_class_detail_and_plan.return_value = [self.section, self.section.copy()]
        self.blocked()

    def test_unverified_and_partial_time(self):
        for time in ("--", "星期二第3节{1-8周(双)}；另有待排课时"):
            self.section["sksj"] = time
            self.blocked(smartSelection=self.expected | {"sksj":time})

    def test_known_part_of_enrolled_blocks_but_unknown_alone_does_not(self):
        self.enrolled["sksj"] = "星期二第3节{2周}，安排待定"
        self.expected["enrolled"] = ["X|10001|" + self.enrolled["sksj"]]
        self.blocked()
        self.enrolled["sksj"] = "--"
        self.expected["enrolled"] = ["X|10001|--"]
        self.assertTrue(self.service.choose_class(self.payload)["ok"])

    def test_same_name_same_course_or_credit_limit(self):
        core.max_credit_limit = 5
        self.blocked()
        core.max_credit_limit = 8
        self.enrolled["kcmc"] = "新课"
        self.blocked()
        self.enrolled.update(kcmc="原有课",kch_id="A")
        self.blocked(smartSelection=self.expected | {"enrolled":["A|10001|"+self.enrolled["sksj"]]})

    def test_read_failed_before_any_submission(self):
        core.fetch_small_list.side_effect = core.JwxtError("offline")
        self.blocked()
        core.fetch_choosed_list.side_effect = TimeoutError()
        self.blocked()

    def bind_preview(self):
        from types import SimpleNamespace
        self.expected["jxbId"] = "target"
        section = self.service._normalize_class(1, "新课", self.section, self.course)
        self.service._smart_active[0] = SimpleNamespace(
            target=tuple(self.service._get_target(0)), finished=True,
            classes={"A": ({"classes": [section]}, 0)})
        self.section["do_jxb_id"] = "fresh-target"

    def test_rotated_operation_id_is_refreshed_for_one_verified_section(self):
        self.bind_preview()
        self.assertTrue(self.service.choose_class(self.payload)["ok"])
        core.execute_choose.assert_called_once()
        self.assertEqual(core.execute_choose.call_args.args[0], "fresh-target")

    def test_cannot_rebind_a_different_section_or_unknown_preview(self):
        self.bind_preview()
        self.blocked(doJxbId="wrong-preview")
        self.blocked(smartSelection=self.expected | {"jxbId":"different"})
        self.service._smart_active[0].finished = False
        self.blocked()
        self.service._smart_active[0].finished = True
        self.course["jxb_id"] = "different"
        self.blocked()
        self.course["jxb_id"] = "target"
        self.section["jxb_id"] = "different"
        self.blocked()

    def test_rotated_id_does_not_override_capacity_or_time(self):
        self.bind_preview()
        self.course["yxzrs"] = "30"
        self.blocked()
        self.course["yxzrs"] = "10"
        self.section["sksj"] = "星期四第1节{1-2周}"
        self.blocked()

    def test_withdraw_refreshes_only_the_confirmed_row(self):
        self.enrolled.update(sfktk="1", do_jxb_id="fresh-withdraw")
        confirm = dict(session=self.expected["session"], jxbId="prior", classNo="10001", name="原有课")
        payload = dict(kchId="X", doJxbId="expired", withdrawSelection=confirm)
        core.execute_withdraw.return_value = core.execute_choose.return_value
        for wrong in ({"session":"old"}, {"jxbId":"other"}, {"classNo":"10002"}, {"name":"新课"}):
            with self.assertRaises(ValueError):
                self.service.withdraw_class(payload | {"withdrawSelection":confirm | wrong})
        self.enrolled["sfktk"] = "0"
        with self.assertRaises(ValueError):
            self.service.withdraw_class(payload)
        core.execute_withdraw.assert_not_called()
        self.enrolled["sfktk"] = "1"
        self.service.withdraw_class(payload)
        core.execute_withdraw.assert_called_once()
        self.assertEqual(core.execute_withdraw.call_args.args[:2], ("fresh-withdraw", "X"))

    def test_string_withdrawal_requires_the_exact_timetable_change(self):
        target = self.enrolled | dict(sfktk="1")
        keep = self.section | dict(kcmc="保留课程", xf="2.5")
        other = keep | dict(jxb_id="other", kch_id="B")
        rotated = keep | dict(do_jxb_id="rotated")
        confirm = dict(session=self.expected["session"], jxbId="prior", classNo="10001", name="原有课")
        request = dict(kchId="X", doJxbId="old", withdrawSelection=confirm)
        for name, status, body, before, after, ok in (
            ("removed", 200, "1", [keep, target, other], [other, rotated], True),
            ("last course", 200, "1", [target], [], True),
            ("still present", 200, "1", [keep, target], [rotated, target], False),
            ("partial read", 200, "1", [keep, target], [], False),
            ("different class", 200, "1", [keep, target], [keep | dict(jxb_id="new")], False),
            ("other course", 200, "1", [keep, target], [keep | dict(kch_id="new")], False),
            ("unknown row", 200, "1", [keep | dict(jxb_id=""), target], [keep | dict(jxb_id="")], False),
            ("server error", 503, "1", [target], [], False),
            ("ambiguous flag", 200, "0", [target], [], False),
            ("boolean", 200, True, [target], [], False),
            ("numeric", 200, 1, [target], [], False),
            ("refresh failed", 200, "1", [target], core.JwxtError("offline"), False),
        ):
            with self.subTest(case=name):
                core.fetch_choosed_list.side_effect = [before, after]
                reply = Mock(status_code=status, text="", headers={})
                reply.json.return_value = body
                core.execute_withdraw.reset_mock()
                core.execute_withdraw.return_value = reply
                result = self.service.withdraw_class(request)
                self.assertIs(result["ok"], ok)
                self.assertIs(result["uncertain"], not ok)
                self.assertIn("退课成功" if ok else "待核对", result["message"])
                core.execute_withdraw.assert_called_once()

    def test_string_ack_alone_never_confirms_choose_or_unguarded_withdraw(self):
        reply = Mock(status_code=200, text="", headers={})
        reply.json.return_value = "1"
        core.execute_choose.return_value = core.execute_withdraw.return_value = reply
        for method in (self.service.choose_class, self.service.withdraw_class):
            result = method(self.payload)
            self.assertFalse(result["ok"])
            self.assertTrue(result["uncertain"])

    def test_ordinary_choose_still_uses_existing_flow(self):
        del self.payload["smartSelection"]
        self.assertTrue(self.service.choose_class(self.payload)["ok"])
        core.execute_choose.assert_called_once()
        core.fetch_small_list.assert_not_called()
        core.fetch_class_detail_and_plan.assert_not_called()


if __name__ == "__main__":
    unittest.main()
