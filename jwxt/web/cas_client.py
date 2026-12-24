"""Local CAS login. One submission per issued challenge, followed by GETs only."""
import base64
import html
import json
import re
import secrets
import time
from html.parser import HTMLParser
from urllib.parse import parse_qs, unquote, urljoin, urlsplit

import requests

_AUTH = "https://authserver.zjnu.edu.cn/authserver"
_LOGIN = _AUTH + "/login"
_EHALL = "https://ehall.zjnu.edu.cn"
_DESKTOP = _EHALL + "/jsonp/userDesktopInfo.json"
# Captured from the public ehall Login button. The nested value is a CAS
# registration identifier. All network requests, including ticket delivery, use TLS.
_LANDING = "http://ehall.zjnu.edu.cn/new/indexzjnu.html"
_SERVICE = "http://ehall.zjnu.edu.cn/login?service=" + _LANDING
_METHODS = {
    3: ("短信", "reAuthDynamicCodeType"),
    4: ("企业微信", "reAuthWChatDynamicCodeType"),
    11: ("邮箱", "reAuthEmailDynamicCodeType"),
}
_REAUTH_KEYS = ("reAuthType", "isMultifactor", "service", "reAuthUserId")
_REDIRECTS = {301, 302, 303}
_NETWORK = (requests.RequestException, OSError, ValueError)


def _extract_reauth_params(page):
    """Decode exactly one JSON object, including JS-escaped slashes, never adjacent scripts."""
    best = {}
    for m in re.finditer(r"\b(?:var|let|const)\s+reAuthParams\s*=\s*", page or ""):
        try:
            obj, _ = json.JSONDecoder().raw_decode(page, m.end())
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        row = {k: html.unescape(str(obj[k])) for k in _REAUTH_KEYS
               if isinstance(obj.get(k), (str, int, bool))}
        if "isMultifactor" in row:
            row["isMultifactor"] = row["isMultifactor"].lower()
        if len(row) > len(best):
            best = row
    return best


class _Form(HTMLParser):
    def __init__(self, page):
        super().__init__()
        self.tabs = []
        self.forms = []
        self.current = None
        self.feed(page)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        classes = (a.get("class") or "").split()
        if {"reauth-tab-item", "reauth-tab-more-item"}.intersection(classes):
            key = a.get("data-type") or a.get("id") or ""
            name = (a.get("data-name") or "").strip()
            if key in ("3", "4", "11") and name and not any(t["id"] == int(key) for t in self.tabs):
                self.tabs.append({"id": int(key), "name": name})
        if tag == "form":
            self.current = {"action": a.get("action") or "", "fields": {}}
            self.forms.append(self.current)
        if tag == "input" and self.current is not None:
            for key in (a.get("name"), a.get("id")):
                if key:
                    self.current["fields"][key] = a.get("value") or ""

    def handle_endtag(self, tag):
        if tag == "form":
            self.current = None


def _parse_reauth_tabs(page):
    return _Form(page).tabs


def _same_service(value):
    # Decode only the outer representation, never recursively rebuild the inner URL.
    return value == _SERVICE or (value.startswith("http%") and unquote(value) == _SERVICE)


def _target(url):
    """Constrain each redirect before sending cookies or a ticket; no HTTP fallback."""
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or u.fragment or "\\" in url:
        raise ValueError("unexpected transport")
    q = parse_qs(u.query, keep_blank_values=True)
    if u.netloc == "authserver.zjnu.edu.cn" and u.path in (
            "/authserver/login", "/authserver/reAuthCheck/reAuthLoginView.do"):
        if "ticket" in q or ("service" in q and q["service"] != [_SERVICE]):
            raise ValueError("different CAS service")
    elif u.netloc == "ehall.zjnu.edu.cn" and u.path == "/login":
        if (q.get("service") != [_LANDING] or set(q) - {"service", "ticket"}
                or ("ticket" in q and (len(q["ticket"]) != 1 or not q["ticket"][0]))):
            raise ValueError("different callback")
    elif u.netloc == "ehall.zjnu.edu.cn" and u.path == "/new/indexzjnu.html" and not u.query:
        pass
    else:
        raise ValueError("unexpected redirect")
    return u._replace(scheme="https").geturl()


