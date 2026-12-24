"""Offline checks for the personal psych-hours sync (synthetic data only, no network)."""
import json
import time
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlparse
from types import SimpleNamespace

import requests

from jwxt.web import affairs_personal as ap


class FakeResponse:
    def __init__(self, status=200, payload=None, text="", url=""):
        self.status_code = status
        self._payload = payload
        self.url = url
        self.text = text if text else (json.dumps(payload, ensure_ascii=False) if payload is not None else "")

    def json(self):
        if self._payload is None:
            raise ValueError("not json")
        return self._payload


def page_payload(rows, total=None, page_size=100):
    return {"code": "0", "datas": {"hdsqjlbg": {
        "totalSize": total if total is not None else len(rows),
        "pageSize": page_size, "rows": rows}}}


class FakeSession:
    """模拟 xsfw 的 SSO、角色切换与 hdsqjlbg 分页接口。"""

    def __init__(self, pages, fail_page=None, timeout_page=None, login_page=False, role="R1"):
        self.pages = pages            # {page_no: payload}
        self.fail_page = fail_page or {}
        self.timeout_page = set(timeout_page or ())
        self.login_page = login_page
        self.role = role
        self.calls = []

    def get(self, url, **kw):
        self.calls.append(("GET", url))
        svc = (kw.get("params") or {}).get("service", "") if isinstance(kw.get("params"), dict) else ""
        if "sjcx" in str(svc):
            return FakeResponse(200, text="<html></html>", url="https://sjcx.zjnu.edu.cn/home/homepage?token=test-token")
        if url == ap._SJCX_DICT:
            dt = (kw.get("params") or {}).get("dictType") or ""
            if dt == "customize_form_template":
                recs = [{"dictValue": "16", "dictLabel": "学科竞赛"},
                        {"dictValue": "31", "dictLabel": "软著-备案"}]
            elif dt == "c_grade_report":
                recs = [{"dictValue": "10", "dictLabel": "国家级"}]
            elif dt == "competition_reward_award_level_status":
                recs = [{"dictValue": "40", "dictLabel": "三等奖"}]
            else:
                recs = []
            return FakeResponse(200, {"code": 0, "data": {"records": recs}})
        if self.login_page:
            return FakeResponse(200, text="<html><form>请登录</form></html>")
        return FakeResponse(200, text='<html>WIS_CONFIG={APPID:"1",APPNAME:"xshdapp"}</html>')

    def post(self, url, **kw):
        self.calls.append(("POST", url))
        if url == ap._APP_CONFIG:
            if not self.role:
                return FakeResponse(200, {"HEADER": {"dropMenu": []}})
            return FakeResponse(200, {"HEADER": {"dropMenu": [{"id": self.role}]}})
        if "changeAppRole" in url or url == ap._COMMON_ROLE:
            return FakeResponse(200, {"success": True})
        if url == ap._AWARD_QUERY:
            return FakeResponse(200, {"code": "0", "datas": {"cxxsysqjxjjl": {"totalSize": 0, "pageSize": 1000, "rows": []}}})
        if url == ap._HONOR_QUERY:
            return FakeResponse(200, {"code": "0", "datas": {"xsdcxysqrychxx": {"totalSize": 0, "pageSize": 1000, "rows": []}}})
        if url == ap._EVAL_YEAR:
            return FakeResponse(200, {"code": "0", "msg": "成功", "data": {"SZXX": {"CPXN_DISPLAY": "2025-2026学年"}, "XNXX": []}})
        if url == ap._EVAL_RESULT:
            return FakeResponse(200, {"returnCode": "#E000000000000", "description": "成功", "data": {"EMPTY": True, "DETAIL": []}})
        if url == ap._SJCX_LIST:
            return FakeResponse(200, {"code": 0, "data": {"total": 2, "records": [
                {"resultApplyId": 1, "bizType": 16, "name": "示例竞赛", "currentAuditStatus": "审核通过",
                 "createTime": "2026-08-31 10:00:00",
                 "dataColumnList": [{"columnCode": "competition_grade", "content": "10"},
                                    {"columnCode": "reward_level", "content": "40"},
                                    {"columnCode": "year", "content": "2026"}]},
                {"resultApplyId": 2, "bizType": 31, "name": "示例软件", "currentAuditStatus": "审核通过",
                 "createTime": "2026-12-08 11:00:00",
                 "dataColumnList": [{"columnCode": "registration_number", "content": "TEST-REG-001"}]}]}})
        if url == ap._SJCX_DICT:
            return FakeResponse(200, {"code": 0, "data": {"records": [
                {"dictValue": "16", "dictLabel": "学科竞赛"},
                {"dictValue": "31", "dictLabel": "软著-备案"}]}})
        if url == ap._PSY_TABLE:
            body = kw.get("data") or b""
            raw = body.decode("utf-8") if isinstance(body, (bytes, bytearray)) else str(body)
            data = json.loads(raw.replace("requestParamStr=", "", 1))
            page = int(data.get("PAGENUM") or 1)
            if page in self.timeout_page:
                raise requests.Timeout("simulated timeout")
            if page in self.fail_page:
                return FakeResponse(self.fail_page[page], text="error")
            payload = self.pages.get(page)
            if payload is None:
                payload = page_payload([], total=0)
            if self.login_page:
                return FakeResponse(200, text="<html><form>请登录</form></html>")
            return FakeResponse(200, payload)
        return FakeResponse(404, text="not found")


