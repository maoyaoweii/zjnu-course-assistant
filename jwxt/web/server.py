import json
import math
import os
import queue
import select
import socket
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from jwxt import core
from jwxt.web.campus import CampusStore
from jwxt.web.handbook import HandbookError, HandbookStore
from jwxt.web.plan_files import PlanFileError, PlanFileStore
from jwxt.web import awards as awards_rules
from jwxt.web import award_lookup
from jwxt.web.affairs import AffairsError, AffairsStore
from jwxt.web.affairs_personal import PersonalStore
from jwxt.web.cas_client import CasClient
from jwxt.web.session_store import SESSION_STORE
from jwxt.web.ai_chat import ChatbotClient
from jwxt.web import assistant as assistant_rules
from jwxt.web.campus_data import DATES as CAMPUS_DATES
from jwxt.web.ehall_catalog import EhallCatalog
from jwxt.web.yzt_ai import YztAiCatalog
from jwxt.web.service import JWXTWebService, SmartPreflightError
from jwxt.web.smart_read import SmartReadError


ROOT = Path(__file__).resolve().parents[2]
STATIC_DIR = Path(__file__).resolve().parent / "static"
HOST = "127.0.0.1"
PORT = 8765
SERVICE = JWXTWebService()
try:
    SERVICE.restore_saved_session()
except Exception:
    pass
_HANDBOOK_BASE = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
HANDBOOKS = HandbookStore(os.environ.get("ZJNU_HANDBOOK_DIR") or Path(_HANDBOOK_BASE) / "ZJNUAssistant" / "handbooks")
CAMPUS = CampusStore(os.environ.get("ZJNU_CAMPUS_DIR") or Path(_HANDBOOK_BASE) / "ZJNUAssistant" / "campus",
                     offline=os.environ.get("ZJNU_CAMPUS_OFFLINE") == "1")
PLAN_FILES = PlanFileStore()
AFFAIRS = AffairsStore()
PERSONAL = PersonalStore()
EHALL = EhallCatalog()
YZT_AI = YztAiCatalog()
CAS = None
CAS_OWNER = ""
CAS_LOCK = threading.RLock()
CAS_THROTTLE = {"last": 0.0, "count": 0, "cooldown_until": 0.0}
CAS_MIN_INTERVAL = 8
CAS_MAX_TRIES = 3  # Local stop, not a claim about the school's lockout threshold.
CAS_COOLDOWN = 600
AI = ChatbotClient()


def _clear_cas():
    global CAS, AI, CAS_OWNER
    PERSONAL.set_session(None)
    if CAS is not None:
        CAS.s.close()
    CAS = None
    CAS_OWNER = ""
    AI = ChatbotClient()
    SESSION_STORE.clear("cas")
    SESSION_STORE.clear("ai")


def _restore_saved_cas():
    global CAS, CAS_OWNER
    data = SESSION_STORE.get("cas") or {}
    # Unscoped legacy entries cannot be attributed to the user at this desk.
    if (not isinstance(data, dict) or not core.is_authenticated or not core.STUDENT_NUMBER
            or data.get("owner") != core.STUDENT_NUMBER):
        return
    if data.get("cookies"):
        client = CasClient()
        SESSION_STORE.restore_cookies(client.s.cookies, data["cookies"])
        if client.s.cookies:
            client.phase = "restored"  # Restored cookies are not evidence of a working service.
            CAS = client
            CAS_OWNER = str(data.get("owner") or "")


_restore_saved_cas()


def _cas_status():
    with CAS_LOCK:
        state = CAS.status() if CAS else {"state": "idle", "loggedIn": False, "flow": ""}
        state["cooldownLeft"] = max(0, math.ceil(CAS_THROTTLE["cooldown_until"] - time.monotonic()))
        return state


