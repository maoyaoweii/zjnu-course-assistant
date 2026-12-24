"""校园一站通（yzt.zjnu.edu.cn）AI 应用目录（公开接口，免登录）。

数据来自 /API/ai/aiApplication/foregroundList（2026-12 实测）：
含 浙师AI辅导员(AI小狮)、浙师AI助手、融媒体思政智能体、浙小狮·教师教育、非洲区域国别学大模型、智能体开发平台 等。
这些应用本身需统一身份认证登录后使用（本模块只列目录，不代理登录）。
"""
import time

import requests

_YZT = "https://yzt.zjnu.edu.cn"
_API = _YZT + "/API/ai/aiApplication/foregroundList"
_COLUMNS = {
    "1834229868573769730": "推荐应用",
    "1701167225341341698": "管理系统",
    "1657922938726289410": "综合查询",
}
_TTL = 600


class YztAiCatalog:
    def __init__(self, ttl=_TTL, fetch=None):
        self._ttl = ttl
        self._fetch = fetch or self._http_fetch
        self._cache = None
        self._updated = 0.0

    @staticmethod
    def _get_column(column_id):
        with requests.Session() as s:
            s.trust_env = False
            r = s.get(_API, params={
                "columnId": column_id, "column": "isTop,sort", "order": "desc",
                "pageNo": 1, "pageSize": 100, "isShow": 1,
            }, timeout=(5, 12), headers={"Accept": "application/json"})
            r.raise_for_status()
            return r.json()

    def _http_fetch(self):
        out = {}
        for cid in _COLUMNS:
            out[cid] = self._get_column(cid)
        return out

    def catalog(self, refresh=False):
        now = time.time()
        if not refresh and self._cache is not None and now - self._updated < self._ttl:
            return self._cache
        try:
            data = self._fetch()
        except Exception:
            if self._cache is not None:
                return {**self._cache, "stale": True}
            return {"state": "error", "note": "暂时无法读取一站通 AI 应用目录。", "apps": [], "total": 0}
        apps = []
        seen = set()
        for cid, label in _COLUMNS.items():
            payload = data.get(cid) or {}
            result = payload.get("result") or payload
            records = result.get("records") or result.get("list") or []
            for row in records:
                name = str(row.get("applicationName") or "").strip()
                url = str(row.get("applicationUrl") or "").strip()
                if not name or not url or name in seen:
                    continue
                seen.add(name)
                apps.append({"name": name, "url": url, "column": label,
                             "profile": str(row.get("applicationProfile") or "").strip()})
        out = {"state": "ok", "updatedAt": int(now), "total": len(apps), "apps": apps}
        self._cache = out
        self._updated = now
        return out