class FakeCas:
    def __init__(self, session=None, phase="ok"):
        self.s = session or FakeSession({})
        self.ua = {"User-Agent": "test"}
        self.phase = phase


def row(pk, kind="心理班会", cj="3", status="无需审核", when="2025-12-31 16:11:44", **extra):
    r = {"HDDM": pk, "HDLXDM_DISPLAY": kind, "CJ": cj, "SHZT_DISPLAY": status,
         "SQSJ": when, "SHZT": "99", "ISFINISH": "true", "QDZT": "1",
         "HDMC": "活动主题不应外传", "XSBH": "fixture-student"}
    r.update(extra)
    return r


class SummarizePsych(unittest.TestCase):
    def test_multiple_records_types_and_hours(self):
        rows = [
            row("a", "心理班会", "3", when="2024-09-17 17:12:42"),
            row("b", "心理类竞赛", "1.5", when="2025-05-11 17:31:49"),
            row("c", "心理讲座、培训", "0", when="2025-12-31 16:11:44"),
        ]
        s = ap.summarize_psych(rows)
        self.assertEqual(s["recognizedCount"], 3)
        self.assertEqual(s["totalHours"], 4.5)
        self.assertEqual(s["unknownCount"], 0)
        self.assertEqual(s["scope"], {"from": "2024-09", "to": "2025-12"})

    def test_duplicates_rejected_pending_unknown(self):
        rows = [
            row("a"), row("a"),                       # 重复行只计一次
            row("b", "体育运动", "8"),                 # 非心理活动类，不计
            row("c", "心理班会", "2", status="未通过"),
            row("d", "心理班会", "3", status="待审核"),
            row("e", "心理班会", "abc"),
            row("f", "心理班会", ""),
            row("g", "心理班会", "2", status="奇怪状态"),
        ]
        s = ap.summarize_psych(rows)
        self.assertEqual(s["recognizedCount"], 1)
        self.assertEqual(s["totalHours"], 3.0)
        self.assertEqual(s["duplicates"], 1)
        self.assertGreaterEqual(s["rejectedCount"], 1)
        self.assertGreaterEqual(s["pendingCount"], 2)
        self.assertGreaterEqual(s["unknownCount"], 1)
        # 学时合计不应受到非心理/未通过/未知记录影响
        self.assertEqual(s["skippedCount"], s["pendingCount"] + s["rejectedCount"] + s["unknownCount"])

    def test_empty_rows_zero_not_unknown(self):
        s = ap.summarize_psych([])
        self.assertEqual(s["totalHours"], 0.0)
        self.assertEqual(s["recognizedCount"], 0)
        self.assertIsNone(s["scope"])

    def test_bad_types_are_counted_not_dropped(self):
        s = ap.summarize_psych([None, "x", {"HDDM": "1"}])
        self.assertEqual(s["recognizedCount"], 0)
        self.assertGreaterEqual(s["unknownCount"], 1)


