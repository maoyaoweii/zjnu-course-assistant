"""浙师AI助手（chatbot.zjnu.edu.cn）接入。

登录：复用已登录的一站通 CAS 会话 → 换 service ticket → POST /connect/token → access_token。
对话：POST /api/AIAgent/conversation/streaming（SSE），累积 content。
不保存账号密码；token 只保存在当前进程内存中。
"""
import os
import threading
from urllib.parse import parse_qs, urlparse

import requests

from jwxt.web.chat_response import failure, interpret, parse_sse

CHATBOT = "https://chatbot.zjnu.edu.cn"
APP_ID = "3a16c28f-db1c-3024-d69d-4d2388d77246"
_SERVICE = CHATBOT + "/"
_CONNECT_TOKEN = CHATBOT + "/connect/token"
_STREAM = CHATBOT + "/api/AIAgent/conversation/streaming"
_AUTH_LOGIN = "https://authserver.zjnu.edu.cn/authserver/login"


class ChatbotClient:
    """一个 chatbot 会话（持有 Bearer token）。"""

    def __init__(self, cas=None):
        self.cas = cas
        self.token = ""
        self._sending = threading.Lock()

    @property
    def configured(self):
        return bool(os.environ.get("ZJNU_CHATBOT_CLIENT_SECRET", "").strip())

    def obtain_token(self, cas=None):
        """用 CAS 会话换 chatbot token（SSO，不用再输密码）。成功返回 True。"""
        cas = cas or self.cas
        secret = os.environ.get("ZJNU_CHATBOT_CLIENT_SECRET", "").strip()
        if cas is None or not secret:
            return False
        try:
            r = cas.s.get(_AUTH_LOGIN, params={"service": _SERVICE}, headers=cas.ua,
                          timeout=15, allow_redirects=False)
            if r.status_code not in (301, 302, 303):
                return False
            location = urlparse(r.headers.get("Location", ""))
            if location._replace(query="").geturl() != _SERVICE:
                return False
            q = parse_qs(location.query)
            ticket = (q.get("ticket") or [""])[0]
            if not ticket:
                return False
            tok = requests.post(_CONNECT_TOKEN, data={
                "grant_type": "cas", "client_id": "PublicGateway",
                "client_secret": secret, "redirect_uri": _SERVICE, "ticket": ticket,
            }, timeout=15, allow_redirects=False, headers={"User-Agent": cas.ua.get("User-Agent", "Mozilla/5.0")})
            j = tok.json()
            if tok.status_code == 200 and isinstance(j, dict) and j.get("access_token"):
                self.token = "%s %s" % (j.get("token_type") or "Bearer", j["access_token"])
                self.cas = cas
                return True
        except (requests.RequestException, ValueError, OSError):
            return False
        return False

    def chat(self, query, conversation_id=""):
        if not self.token:
            return failure("no_auth", "请先在信息中心确认统一认证状态。", "need_login")
        if not self._sending.acquire(blocking=False):
            return failure("busy", "上一条提问仍在处理，本次问题没有发送。")
        try:
            return self._send_once(query, conversation_id)
        finally:
            self._sending.release()

    def _send_once(self, query, conversation_id):
        # An empty ID always starts a new conversation. Never reuse another tab's ID.
        payload = {"query": str(query), "appId": APP_ID, "re_chat": False,
                   "conversationId": conversation_id or "", "modelId": None}
        try:
            r = requests.post(_STREAM, json=payload, timeout=(5, 120), allow_redirects=False, headers={
                "Content-Type": "application/json", "Accept": "text/event-stream, application/json",
                "Authorization": self.token,
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
            text = r.content.decode("utf-8", errors="replace")
        except requests.Timeout:
            return failure("timeout", "等待学校 AI 超时。尚未确认问题是否送达，未自动重发。")
        except requests.RequestException:
            return failure("connection_error", "学校 AI 连接中断，未自动重发。")
        result = interpret(r.status_code, text, conversation_id)
        if result.get("code") == "ai_expired":
            self.token = ""
        return result
