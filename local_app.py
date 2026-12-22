"""Windows helper. Only this checkout's server observes this checkout's stop file."""
import http.client
import os
import socket
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
STATE = ROOT / ".venv" / "jwxt-running"
HOST, PORT = "127.0.0.1", 8765
URL = f"http://{HOST}:{PORT}/"


def serve():
    from jwxt.web.server import RequestHandler, ThreadingHTTPServer

    class LocalHandler(RequestHandler):
        def end_headers(self):
            self.send_header("X-JWXT-Instance", str(os.getpid()))
            super().end_headers()

    class ManagedServer(ThreadingHTTPServer):
        allow_reuse_address = False

        def service_actions(self):
            if not STATE.exists():
                raise SystemExit

    with ManagedServer((HOST, PORT), LocalHandler) as httpd:
        STATE.write_text(str(os.getpid()), encoding="ascii")
        try:
            httpd.serve_forever(poll_interval=0.35)
        finally:
            STATE.unlink(missing_ok=True)


def running():
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind((HOST, PORT))
        except OSError:
            pass
        else:
            return False
    connection = http.client.HTTPConnection(HOST, PORT, timeout=3)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        if (response.status != 200 or not STATE.exists()
                or not response.getheader("Server", "").startswith("JWXTWebUI/")
                or response.getheader("X-JWXT-Instance") != STATE.read_text(encoding="ascii")):
            raise SystemExit("端口 8765 已有其他服务，请先核对端口。")
        response.read(64000)
        return True
    except ConnectionRefusedError:
        return False
    finally:
        connection.close()


def main(action):
    if action == "serve":
        return serve()
    if action == "stop":
        if not running():
            print("当前未运行。")
            return
        STATE.unlink(missing_ok=True)
        for _ in range(30):
            time.sleep(0.1)
            with socket.socket() as probe:
                probe.settimeout(0.15)
                if probe.connect_ex((HOST, PORT)) == 0:
                    continue
                print("本机选课服务已停止。")
                return
        raise SystemExit("尚未停止，请检查服务状态。")
    if action not in {"open", "start"}:
        raise SystemExit("Use open, start or stop.")
    if not running():
        with (ROOT / ".venv" / "startup.log").open("wb") as log:
            child = subprocess.Popen(
                [sys.executable, "-B", str(Path(__file__).resolve()), "serve"],
                cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        for _ in range(60):
            time.sleep(0.15)
            if running():
                break
            if child.poll() is not None:
                raise SystemExit("启动失败，请查看 .venv\\startup.log。")
        else:
            raise SystemExit("服务尚未就绪，请查看 .venv\\startup.log。")
    print(URL)
    if action == "open":
        os.startfile(URL)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "open")
