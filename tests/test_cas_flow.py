"""Offline CAS regression tests. No network, user data, captured tickets or cookies."""
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, patch
from urllib.parse import urlencode, urlsplit, parse_qs

import requests
from jwxt.web import cas_client as cas
from jwxt.web.session_store import SessionStore


def response(status=200, *, body=None, text="", url=cas._LOGIN, location=None):
    r = requests.Response()
    r.status_code = status
    r.url = url
    r.encoding = "utf-8"
    r._content = (json.dumps(body) if body is not None else text).encode()
    if location:
        r.headers["Location"] = location
    return r


def mfa_page(method="4", service=cas._SERVICE):
    data = {"service": service, "isMultifactor": True, "reAuthType": method, "reAuthUserId": "fixture"}
    return ('<script>var reAuthParams = {"service":"unrelated"};</script>'
            '<script>var reAuthParams = ' + json.dumps(data).replace("/", r"\/") + ';</script>'
            '<div data-name="企业微信验证码" class="reauth-tab-item" data-type="4"></div>'
            '<div data-type="3" class="reauth-tab-item" data-name="短信验证码"></div>'
            '<div class="reauth-tab-more-item" id="11" data-name="邮箱验证码"></div>')


REA = cas._AUTH + "/reAuthCheck/reAuthLoginView.do?" + urlencode({"service": cas._SERVICE})
CALLBACK = cas._SERVICE + "&ticket=ST-fixture"
FORM = '<form action="/authserver/login"><input value="abcdefghijklmnop" id="pwdEncryptSalt"><input name="execution" value="fixture"></form>'


def active():
    c = cas.CasClient()
    c.s = Mock(spec=requests.Session)
    c.phase = "need_mfa"
    c._reauth_url = REA
    c._reauth = cas._extract_reauth_params(mfa_page())
    c._reauth_tabs = cas._parse_reauth_tabs(mfa_page())
    c.sent = "issued"
    return c


