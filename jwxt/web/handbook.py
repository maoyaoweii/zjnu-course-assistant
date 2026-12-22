"""Public ZJNU course handbooks, independent of any student's JWXT session."""

import hashlib
import json
import os
import re
import stat
import tempfile
import threading
import time
import unicodedata
from datetime import date
from html.parser import HTMLParser
from pathlib import Path

import requests


_SITE = "https://jwc.zjnu.edu.cn"
_LIST = _SITE + "/xkgl/list.htm"
_ARTICLE = re.compile(r"/(20[0-9]{2})/([0-9]{2})([0-9]{2})/c4294a([0-9]{1,12})/page\.htm")
_ATTACHMENT = re.compile(r"/_upload/article/files/(?:[a-zA-Z0-9_-]{1,64}/){1,6}[a-zA-Z0-9_-]{1,128}\.pdf", re.I)
_TITLE = re.compile(r"(20[0-9]{2})[-—–~至](20[0-9]{2})学年第?([一二12])学期选课手册")
_ID = re.compile(r"[0-9]{1,12}")
_MAX_ITEMS = 8
_MAX_PAGE = 1024 * 1024
_MAX_PDF = 32 * 1024 * 1024
_TTL = 6 * 3600
_STALE = "教务处暂时无法连接，正在使用上次同步的手册。"
_RETRY = "有附件暂时无法获取，可稍后重试。"


class HandbookError(Exception):
    """Safe message intended for the local UI."""


def _link(raw, pattern):
    if not isinstance(raw, str):
        return ""
    path = raw.removeprefix(_SITE)
    return _SITE + path if pattern.fullmatch(path) else ""


class _Links(HTMLParser):
    def __init__(self, data):
        super().__init__()
        self.links = []
        self.href = ""
        self.feed(data.decode("utf-8", errors="replace"))
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            attrs = dict(attrs)
            self.href = attrs.get("href")
            self.title = attrs.get("title") or ""
            self.label = []

    def handle_data(self, data):
        if self.href:
            self.label.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            self.links.append((self.href, self.title, "".join(self.label)))
            self.href = ""


def _article(href, title):
    url = _link(href, _ARTICLE)
    if not url or not isinstance(title, str) or len(title) > 160:
        return None
    title = re.sub(r"\s+", "", unicodedata.normalize("NFKC", title))
    title = title.removesuffix(".pdf").strip("《》")
    match = _TITLE.fullmatch(title)
    if not match or int(match[2]) != int(match[1]) + 1:
        return None
    year, month, day, ident = _ARTICLE.fullmatch(url.removeprefix(_SITE)).groups()
    try:
        published = date(int(year), int(month), int(day)).isoformat()
    except ValueError:
        return None
    return {"id": ident, "url": url, "title": title, "published": published,
            "year": match[1], "term": "1" if match[3] in ("一", "1") else "2"}


def _directory(data):
    rows = {}
    for href, title, label in _Links(data).links:
        row = _article(href, title or label)
        if row:
            rows[row["id"]] = row
    if not rows:
        raise HandbookError("教务处选课栏目未找到可识别的学期手册。")
    ordered = sorted(rows.values(), key=lambda r: (r["year"], r["term"], r["published"], int(r["id"])), reverse=True)
    # Prefer the most recent revision for each term. Freshman guides are separate documents.
    by_term = {}
    for row in ordered:
        by_term.setdefault((row["year"], row["term"]), row)
    return list(by_term.values())[:_MAX_ITEMS]


def _attachment(row, data):
    unlabelled = set()
    for href, title, label in _Links(data).links:
        pdf = _link(href, _ATTACHMENT)
        if not pdf:
            continue
        for value in (label, title):
            named = _article(row["url"], value)
            if named and (row["year"], row["term"]) == (named["year"], named["term"]):
                return pdf
        if not (label.strip() or title.strip()):
            unlabelled.add(pdf)
    if len(unlabelled) == 1:
        return unlabelled.pop()
    raise HandbookError("未找到对应学期的官方 PDF 附件。")


def _is_pdf(data):
    return data.startswith(b"%PDF-") and b"%%EOF" in data[-1024:]


def _fetch(url, deadline):
    pdf = bool(_link(url, _ATTACHMENT))
    if url != _LIST and not _link(url, _ARTICLE) and not pdf:
        raise HandbookError("只允许读取教务处公开选课手册。")
    limit = _MAX_PDF if pdf else _MAX_PAGE
    for _ in range(2):
        left = deadline - time.monotonic()
        if left <= 0:
            break
        try:
            # No netrc credentials, ambient proxies, redirect targets or shared school cookies.
            with requests.Session() as session:
                session.trust_env = False
                with session.get(url, headers={"Accept-Encoding": "identity"}, stream=True,
                                 timeout=(min(3.5, left), min(6, left)), verify=True,
                                 allow_redirects=False) as reply:
                    if reply.status_code != 200 or reply.url != url:
                        raise HandbookError("教务处暂未提供该文件。")
                    length = reply.headers.get("Content-Length")
                    if length and (not re.fullmatch(r"[0-9]{1,10}", length) or int(length) > limit):
                        raise HandbookError("手册文件大小异常。")
                    if reply.headers.get("Content-Encoding", "identity").lower() != "identity":
                        raise HandbookError("手册文件编码异常。")
                    result = bytearray()
                    for chunk in reply.iter_content(65536):
                        if time.monotonic() > deadline or len(result) + len(chunk) > limit:
                            raise HandbookError("读取教务处手册超时或文件过大。")
                        result.extend(chunk)
                    if not result or (length and len(result) != int(length)) or (pdf and not _is_pdf(result)):
                        raise HandbookError("教务处返回的手册文件不完整。")
                    return bytes(result)
        except (requests.RequestException, OSError, ValueError):
            continue
    raise HandbookError("暂时无法获取教务处选课手册，请稍后重试。")


