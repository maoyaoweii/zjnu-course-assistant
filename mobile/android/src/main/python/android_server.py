"""One in-process server. No externally routable listener or persistent credentials."""

from http.cookies import CookieError, SimpleCookie
from http.server import ThreadingHTTPServer
import secrets
import threading

from jwxt.web.server import RequestHandler

_lock = threading.Lock()
_server = None
_token = secrets.token_hex(32)


class PrivateHandler(RequestHandler):
    def parse_request(self):
        if not super().parse_request():
            return False
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get("ZJNU_APP")
        except CookieError:
            cookie = None
        if (self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}"
                or not cookie or not secrets.compare_digest(cookie.value.encode(), _token.encode())):
            self.send_error(403)
            return False
        return True

    def end_headers(self):
        # Only the packaged WebAssembly optimizer needs dynamic compilation.
        # Keep eval/Function and inline script execution blocked.
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                         "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
                         "font-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob:; frame-src 'self'; "
                         "object-src 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def log_message(self, *args):
        pass


class PrivateServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def server_bind(self):
        # Avoid a reverse DNS lookup for the loopback address.
        self.socket.bind(self.server_address)
        self.server_address = self.socket.getsockname()
        self.server_name, self.server_port = self.server_address


def start(preferred=0):
    global _server
    with _lock:
        if _server is None:
            # Preserve the installed calendar preferences by reusing the previous random port.
            # If occupied, choose a new port before handing any cookie to WebView.
            try:
                port = preferred if 1024 <= preferred <= 65535 else 0
                server = PrivateServer(("127.0.0.1", port), PrivateHandler)
            except OSError:
                server = PrivateServer(("127.0.0.1", 0), PrivateHandler)
            threading.Thread(target=server.serve_forever, daemon=True, name="ZJNU-Web").start()
            _server = server
        return f"{_server.server_port}:{_token}"
