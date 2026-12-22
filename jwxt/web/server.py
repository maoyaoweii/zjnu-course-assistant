import json
import os
import queue
import select
import socket
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from jwxt import core
from jwxt.web.handbook import HandbookError, HandbookStore
from jwxt.web.service import JWXTWebService, SmartPreflightError
from jwxt.web.smart_read import SmartReadError


ROOT = Path(__file__).resolve().parents[2]
STATIC_DIR = Path(__file__).resolve().parent / "static"
HOST = "127.0.0.1"
PORT = 8765
SERVICE = JWXTWebService()
_HANDBOOK_BASE = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
HANDBOOKS = HandbookStore(os.environ.get("ZJNU_HANDBOOK_DIR") or Path(_HANDBOOK_BASE) / "ZJNUAssistant" / "handbooks")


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
                self._read_result(parsed.path, SERVICE.fetch_timetable, refresh=refresh)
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
            if parsed.path == "/api/login":
                self._write_json(SERVICE.login(payload))
                return
            if parsed.path == "/api/logout":
                self._write_json(SERVICE.logout())
                return
            if parsed.path == "/api/login/cookie":
                self._write_json(SERVICE.login_with_cookie(payload))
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