def _read_file(path, limit):
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            return b""
        with path.open("rb") as f:
            data = f.read(limit + 1)
        return data if len(data) == info.st_size else b""
    except OSError:
        return b""


def _write_file(path, content):
    pending = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".handbook-", delete=False) as f:
            pending = Path(f.name)
            f.write(content)
        os.replace(pending, path)
    except OSError as exc:
        raise HandbookError("无法保存手册，请检查本机存储空间和目录权限。") from exc
    finally:
        if pending:
            try:
                pending.unlink(missing_ok=True)
            except OSError:
                pass


class HandbookStore:
    """One store per application cache directory. No login or arbitrary URL input."""

    def __init__(self, cache_dir):
        self._dir = Path(cache_dir).resolve()
        self._index = self._dir / "handbooks-v1.json"
        self._lock = threading.RLock()
        self._retry_after = 0
        self._warning = ""

    def _load(self):
        try:
            saved = json.loads(_read_file(self._index, _MAX_PAGE).decode("utf-8"))
            updated = saved["updatedAt"]
            if type(updated) is not int or not 0 < updated <= time.time() + 60:
                return [], 0
            rows = []
            for raw in saved["items"][:_MAX_ITEMS]:
                row = _article(raw["url"], raw["title"])
                if row and raw["id"] == row["id"]:
                    row["pdfUrl"] = _link(raw.get("pdfUrl"), _ATTACHMENT)
                    row["sha"] = raw.get("sha", "") if isinstance(raw.get("sha"), str) else ""
                    rows.append(row)
            return rows, updated
        except (KeyError, TypeError, ValueError, RecursionError):
            return [], 0

    def _save(self, rows, updated):
        _write_file(self._index, json.dumps({"updatedAt": updated, "items": rows}).encode("utf-8"))

    def _file(self, row):
        return self._dir / ("handbook-" + row["id"] + ".pdf")

    def _cached(self, row):
        if not row.get("sha") or not row.get("pdfUrl"):
            return None
        data = _read_file(self._file(row), _MAX_PDF)
        if _is_pdf(data) and hashlib.sha256(data).hexdigest() == row["sha"]:
            return data
        return None

    def _download(self, row, deadline):
        url = row.get("pdfUrl") or _attachment(row, _fetch(row["url"], deadline))
        data = _fetch(url, deadline)
        _write_file(self._file(row), data)
        row.update(pdfUrl=url, sha=hashlib.sha256(data).hexdigest())
        return data

    def _sync(self, old, refresh):
        deadline = time.monotonic() + 32
        rows = _directory(_fetch(_LIST, deadline))
        prior = {r["url"]: r for r in old}
        warning = ""
        for index, row in enumerate(rows):
            saved = prior.get(row["url"], {})
            row.update(pdfUrl=saved.get("pdfUrl", ""), sha=saved.get("sha", ""))
            try:
                if not row["pdfUrl"] or refresh or index == 0:
                    url = _attachment(row, _fetch(row["url"], deadline))
                    if url != row["pdfUrl"]:
                        row.update(pdfUrl=url, sha="")
                if index == 0 and (refresh or not self._cached(row)):
                    self._download(row, deadline)
            except HandbookError:
                if saved and not row["sha"]:
                    row.update(pdfUrl=saved["pdfUrl"], sha=saved["sha"])
                warning = _RETRY
        updated = int(time.time())
        self._save(rows, updated)
        return rows, updated, warning

    def list(self, refresh=False):
        with self._lock:
            rows, updated = self._load()
            if refresh or not rows or (time.monotonic() >= self._retry_after and
                           (time.time() - updated >= _TTL or self._warning
                            or not self._cached(rows[0]) or any(not r["pdfUrl"] for r in rows))):
                try:
                    rows, updated, self._warning = self._sync(rows, refresh)
                except HandbookError:
                    if not rows:
                        raise
                    self._warning = _STALE
                self._retry_after = time.monotonic() + (90 if self._warning else 0)
            items = []
            for row in rows:
                data = self._cached(row)
                public = {k: v for k, v in row.items() if k != "sha"}
                items.append({**public, "cached": bool(data), "size": len(data) if data else 0})
            return {"items": items, "latestId": items[0]["id"], "updatedAt": updated,
                    "stale": bool(self._warning), "notice": self._warning}

    def get_pdf(self, id):
        if not isinstance(id, str) or not _ID.fullmatch(id):
            raise HandbookError("无效的手册编号。")
        with self._lock:
            rows, updated = self._load()
            row = next((r for r in rows if r["id"] == id), None)
            if not row:
                raise HandbookError("未找到该期手册，请先刷新手册目录。")
            data = self._cached(row)
            if data:
                return data
            data = self._download(row, time.monotonic() + 22)
            self._save(rows, updated)
            return data
