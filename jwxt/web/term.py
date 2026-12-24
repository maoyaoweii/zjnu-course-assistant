"""Read the signed-in student's published timetable and exam arrangements."""

import html
import re
import time
import unicodedata

from jwxt import core


_TERM_CODES = {"1": "3", "2": "12"}
_TIMETABLE = "/jwglxt/kbcx/xskbcx_cxXsKb.html?gnmkdm=N2151"
_EXAMS = "/jwglxt/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105"


def _text(row, *keys):
    for key in keys:
        value = row.get(key)
        if type(value) not in (str, int, float):
            continue
        value = re.sub(r"<br\s*/?>", "、", str(value), flags=re.I)
        value = html.unescape(re.sub(r"<[^>]*>", "", value)).strip()
        if value and value.lower() not in {"null", "undefined"}:
            return value
    return ""


def _weeks(label):
    """Parse each range independently. An unknown expression stays unfiltered."""
    label = unicodedata.normalize("NFKC", label)
    if re.search(r"\d\s+\d", label):
        return []
    normalized = re.sub(r"\s+", "", label)
    weeks = set()
    for part in re.split(r"[,、;]", normalized):
        match = re.fullmatch(
            r"第?([0-9]{1,2})(?:周?[-–—~至]第?([0-9]{1,2}))?周?(?:\(([单双])周?\)|([单双])周?)?",
            part,
        )
        if not match:
            return []
        start = int(match[1])
        end = int(match[2] or match[1])
        if not 1 <= start <= end <= 53:
            return []
        parity = {"单": 1, "双": 0}.get(match[3] or match[4])
        weeks.update(w for w in range(start, end + 1) if parity is None or w % 2 == parity)
    return sorted(weeks)


def _weekday(row):
    day = _text(row, "xqj", "xqjmc")
    day = re.sub(r"^(星期|周|礼拜|0)", "", day)
    return {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7}.get(
        day, int(day) if re.fullmatch("[1-7]", day) else 0
    )


def _course(row):
    weeks = _text(row, "zcd", "zc")
    return {
        "name": _text(row, "kcmc", "qtkcgs", "jxbmc", "kch"),
        "code": _text(row, "kch", "kch_id"),
        "teacher": _text(row, "xm", "jsxm", "jsmc"),
        "location": _text(row, "cdmc", "jxdd"),
        "campus": _text(row, "xqmc", "cdxqmc"),
        "weekday": _weekday(row),
        "periods": _text(row, "jc", "jcs", "sksj"),
        "weeksText": weeks,
        "weeks": _weeks(weeks),
        "note": _text(row, "kcbz", "bz"),
    }


def _exam(row):
    return {
        "name": _text(row, "kcmc", "jxbmc", "kch", "ksmc"),
        "code": _text(row, "kch", "kch_id"),
        "time": _text(row, "kssj", "kssjms"),
        "location": _text(row, "cdmc", "ksdd"),
        "campus": _text(row, "cdxqmc", "xqmc"),
        "seat": _text(row, "zwh", "kszwh"),
        "method": _text(row, "ksfs", "ksfsmc"),
        "batch": _text(row, "ksmc"),
        "note": _text(row, "bz1", "bz"),
    }


def _exam_sort_key(item):
    # Dates may include Chinese punctuation, weekday text or an unpadded hour.
    date = re.search(r"([0-9]{4})[-./年]([0-9]{1,2})[-./月]([0-9]{1,2})", item["time"])
    clock = re.search(r"([0-9]{1,2})[:：]([0-9]{2})", item["time"])
    if not date:
        return (9999,)
    return tuple(map(int, date.groups())) + (tuple(map(int, clock.groups())) if clock else (24,))


def _verify_student(row, account):
    if account and _text(row, "xh", "XH") not in ("", account):
        raise core.SessionExpiredError("日程账号与当前登录账号不一致，请重新登录。")


def _items(rows, convert, label, account):
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise core.JwxtError(f"{label}格式异常，请稍后刷新或到教务系统核对。")
    items = []
    for row in rows:
        _verify_student(row, account)
        items.append(convert({k.lower(): v for k, v in row.items()}))
    if any(not item["name"] for item in items):
        raise core.JwxtError(f"{label}缺少课程信息，请到教务系统核对。")
    return items


