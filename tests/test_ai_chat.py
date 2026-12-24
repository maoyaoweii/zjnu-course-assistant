import unittest
from unittest.mock import Mock, patch

from jwxt.web.ai_chat import ChatbotClient, parse_sse


class AiChatTests(unittest.TestCase):
    @patch.dict("os.environ", {"ZJNU_CHATBOT_CLIENT_SECRET": ""})
    def test_public_build_does_not_request_a_ticket_without_configuration(self):
        cas = Mock()
        client = ChatbotClient(cas)
        self.assertFalse(client.configured)
        self.assertFalse(client.obtain_token())
        cas.s.get.assert_not_called()

    def test_parse_sse_accumulates_content(self):
        text = '\n'.join([
            'data:{"event":"start","conversationId":null}',
            'data:{"event":"thinking","content":"想一想"}',
            'data:{"event":"","content":"你好"}',
            'data:{"event":"","content":"，世界","conversationId":"c1"}',
            'data:{"event":"end"}',
        ])
        reply, conv, err = parse_sse(text)
        self.assertEqual(reply, "你好，世界")
        self.assertEqual(conv, "c1")
        self.assertEqual(err, "")

    def test_parse_sse_error(self):
        reply, conv, err = parse_sse('data:{"event":"error","content":"用户未登录"}')
        self.assertEqual(reply, "")
        self.assertIn("用户未登录", err)

    def test_chat_without_token_needs_login(self):
        r = ChatbotClient().chat("hi")
        self.assertEqual(r["state"], "need_login")


if __name__ == "__main__":
    unittest.main()
