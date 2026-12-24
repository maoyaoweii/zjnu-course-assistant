"""公网只读查询服务：仅暴露 awards / affairs 三个只读接口，不含任何登录/写接口。

与本地完整版 server.py 完全隔离；server.py 的 localhost 限制保持不变。
部署：systemd 常驻 127.0.0.1:8877，由 nginx 反代到 /query/。
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jwxt.web import awards as awards_rules
from jwxt.web.affairs import AffairsError, AffairsStore
from jwxt.web.affairs_personal import PersonalStore
from jwxt.web.ehall_catalog import EhallCatalog

AFFAIRS = AffairsStore()
PERSONAL = PersonalStore()
EHALL = EhallCatalog()
HOST, PORT = "127.0.0.1", 8877


class Handler(BaseHTTPRequestHandler):
    server_version = "ZJNUQuery/1.0"

    def _json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        if parsed.path == "/api/awards":
            self._json(awards_rules.snapshot())
            return
        if parsed.path == "/api/ehall/catalog":
            self._json(EHALL.catalog(refresh=query.get("refresh") == ["1"]))
            return
        if parsed.path == "/api/affairs/catalog":
            self._json(PERSONAL.catalog())
            return
        if parsed.path == "/api/affairs":
            try:
                self._json(AFFAIRS.list(refresh=query.get("refresh") == ["1"]))
            except AffairsError as exc:
                self._json({"error": str(exc), "code": "affairs_error"}, 503)
            return
        self._json({"error": "not found"}, 404)

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/awards/evaluate":
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
                if not 0 <= length <= 256 * 1024:
                    self._json({"error": "请求过大"}, 400); return
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                if not isinstance(payload, dict):
                    self._json({"error": "payload must be object"}, 400); return
                self._json(awards_rules.evaluate(payload))
            except (ValueError, json.JSONDecodeError):
                self._json({"error": "invalid json"}, 400)
            return
        self._json({"error": "not found"}, 404)

    def log_message(self, *a):
        return


def main():
    with ThreadingHTTPServer((HOST, PORT), Handler) as httpd:
        httpd.serve_forever()


if __name__ == "__main__":
    main()