def _cas_action(path, payload):
    global CAS, CAS_OWNER
    with CAS_LOCK:
        if not core.is_authenticated:
            return {"state": "error", "message": "请先登录教务。"}
        now = time.monotonic()
        status = _cas_status()
        if payload.get("flow", "") != status["flow"]:
            return {**status, "message": "认证页面已变化，已刷新状态，未提交。"}
        if path == "/api/cas/reset":
            _clear_cas()
            return {**_cas_status(), "message": "已清除本机学工和 AI 会话。"}
        if path == "/api/cas/check" and CAS:
            result = CAS.check()
        elif status["cooldownLeft"]:
            return {**status, "message": "本机保护已启用，请等待冷却结束。"}
        elif path == "/api/cas/login":
            if CAS is not None and CAS.phase != "error":
                return {**status, "message": "已有认证流程，未重复提交密码。"}
            username = str(payload.get("username") or "").strip()
            password = payload.get("password")
            if not username or not isinstance(password, str) or not password:
                return {**status, "message": "请填写学号和密码。"}
            if core.STUDENT_NUMBER and username != core.STUDENT_NUMBER:
                return {**status, "message": "请使用与当前教务会话相同的学号。"}
            if now - CAS_THROTTLE["last"] < CAS_MIN_INTERVAL:
                return {**status, "message": "两次操作过近，已阻止重复登录。"}
            CAS_THROTTLE["last"] = now
            _clear_cas()
            CAS = CasClient()
            result = CAS.start(username, password)
            if result["state"] == "error" and CAS.trace.get("stage") == "password":
                CAS_THROTTLE["count"] += 1
        elif CAS and path == "/api/cas/sms":
            result = CAS.send_sms(payload.get("method"))
        elif CAS and path == "/api/cas/verify":
            issued = CAS.sent
            result = CAS.verify_code(payload.get("code"), payload.get("challenge"))
            if issued and not CAS.sent and CAS.trace.get("mfaResult") == "rejected":
                CAS_THROTTLE["count"] += 1
        else:
            return {**status, "message": "请先在当前页面登录。"}
        if CAS.phase == "ok" and result.get("loggedIn"):
            CAS_OWNER = str(core.STUDENT_NUMBER or "")
            PERSONAL.set_session(CAS, str(core.STUDENT_NUMBER or ""))
            CAS_THROTTLE["count"] = 0
            if core.STUDENT_NUMBER:
                SESSION_STORE.set("cas", {
                    "owner": core.STUDENT_NUMBER,
                    "cookies": SESSION_STORE.dump_cookies(CAS.s.cookies),
                    "savedAt": int(time.time()),
                })
        if CAS_THROTTLE["count"] >= CAS_MAX_TRIES:
            CAS_THROTTLE.update(count=0, cooldown_until=time.monotonic() + CAS_COOLDOWN)
        # Never log the request, response body, exception text, user ID, URLs or flow handles.
        SERVICE._log_business("一站通 · %s · %s" % (CAS.phase, CAS.trace.get("stage", "idle")))
        return {**_cas_status(), "message": result.get("message", "")}


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "JWXTWebUI/0.1"

    def parse_request(self):
        if not super().parse_request():
            return False
        # The account is shared within this process. Only accept the local UI.
        host = self.headers.get("Host", "").lower()
        port = self.server.server_port
        origin = self.headers.get("Origin")
        if (host not in {f"127.0.0.1:{port}", f"localhost:{port}"}
                or (origin is not None and origin != f"http://{host}")
                or (self.command == "POST" and origin is None)
                or (self.path.startswith("/api/") and self.headers.get("Sec-Fetch-Site") == "cross-site")):
            self.send_error(HTTPStatus.FORBIDDEN)
            return False
        return True

    def end_headers(self):
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self._handle_api_get(parsed)
            return
        self._serve_static(parsed.path)

    def do_POST(self):
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        self._handle_api_post(parsed)

    def log_message(self, format, *args):
        return

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if not 0 <= length <= 4 * 1024 * 1024:
            raise ValueError("请求长度超出允许范围")
        raw = self.rfile.read(length) if length else b"{}"
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("请求需要 JSON 对象")
        return payload

    def _write_json(self, data, status=HTTPStatus.OK):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            # A cancelled read no longer has a client to receive an error response.
            self.close_connection = True

    def _disconnected(self):
        # Only called after the request body has been consumed. Do not read
        # another request, or continue a multi-step lookup after cancellation.
        try:
            ready = select.select([self.connection], [], [], 0)[0]
            return bool(ready) and not self.connection.recv(1, socket.MSG_PEEK)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return True
        except (AttributeError, OSError, TypeError, ValueError):
            return False

    def _read_result(self, path, reader, **params):
        if "X-Smart-Mode" in self.headers or "X-Smart-Session" in self.headers:
            result = SERVICE.smart_read(
                path, self.headers.get("X-Smart-Mode", ""), self.headers.get("X-Smart-Session", ""),
                self.headers.get("X-Smart-Scan", ""), self._disconnected, **params,
            )
        else:
            result = reader(**params)
        self._write_json(result)

    def _handle_api_get(self, parsed):
        try:
            query = parse_qs(parsed.query)
            if parsed.path in {"/api/campus", "/api/campus/status"}:
                self._write_json(CAMPUS.snapshot(brief=parsed.path.endswith("/status")))
                return
            if parsed.path == "/api/campus/saved":
                self._write_json(CAMPUS.saved())
                return
            if parsed.path in {"/api/handbooks", "/api/handbooks/pdf"}:
                try:
                    if parsed.path == "/api/handbooks":
                        self._write_json(HANDBOOKS.list(refresh=query.get("refresh") == ["1"]))
                    else:
                        keys = query.get("id", [])
                        if len(keys) != 1 or not keys[0].isascii() or not keys[0].isdigit() or len(keys[0]) > 12:
                            self._write_json({"error": "请选择有效的手册。"}, 400)
                            return
                        pdf = HANDBOOKS.get_pdf(keys[0])
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", "application/pdf")
                        self.send_header("Content-Disposition", 'attachment; filename="zjnu-' + keys[0] + '.pdf"')
                        self.send_header("Content-Length", str(len(pdf)))
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.end_headers()
                        self.wfile.write(pdf)
                except HandbookError as exc:
                    self._write_json({"error": str(exc), "code": "handbook_error"}, 503)
                return
            if parsed.path in {"/api/plan-files", "/api/plan-files/detail"}:
                try:
                    if parsed.path == "/api/plan-files":
                        self._write_json(PLAN_FILES.list(refresh=query.get("refresh") == ["1"]))
                    else:
                        keys = query.get("id", [])
                        if len(keys) != 1:
                            self._write_json({"error": "请选择有效的文件。"}, 400)
                            return
                        self._write_json(PLAN_FILES.detail(keys[0]))
                except PlanFileError as exc:
                    self._write_json({"error": str(exc), "code": "plan_file_error"}, 503)
                return
            if parsed.path == "/api/affairs/personal/catalog":
                self._write_json(PERSONAL.catalog())
                return
            if parsed.path == "/api/affairs/personal":
                if not core.is_authenticated:
                    self._write_json({"error": "尚未登录教务，无法读取学工个人数据", "code": "unauthorized"}, 401)
                    return
                with CAS_LOCK:
                    cas = CAS
                    owner = str(core.STUDENT_NUMBER or "")
                    generation = SERVICE._smart_session
                    if cas and cas.phase == "ok" and (not owner or owner != CAS_OWNER):
                        self._write_json({"error": "请重新确认当前账号的统一认证状态。"}, 409)
                        return
                force = query.get("refresh", ["0"])[0] == "1"
                # 网络读取在 CAS_LOCK 之外进行，避免慢接口阻塞其它功能。
                report = PERSONAL.read_all(force=force, session=cas, owner=owner)
                with CAS_LOCK:
                    if (cas is not CAS or not core.is_authenticated or generation != SERVICE._smart_session
                            or owner != str(core.STUDENT_NUMBER or "")):
                        self._write_json({"error": "账号或会话已变化，学工记录已丢弃。"}, 409)
                        return
                    self._write_json(report)
                return
            if parsed.path == "/api/affairs":
                try:
                    self._write_json(AFFAIRS.list(refresh=query.get("refresh") == ["1"]))
                except AffairsError as exc:
                    self._write_json({"error": str(exc), "code": "affairs_error"}, 503)
                return
            if parsed.path == "/api/awards/auto-profile":
                if not core.is_authenticated:
                    self._write_json({"error": "请先登录教务，自动填充需要读取你的学业数据", "code": "unauthorized"}, 401)
                    return
                self._read_result(parsed.path, SERVICE.awards_auto_profile)
                return
            if parsed.path == "/api/cas/status":
                self._write_json(_cas_status() if core.is_authenticated else {"state": "idle", "loggedIn": False})
                return
            if parsed.path == "/api/yzt-ai-apps":
                self._write_json(YZT_AI.catalog(refresh=query.get("refresh", ["0"])[0] == "1"))
                return
            if parsed.path == "/api/ai/status":
                with CAS_LOCK:
                    phase = CAS.phase if core.is_authenticated and CAS else "idle"
                    self._write_json({"loggedIn": bool(core.is_authenticated and AI.token),
                                      "hasCas": phase in ("ok", "pending"),
                                      "configured": AI.configured,
                                      "casState": phase, "chatVersion": 2})
                return
            if parsed.path == "/api/ehall/catalog":
                self._write_json(EHALL.catalog(refresh=query.get("refresh", ["0"])[0] == "1"))
                return
            if parsed.path == "/api/form-profile":
                self._read_result(parsed.path, SERVICE.form_profile)
                return
            if parsed.path == "/api/awards":
                self._write_json(awards_rules.snapshot())
                return
            if parsed.path == "/api/my-plan":
                self._read_result(parsed.path, SERVICE.my_plan)
                return
            if parsed.path == "/api/bootstrap":
                self._write_json(SERVICE.bootstrap())
                return
            if parsed.path == "/api/grades":
                self._read_result(parsed.path, SERVICE.fetch_grades, refresh=query.get("refresh", ["0"])[0] == "1")
                return
            if parsed.path == "/api/term-timetable":
                self._read_result(
                    parsed.path, SERVICE.fetch_term_timetable,
                    year=query.get("year", [""])[0], term=query.get("term", [""])[0],
                    refresh=query.get("refresh", ["0"])[0] == "1",
                )
                return
            if parsed.path == "/api/exams":
                self._write_json(SERVICE.fetch_exams(
                    query.get("year", [""])[0], query.get("term", [""])[0],
                    refresh=query.get("refresh", ["0"])[0] == "1"))
                return
            if parsed.path == "/api/categories":
                refresh = query.get("refresh", ["0"])[0] == "1"
                self._write_json(SERVICE.fetch_categories(refresh=refresh))
                return
            if parsed.path == "/api/courses":
                category_id = int(query.get("category_id", ["0"])[0])
                page = int(query.get("page", ["1"])[0])
                self._write_json(SERVICE.fetch_courses(category_id, page))
                return
            if parsed.path == "/api/classes":
                category_id = int(query.get("category_id", ["0"])[0])
                kch_id = str(query.get("kch_id", [""])[0])
                refresh = query.get("refresh", ["0"])[0] == "1"
                self._read_result(parsed.path, SERVICE.fetch_classes, category_id=category_id,
                                  kch_id=kch_id, refresh=refresh)
                return
            if parsed.path == "/api/course-detail":
                kch_id = str(query.get("kch_id", [""])[0])
                self._write_json(SERVICE.fetch_course_detail(kch_id))
                return
            if parsed.path == "/api/teacher-detail":
                jgh_id = str(query.get("jgh_id", [""])[0])
                kch_id = str(query.get("kch_id", [""])[0])
                self._write_json(SERVICE.fetch_teacher_detail(jgh_id, kch_id))
                return
            if parsed.path == "/api/course-filter-options":
                option_type = str(query.get("type", [""])[0])
                page = int(query.get("page", ["1"])[0])
                search_query = str(query.get("q", [""])[0])
                parent = {"collegeId": query.get("college_id", [""])[0]}
                self._write_json(
                    SERVICE.fetch_filter_options(
                        option_type, page, search_query, parent
                    )
                )
                return
            if parsed.path == "/api/timetable":
                refresh = query.get("refresh", ["0"])[0] == "1"
                self._read_result(parsed.path, SERVICE.timetable_for_display, refresh=refresh)
                return
            if parsed.path == "/api/academic-gpa-detail":
                self._write_json(SERVICE.fetch_academic_gpa_detail())
                return
            if parsed.path == "/api/academic-course-detail":
                kch_id = str(query.get("kch_id", [""])[0])
                self._write_json(SERVICE.fetch_academic_course_basic_info(kch_id))
                return
            if parsed.path == "/api/academic-status":
                refresh = query.get("refresh", ["0"])[0] == "1"
                tree_only = query.get("tree_only", ["1"])[0] != "0"
                self._read_result(parsed.path, SERVICE.fetch_academic_status,
                                  refresh=refresh, tree_only=tree_only)
                return
            if parsed.path == "/api/academic-node-courses":
                node_id = str(query.get("node_id", [""])[0])
                refresh = query.get("refresh", ["0"])[0] == "1"
                self._write_json(
                    SERVICE.fetch_academic_node_courses(node_id, refresh=refresh)
                )
                return
            if parsed.path == "/api/tree/state":
                self._write_json(SERVICE.tree_state())
                return
            if parsed.path == "/api/logs":
                since = int(query.get("since", ["0"])[0])
                self._write_json(SERVICE.get_logs(since))
                return
            if parsed.path == "/api/logs/stream":
                self._stream_logs()
                return
            if parsed.path == "/api/events":
                self._stream_events()
                return
            if parsed.path == "/api/settings":
                self._write_json(SERVICE.get_settings())
                return
            if parsed.path == "/api/grab/tasks":
                self._write_json(SERVICE.list_grab_tasks())
                return
            if parsed.path == "/api/schedule/state":
                self._write_json(SERVICE.schedule_state())
                return
            if parsed.path == "/api/schedule/plans":
                self._write_json(SERVICE.schedule_plan_page(
                    query.get("planId", [""])[0], int(query.get("offset", ["0"])[0])
                ))
                return
            self.send_error(HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._write_api_error(exc)

    def _handle_api_post(self, parsed):
        try:
            payload = self._read_json()
            if parsed.path == "/api/ai/chat":
                message = str(payload.get("message") or "").strip()
                conv = str(payload.get("conversationId") or "")
                if not message:
                    self._write_json({"state": "error", "reply": "", "message": "请输入内容。"}, 400); return
                with CAS_LOCK:
                    if not core.is_authenticated:
                        self._write_json({"state": "need_login", "message": "请先登录教务。"})
                        return
                    client = AI
                    owner = core.STUDENT_NUMBER
                    generation = SERVICE._smart_session
                    if not client.token:
                        if not client.configured:
                            self._write_json({"state": "error", "code": "ai_unconfigured",
                                              "message": "本机未配置校方 AI 接口，请使用学校 AI 官网。问题未发送。"})
                            return
                        if not CAS or CAS.phase not in ("ok", "pending"):
                            self._write_json({"state": "need_login", "code": "cas_required",
                                              "message": "请先到信息中心确认统一认证状态，问题尚未发送。"})
                            return
                        if not client.obtain_token(CAS):
                            self._write_json({"state": "error", "code": "ai_connect",
                                              "message": "未能连接学校 AI。请先检查信息中心的认证状态，问题尚未发送。"})
                            return
                result = client.chat(message, conv)
                with CAS_LOCK:
                    if (client is not AI or not core.is_authenticated or owner != core.STUDENT_NUMBER
                            or generation != SERVICE._smart_session):
                        self._write_json({"state": "need_login", "code": "account_changed",
                                          "message": "当前账号或认证已变化，已丢弃上一次的回复。"})
                        return
                    self._write_json(result)
                return
            if parsed.path == "/api/assistant/chat":
                message = str(payload.get("message") or "").strip()
                authed = bool(core.is_authenticated)
                summary = None
                if authed:
                    try:
                        summary = (SERVICE.fetch_academic_status(refresh=False, tree_only=True) or {}).get("summary") or {}
                    except Exception:
                        summary = None
                try:
                    catalog = EHALL.catalog()
                except Exception:
                    catalog = None
                self._write_json(assistant_rules.answer(message, authed=authed, summary=summary, catalog=catalog, dates=CAMPUS_DATES))
                return
            if parsed.path in {"/api/cas/login", "/api/cas/sms", "/api/cas/verify",
                               "/api/cas/check", "/api/cas/reset"}:
                try:
                    result = _cas_action(parsed.path, payload)
                except Exception:
                    result = {**_cas_status(), "message": "认证结果未确认，请先检查状态，请勿重复提交。"}
                self._write_json(result)
                return
            if parsed.path == "/api/awards/mine":
                if payload:
                    self._write_json({"error": "只能核对当前登录账号，无需填写其他信息。"}, 400)
                    return
                with SERVICE.lock:
                    if not core.is_authenticated or not core.STUDENT_NUMBER:
                        self._write_json({"error": "请先登录教务。"}, 401)
                        return
                    owner = str(core.STUDENT_NUMBER)
                    session = SERVICE._smart_session
                feed = AFFAIRS.list()
                report = award_lookup.lookup(owner, feed["groups"])
                with SERVICE.lock:
                    if not core.is_authenticated or owner != str(core.STUDENT_NUMBER) or session != SERVICE._smart_session:
                        self._write_json({"error": "账号已变化，核对结果已丢弃。"}, 409)
                        return
                    self._write_json({**report, "warning": feed["warning"]})
                return
            if parsed.path == "/api/awards/evaluate":
                self._write_json(awards_rules.evaluate(payload))
                return
            if parsed.path == "/api/campus/refresh":
                if payload:
                    self._write_json({"error": "同步范围仅限内置的学校公开栏目。"}, 400)
                    return
                self._write_json(CAMPUS.snapshot(force=True))
                return
            if parsed.path == "/api/campus/saved":
                try:
                    self._write_json(CAMPUS.save_item(payload.get("id"), payload.get("revision")))
                except ValueError:
                    self._write_json({"error": "请刷新后再收藏有效事项。"}, 400)
                except OSError:
                    self._write_json({"error": "收藏无法保存，请检查本机存储。"}, 503)
                return
            if parsed.path == "/api/login":
                with CAS_LOCK:
                    result = SERVICE.login(payload)
                    if result.get("ok"):
                        # 同一账号重新登录教务时保留已确认的门户会话；换号才清除。
                        same = bool(CAS is not None and CAS_OWNER
                                    and CAS_OWNER == str(core.STUDENT_NUMBER or ""))
                        if not same:
                            _clear_cas()
                self._write_json(result)
                return
            if parsed.path == "/api/logout":
                with CAS_LOCK:
                    result = SERVICE.logout()
                    _clear_cas()
                self._write_json(result)
                return
            if parsed.path == "/api/login/cookie":
                with CAS_LOCK:
                    result = SERVICE.login_with_cookie(payload)
                    if result.get("ok"):
                        _clear_cas()
                self._write_json(result)
                return
            if parsed.path == "/api/settings":
                self._write_json(SERVICE.update_settings(payload))
                return
            if parsed.path == "/api/courses/search":
                category_id = int(payload.get("categoryId", 0))
                page = int(payload.get("page", 1))
                filters = payload.get("filters") or {}
                self._read_result(parsed.path, SERVICE.search_courses,
                                  category_id=category_id, page=page, filters=filters)
                return
            if parsed.path == "/api/choose":
                self._write_json(SERVICE.choose_class(payload))
                return
            if parsed.path == "/api/withdraw":
                self._write_json(SERVICE.withdraw_class(payload))
                return
            if parsed.path == "/api/logs/clear":
                self._write_json(SERVICE.clear_logs())
                return
            if parsed.path == "/api/grab/preview":
                self._write_json(SERVICE.preview_grab(payload))
                return
            if parsed.path == "/api/grab/load-missing":
                self._write_json(SERVICE.load_missing(payload))
                return
            if parsed.path == "/api/grab/tasks":
                self._write_json(SERVICE.create_grab_task(payload))
                return
            if parsed.path == "/api/grab/tasks/stop":
                self._write_json(SERVICE.stop_grab_task(payload))
                return
            if parsed.path == "/api/grab/tasks/start":
                self._write_json(SERVICE.start_grab_task(payload))
                return
            if parsed.path == "/api/schedule/candidates":
                self._write_json(SERVICE.add_schedule_candidates(payload))
                return
            if parsed.path == "/api/schedule/candidates/remove":
                self._write_json(SERVICE.remove_schedule_candidates(payload))
                return
            if parsed.path == "/api/schedule/candidates/update":
                self._write_json(SERVICE.update_schedule_candidate(payload))
                return
            if parsed.path == "/api/schedule/candidates/clear":
                self._write_json(SERVICE.clear_schedule_candidates())
                return
            if parsed.path == "/api/schedule/load":
                self._write_json(SERVICE.load_schedule_classes(payload))
                return
            if parsed.path == "/api/schedule/rules":
                self._write_json(SERVICE.update_schedule_rules(payload))
                return
            if parsed.path == "/api/schedule/solve":
                self._write_json(SERVICE.solve_schedule(payload))
                return
            if parsed.path == "/api/schedule/execute":
                self._write_json(SERVICE.execute_schedule(payload))
                return
            self.send_error(HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._write_api_error(exc)

    def _write_api_error(self, exc):
        if isinstance(exc, SmartPreflightError):
            self._write_json({"error": str(exc), "code": "smart_preflight"}, status=HTTPStatus.BAD_REQUEST)
            return
        if isinstance(exc, SmartReadError):
            self._write_json({"error": str(exc), "code": exc.code}, status=exc.status)
            return
        if isinstance(exc, core.SessionExpiredError):
            self._write_json(
                {"error": str(exc), "code": "session_expired"},
                status=HTTPStatus.UNAUTHORIZED,
            )
            return
        if isinstance(exc, PermissionError):
            self._write_json(
                {"error": str(exc), "code": "unauthorized"},
                status=HTTPStatus.UNAUTHORIZED,
            )
            return
        if isinstance(exc, core.JwxtError):
            self._write_json(
                {"error": str(exc), "code": "jwxt_error"},
                status=HTTPStatus.BAD_GATEWAY,
            )
            return
        self._write_json({"error": str(exc)}, status=HTTPStatus.BAD_REQUEST)

    def _serve_static(self, path: str):
        rel = path.lstrip("/") or "index.html"
        target = (STATIC_DIR / rel).resolve()
        if not target.is_relative_to(STATIC_DIR.resolve()) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        content_type = "text/plain; charset=utf-8"
        if target.suffix == ".html":
            content_type = "text/html; charset=utf-8"
        elif target.suffix == ".css":
            content_type = "text/css; charset=utf-8"
        elif target.suffix in {".js", ".mjs"}:
            content_type = "application/javascript; charset=utf-8"
        elif target.suffix == ".png":
            content_type = "image/png"
        elif target.suffix == ".wasm":
            content_type = "application/wasm"
        elif target.suffix == ".ttf":
            content_type = "font/ttf"
        elif target.suffix == ".woff2":
            content_type = "font/woff2"
        body = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _stream_logs(self):
        subscriber, snapshot = SERVICE.subscribe_logs()
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            for entry in snapshot:
                self._write_sse("log", entry)
            self._write_sse("ready", {"ok": True})
            while True:
                try:
                    entry = subscriber.get(timeout=15)
                    self._write_sse("log", entry)
                except queue.Empty:
                    self._write_sse("ping", {"ts": int(time.time())})
        except ConnectionError:
            return
        finally:
            SERVICE.unsubscribe_logs(subscriber)

    def _stream_events(self):
        subscriber, snapshot = SERVICE.subscribe_events()
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            self._write_sse("snapshot", snapshot)
            self._write_sse("ready", {"ok": True})
            while True:
                try:
                    entry = subscriber.get(timeout=15)
                    self._write_sse(entry["type"], entry["payload"])
                except queue.Empty:
                    self._write_sse("ping", {"ts": int(time.time())})
        except ConnectionError:
            return
        finally:
            SERVICE.unsubscribe_events(subscriber)

    def _write_sse(self, event: str, data):
        body = (
            f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode(
                "utf-8"
            )
        )
        self.wfile.write(body)
        self.wfile.flush()


def main():
    server = ThreadingHTTPServer((HOST, PORT), RequestHandler)
    print(f"Web UI running at http://{HOST}:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