class StoreStates(unittest.TestCase):
    def test_session_reset_during_fetch_discards_data_and_cache(self):
        store = ap.PersonalStore()
        cas = FakeCas(FakeSession({}))
        store.set_session(cas, "u1")
        def late(*args):
            store.set_session(None)
            return {"state": "ok", "_cacheable": True, "private": "PREVIOUS"}
        with patch.object(store, "_fetch", side_effect=late):
            result = store.read_all()
        self.assertEqual(result["state"], "unavailable")
        self.assertNotIn("PREVIOUS", str(result))
        self.assertFalse(store._cache)
        self.assertFalse(store._inflight)

    def test_malformed_app_result_is_not_reported_as_zero(self):
        sess = FakeSession({1: page_payload([row("a")])})
        original = sess.post
        def malformed(url, **kwargs):
            if url == ap._AWARD_QUERY:
                return FakeResponse(200, {"datas": {"cxxsysqjxjjl": {"totalSize": None}}})
            if url == ap._SJCX_LIST:
                return FakeResponse(200, {"code": 0, "data": {}})
            return original(url, **kwargs)
        sess.post = malformed
        items = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")["items"]
        self.assertEqual(items["awards"]["state"], "unavailable")
        self.assertEqual(items["achievements"]["state"], "unavailable")
        self.assertEqual(items["honors"]["state"], "empty")

    def test_api_drops_report_if_account_changes_before_delivery(self):
        from jwxt.web import server
        handler = Mock()
        def switch(**kwargs):
            server.core.STUDENT_NUMBER = "new"
            return {"state":"ok", "private":"PREVIOUS"}
        with patch.object(server.core, "is_authenticated", True), patch.object(server.core, "STUDENT_NUMBER", "old"), \
                patch.object(server, "CAS", Mock(phase="ok")), patch.object(server, "CAS_OWNER", "old"), \
                patch.object(server.PERSONAL, "read_all", side_effect=switch):
            server.RequestHandler._handle_api_get(handler, urlparse("/api/affairs/personal"))
        payload, status = handler._write_json.call_args.args
        self.assertEqual(status, 409)
        self.assertNotIn("PREVIOUS", str(payload))

    def test_no_session_is_need_login_without_requests(self):
        r = ap.PersonalStore().read_all()
        self.assertEqual(r["state"], "need_login")
        self.assertEqual(r["items"]["psychHours"]["state"], "need_login")
        self.assertEqual(r["items"]["psychHours"]["data"], [])

    def test_pending_session_is_unconfirmed_and_makes_no_requests(self):
        sess = FakeSession({1: page_payload([row("a")])})
        r = ap.PersonalStore().read_all(session=FakeCas(sess, phase="pending"), owner="u1")
        self.assertEqual(r["state"], "unconfirmed")
        self.assertEqual(sess.calls, [])

    def test_sync_ok_and_cache(self):
        sess = FakeSession({1: page_payload([row("a"), row("b")])})
        store = ap.PersonalStore(ttl=120)
        cas = FakeCas(sess)
        r1 = store.read_all(session=cas, owner="u1")
        self.assertEqual(r1["state"], "ok")
        self.assertEqual(r1["items"]["psychHours"]["totalHours"], 6.0)
        self.assertFalse(r1["fromCache"])
        n = len(sess.calls)
        r2 = store.read_all(session=cas, owner="u1")
        self.assertTrue(r2["fromCache"])
        self.assertEqual(len(sess.calls), n)          # 缓存命中不再请求
        r3 = store.read_all(session=cas, owner="u1", force=True)
        self.assertFalse(r3["fromCache"])
        self.assertGreater(len(sess.calls), n)

    def test_account_switch_clears_cache(self):
        sess = FakeSession({1: page_payload([row("a")])})
        store = ap.PersonalStore(ttl=120)
        store.read_all(session=FakeCas(sess), owner="u1")
        store.set_session(FakeCas(sess), owner="u2")   # 换账号
        r = store.read_all(session=FakeCas(sess), owner="u2")
        self.assertFalse(r.get("fromCache", False))

    def test_clear_session_drops_cache(self):
        sess = FakeSession({1: page_payload([row("a")])})
        store = ap.PersonalStore(ttl=120)
        cas = FakeCas(sess)
        store.set_session(cas, "u1")
        store.read_all(session=cas, owner="u1")
        store.set_session(None)
        self.assertEqual(store._cache, {})
        r = store.read_all()
        self.assertEqual(r["state"], "need_login")

    def test_other_items_states(self):
        sess = FakeSession({1: page_payload([row("a")])})
        r = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        items = r["items"]
        # 读到的三项：确认无记录
        for k in ("awards", "honors", "evaluation"):
            self.assertEqual(items[k]["state"], "empty")
        self.assertEqual(items["awards"]["totalCount"], 0)
        self.assertEqual(items["evaluation"]["year"], "2025-2026学年")
        # 我的成果（本科生实践创新管理系统）
        self.assertEqual(items["achievements"]["state"], "ok")
        self.assertEqual(items["achievements"]["totalCount"], 2)
        self.assertEqual(items["achievements"]["byType"], [{"label": "学科竞赛", "count": 1}, {"label": "软著-备案", "count": 1}])
        alist = items["achievements"]["items"]
        self.assertEqual(len(alist), 2)
        self.assertEqual(alist[0]["name"], "示例软件")
        self.assertEqual(alist[1]["award"], "三等奖")
        self.assertEqual(alist[1]["grade"], "国家级")
        self.assertEqual(alist[0]["registration"], "TEST-REG-001")
        # 未接入/不读取的三项
        for k in ("psychSurvey", "volunteer", "lecture"):
            self.assertEqual(items[k]["state"], "not_connected")
        # 只返回汇总，不返回活动主题/申请陈述等明细
        blob = json.dumps(r, ensure_ascii=False)
        self.assertNotIn("活动主题不应外传", blob)