class TermMixin:
    def _term_request(self, path, label, form):
        try:
            response = self.mod.http_post(
                self.mod.base_url + path,
                headers={"X-Requested-With": "XMLHttpRequest"},
                data=form,
                timeout=(8, self.mod.REQ_TIMEOUT["academic_detail"]),
            )
        except OSError as exc:
            raise core.JwxtError(f"{label}读取失败，请检查网络后重试。") from exc
        data = self.mod.response_json(response, label)
        if not isinstance(data, dict) or data.get("error") or data.get("success") is False:
            raise core.JwxtError(f"教务系统未返回有效的{label}，请稍后刷新。")
        return data

    def _published_courses(self, form):
        data = self._term_request(_TIMETABLE, "学期课表", form)
        account = self.mod.STUDENT_NUMBER
        if isinstance(data.get("xsxx"), dict):
            _verify_student(data["xsxx"], account)
        items = _items(data.get("kbList"), _course, "学期课表", account)
        # Practical and other courses can lack regular weekly time slots.
        if data.get("sjkList") is not None:
            items.extend(_items(data["sjkList"], _course, "其他课程", account))
        return items, False

    def _published_exams(self, form):
        form.update({
            "_search": "false", "nd": str(int(time.time() * 1000)),
            "queryModel.showCount": "100", "queryModel.currentPage": "1",
            "queryModel.sortName": "", "queryModel.sortOrder": "asc", "time": "0",
        })
        data = self._term_request(_EXAMS, "考试安排", form)
        rows = data.get("items")
        if rows is None and data.get("totalResult") in (0, "0"):
            rows = []
        items = _items(rows, _exam, "考试安排", self.mod.STUDENT_NUMBER)
        try:
            partial = int(data.get("totalPage") or 0) > 1 or int(data.get("totalResult") or 0) > len(items)
        except (ValueError, TypeError) as exc:
            raise core.JwxtError("考试安排分页信息异常，请到教务系统核对。") from exc
        return sorted(items, key=_exam_sort_key), partial

    def _fetch_term(self, year, term, refresh, kind, load):
        with self.lock:
            self._require_auth()
            if not re.fullmatch("20[0-9]{2}", str(year)) or term not in _TERM_CODES:
                raise ValueError("请选择有效学年及第一或第二学期。")
            key = (kind, year, term)
            if not refresh and key in self.term_cache:
                return {**self.term_cache[key], "fromCache": True}
            try:
                items, partial = load({"xnm": year, "xqm": _TERM_CODES[term]})
            except core.SessionExpiredError:
                self.mod.is_authenticated = False
                self.term_cache.clear()
                raise
            result = {
                "year": year, "term": term, "items": items,
                "updatedAt": time.time(), "partial": partial,
            }
            self.term_cache[key] = result
            return {**result, "fromCache": False}

    def fetch_term_timetable(self, year: str, term: str, refresh: bool = False):
        return self._fetch_term(year, term, refresh, "timetable", self._published_courses)

    def fetch_exams(self, year: str, term: str, refresh: bool = False):
        return self._fetch_term(year, term, refresh, "exams", self._published_exams)

    def fetch_student_info(self, refresh: bool = False):
        """读取教务学期课表返回的 xsxx（姓名/学号/班级等），供自动填写。"""
        with self.lock:
            self._require_auth()
            cache = getattr(self, "_student_info_cache", None)
            if cache and cache[0] == self.mod.STUDENT_NUMBER and not refresh:
                return cache[1]
            year, term = self.mod.published_term_label()
            data = self._term_request(_TIMETABLE, "学期课表", {"xnm": year, "xqm": _TERM_CODES.get(term, "3")})
            xsxx = data.get("xsxx") or {}
            _verify_student(xsxx, self.mod.STUDENT_NUMBER)
            out = {
                "college": _text(xsxx, "JGMC", "XYMC"),
                "major": _text(xsxx, "ZYMC"),
                "name": str(xsxx.get("XM") or "").strip(),
                "studentNumber": str(xsxx.get("XH") or "").strip(),
                "className": str(xsxx.get("BJMC") or "").strip(),
                "majorId": str(xsxx.get("ZYH_ID") or "").strip(),
                "gradeId": str(xsxx.get("NJDM_ID") or "").strip(),
            }
            self._student_info_cache = (self.mod.STUDENT_NUMBER, out)
            return out
