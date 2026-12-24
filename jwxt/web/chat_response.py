"""Decode only public reply text. Never return upstream diagnostic bodies to the UI."""
import json
import re
from dataclasses import dataclass, field


@dataclass
class ChatStream:
    parts: list = field(default_factory=list)
    conversation: str = ""
    error: str = ""
    count: int = 0
    malformed: int = 0
    ended: bool = False
    server_code: str = ""

    def consume(self, event, obj):
        if not isinstance(obj, dict):
            self.malformed += 1
            return
        self.count += 1
        event = str(obj.get("event") or event or "").lower()
        data = obj["data"] if isinstance(obj.get("data"), dict) else {}
        cid = obj.get("conversationId") or data.get("conversationId")
        if isinstance(cid, (str, int)) and not isinstance(cid, bool) and str(cid).strip():
            self.conversation = str(cid).strip()
        error = obj.get("error")
        code = str(obj.get("code") or obj.get("statusCode") or "")
        if event in {"error", "failed", "exception"} or error or obj.get("success") is False or (
                not event and obj.get("message") and not data and not any(
                    obj.get(k) for k in ("content", "reply", "answer"))) or (
                re.fullmatch(r"[45][0-9]{2}", code)):
            self.server_code = code
            self.error = str(error or obj.get("message") or obj.get("content") or data.get("message") or "对话失败")
            return
        if event in {"end", "done", "message_end"}:
            self.ended = True
            return
        if event == "clear":
            self.parts.clear()
            return
        if event not in {"", "message", "answer", "content", "delta", "text", "message_delta"}:
            return
        for item in (obj, data):
            value = item.get("content") or item.get("answer") or item.get("reply")
            if isinstance(value, str) and value:
                self.parts.append(value)
                break

    @property
    def reply(self):
        return "".join(self.parts).strip()


def decode_body(text):
    out = ChatStream()
    body = (text or "").lstrip("\ufeff \r\n\t")
    if body.startswith(("{", "[")):
        try:
            out.consume("", json.loads(body))
        except (ValueError, RecursionError):
            out.malformed += 1
        return out
    # The school has returned both adjacent data lines and blank-line-delimited SSE.
    # Accept either, including JSON split across several data lines.
    event = ""
    pending = []

    def flush():
        nonlocal event
        if pending:
            try:
                out.consume(event, json.loads("\n".join(pending)))
            except (ValueError, RecursionError):
                out.malformed += 1
            pending.clear()
        event = ""

    for raw in body.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw.strip()
        if not line:
            flush()
        elif line.startswith("event:"):
            flush()
            event = line[6:].strip()
        elif line.startswith("data:"):
            value = line[5:].strip()
            if value == "[DONE]":
                flush()
                out.ended = True
                continue
            if not value:
                continue
            if pending and pending[-1].endswith(("}", "]")) and value.startswith(("{", "[")):
                flush()
            pending.append(value)
    flush()
    return out


def parse_sse(text):
    stream = decode_body(text)
    return stream.reply, stream.conversation, stream.error


def failure(code, message, state="error", **diagnostic):
    return {"state": state, "reply": "", "message": message, "code": code, "diagnostic": diagnostic}


def interpret(status, body, previous=""):
    """Return a bounded, redacted status instead of a false success or a raw exception."""
    info = {"http": status, "continued": bool(previous)}
    if status == 401:
        return failure("ai_expired", "AI 授权已失效。可在下一次发送时重新连接，暂时无需重复输入密码。", "need_login", **info)
    if status == 403:
        return failure("forbidden", "学校 AI 拒绝了本次访问（HTTP 403）。请先核对学校 AI 页面是否可用。", **info)
    if status == 429:
        return failure("rate_limited", "学校 AI 限制了请求频率（HTTP 429），请稍后再试。", **info)
    if 300 <= status < 400:
        return failure("redirect", "学校 AI 返回了跳转，未跟随跳转或转发问题。请检查登录状态。", **info)
    if status >= 500:
        return failure("unavailable", f"学校 AI 服务暂时不可用（HTTP {status}）。", **info)
    stream = decode_body(body)
    info.update(events=stream.count, malformed=stream.malformed, ended=stream.ended)
    error = stream.error
    if (stream.server_code == "401" or body.strip() in {"用户未登录", "登录已过期"}
            or re.search(r"用户未登录|登录已过期|登录失效|unauthorized|token.{0,12}expired", error, re.I)):
        return failure("ai_expired", "学校 AI 提示授权已失效。下次发送时将重新连接。", "need_login", **info)
    if stream.server_code == "429" or re.search(r"频率|限流|请求过于频繁|too many requests", error, re.I):
        return failure("rate_limited", "学校 AI 提示请求过于频繁，请稍后再试。", **info)
    if previous and re.search(r"会话|对话不存在|conversation|上下文过长", error, re.I):
        return failure("thread_rejected", "学校 AI 未能继续当前对话。可在新对话中重新提问。", **info)
    if not 200 <= status < 300:
        return failure("http_error", f"学校 AI 请求未成功（HTTP {status}），未自动重发。", **info)
    if error:
        return failure("upstream_error", "学校 AI 在生成过程中返回错误，未取得完整回答。", **info)
    if not stream.reply:
        if body.lstrip("\ufeff \r\n\t").startswith("<"):
            return failure("unexpected_page", "学校 AI 返回了网页，未返回对话内容。请检查官网服务状态。", **info)
        if stream.malformed or (body.strip() and not stream.count and not stream.ended):
            return failure("unknown_format", "收到了学校 AI 的响应，但没有识别出可显示的回答。", **info)
        return failure("empty_reply", "学校 AI 没有返回回答正文。原问题已保留。", **info)
    if stream.malformed:
        return failure("incomplete", "部分回复无法解析，未将不完整内容作为正式回答。", **info)
    return {"state": "ok", "reply": stream.reply,
            "conversationId": stream.conversation or previous, "diagnostic": info}