def _safe_json(response):
    try:
        data = response.json()
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def _error(message):
    return {"state": "error", "message": message, "loggedIn": False}


_SBOX = bytes.fromhex(
    "637c777bf26b6fc53001672bfed7ab76ca82c97dfa5947f0add4a2af9ca472c0"
    "b7fd9326363ff7cc34a5e5f171d8311504c723c31896059a071280e2eb27b275"
    "09832c1a1b6e5aa0523bd6b329e32f8453d100ed20fcb15b6acbbe394a4c58cf"
    "d0efaafb434d338545f9027f503c9fa851a3408f929d38f5bcb6da2110fff3d2"
    "cd0c13ec5f974417c4a77e3d645d197360814fdc222a908846eeb814de5e0bdb"
    "e0323a0a4906245cc2d3ac629195e479e7c8376d8dd54ea96c56f4ea657aae08"
    "ba78252e1ca6b4c6e8dd741f4bbd8b8a703eb5664803f60e613557b986c11d9e"
    "e1f8981169d98e949b1e87e9ce5528df8ca1890dbfe6426841992d0fb054bb16")
_RCON = [1, 2, 4, 8, 16, 32, 64, 128, 27, 54]
_CH = "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678"

def _xt(a):
    a <<= 1
    return (a ^ 0x11b) if a & 0x100 else a


def _mu(a, b):
    r = 0
    for _ in range(8):
        if b & 1:
            r ^= a
        b >>= 1
        a = _xt(a)
    return r


_M2 = {i: _mu(i, 2) for i in range(256)}
_M3 = {i: _mu(i, 3) for i in range(256)}


def _expand(k):
    ks = list(k)
    i = 16
    rc = 0
    while len(ks) < 176:
        t = ks[i - 4:i]
        if i % 16 == 0:
            t = t[1:] + t[:1]
            t = [_SBOX[b] for b in t]
            t[0] ^= _RCON[rc]
            rc += 1
        for b in t:
            ks.append(ks[i - 16] ^ b)
            i += 1
    return [ks[j:j + 16] for j in range(0, 176, 16)]


def _enc_block(bl, rk):
    ix = lambda r, c: c * 4 + r
    s = [bl[i] ^ rk[0][i] for i in range(16)]
    for rd in range(1, 11):
        s = [_SBOX[b] for b in s]
        ns = [0] * 16
        for c in range(4):
            for r in range(4):
                ns[ix(r, c)] = s[ix(r, (c + r) % 4)]
        s = ns
        if rd != 10:
            ns = [0] * 16
            for c in range(4):
                a = [s[ix(r, c)] for r in range(4)]
                ns[ix(0, c)] = _M2[a[0]] ^ _M3[a[1]] ^ a[2] ^ a[3]
                ns[ix(1, c)] = a[0] ^ _M2[a[1]] ^ _M3[a[2]] ^ a[3]
                ns[ix(2, c)] = a[0] ^ a[1] ^ _M2[a[2]] ^ _M3[a[3]]
                ns[ix(3, c)] = _M3[a[0]] ^ a[1] ^ a[2] ^ _M2[a[3]]
            s = ns
        s = [s[i] ^ rk[rd][i] for i in range(16)]
    return bytes(s)


def _pkcs7(d):
    p = 16 - (len(d) % 16)
    return d + bytes([p]) * p


def _aes_cbc_b64(key, iv, pt):
    rk = _expand(key)
    d = _pkcs7(pt)
    pv = list(iv)
    o = bytearray()
    for off in range(0, len(d), 16):
        bl = bytes(a ^ b for a, b in zip(d[off:off + 16], pv))
        e = _enc_block(bl, rk)
        o += e
        pv = list(e)
    return base64.b64encode(bytes(o)).decode()


def _rnd(n):
    return "".join(secrets.choice(_CH) for _ in range(n))


def encrypt_password(pw, salt):
    return _aes_cbc_b64(salt.encode(), _rnd(16).encode(), (_rnd(64) + pw).encode())


