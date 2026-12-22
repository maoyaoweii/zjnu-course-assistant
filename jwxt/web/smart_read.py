"""Bounded, login-local reads for smart previews. No mutation uses these caches."""

from dataclasses import dataclass, field
import re
import time

import requests

from jwxt import core

PAGE_AGE = 45
CLASS_AGE = 15
PAGE_SIZE = 100
LOCK_WAIT = 2
# Budget for one local API call, including any sequential upstream calls.
LIMITS = {
    "/api/academic-status": 90, "/api/grades": 25, "/api/term-timetable": 25,
    "/api/timetable": 14, "/api/courses/search": 14, "/api/classes": 14,
}


class SmartReadError(RuntimeError):
    def __init__(self, code, message, status=502):
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass
class _Catalog:
    filter_key: str
    target: tuple
    created: float = field(default_factory=time.monotonic)
    pages: dict = field(default_factory=dict)
    rows: dict = field(default_factory=dict)
    classes: dict = field(default_factory=dict)
    offset: int = 0
    size: int = PAGE_SIZE
    unit: str = "unknown"
    finished: bool = False


def _changed():
    return SmartReadError("smart_scan_changed", "筛选范围或课表已变化，请重新筛选。", 409)


def _timeout():
    return SmartReadError("smart_timeout", "教务系统响应超时，请检查网络后重试。", 504)


def _mapped(exc):
    cause = exc
    # Some existing helpers rethrow a generic JwxtError, preserving its cause.
    for _ in range(6):
        if not cause:
            break
        if isinstance(cause, (SmartReadError, core.SessionExpiredError)):
            return cause
        if isinstance(cause, (requests.Timeout, TimeoutError)):
            return _timeout()
        if isinstance(cause, requests.exceptions.SSLError):
            return SmartReadError("smart_network", "教务站点证书验证失败，请检查网络和系统时间。")
        if isinstance(cause, requests.RequestException):
            return SmartReadError("smart_network", "与教务系统的连接中断，请检查网络后重试。")
        if isinstance(cause, core.JwxtFormatError):
            return SmartReadError("smart_format", str(cause))
        cause = cause.__cause__ or cause.__context__
    if isinstance(exc, (KeyError, TypeError, IndexError, AttributeError)):
        return SmartReadError("smart_format", "教务数据结构异常，无法可靠生成方案。请稍后重新筛选。")
    return exc


def _key(row):
    ids = tuple(str(row.get(field) or "") for field in ("jxb_id", "do_jxb_id"))
    if any(ids):
        # A refreshed class label is not a new teaching section.
        return ("id", *ids)
    return tuple(str(row.get(field) or "") for field in ("jxbh", "jxbmc"))


def _page_counts(result, page, label):
    if result.get("page") != page:
        raise SmartReadError("smart_pagination", f"{label}页码与请求不符，请刷新课程目录。")
    courses = result["courses"]
    count = sum(len(rows) for rows in courses.values())
    if result.get("count") != count or any(not rows for rows in courses.values()):
        raise SmartReadError("smart_pagination", f"{label}教学班行数与课程列表不一致，请重试。")
    return count, len(courses)


def _join(details, summary, code):
    # The detail endpoint can return all sections while the listing only includes
    # sections passing the school filters. Never pair mismatched rows by position.
    by_id = {}
    for row in summary:
        for field in ("jxb_id", "do_jxb_id"):
            if row.get(field):
                by_id.setdefault((field, str(row[field])), []).append(row)
    joined = []
    seen = set()
    for section in details:
        if not isinstance(section, dict) or str(section.get("kch_id") or code).strip() != code:
            raise core.JwxtFormatError("教学班与查询课号不一致，请刷新后重试。")
        candidates = {}
        for key in ("jxb_id", "do_jxb_id"):
            value = section.get(key)
            if value:
                for row in by_id.get((key, str(value)), []):
                    if all(not row.get(k) or not section.get(k) or str(row[k]) == str(section[k])
                           for k in ("jxb_id", "do_jxb_id")):
                        candidates[id(row)] = row
        if len(candidates) > 1:
            raise core.JwxtFormatError("教学班标识重复，请刷新选课目录后重试。")
        if candidates:
            row = next(iter(candidates.values()))
            if id(row) in seen:
                raise core.JwxtFormatError("教学班信息不唯一，请刷新选课目录后重试。")
            seen.add(id(row))
            joined.append((section, row))
    if details and not joined:
        raise core.JwxtFormatError("目录与教学班标识无法对应，余量或课程信息可能已变，请刷新后重试。")
    return joined