class CasFlow(unittest.TestCase):
    def test_public_callback_is_nested_once(self):
        c = cas.CasClient()
        c.s = Mock(spec=requests.Session)
        signin = cas._LOGIN + "?" + urlencode({"service": cas._SERVICE})
        c.s.get.side_effect = [response(302, location=signin), response(text=FORM, url=signin), response(text=mfa_page())]
        c.s.post.return_value = response(302, location=REA)
        result = c.start("fixture", "demo-only")
        self.assertEqual(result["state"], "need_mfa")
        self.assertEqual(result["currentType"], "4")
        self.assertEqual([t["id"] for t in result["methods"]], [4, 3, 11])
        self.assertEqual(c.s.get.call_args_list[0].args[0],cas._SERVICE.replace("http:", "https:", 1))
        self.assertEqual(c.s.get.call_args_list[1].args[0], signin)
        for req in (c.s.post.call_args,):
            self.assertEqual(req.args[0], cas._LOGIN)
            self.assertFalse(req.kwargs["allow_redirects"])
            url = requests.Request("GET", req.args[0], params=req.kwargs["params"]).prepare().url
            self.assertEqual(parse_qs(urlsplit(url).query)["service"], [cas._SERVICE])
            self.assertNotIn("%253A", url)
        self.assertNotIn("demo-only", str(c.status()))

    def test_changed_service_stops_before_password(self):
        c = cas.CasClient()
        c.s = Mock(spec=requests.Session)
        c.s.get.return_value = response(302, location=cas._LOGIN+"?service=https%3A%2F%2Fexample.org")
        self.assertEqual(c.start("fixture","demo-only")["state"], "error")
        c.s.post.assert_not_called()

    def test_popup_must_match_service_and_channel(self):
        c = active()
        c.s.get.return_value = response(text=mfa_page(service="https://example.invalid/"))
        self.assertFalse(c._read_challenge(REA))
        c.s.post.assert_not_called()

    def test_channel_switch_rechecks_active_tab_before_sending(self):
        c = active()
        c.s.post.side_effect = [response(body={"code":1}), response(body={"res":"success"})]
        c.s.get.return_value = response(text=mfa_page(3))
        self.assertEqual(c.send_sms("3")["state"], "sent")
        change, send = c.s.post.call_args_list
        self.assertTrue(change.args[0].endswith("/changeReAuthType.do"))
        self.assertEqual(change.kwargs["data"]["service"], cas._SERVICE)
        self.assertEqual(send.kwargs["data"]["authCodeTypeName"], "reAuthDynamicCodeType")
        self.assertEqual(c._reauth["reAuthType"], "3")
        self.assertEqual(c.send_sms("3")["state"], "error")
        self.assertEqual(c.s.post.call_count, 2)

    def test_switch_not_acknowledged_never_sends(self):
        c = active()
        c.s.post.return_value = response(body={"code": "success"})
        c.s.get.return_value = response(text=mfa_page("4"))
        self.assertEqual(c.send_sms("3")["state"], "error")
        self.assertEqual(c.s.post.call_count, 1)
        self.assertFalse(c.sent)

    def test_wechat_does_not_claim_to_be_sms(self):
        c = active()
        c.s.post.return_value = response(body={"res":"wechat_success"})
        self.assertIn("企业微信", c.send_sms("4")["message"])
        self.assertEqual(c.s.post.call_args.kwargs["data"]["authCodeTypeName"], "reAuthWChatDynamicCodeType")

    def test_success_consumes_callback_even_if_final_url_has_no_ticket(self):
        c = active()
        c.s.post.return_value = response(body={"code": "reAuth_success"})
        c.s.get.side_effect = [response(302, location=CALLBACK),
                               response(302, url=CALLBACK, location=cas._LANDING),
                               response(url=cas._LANDING), response(body={"hasLogin": True})]
        result = c.verify_code("123456", "issued")
        self.assertTrue(result["loggedIn"])
        self.assertTrue(result["diagnostic"]["ticketSeen"])
        self.assertTrue(result["diagnostic"]["callbackReached"])
        self.assertEqual(len(c.s.post.call_args.kwargs["data"]), 10)
        self.assertEqual(c.s.post.call_args.kwargs["data"]["service"], cas._SERVICE)
        self.assertEqual(c.s.post.call_args.kwargs["data"]["skipTmpReAuth"], "false")
        self.assertTrue(all(rr.args[0].startswith("https://") and rr.kwargs["allow_redirects"] is False
                            for rr in c.s.get.call_args_list))
        self.assertNotIn("ST-fixture", str(result))
        self.assertNotIn("123456", str(result))
        self.assertFalse(c.sent)
        self.assertFalse(c._reauth)
        c.verify_code("123456", "issued")
        self.assertEqual(c.s.post.call_count, 1)

    def test_direct_callback_not_exchanged_twice(self):
        c = active()
        c.s.post.return_value = response(body={"redirectUrl": CALLBACK})
        c.s.get.side_effect = [response(url=CALLBACK), response(body={"hasLogin":True})]
        self.assertEqual(c.verify_code("123456", "issued")["state"], "ok")
        self.assertEqual(c.s.get.call_count, 2)
        self.assertIn("/login?service=", c.s.get.call_args_list[0].args[0])

    def test_check_preserves_callback_evidence_without_requesting_a_new_ticket(self):
        c = active()
        c.s.post.return_value = response(body={"redirectUrl": CALLBACK})
        c.s.get.side_effect = [response(url=CALLBACK), response(body={"hasLogin": False}),
                               response(body={"hasLogin": False})]
        self.assertEqual(c.verify_code("123456", "issued")["state"], "pending")
        c.last_check = 0
        result = c.check()
        self.assertEqual(result["state"], "pending")
        self.assertTrue(result["diagnostic"]["ticketSeen"])
        self.assertTrue(result["diagnostic"]["callbackReached"])
        self.assertEqual(c.s.get.call_count, 3)
        self.assertEqual(c.s.get.call_args.args[0], cas._DESKTOP)
        self.assertEqual(c.s.post.call_count, 1)

    def test_unregistered_check_only_probes_portal(self):
        c = active()
        c.s.post.return_value = response(body={"msg": "应用未注册"})
        c.verify_code("123456", "issued")
        c.s.get.return_value = response(body={"hasLogin": False})
        self.assertEqual(c.check()["diagnostic"]["mfaResult"], "unregistered")
        self.assertEqual(c.s.get.call_count, 1)
        self.assertEqual(c.s.get.call_args.args[0], cas._DESKTOP)

    def test_no_empty_login_post_or_repeated_verify(self):
        c = active()
        c.s.post.return_value = response(text="unknown")
        c.s.get.side_effect = [response(text=FORM), response(body={"hasLogin":False})]
        result = c.verify_code("123456", "issued")
        self.assertEqual(result["state"], "pending")
        self.assertEqual(result["diagnostic"]["stage"], "cas_login_again")
        self.assertEqual(c.verify_code("123456", "issued")["state"], "error")
        self.assertEqual(c.s.post.call_count, 1)
        self.assertEqual(c.send_sms("4")["state"], "error")

    def test_timeout_never_replays_code(self):
        c = active()
        c.s.post.side_effect = requests.Timeout("private fixture text")
        result = c.verify_code("123456", "issued")
        self.assertNotIn("private fixture", str(result))
        self.assertEqual(result["state"], "pending")
        c.s.get.return_value = response(body={"hasLogin":True})
        self.assertTrue(c.check()["loggedIn"])
        self.assertEqual(c.s.post.call_count, 1)

    def test_failed_submission_is_not_followed_by_another_request(self):
        c = active()
        c.s.post.return_value = response(body={"code":"reAuth_failed","msg":"private fixture"})
        self.assertNotIn("private fixture", str(c.verify_code("123456", "issued")))
        self.assertEqual(c.verify_code("123456", "issued")["state"], "error")
        c.s.get.assert_not_called()
        self.assertEqual(c.s.post.call_count, 1)

    def test_unregistered_message_is_not_a_success(self):
        c = active()
        c.s.post.return_value = response(body={"message":"应用未注册"})
        result = c.verify_code("123456", "issued")
        self.assertFalse(result["loggedIn"])
        self.assertEqual(result["diagnostic"]["mfaResult"], "unregistered")
        c.s.get.assert_not_called()

    def test_ambiguous_probe_never_means_logged_in(self):
        for value in ("false","true",0,1,None,False):
            c = active()
            c.s.get.return_value = response(body={"hasLogin":value})
            self.assertFalse(c.logged_in())

    def test_reject_wrong_origin_service_and_duplicate_tickets(self):
        for url in ("https://ehall.zjnu.edu.cn.example.org/login", cas._LANDING+"?ticket=X",
                    "http://ehall.zjnu.edu.cn/login?service=http://example.org/",
                    CALLBACK+"&ticket=duplicate", "https://x@ehall.zjnu.edu.cn/login"):
            with self.assertRaises(ValueError):
                cas._target(url)

    def test_failed_flow_and_concurrent_double_click(self):
        from jwxt.web import server
        c = active()
        c.s.post.return_value = response(body={"code":"reAuth_failed"})
        payload = {"flow":c.flow, "challenge":"issued", "code":"123456"}
        with patch.object(server, "CAS", c), patch.object(server.core, "is_authenticated", True), \
                patch.object(server, "CAS_THROTTLE", {"count":0,"last":0,"cooldown_until":0}), \
                patch.object(server, "AI") as ai, patch.object(server, "SESSION_STORE") as store:
            server._cas_status()
            server._cas_action("/api/cas/verify", {**payload, "flow":"old"})
            c.s.get.assert_not_called()
            c.s.post.assert_not_called()
            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(lambda _: server._cas_action("/api/cas/verify", payload), range(2)))
            self.assertEqual(c.s.post.call_count, 1)
            self.assertEqual(server.CAS_THROTTLE["count"], 1)
            ai.obtain_token.assert_not_called()
            store.set.assert_not_called()

    def test_expired_cookie_skipped_secure_flag_preserved(self):
        jar = requests.cookies.RequestsCookieJar()
        jar.set("old","example",domain="example.invalid", secure=True, expires=1)
        jar.set("new","example",domain="example.invalid", secure=True)
        target = SessionStore.restore_cookies(requests.cookies.RequestsCookieJar(), SessionStore.dump_cookies(jar))
        self.assertEqual([item.name for item in target], ["new"])
        self.assertTrue(next(iter(target)).secure)