class CasClient:
    """A single login flow. The HTTP layer serializes transitions for this instance."""

    def __init__(self):
        self.s = requests.Session()
        self.s.trust_env = False
        self.ua = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
        self._reauth = {}
        self._reauth_url = ""
        self._reauth_tabs = []
        self.phase = "idle"
        self.flow = secrets.token_urlsafe(16)
        self.sent = ""
        self.next_send = 0
        self.last_check = 0
        self.trace = {}

    def status(self):
        return {"state": self.phase, "flow": self.flow, "loggedIn": self.phase == "ok",
                "methods": self._reauth_tabs, "currentType": self._reauth.get("reAuthType", ""),
                "challenge": self.sent, "retryAfter": max(0, int(self.next_send - time.monotonic() + .99)),
                "diagnostic": dict(self.trace)}

    def _get(self, url, **kwargs):
        return self.s.get(_target(url), headers=self.ua, timeout=12, allow_redirects=False, **kwargs)

    def _post(self, path, data):
        return self.s.post(_AUTH + path, data=data, headers={
            **self.ua, "Referer": self._reauth_url, "X-Requested-With": "XMLHttpRequest",
        }, timeout=15, allow_redirects=False)

    def _read_challenge(self, url):
        self._reauth_url = _target(url)
        r = self._get(self._reauth_url)
        if r.status_code != 200:
            return False
        params = _extract_reauth_params(r.text)
        if (not params.get("reAuthUserId") or not params.get("reAuthType")
                or params.get("isMultifactor") not in ("true", "false")
                or (params.get("service") and not _same_service(params["service"]))):
            return False
        tabs = _parse_reauth_tabs(r.text)
        self._reauth_tabs = [t for t in tabs if _METHODS[t["id"]][0] in t["name"]]
        self._reauth = params
        return bool(self._reauth_tabs)

    def start(self, username, password):
        if self.phase != "idle":
            return _error("请勿重复提交密码。")
        self.phase = "error"
        self.trace = {"stage": "login_form"}
        try:
            # Enter through ehall first, keeping any pre-login portal cookie in this jar.
            entry = self._get(_SERVICE)
            if entry.status_code not in _REDIRECTS or not entry.headers.get("Location"):
                return _error("办事大厅未返回统一认证入口，没有提交账号。")
            auth_url = _target(urljoin(entry.url, entry.headers["Location"]))
            if (urlsplit(auth_url).path != "/authserver/login" or
                    parse_qs(urlsplit(auth_url).query).get("service") != [_SERVICE]):
                return _error("办事大厅的认证回调已变化，没有提交账号。")
            page = self._get(auth_url)
            if page.status_code != 200:
                return _error("认证页未正常加载，已停止。")
            form = next((f for f in _Form(page.text).forms if "pwdEncryptSalt" in f["fields"]
                         and "execution" in f["fields"]), None)
            if not form:
                return _error("无法确认学校密码表单，没有提交账号。")
            fields = form["fields"]
            salt = fields["pwdEncryptSalt"]
            action = _target(urljoin(page.url, form["action"]))
            if (urlsplit(action).path != "/authserver/login" or len(salt.encode()) != 16
                    or not fields["execution"]):
                return _error("登录表单异常，没有提交账号。")
            self.trace["stage"] = "password"
            payload = {
                "username": username, "password": encrypt_password(password, salt), "captcha": "",
                "_eventId": "submit", "cllt": "userNameLogin", "dllt": "generalLogin",
                "lt": fields.get("lt", ""), "execution": fields["execution"],
                "uuid": fields.get("uuid", ""), "rmShown": "1", "confirmAgree": "true",
            }
            # Never POST to an untrusted action or drop the nested service on a relative form.
            r = self.s.post(_LOGIN, params={"service": _SERVICE}, data=payload, headers=self.ua,
                            timeout=15, allow_redirects=False)
            self.trace["passwordHttp"] = r.status_code
            if r.status_code in _REDIRECTS and r.headers.get("Location"):
                dest = _target(urljoin(r.url, r.headers["Location"]))
                if urlsplit(dest).path.endswith("/reAuthLoginView.do"):
                    self.trace["stage"] = "mfa_form"
                    if not self._read_challenge(dest):
                        return _error("无法核实二次验证方式或回调地址，未发码。请使用学校网页。")
                    self.phase = "need_mfa"
                    return {**self.status(), "message": "密码校验已通过，请选择学校提供的验证方式。"}
                return self._finish(dest)
            if r.status_code == 200 and re.search(r"请输入验证码|完成滑块|请拖动|验证码错误", r.text):
                return {"state": "need_captcha", "message": "请在学校网页完成人机验证，助手不会重试。"}
            return _error("学校未确认登录。请查看官网提示，勿连续提交密码。")
        except _NETWORK:
            return _error("认证连接中断或回调与预期不符，已停止。请勿连续提交。")

    def send_sms(self, method=None):
        """Backwards-compatible route name. Never send via a different channel silently."""
        if self.phase != "need_mfa" or not self._reauth:
            return _error("当前没有可发码的二次验证。")
        if time.monotonic() < self.next_send:
            return _error("请等待发码冷却结束。")
        active = self._reauth["reAuthType"]
        selected = str(method or active)
        tab = next((m for m in self._reauth_tabs if str(m["id"]) == selected), None)
        if not tab:
            return _error("请选择学校页面提供的可用方式。")
        self.sent = ""
        try:
            if selected != active:
                self.trace["stage"] = "change_method"
                changed = self._post("/reAuthCheck/changeReAuthType.do", {
                    "service": _SERVICE, "reAuthType": selected,
                    "isMultifactor": self._reauth["isMultifactor"]})
                if changed.status_code not in (200, 302, 303):
                    return _error("学校未确认切换，未发码。")
                # A successful HTTP response alone does not prove that the selected type changed.
                if not self._read_challenge(self._reauth_url) or (
                        self._reauth["reAuthType"] != selected or tab not in self._reauth_tabs):
                    return _error("学校未确认切换到所选方式，已停止发码，请核对官方认证页。")
            self.trace["stage"] = "send"
            self.next_send = time.monotonic() + 60
            r = self._post("/dynamicCode/getDynamicCodeByReauth.do", {
                "userName": self._reauth["reAuthUserId"], "authCodeTypeName": _METHODS[tab["id"]][1]})
            if r.status_code != 200 or _safe_json(r).get("res") not in (
                    "success", "wechat_success", "other_success", "email_success"):
                return _error("未确认发码成功，请查看学校提示，勿重复发送。")
        except _NETWORK:
            return _error("发码或切换结果不明确，已停止。")
        self.sent = secrets.token_urlsafe(16)
        return {"state": "sent", "message": tab["name"] + "已发送，请在此输入。"}

    def verify_code(self, code, challenge=None):
        if self.phase != "need_mfa" or not self.sent or challenge != self.sent:
            return _error("此轮验证码未发送或已提交。请检查登录状态，不要重复提交。")
        code = str(code or "").strip()
        if not re.fullmatch(r"[0-9]{4,10}", code):
            return _error("请填写本人收到的数字验证码。")
        # Consume before I/O. A timeout is ambiguous, not permission to retry an OTP.
        self.sent = ""
        self.phase = "pending"
        self.trace = {"stage": "mfa_submit"}
        form = {"service": _SERVICE, "reAuthType": self._reauth["reAuthType"],
                "isMultifactor": self._reauth["isMultifactor"], "password": "",
                "dynamicCode": code, "uuid": "", "answer1": "", "answer2": "",
                "otpCode": "", "skipTmpReAuth": "false"}
        try:
            r = self._post("/reAuthCheck/reAuthSubmit.do", form)
            self.trace["mfaHttp"] = r.status_code
            if r.status_code in _REDIRECTS and r.headers.get("Location"):
                self.trace["mfaResult"] = "redirect"
                return self._finish(urljoin(r.url, r.headers["Location"]))
            data = _safe_json(r)
            result = str(data.get("code", "")).lower()
            if any(label in r.text or label in str(data.get("msg", "")) or label in str(data.get("message", ""))
                   for label in ("应用未注册", "服务未注册")):
                self.trace["mfaResult"] = "unregistered"
                return self._pending()
            if result in {"reauth_failed", "reauth_unauthorized", "fail", "failed", "error"} or (
                    data.get("success") is False):
                self.trace["mfaResult"] = "rejected"
                self.phase = "need_mfa" if result == "reauth_failed" else "error"
                return _error("学校未通过本次验证。请核对方式和有效期，不要再提交同一个码。")
            if r.status_code != 200:
                self.trace["mfaResult"] = "http_error"
                return self._pending()
            self.trace["mfaResult"] = ("acknowledged" if result in {"reauth_success", "success"}
                                       or data.get("success") is True else "unconfirmed")
            # Use a returned, validated redirect if present. Never send the code a second time.
            for key in ("redirectUrl", "redirect", "url"):
                dest = data.get(key)
                if isinstance(dest, str) and dest and dest.startswith(("https://", "http://", "/")):
                    return self._finish(urljoin(r.url, dest))
            return self._finish()
        except _NETWORK:
            self.trace["mfaResult"] = "transport_unknown"
            return self._pending()

    def _pending(self):
        self.phase = "pending"
        return {**self.status(), "message": "尚未确认门户登录。请只检查登录状态，勿重复提交验证码或密码。"}

    def _finish(self, dest=None):
        self.phase = "pending"
        self.last_check = time.monotonic()
        self.trace.update(stage="ticket", ticketSeen=False, callbackReached=False)
        try:
            visited = set()
            for _ in range(6):
                if dest is None:
                    r = self._get(_LOGIN, params={"service": _SERVICE})
                else:
                    dest = _target(dest)
                    if dest in visited:
                        self.trace["stage"] = "redirect_loop"
                        return self._pending()
                    visited.add(dest)
                    u = urlsplit(dest)
                    if u.path.endswith("/reAuthLoginView.do"):
                        self.trace["stage"] = "mfa_again"
                        return self._pending()
                    if u.path == "/login":
                        self.trace["stage"] = "callback"
                        self.trace["ticketSeen"] |= bool(parse_qs(u.query).get("ticket"))
                    r = self._get(dest)
                    if u.path == "/login":
                        self.trace.update(callbackReached=True, callbackHttp=r.status_code)
                if r.status_code in _REDIRECTS and r.headers.get("Location"):
                    dest = urljoin(r.url, r.headers["Location"])
                    continue
                if urlsplit(r.url).path == "/authserver/login":
                    self.trace["stage"] = "cas_login_again"
                elif r.status_code != 200:
                    self.trace["stage"] = "callback_error"
                else:
                    self.trace["stage"] = "portal_probe"
                break
            else:
                self.trace["stage"] = "redirect_limit"
                return self._pending()
        except _NETWORK:
            self.trace["stage"] = "redirect_unconfirmed"
        return self._confirm()

    def _confirm(self):
        return self._ready() if self.logged_in() else self._pending()

    def _ready(self):
        self.phase = "ok"
        self.trace["stage"] = "portal_ready"
        self._reauth.clear()
        self._reauth_tabs = []
        self._reauth_url = self.sent = ""
        return {**self.status(), "message": "已确认办事大厅登录状态。"}

    def check(self):
        """User-initiated recovery. No passwords, no OTPs, no synthetic form submissions."""
        if self.phase not in ("pending", "restored", "ok"):
            return _error("没有待确认的门户会话。")
        now = time.monotonic()
        if now - self.last_check < 5:
            return {**self.status(), "message": "刚刚已检查，请稍候。"}
        self.last_check = now
        if self.logged_in():
            return self._ready()
        # A previous callback is evidence. Do not replace it with a second ticket
        # exchange when the user only wants to recheck the portal session.
        if (self.trace.get("portal") == "signed_out"
                and not self.trace.get("rechecked") and not self.trace.get("ticketSeen")
                and self.trace.get("mfaResult") != "unregistered"
                and self.trace.get("stage") not in {"mfa_again", "redirect_loop", "redirect_limit"}):
            self.trace["rechecked"] = True
            return self._finish()
        return self._pending()

    def logged_in(self):
        try:
            r = self.s.get(_DESKTOP, headers=self.ua, timeout=10, allow_redirects=False)
            self.trace["probeHttp"] = r.status_code
            value = _safe_json(r).get("hasLogin") if r.status_code == 200 else None
            if value is True:
                self.trace["portal"] = "signed_in"
                return True
            self.trace["portal"] = "signed_out" if value is False else "invalid_response"
        except _NETWORK:
            self.trace["portal"] = "unreachable"
        if self.phase == "ok":
            self.phase = "pending"
        return False