class SmartReadMixin:
    def _clear_smart_reads(self):
        self._smart_catalogs = {}
        self._smart_active = {}
        self._smart_scan = None
        self._smart_stamp = None

    def _timetable_stamp(self):
        table = self.timetable_cache or {}
        return (self.mod.xkxnm, self.mod.xkxqm, self.mod.xklc,
                table.get("currentCredit"), table.get("maxCredit"),
                tuple(sorted(tuple(str(row.get(field) or "") for field in
                                   ("kchId", "classNo", "sksj", "jxbId", "sxbj", "creditValue"))
                             + ("" if row.get("jxbId") else str(row.get("doJxbId") or ""),)
                             for row in table.get("entries", []))))

    def smart_read(self, path, mode, session, scan, disconnected, **params):
        if path not in LIMITS or mode not in ("preview", "fresh", "live") or not re.fullmatch(r"[\w.-]{0,64}", scan, re.ASCII):
            raise ValueError("筛选请求参数无效，请重新打开助手。")
        started = time.monotonic()
        deadline = started + LIMITS[path]
        idle = 10 if path in ("/api/courses/search", "/api/classes") else 15

        def timeout(requested, status=None):
            # Stop the entire run on auth failures or throttling. Do not turn
            # these into a partial result and continue with the next category.
            if status == 401:
                self.mod.is_authenticated = False
                raise core.SessionExpiredError("教务会话已过期，请重新登录。")
            if status == 403:
                raise SmartReadError("smart_forbidden", "没有查询权限，请核对选课开放时间。", 403)
            if status == 429:
                raise SmartReadError("smart_rate_limited", "教务系统暂时限制请求，请稍后重试。", 429)
            if disconnected():
                raise SmartReadError("smart_cancelled", "已停止读取。", 409)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise _timeout()
            connect, read = requested if isinstance(requested, tuple) else (requested, requested)
            return min(connect or 4, 4, remaining), min(read or idle, idle, remaining)

        if not self.lock.acquire(timeout=LOCK_WAIT):
            raise SmartReadError("smart_busy", "教务助手正在处理其他请求，请稍后重试。", 503)
        token = core.smart_read_timeout.set(timeout)
        try:
            self._require_auth()
            if (not session or session != self._smart_session or self.mod.STUDENT_NUMBER != self._smart_account):
                raise SmartReadError("smart_session_changed", "登录账号或会话已变化，请重新登录后筛选。", 409)
            self._check_smart_session({"session": session})
            timeout(None)
            if path == "/api/academic-status":
                result = self.fetch_academic_status(**params)
            elif path == "/api/grades":
                result = self.fetch_grades(**params)
            elif path == "/api/term-timetable":
                result = self.fetch_term_timetable(**params)
            elif path == "/api/timetable":
                result = self.fetch_timetable(refresh=True)
                stamp = self._timetable_stamp()
                if stamp != self._smart_stamp or mode != "preview":
                    self._smart_catalogs.clear()
                self._smart_stamp = stamp
                self._smart_active.clear()
                self._smart_scan = (mode, scan)
            else:
                if self._smart_scan != (mode, scan) or self._smart_stamp != self._timetable_stamp():
                    raise _changed()
                if path == "/api/courses/search":
                    result = self._smart_page(mode, **params)
                else:
                    result = self._smart_classes(mode, **params)
            timeout(None)
            return {**result, "elapsedMs": int((time.monotonic() - started) * 1000)}
        except Exception as exc:
            mapped = _mapped(exc)
            if mapped is exc:
                raise
            raise mapped from exc
        finally:
            core.smart_read_timeout.reset(token)
            self.lock.release()

    def _smart_page(self, mode, category_id, page, filters):
        if not 0 <= category_id < len(self.big_list_cache) or not 1 <= page <= 120:
            raise SmartReadError("smart_pagination", "课程大类或页码无效，请重新筛选。")
        if not isinstance(filters, dict):
            raise ValueError("课程筛选条件有误。")
        target = self._get_target(category_id)
        key, remote = self._filter_key(filters)
        catalog = self._smart_active.get(category_id)
        now = time.monotonic()
        if catalog is None and page == 1:
            cached = self._smart_catalogs.get(category_id) if mode == "preview" else None
            if (cached and cached.target == tuple(target) and cached.filter_key == key
                    and now - cached.created < PAGE_AGE):
                catalog = cached
            else:
                catalog = _Catalog(key, tuple(target))
            self._smart_active[category_id] = catalog
        if catalog is None or catalog.target != tuple(target) or catalog.filter_key != key:
            raise _changed()
        if page in catalog.pages:
            result, timestamp = catalog.pages[page]
            return {**result, "cached": True, "cacheAgeMs": int((now - timestamp) * 1000)}
        if catalog.finished or page != len(catalog.pages) + 1:
            raise SmartReadError("smart_pagination", "课程分页顺序变化，请刷新后重试。")
        label = f"{target[0]}第 {page} 页"
        self._log_info(f"筛选课程：{label}")

        def read(offset, width):
            return self.mod.fetch_small_list(
                target, self._log_renderable, self._log_debug, page, remote_filters=remote,
                page_size=width, offset=offset,
            )

        # PartDisplay accepts an inclusive window. Some deployments slice
        # teaching sections, others slice course codes before expanding their
        # sections in tmpList. The latter can return many more rows than asked.
        # Never advance a course cursor by the expanded row count.
        size, offset, unit = catalog.size, catalog.offset, catalog.unit
        limit = core.COURSE_PAGE_SIZE
        if unit == "probe50":
            # 50 distinct courses in 51–100 rows may be either a legacy
            # course cap or an ordinary section page. Check one position,
            # only on this ambiguous boundary. Do not cache a failed probe.
            probe = read(limit, 1)
            probe_count, probe_courses = _page_counts(probe, page, label)
            if probe_courses > 1:
                raise SmartReadError("smart_pagination", f"{label}未按请求范围返回，无法确认续页位置。")
            known_course = any(code in catalog.rows for code in probe["courses"])
            if not probe_count:
                result = probe
                unit = "course"
            elif known_course:
                if probe_count != 1 or not all(_key(row) in catalog.rows[code]
                                               for code, rows in probe["courses"].items() for row in rows):
                    raise SmartReadError("smart_pagination", f"{label}无法核对第 {limit + 1} 条教学班，请重新实时查询。")
                unit = "section"
                result = read(offset, size)
            else:
                size = offset = limit
                unit = "course"
                result = read(offset, size)
                if not probe["courses"].keys() <= result["courses"].keys():
                    raise SmartReadError("smart_pagination", f"{label}课程边界已变化，请重新实时查询。")
        else:
            result = read(offset, size)
        count, distinct = _page_counts(result, page, label)
        if page == 1 and count == limit:
            size = limit
        if count > size:
            unit = "course"
            if page == 1 and distinct == limit:
                size = limit
        elif page == 1 and limit < count <= size and distinct == limit:
            unit = "probe50"
        elif count == size and distinct < size and unit == "unknown":
            unit = "section"
        # If the response includes even more *distinct* courses than
        # requested, we've received at least that many positions under
        # either convention. Retain them all and check the next window.
        units = distinct if unit == "course" else count
        more = units >= size or unit == "probe50"
        courses = []
        staged = {}
        for course, rows in result["courses"].items():
            code = str(course)
            existing = catalog.rows.get(code, {})
            batch = {}
            for row in rows:
                identity = _key(row)
                if not any(identity):
                    # Keep this course visible without dropping unrelated rows.
                    # _join still requires a genuine ID if it becomes a candidate.
                    identity = ("anonymous", len(batch))
                if not isinstance(row.get("kcmc"), str) or not row["kcmc"].strip():
                    raise core.JwxtFormatError(f"{label}缺少课程名称，请刷新后重试。")
                if identity not in existing:
                    batch[identity] = row
            if batch:
                staged[code] = batch
                summary = self._course_result_item(category_id, code, rows)
                summary["classCount"] = len(batch) + len(existing)
                courses.append(summary)
        if count and not staged:
            # Do not memoize an incomplete catalog after detecting a stalled cursor.
            self._smart_catalogs.pop(category_id, None)
            raise SmartReadError("smart_pagination", f"{label}与前页重复，已停止以免无限翻页。请刷新后重试。")
        for code, rows in staged.items():
            catalog.rows.setdefault(code, {}).update(rows)
            catalog.classes.pop(code, None)
        payload = {
            "categoryId": category_id, "page": page, "count": count,
            "hasMore": more, "nextPage": page + 1, "courses": courses,
            "filterKey": key, "courseIds": [c["kchId"] for c in courses],
            "pageSize": size, "cached": False, "cacheAgeMs": 0,
            "pageUnit": "unknown" if unit == "probe50" else unit, "courseCount": distinct,
        }
        catalog.offset = offset + units
        catalog.size = size
        catalog.unit = unit
        catalog.finished = not more
        catalog.pages[page] = (payload, time.monotonic())
        # A partial prefix belongs only to this scan. Combining it with a
        # later scan can skip entries when full classes leave the result set.
        if mode == "preview" and catalog.finished:
            self._smart_catalogs[category_id] = catalog
        return payload

    def _smart_classes(self, mode, category_id, kch_id, refresh):
        catalog = self._smart_active.get(category_id)
        # Both preview modes can inspect successfully catalogued classes.
        # Only the final live check requires the complete category.
        if (not catalog or (not catalog.finished and mode == "live") or kch_id not in catalog.rows or
                tuple(self._get_target(category_id)) != catalog.target):
            raise _changed()
        now = time.monotonic()
        cached = catalog.classes.get(kch_id)
        if mode == "preview" and not refresh and cached and now - cached[1] < CLASS_AGE:
            return {**cached[0], "cached": True, "cacheAgeMs": int((now - cached[1]) * 1000)}
        target = catalog.target
        rows = list(catalog.rows[kch_id].values())
        name = rows[0]["kcmc"]
        classes = self.mod.fetch_class_detail_and_plan(
            target[1], kch_id, target[4], target[2], "1" if target[0] == "主修课程" else "2",
            self._log_renderable, self._log_debug,
        )
        if not isinstance(classes, list):
            raise core.JwxtFormatError(f"未取得「{name}」的教学班列表，请稍后重试。")
        joined = _join(classes, rows, kch_id)
        items = []
        for i, (clz, detail) in enumerate(joined, 1):
            if clz.get("kcmc") not in (None, "", name) or detail["kcmc"] != name:
                raise core.JwxtFormatError(f"「{name}」教学班与课程名称不符，请刷新后重试。")
            items.append(self._normalize_class(i, name, clz, detail))
        payload = {**self._course_result_item(category_id, kch_id, rows),
                   "classes": items, "cached": False, "cacheAgeMs": 0}
        # Retain the latest preview binding for identity checks under the
        # same login. Only preview mode can reuse this as a cached read.
        catalog.classes[kch_id] = (payload, time.monotonic())
        return payload
