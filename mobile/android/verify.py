"""Run the APK's actual Python code on the host, isolated from site-packages and external networks."""

import contextlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def offline(event, args):
    if event == "socket.connect" and args[1][0] != "127.0.0.1":
        raise RuntimeError("External network disabled")
    if event == "socket.getaddrinfo" and args[0] != "127.0.0.1":
        raise RuntimeError("External DNS disabled")


def check(apk):
    sys.addaudithook(offline)
    with zipfile.ZipFile(apk) as app:
        dex = app.read("classes.dex")
        for name in (b"MainActivity", b"WatchLease", b"WatchService", b"CampusLinks"):
            assert b"cn/local/zjnu/assistant/" + name + b";" in dex
        assert b"zjnu-watch-timeout" in dex and b"ZjnuWatch" in dex
        assert b"ZJNU_CAMPUS_DIR" in dex
        for abi in ("arm64-v8a", "x86_64"):
            assert f"lib/{abi}/libpython3.14.so" in app.namelist()
        cfg = json.loads(app.read("assets/chaquopy/build.json"))
        assert cfg["python_version"] == "3.14" and "jwxt" in cfg["extract_packages"]
        with zipfile.ZipFile(io.BytesIO(app.read("assets/chaquopy/stdlib-common.imy"))) as stdlib:
            for dependency in ("urllib/robotparser.py", "html/parser.py"):
                assert dependency in stdlib.namelist(), "Missing Android Python dependency: " + dependency
        code = zipfile.ZipFile(io.BytesIO(app.read("assets/chaquopy/app.imy")))
        for name in app.namelist() + code.namelist():
            assert not name.endswith((".jks", ".keystore", ".p12", ".dpapi", ".har", ".pyd", ".pem.key", ".key"))
            assert ".jwxt_credentials" not in name
        assert "jwxt/web/handbook.py" in code.namelist(), "Handbook service missing"
        assert "jwxt/web/smart_read.py" in code.namelist(), "Smart query service missing"
        for module in ("campus", "campus_data", "campus_source", "campus_growth"):
            assert f"jwxt/web/{module}.py" in code.namelist(), "Missing campus service: " + module
        scripts = [name for name in code.namelist()
                   if name.startswith("jwxt/web/static/assets/") and name.endswith((".js", ".mjs"))]
        for marker in (b"ZjnuWatch", b"zjnu-watch-timeout"):
            assert any(marker in code.read(name) for name in scripts), "Missing watch UI. Rebuild with bun run build."
        assert any(b"/api/campus" in code.read(name) for name in scripts), "Missing campus UI. Rebuild with bun run build."
        kernels = list((ROOT / "jwxt/web/static/assets").glob("planner-*.wasm"))
        assert len(kernels) == 1, "Missing or ambiguous WebAssembly planner"
        for source in (ROOT / "jwxt/web/static/assets").iterdir():
            if source.is_file():
                assert source.relative_to(ROOT).as_posix() in code.namelist(), "Missing asset: " + source.name
        for name in code.namelist():
            if name.startswith("jwxt/") and not name.endswith("/"):
                assert code.read(name) == (ROOT / name).read_bytes(), "Stale package: " + name
        assert code.read("android_server.py") == (HERE / "src/main/python/android_server.py").read_bytes()
    with tempfile.TemporaryDirectory(dir=apk.parents[4]) as tmp:
        code.extractall(tmp)
        sys.path.insert(0, tmp)
        os.environ["ZJNU_HANDBOOK_DIR"] = str(Path(tmp) / "handbooks")
        os.environ["ZJNU_CAMPUS_DIR"] = str(Path(tmp) / "campus")
        os.environ["ZJNU_CAMPUS_OFFLINE"] = "1"
        import android_server
        import jwxt.web.handbook
        import certifi
        import ssl
        ssl.create_default_context(cafile=certifi.where())
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen()
            preferred = occupied.getsockname()[1]
            address = android_server.start(preferred)
            assert address == android_server.start()
            port, token = address.split(":")
            port = int(port)
            assert port != preferred and len(token) == 64
        headers = {"Cookie": "ZJNU_APP=" + token}

        def get(url, extra=None, status=200, method="GET", body=None):
            with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=4)) as connection:
                connection.request(method, url, body=body, headers=headers if extra is None else extra)
                response = connection.getresponse()
                assert response.status == status, (url, response.status)
                policy = response.getheader("Content-Security-Policy")
                assert "script-src 'self' 'wasm-unsafe-eval';" in policy
                assert "'unsafe-eval'" not in policy
                if status == 200 and url.endswith((".js", ".mjs", ".wasm")):
                    mime = "application/wasm" if url.endswith(".wasm") else "application/javascript"
                    assert response.headers.get_content_type() == mime, (url, mime)
                return response.read()

        try:
            get("/", {}, 403)
            get("/api/bootstrap", {"Cookie": "ZJNU_APP=bad"}, 403)
            get("/api/bootstrap", headers | {"Origin": "https://example.invalid"}, 403)
            get("/api/bootstrap", headers | {"Host": f"localhost:{port}"}, 403)
            get("/api/bootstrap", headers, 403, "POST")
            get("/../server.py", headers, 404)
            bootstrap = json.loads(get("/api/bootstrap"))
            assert not bootstrap["authenticated"] and not bootstrap["savedCredentials"]["available"]
            get("/api/campus", {}, 403)
            get("/api/campus/refresh", headers, 403, "POST")
            catalog = json.loads(get("/api/campus"))
            assert catalog["sources"] and catalog["items"] and not catalog["refreshing"]
            assert any(item["files"] for item in catalog["items"])
            assert any(item["events"] for item in catalog["items"])
            local = headers | {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json"}
            updated = json.loads(get("/api/campus/refresh", local, method="POST"))
            assert not updated["refreshing"] and updated["items"] == catalog["items"]
            assert not json.loads(get("/api/campus/status"))["refreshing"]
            saved = "/api/campus/saved"
            get(saved, {}, 403)
            assert not json.loads(get(saved))
            first = catalog["items"][0]
            for revision in (first["revision"], 0):
                body = json.dumps({"id": first["id"], "revision": revision})
                expected = {first["id"]: revision} if revision else {}
                assert json.loads(get(saved, local, method="POST", body=body)) == expected
                assert json.loads(get(saved)) == expected
                assert (Path(tmp) / "campus/saved-v1.json").is_file()
            assert not json.loads(get("/api/bootstrap"))["authenticated"]
            print("APK campus catalogue, offline index, timeline, saved items and access controls verified.")
            page = get("/").decode()
            assets = re.findall(r'(?:src|href)="\.(\/assets\/[^"]+)"', page)
            assert assets and all(get(item) for item in assets)
            kernel = "/assets/" + kernels[0].name
            get(kernel, {}, 403)
            wasm = get(kernel)
            assert wasm.startswith(b"\0asm\x01\0\0\0")
            assert wasm == (ROOT / "frontend/src/features/smart/planner.wasm").read_bytes()
            print("APK static assets, WebAssembly, TLS trust store, offline bootstrap and access controls verified.")
        finally:
            android_server._server.shutdown()
            android_server._server.server_close()


if __name__ == "__main__":
    assert sys.flags.isolated and sys.flags.no_site and __debug__
    check(Path(sys.argv[1]).resolve())
