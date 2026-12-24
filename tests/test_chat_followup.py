"""No school traffic. All responses and account identifiers below are synthetic."""
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import urlparse

import requests

from jwxt.web.ai_chat import ChatbotClient
from jwxt.web.chat_response import interpret, parse_sse


def answer(text, status=200):
    return SimpleNamespace(status_code=status, content=text.encode("utf-8"))


class FollowupTest(unittest.TestCase):
    def setUp(self):
        self.client = ChatbotClient()
        self.client.token = "synthetic"

    @patch("jwxt.web.ai_chat.requests.post")
    def test_two_rounds_and_fresh_start(self, post):
        post.side_effect = [
            answer('data:{"event":"start","conversationId":"c1"}\ndata:{"content":"你好"}'),
            answer('event: message\r\ndata: {"content":"奖学金"}\r\n\r\ndata: [DONE]'),
            answer('{"answer":"新问题","conversationId":"c2"}'),
        ]
        first = self.client.chat("你好")
        second = self.client.chat("奖学金", first["conversationId"])
        third = self.client.chat("独立问题", "")
        self.assertEqual(second["reply"], "奖学金")
        self.assertEqual(second["conversationId"], "c1")
        self.assertEqual(third["conversationId"], "c2")
        self.assertEqual([c.kwargs["json"]["conversationId"] for c in post.call_args_list], ["", "c1", ""])
        self.assertTrue(all(not c.kwargs["allow_redirects"] for c in post.call_args_list))

    def test_sse_multiline_and_bom(self):
        reply, cid, error = parse_sse('\ufeffevent: message\ndata: {"content":\ndata: "回答", "conversationId":11}\n\n')
        self.assertEqual((reply, cid, error), ("回答", "11", ""))

    def test_hidden_events_are_never_answers(self):
        body = ('data:{"event":"thinking","content":"内部"}\n'
                'data:{"event":"knowledge","content":"文档"}\n'
                'data:{"event":"record","conversationId":"c1"}\n'
                'data:{"event":"end"}')
        r = interpret(200, body, "c1")
        self.assertEqual((r["state"], r["code"]), ("error", "empty_reply"))
        self.assertEqual(r["diagnostic"]["events"], 4)
        self.assertNotIn("内部", str(r))

    def test_empty_html_or_invalid_response_never_ok(self):
        for body, code in [("", "empty_reply"), ("<html>login</html>", "unexpected_page"),
                           ("data: broken", "unknown_format"), ("[]", "unknown_format"),
                           ('data:{"content":"partial"}\ndata:{', "incomplete")]:
            with self.subTest(body=body):
                self.assertEqual(interpret(200, body)["code"], code)

    def test_error_event_includes_no_raw_upstream_message(self):
        body = 'data: {"content":"部分回答"}\n\nevent: error\ndata: {"message":"conversation missing PRIVATE"}'
        r = interpret(200, body, "thread")
        self.assertEqual(r["code"], "thread_rejected")
        self.assertEqual(r["reply"], "")
        self.assertNotIn("PRIVATE", str(r))

    def test_structured_response_and_nested_error(self):
        self.assertEqual(interpret(200, '{"data":{"content":"回答","conversationId":"c"}}')["reply"], "回答")
        self.assertEqual(interpret(200, '{"error":{"message":"用户未登录"}}')["code"], "ai_expired")
        self.assertEqual(interpret(200, '{"message":"用户未登录"}')["code"], "ai_expired")
        self.assertEqual(interpret(200, '用户未登录')["code"], "ai_expired")
        self.assertEqual(interpret(200, '{"code":429,"message":"PRIVATE"}')["code"], "rate_limited")

    def test_auth_words_in_valid_reply_do_not_expire_the_account(self):
        self.assertEqual(interpret(200, 'data:{"content":"若用户未登录，请先查看信息中心。"}')["state"], "ok")

    @patch("jwxt.web.ai_chat.requests.post")
    def test_auth_rejection_clears_only_ai_auth_and_never_replays(self, post):
        post.return_value = answer("", 401)
        result = self.client.chat("first", "c")
        self.assertEqual(result["code"], "ai_expired")
        self.assertFalse(self.client.token)
        self.assertEqual(self.client.chat("second")["state"], "need_login")
        self.assertEqual(post.call_count, 1)

    @patch("jwxt.web.ai_chat.requests.post")
    def test_non_auth_http_errors_do_not_trigger_login_or_retry(self, post):
        for code, reason in [(302, "redirect"), (403, "forbidden"), (429, "rate_limited"),
                             (400, "http_error"), (503, "unavailable")]:
            post.return_value = answer("PRIVATE", code)
            r = self.client.chat("question", "thread")
            self.assertEqual(r["code"], reason)
            self.assertTrue(self.client.token)
            self.assertNotIn("PRIVATE", str(r))
        self.assertEqual(post.call_count, 5)

    @patch("jwxt.web.ai_chat.requests.post")
    def test_transport_errors_do_not_leak_or_replay(self, post):
        post.side_effect = [requests.Timeout("PRIVATE"), requests.ConnectionError("PRIVATE")]
        for expected in ("timeout", "connection_error"):
            result = self.client.chat("question")
            self.assertEqual(result["code"], expected)
            self.assertNotIn("PRIVATE", str(result))
        self.assertEqual(post.call_count, 2)

    def test_switching_account_while_answer_is_pending_drops_the_reply(self):
        from jwxt.web import server
        handler = Mock()
        handler._read_json.return_value = {"message": "q", "conversationId": "c1"}
        fake = Mock(token=True)

        def switch(*args):
            server.core.STUDENT_NUMBER = "new"
            return {"state": "ok", "reply": "PRIVATE"}

        fake.chat.side_effect = switch
        with patch.object(server.core, "is_authenticated", True), \
                patch.object(server.core, "STUDENT_NUMBER", "old"), patch.object(server, "AI", fake):
            server.RequestHandler._handle_api_post(handler, urlparse("/api/ai/chat"))
            result = handler._write_json.call_args.args[0]
            self.assertEqual(result["code"], "account_changed")
            self.assertNotIn("PRIVATE", str(result))
