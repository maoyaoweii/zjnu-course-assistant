"""Run one private loopback server for the lifetime of the window's stdin pipe."""

import os
import secrets
import socket
import sys
import threading
from http.cookies import CookieError, SimpleCookie
from http.server import ThreadingHTTPServer


def offline(event, _args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.gethostbyaddr",
                 "socket.gethostbyname", "socket.getnameinfo", "socket.sendto"}:
        raise RuntimeError("Network access is disabled during the desktop self-test")


if "--self-test" in sys.argv:
    os.environ["ZJNU_CAMPUS_OFFLINE"] = "1"
    sys.addaudithook(offline)

from jwxt.web.server import RequestHandler, SERVICE

TOKEN = secrets.token_hex(32)


def close_status():
    # Avoid list_grab_tasks() here. It may refresh a timetable over the network.
    # Give short in-memory updates (e.g. scheduler ticks) a chance to finish.
    if not SERVICE.lock.acquire(timeout=0.05):
        return "busy"
    try:
        if any(t.get("status") in {"waiting", "running"} for t in SERVICE.grab_tasks.values()):
            return "tasks"
        return "idle"
    finally:
        SERVICE.lock.release()


class DesktopHandler(RequestHandler):
    def do_GET(self):
        if self.path == "/_desktop/close-status":
            self._write_json(close_status())
        else:
            super().do_GET()

    def end_headers(self):
        self.send_header("Content-Security-Policy",
                         "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'")
        super().end_headers()

    def parse_request(self):
        if not super().parse_request():
            return False
        try:
            token = SimpleCookie(self.headers.get("Cookie", "")).get("ZJNU_DESKTOP")
        except CookieError:
            token = None
        if not token or not secrets.compare_digest(token.value.encode(), TOKEN.encode()):
            self.send_error(403)
            return False
        return True


class PrivateServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def server_bind(self):
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        # Binding directly avoids HTTPServer's reverse DNS lookup.
        self.socket.bind(self.server_address)
        self.server_address = self.socket.getsockname()
        self.server_name, self.server_port = self.server_address


def main():
    with PrivateServer(("127.0.0.1", 0), DesktopHandler) as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True)
        thread.start()
        print(server.server_port, TOKEN, flush=True)
        try:
            sys.stdin.buffer.read(1)
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