class StoreFetch(unittest.TestCase):
    def test_pagination_two_pages(self):
        p1 = page_payload([row("a"), row("b")], total=3, page_size=2)
        p2 = page_payload([row("c", cj="1.5")], total=3, page_size=2)
        # 让每页返回 2 条才会继续翻页：这里第一页 2 条 = PAGESIZE 场景用默认 100 不行，
        # 因此直接把 _PAGE_SIZE 当作 100 的两页数据：第一页 100 条成本高，
        # 改为验证 total>rows 时会取到下一页（用 patch 的 page_size）。
        sess = FakeSession({1: p1, 2: p2})
        orig = ap._PAGE_SIZE
        ap._PAGE_SIZE = 2
        try:
            r = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        finally:
            ap._PAGE_SIZE = orig
        self.assertEqual(r["state"], "ok")
        self.assertEqual(r["items"]["psychHours"]["recognizedCount"], 3)
        self.assertEqual(r["items"]["psychHours"]["totalHours"], 7.5)
        self.assertTrue(r["items"]["psychHours"]["complete"])

    def test_repeated_page_stops_as_partial(self):
        p1 = page_payload([row("a"), row("b")], total=9)
        sess = FakeSession({1: p1, 2: p1})
        orig = ap._PAGE_SIZE
        ap._PAGE_SIZE = 2
        try:
            r = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        finally:
            ap._PAGE_SIZE = orig
        self.assertEqual(r["state"], "partial")
        self.assertFalse(r["items"]["psychHours"]["complete"])

    def test_later_page_failure_is_partial_and_does_not_overwrite_cache(self):
        p1 = page_payload([row("a"), row("b")], total=4)
        sess = FakeSession({1: p1, 2: {"code": "0", "datas": {"hdsqjlbg": {"totalSize": 4, "pageSize": 2, "rows": [row("c"), row("d")]}}}},
                           fail_page={2: 500})
        orig = ap._PAGE_SIZE
        ap._PAGE_SIZE = 2
        store = ap.PersonalStore(ttl=120)
        cas = FakeCas(sess)
        try:
            r = store.read_all(session=cas, owner="u1", force=True)
        finally:
            ap._PAGE_SIZE = orig
        self.assertEqual(r["state"], "partial")
        self.assertEqual(r["items"]["psychHours"]["recognizedCount"], 2)
        # partial 结果不入缓存
        self.assertNotIn("u1", store._cache)

    def test_http_200_login_page_is_unavailable_not_zero(self):
        sess = FakeSession({1: page_payload([row("a")])}, login_page=True)
        r = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        self.assertEqual(r["state"], "unavailable")
        self.assertNotEqual(r["items"]["psychHours"].get("totalHours"), 0.0)

    def test_timeout_is_unavailable(self):
        sess = FakeSession({1: page_payload([row("a")])}, timeout_page={1})
        r = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        self.assertEqual(r["state"], "unavailable")

    def test_no_role_is_unavailable(self):
        sess = FakeSession({1: page_payload([row("a")])}, role="")
        r = ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        self.assertEqual(r["state"], "unavailable")

    def test_role_switch_called_before_table_query(self):
        sess = FakeSession({1: page_payload([row("a")])})
        ap.PersonalStore().read_all(session=FakeCas(sess), owner="u1")
        urls = [u for _, u in sess.calls]
        role_idx = next(i for i, u in enumerate(urls) if "changeAppRole/xshdapp/R1" in u)
        psy_idx = urls.index(ap._PSY_TABLE)
        self.assertIn(ap._COMMON_ROLE, urls)
        self.assertLess(role_idx, psy_idx)   # 必须先切角色，再查申请历史


if __name__ == "__main__":
    unittest.main()
