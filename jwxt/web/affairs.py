"""学生事务集中信息中心：心理活动/讲座类公开通知聚合 + 个人学时记录状态说明。

仅抓取学生处公开栏目（xsc.zjnu.edu.cn），不登录学工系统、不读个人学时/成绩。
个人心理活动学时属于学工系统内数据，本模块只给出「去哪查 + 五态标注」，不虚构数值。
"""
import html
import re
import threading
import time

import requests

_SITE = "https://xsc.zjnu.edu.cn"
_COLUMNS = {
    "psych": {"name": "学生处 · 思想教育（含心理健康活动）", "list": _SITE + "/3506/list.htm"},
    "awards": {"name": "学生处 · 奖励资助", "list": _SITE + "/3509/list.htm"},
    "honors": {"name": "学生处 · 评优评奖", "list": _SITE + "/3508/list.htm"},
}
_ARTICLE = re.compile(r"^(/20[0-9]{2}/[0-9]{4}/c[0-9]+a[0-9]+/page\.htm)$")
_TTL = 3600
_MAX = 512 * 1024
_PSY = re.compile(r"心理|辅导站|心理健康")
_EXCL = re.compile(r"辅导员|工作室|教师|年度考核|研究项目|课题|公示")


class AffairsError(Exception):
    pass


def _get(url, deadline):
    if not (url.startswith(_SITE + "/")):
        raise AffairsError("只允许读取学生处公开栏目。")
    for _ in range(2):
        left = deadline - time.monotonic()
        if left <= 0:
            break
        try:
            s = requests.Session(); s.trust_env = False
            with s.get(url, headers={"Accept-Encoding": "identity"},
                       timeout=(min(3.5, left), min(6, left)), verify=True, allow_redirects=False) as r:
                if r.status_code != 200 or (r.headers.get("Content-Encoding", "identity").lower() != "identity"):
                    continue
                data = bytearray()
                for c in r.iter_content(65536):
                    if time.monotonic() > deadline or len(data) + len(c) > _MAX:
                        raise AffairsError("读取学生处栏目超时或过大。")
                    data.extend(c)
                return data.decode("utf-8", errors="replace")
        except (requests.RequestException, OSError, ValueError):
            continue
    raise AffairsError("暂时无法连接学生处栏目，请稍后重试。")


def _parse(page):
    rows = []
    seen = set()
    for attrs, body in re.findall(r"<a\b([^>]*)>(.*?)</a\s*>", page, re.I | re.S):
        attrs = {k.lower(): html.unescape(v) for k, _, v in
                 re.findall(r"""(href|title)\s*=\s*(['"])(.*?)\2""", attrs, re.I | re.S)}
        href = attrs.get("href", "").removeprefix(_SITE)
        label = html.unescape(re.sub("<[^>]*>", "", body))
        title = " ".join((attrs.get("title", "") or label).split())
        if len(title) < 4:
            title = " ".join(label.split())
        if not _ARTICLE.fullmatch(href) or href in seen or not title:
            continue
        seen.add(href)
        rows.append({"url": _SITE + href, "title": title[:200]})
    return rows


class AffairsStore:
    def __init__(self):
        self._lock = threading.RLock()
        self._cache = {}
        self._updated = 0
        self._attempt = 0

    def list(self, refresh=False):
        with self._lock:
            cached = bool(self._cache and not refresh and time.time() - self._attempt < (120 if self._cache.get("warning") else _TTL))
            groups = self._cache["groups"] if cached else {}
            warning = ""
            if not cached:
                failed = []
                prior = self._cache.get("groups", {})
                for key, col in _COLUMNS.items():
                    try:
                        items = _parse(_get(col["list"], time.monotonic() + 6))
                    except AffairsError:
                        items = []
                    if not items:
                        failed.append(col["name"])
                        groups[key] = {**prior.get(key, {"name": col["name"], "listUrl": col["list"],
                                                       "items": [], "count": 0}), "stale": True}
                        continue
                    groups[key] = {"name": col["name"], "listUrl": col["list"],
                                   "items": items[:30], "count": len(items), "stale": False,
                                   "updatedAt": int(time.time())}
                if failed:
                    warning = "、".join(failed) + "暂未更新，请以官网为准。"
                if len(failed) < len(_COLUMNS):
                    self._updated = int(time.time())
                self._cache = {"groups": groups, "updatedAt": self._updated, "warning": warning}
                self._attempt = time.time()
            else:
                warning = self._cache.get("warning", "")
        mental = [it for g in groups.values() for it in g["items"]
                  if _PSY.search(it["title"]) and not _EXCL.search(it["title"])]
        return {
            "groups": groups,
            "mental": mental[:20],
            "updatedAt": self._updated,
            "fromCache": cached or bool(warning),
            "warning": warning,
            # 个人学时记录：属于学工系统内数据，本模块不读取，只给状态说明。
            "personalHours": {
                "status": "pending",
                "note": "按申请历史的学时认定列统计，不以报名次数推算。",
                "whereToCheck": "校园一站通 → 应用中心 → 学工系统 → 心理活动 → 申请历史",
            },
        }
