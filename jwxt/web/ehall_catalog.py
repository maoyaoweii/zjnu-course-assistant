"""一站式服务大厅（ehall）公开应用目录。

数据来源：https://ehall.zjnu.edu.cn/jsonp/serviceCenterData.json（免登录，2026-12 实测 279 个应用）。
本模块只读公开目录，不涉及任何个人数据；个人数据读取走 affairs_personal.PersonalStore（需本人登录）。
"""
import re
import threading
import time

import requests

_EHALL = "https://ehall.zjnu.edu.cn"
_APPS_URL = _EHALL + "/jsonp/serviceCenterData.json"
_TTL = 600

# appId -> 软件内已实现的对应入口
NATIVE = {
    "5178013568502682": {"tab": "grades", "label": "成绩查询", "kind": "full"},
    "5174812418388677": {"tab": "term", "label": "课表与考试", "kind": "full"},
    "4805589443814173": {"tab": "affairs", "label": "信息中心 · 心理活动", "kind": "partial"},
    "7394603407121063": {"tab": "awards", "label": "评优评先 · 奖学金", "kind": "partial"},
    "7394602551460952": {"tab": "affairs", "label": "信息中心 · 荣誉称号", "kind": "partial"},
    "7394619095598374": {"tab": "affairs", "label": "信息中心 · 综合测评", "kind": "partial"},
}


class EhallCatalog:
    """公开应用目录缓存（TTL 10 分钟）。"""

    def __init__(self, ttl=_TTL, fetch=None):
        self._lock = threading.Lock()
        self._ttl = ttl
        self._fetch = fetch or self._http_fetch
        self._cache = None
        self._updated = 0.0

    @staticmethod
    def _http_fetch():
        with requests.Session() as s:
            s.trust_env = False
            r = s.get(_APPS_URL, timeout=(3.5, 7), headers={"Accept": "application/json"})
            r.raise_for_status()
            return r.json()

    def catalog(self, refresh=False):
        with self._lock:
            return self._load(refresh)

    def _load(self, refresh):
        now = time.time()
        if not refresh and self._cache is not None and now - self._updated < self._ttl:
            return self._cache
        try:
            data = self._fetch()
            if not isinstance(data, dict) or not isinstance(data.get("searchResult"), list):
                raise ValueError("invalid catalog")
        except Exception:
            if self._cache is not None:
                return {**self._cache, "stale": True}
            return {"state": "error", "note": "暂时无法读取一站式应用目录，请稍后重试。",
                    "apps": [], "categories": [], "total": 0, "updatedAt": 0}
        apps = []
        counts = {}
        seen = set()
        for row in data["searchResult"]:
            if not isinstance(row, dict):
                continue
            aid = str(row.get("appId") or "").strip()
            if (not re.fullmatch(r"[0-9]{1,20}", aid) or aid in seen
                    or not str(row.get("appName") or "").strip()):
                continue
            seen.add(aid)
            cats = []
            for c in row.get("categoryList") if isinstance(row.get("categoryList"), list) else []:
                if not isinstance(c, dict):
                    continue
                n = str(c.get("categoryName") or "").strip()
                if n and n not in cats:
                    cats.append(n)
                    counts[n] = counts.get(n, 0) + 1
            native = NATIVE.get(aid)
            apps.append({
                "id": aid,
                "name": str(row.get("appName") or "").strip(),
                "description": str(row.get("description") or "").strip(),
                "categories": cats,
                "maintaining": row.get("maintaining") is True,
                "closed": row.get("opening") is False,
                "url": _EHALL + "/appShow?appId=" + aid,
                "native": dict(native) if native else None,
            })
        if not apps:
            if self._cache:
                return {**self._cache, "stale": True}
            return {"state": "error", "note": "学校未返回有效应用，仍可使用常用服务。",
                    "apps": [], "categories": [], "total": 0, "updatedAt": 0}
        out = {
            "state": "ok",
            "updatedAt": int(now),
            "total": len(apps),
            "categories": sorted(({"name": k, "count": v} for k, v in counts.items()),
                                 key=lambda x: (-x["count"], x["name"])),
            "apps": apps,
        }
        self._cache = out
        self._updated = now
        return out
