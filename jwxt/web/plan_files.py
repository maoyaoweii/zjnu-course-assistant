"""Public ZJNU 教务文件 / 培养方案 catalogue — no student session, no arbitrary URLs.

列表页 (jwc.zjnu.edu.cn/pyfa) 可公开读取；具体文件正文对校外 IP 受限，
此时如实标注并给出原文链接，不伪造内容。
"""
import html
import re
import threading
import time
import unicodedata

import requests


_SITE = "https://jwc.zjnu.edu.cn"
_LIST = _SITE + "/pyfa/list.htm"
_ARTICLE = re.compile(r"/(20[0-9]{2})/([0-9]{2})([0-9]{2})/c[0-9]+a([0-9]{1,12})/page\.(?:htm|psp)")
_MAX_PAGE = 512 * 1024
_TTL = 6 * 3600
_STALE = "教务处暂时无法连接，正在显示上次同步的培养方案列表。"
_NOTICE = "提示：您当前ip并非校内地址"


class PlanFileError(Exception):
    """Safe message for the local UI."""


def _clean(text):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", html.unescape(text or ""))).strip()


def _get(url, deadline, limit=_MAX_PAGE):
    if not (url == _LIST or _ARTICLE.fullmatch(url.removeprefix(_SITE))):
        raise PlanFileError("只允许读取教务处培养方案栏目。")
    for _ in range(2):
        left = deadline - time.monotonic()
        if left <= 0:
            break
        try:
            with requests.Session() as session:
                session.trust_env = False
                with session.get(url, headers={"Accept-Encoding": "identity"},
                                 timeout=(min(3.5, left), min(6, left)),
                                 verify=True, allow_redirects=True) as reply:
                    final = reply.url
                    same_site = final == _LIST or (
                        final.startswith(_SITE + "/") and _ARTICLE.fullmatch(final.removeprefix(_SITE)))
                    if reply.status_code != 200 or not same_site:
                        continue
                    if reply.headers.get("Content-Encoding", "identity").lower() != "identity":
                        continue
                    data = bytearray()
                    for chunk in reply.iter_content(65536):
                        if time.monotonic() > deadline or len(data) + len(chunk) > limit:
                            raise PlanFileError("读取教务处文件超时或过大。")
                        data.extend(chunk)
                    if data:
                        return bytes(data).decode("utf-8", errors="replace")
        except (requests.RequestException, OSError, ValueError):
            continue
    raise PlanFileError("暂时无法连接教务处培养方案栏目，请稍后重试。")


class _Item:
    __slots__ = ("href", "title", "label")

    def __init__(self):
        self.href = ""
        self.title = ""
        self.label = []


def _list_rows(page):
    class P(__import__("html.parser").parser.HTMLParser):
        def __init__(self):
            super().__init__()
            self.items = []
            self.cur = None

        def handle_starttag(self, tag, attrs):
            if tag != "a":
                return
            a = dict(attrs)
            href = a.get("href") or ""
            if _ARTICLE.fullmatch(href):
                self.cur = _Item()
                self.cur.href = href
                self.cur.title = a.get("title") or ""

        def handle_data(self, data):
            if self.cur is not None:
                self.cur.label.append(data)

        def handle_endtag(self, tag):
            if tag == "a" and self.cur is not None:
                self.items.append(self.cur)
                self.cur = None

    parser = P()
    parser.feed(page)
    rows = {}
    for item in parser.items:
        match = _ARTICLE.fullmatch(item.href)
        if not match:
            continue
        title = _clean(item.title or "".join(item.label))
        if not title:
            continue
        year, month, day, ident = match.groups()
        rows[ident] = {
            "id": ident,
            "url": _SITE + item.href,
            "title": title,
            "published": f"{year}-{month}-{day}",
            "level": _level(title),
            "kind": _kind(title),
        }
    ordered = sorted(rows.values(), key=lambda r: (r["published"], int(r["id"])), reverse=True)
    return ordered


def _level(title):
    match = re.search(r"(20[0-9]{2})\s*级", title)
    return match.group(1) if match else ""


def _kind(title):
    if "培养方案" not in title and "人才培养" not in title:
        return "notice"
    if "港澳台" in title or "留学生" in title:
        return "overseas"
    if "本科" in title:
        return "undergraduate"
    if "专科" in title or "本专科" in title:
        return "undergraduate"
    return "plan"


def _summary(page):
    """Extract readable article text; flag the 校内 IP notice instead of faking content."""
    if _NOTICE in page:
        return None
    page = re.sub(r"<script[\s\S]*?</script>", " ", page, flags=re.I)
    page = re.sub(r"<style[\s\S]*?</style>", " ", page, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", page)
    text = _clean(text)
    # Drop boilerplate around the article body.
    for marker in ("您现在的位置", "打印本页", "关闭窗口"):
        idx = text.find(marker)
        if idx > 0:
            text = text[idx:]
            break
    return text[:6000]


class PlanFileStore:
    def __init__(self):
        self._lock = threading.RLock()
        self._items = []
        self._updated = 0
        self._warning = ""

    def list(self, refresh=False):
        with self._lock:
            fresh = self._items and time.time() - self._updated < _TTL
            if fresh and not refresh:
                return {"items": self._items, "updatedAt": self._updated,
                        "fromCache": True, "warning": self._warning}
            try:
                rows = _list_rows(_get(_LIST, time.monotonic() + 8))
                if rows:
                    self._items = rows
                    self._updated = int(time.time())
                    self._warning = ""
            except PlanFileError as exc:
                if not self._items:
                    raise
                self._warning = str(exc) or _STALE
        return {"items": self._items, "updatedAt": self._updated,
                "fromCache": False, "warning": self._warning}

    def detail(self, item_id):
        if not isinstance(item_id, str) or not item_id.isdigit() or len(item_id) > 12:
            raise PlanFileError("请选择有效的文件。")
        with self._lock:
            row = next((r for r in self._items if r["id"] == item_id), None)
        if row is None:
            listing = self.list()
            row = next((r for r in listing["items"] if r["id"] == item_id), None)
        if row is None:
            raise PlanFileError("未找到该文件，请刷新列表后重试。")
        try:
            page = _get(row["url"], time.monotonic() + 8)
        except PlanFileError:
            return {**row, "readable": False, "summary": "",
                    "restricted": False, "note": "教务处暂时无法连接，请稍后重试或点原文链接。"}
        summary = _summary(page)
        if summary is None:
            return {**row, "readable": False, "summary": "", "restricted": True,
                    "note": "该文件仅允许校内网络访问，请在校内网或校园VPN下查看原文。"}
        return {**row, "readable": True, "summary": summary, "restricted": False, "note": ""}
