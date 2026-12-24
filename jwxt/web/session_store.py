"""本机登录态持久化：把 cookie 存到用户目录，重启后免登录直接使用。

- 只保存会话 cookie / 令牌，**不保存密码**。
- 文件位置：%LOCALAPPDATA%\\ZJNUAssistant\\sessions.json（可用 ZJNU_SESSION_DIR 覆盖）。
- 仅供本机单用户使用；退出登录时应清掉对应条目。
"""
import json
import os
import time
from pathlib import Path


def _dir():
    override = os.environ.get("ZJNU_SESSION_DIR")
    if override:
        return Path(override)
    root = (os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_CACHE_HOME")
            or str(Path.home() / ".cache"))
    return Path(root) / "ZJNUAssistant"


class SessionStore:
    def __init__(self, path=None):
        self._path = Path(path) if path else _dir() / "sessions.json"

    def _read(self):
        try:
            data = json.loads(self._path.read_text("utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _write(self, data):
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
            os.replace(tmp, self._path)
            try:
                os.chmod(self._path, 0o600)
            except OSError:
                pass
        except OSError:
            pass

    def get(self, key):
        return self._read().get(key)

    def set(self, key, value):
        data = self._read()
        data[key] = value
        self._write(data)

    def clear(self, key=None):
        if key is None:
            self._write({})
        else:
            data = self._read()
            data.pop(key, None)
            self._write(data)

    @staticmethod
    def dump_cookies(jar):
        out = []
        try:
            for c in jar:
                out.append({"name": c.name, "value": c.value,
                            "domain": c.domain or "", "path": c.path or "/",
                            "secure": bool(c.secure), "expires": c.expires})
        except Exception:
            return []
        return out

    @staticmethod
    def restore_cookies(jar, items):
        for it in items or []:
            try:
                name = it.get("name")
                expires = it.get("expires")
                if not name or not it.get("domain") or (expires is not None and expires <= time.time()):
                    continue
                jar.set(name, it.get("value", ""), domain=it.get("domain", ""),
                        path=it.get("path", "/") or "/", secure=bool(it.get("secure", True)),
                        expires=expires)
            except Exception:
                continue
        return jar


SESSION_STORE = SessionStore()
