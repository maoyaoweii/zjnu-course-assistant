import base64
import html
import json
import math
import re
import time
from contextvars import ContextVar
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import requests
import rsa

from fake_useragent import UserAgent


ADDRESS_CHOICES = [("11", "https://jwxt.zjnu.edu.cn", "浙师大教务系统")]

STUDENT_NUMBER = ""
PASSWORD = ""
base_url = "https://jwxt.zjnu.edu.cn"

sess = requests.Session()
header = {
    "User-Agent": UserAgent().random,
    "Accept": "application/json, text/javascript, */*; q=0.01",
}
sess.headers = header
sess.verify = True

REQ_TIMEOUT = {
    "login": 50,
    "filter": 50,
    "big_list": 50,
    "small_list": 50,
    "class_detail": 50,
    "choose": 50,
    "withdraw": 50,
    "course_detail": 50,
    "teacher_detail": 50,
    "choosed_list": 50,
    "academic_status": 50,
    "academic_detail": 50,
    "cookie_verify": 50,
}

bh_id = ""
xsbj = ""
njdm_id = ""
xkxnm = ""
xkxqm = ""
xqh_id = ""
jg_id = ""
zyfx_id = ""
xbm = ""
xslbdm = ""
mzm = ""
xz = ""
ccdm = ""
max_credit_limit = None
current_credit_display = None
xkly = "1"
xklc = "2"
is_authenticated = False
request_logger = None
request_seq = 0

COURSE_PAGE_SIZE = 50
# Optional, scoped to a single read-only request. Never change the shared
# REQ_TIMEOUT or the requests.Session for preview traffic.
smart_read_timeout = ContextVar("smart_read_timeout", default=None)
MAX_WEEK = 19
MAX_JIECI = 13
num_map = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7}


def set_request_logger(logger):
    global request_logger
    request_logger = logger


def build_remote_filter_params(filters: dict | None):
    if not filters:
        return {}
    params = {}
    keyword = str(filters.get("keyword") or "").strip()
    keywords = [item.strip() for item in keyword.split(" ") if item.strip()]
    for index, item in enumerate(keywords):
        params[f"filter_list[{index}]"] = item
    for field, values in (
        ("jg_id_list", filters.get("collegeIds") or []),
        ("zyh_id_list", filters.get("majorIds") or []),
        ("kkbm_id_list", filters.get("teachingCollegeIds") or []),
        ("njdm_id_list", filters.get("gradeIds") or []),
        ("kclb_id_list", filters.get("courseCategoryIds") or []),
        ("kcxzdm_list", filters.get("courseNatureIds") or []),
        ("kcgs_list", filters.get("courseOwnershipIds") or []),
        ("jxms_list", filters.get("teachingModeIds") or []),
        ("sksj_list", filters.get("weekdayIds") or []),
        ("skjc_list", filters.get("periodIds") or []),
        ("xf_list", filters.get("credits") or []),
        ("jxbmc_list", filters.get("classNames") or []),
        ("tjbj_list", filters.get("recommended") or []),
        ("yl_list", filters.get("hasCapacity") or []),
        ("sksjct_list", filters.get("timeConflict") or []),
        ("cxbj_list", filters.get("retake") or []),
    ):
        for index, value in enumerate(values):
            value = str(value).strip()
            if value:
                params[f"{field}[{index}]"] = value
    return params


FILTER_OPTION_SOURCES = {
    "college": (
        "/jwglxt/xkgl/common_queryXyPaged.html?localeKey=zh_CN&jg_id=w&gnmkdm=N253512",
        "jgxh",
        "asc",
    ),
    "major": (
        "/jwglxt/xkgl/common_queryZyPaged.html?localeKey=zh_CN&zyh_id=w&gnmkdm=N253512",
        "zyxh",
        "asc",
    ),
    "teachingCollege": (
        "/jwglxt/xkgl/common_queryKkbmPaged.html?localeKey=zh_CN&gnmkdm=N253512",
        "jgxh",
        "asc",
    ),
    "courseCategory": (
        "/jwglxt/xkgl/common_queryKclbListPaged.html?gnmkdm=N253512",
        "kclbdm",
        "asc",
    ),
    "courseNature": (
        "/jwglxt/xkgl/common_queryKcxzPaged.html?gnmkdm=N253512",
        "dm",
        "asc",
    ),
    "courseOwnership": (
        "/jwglxt/xkgl/common_queryKcgsPaged.html?gnmkdm=N253512",
        "px,kcgsdm",
        "asc",
    ),
    "teachingMode": (
        "/jwglxt/xtgl/comm_cxJcsjList.html?lxdm=0032&gnmkdm=N253512",
        "",
        "",
    ),
    "weekday": ("/jwglxt/xtgl/comm_cxJcsjList.html?lxdm=0036&gnmkdm=N253512", "", ""),
    "period": ("/jwglxt/xkgl/common_querySkjcList.html?gnmkdm=N253512", "dm", "asc"),
}

FILTER_OPTION_QUERY_FIELDS = {
    "college": "jg_id",
}


def _with_query_param(path: str, key: str, value: str) -> str:
    split = urlsplit(path)
    params = dict(parse_qsl(split.query, keep_blank_values=True))
    params[key] = value
    return urlunsplit(
        (split.scheme, split.netloc, split.path, urlencode(params), split.fragment)
    )


def _fetch_major_grid_options(page: int, show_count: int, query: str, extra: dict):
    data = {
        "title": "专业列表",
        "mapper[key]": "zyh_id",
        "mapper[text]": "zymc",
        "index": "zyh_id_list",
        "checked": "",
        "multiselect": "true",
        "selectAttr": "true",
        "width": "800",
        "height": "500",
        "gridType": "4",
        "queryModel.currentPage": str(page),
        "queryModel.showCount": str(show_count),
        "queryModel.sortOrder": "asc",
        "queryModel.sortName": "zymc ",
        "rangeable": "true",
        "text": "专业",
        "url": "/jwglxt/xkgl/common_queryZyPaged.html?localeKey=zh_CN&zyh_id=w",
        "parent": "jg_id_list",
        "sort": "zyxh",
        "order": "asc",
        "moreEvent": "dialog",
        "multiple": "true",
        "hidden": "false",
        "showSize": "6",
        "more": "true",
        "zyh": query,
        "_search": "false",
        "time": "0",
    }
    college_id = str((extra or {}).get("jg_id_list[0]") or "").strip()
    if college_id:
        data["jg_id"] = college_id
    return response_json(
        http_post(
            url=base_url + "/jwglxt/grid/grid_cxCommonSelectList.html?gnmkdm=N253512",
            data=data,
            timeout=REQ_TIMEOUT["filter"],
        ),
        "专业列表",
    )


def fetch_filter_options(option_type, page=1, show_count=20, query="", extra=None):
    if option_type not in FILTER_OPTION_SOURCES:
        raise ValueError("无效筛选项类型")
    path, sort_name, sort_order = FILTER_OPTION_SOURCES[option_type]
    start = (page - 1) * show_count
    data = {
        "queryModel.currentPage": str(page),
        "queryModel.showCount": str(show_count),
        "minNum": str(start),
        "maxNum": str(start + show_count),
        "queryModel.sortOrder": sort_order,
        "queryModel.sortName": sort_name,
        "rangeable": "true",
    }
    query = str(query or "").strip()
    extra = extra or {}
    if option_type == "major" and query:
        return _fetch_major_grid_options(page, show_count, query, extra)
    if query:
        data["filter_list[0]"] = query
        query_field = FILTER_OPTION_QUERY_FIELDS.get(option_type)
        if query_field:
            path = _with_query_param(path, query_field, query)
    data.update(extra)
    return response_json(
        http_post(url=base_url + path, data=data, timeout=REQ_TIMEOUT["filter"]),
        f"筛选选项({option_type})",
    )


def _format_request_path(url: str) -> str:
    try:
        from urllib.parse import urlsplit

        split = urlsplit(url)
        return f"{split.path}{('?' + split.query) if split.query else ''}"
    except Exception:
        return url


def _log_request_start(method: str, url: str):
    if request_logger is not None:
        request_logger(f"{method.upper()} {_format_request_path(url)}")


def _next_request_id() -> str:
    global request_seq
    request_seq += 1
    return f"req-{request_seq}"


def _truncate_text(value: Any, limit: int = 20000) -> str:
    text = str(value or "")
    if len(text) <= limit:
        return text
    return f"{text[:limit]}\n... [truncated {len(text) - limit} chars]"


def _serialize_request_body(kwargs: dict) -> str:
    if "json" in kwargs and kwargs["json"] is not None:
        try:
            return _truncate_text(
                json.dumps(kwargs["json"], ensure_ascii=False, indent=2)
            )
        except Exception:
            return _truncate_text(kwargs["json"])
    if "data" in kwargs and kwargs["data"] is not None:
        data = kwargs["data"]
        if isinstance(data, dict):
            return _truncate_text(
                json.dumps(data, ensure_ascii=False, indent=2, default=str)
            )
        return _truncate_text(data)
    return ""


def _serialize_response_body(response) -> str:
    try:
        content_type = response.headers.get("Content-Type", "")
        if any(
            token in content_type
            for token in ("application/json", "text/", "javascript", "xml", "html")
        ):
            return _truncate_text(response.text)
        return f"<{content_type or 'binary'} {len(response.content)} bytes>"
    except Exception as exc:
        return f"<unavailable: {exc}>"


def _log_request_event(entry: dict):
    if request_logger is not None:
        # Only log route and timing metadata. Bodies can contain personal records.
        if "detail" in entry:
            path = entry.get("path", "").partition("?")[0]
            entry = {**entry, "detail": {}, "path": path}
            if entry.get("method"):
                entry["message"] = (entry["method"] + " " + path)
        request_logger(entry)


def _request(method: str, url: str, **kwargs):
    deadline = smart_read_timeout.get()
    if deadline is not None:
        kwargs["timeout"] = deadline(kwargs.get("timeout"))
    started = time.perf_counter()
    request_id = _next_request_id()
    path = _format_request_path(url)
    request_headers = dict(kwargs.get("headers") or {})
    request_body = ""
    _log_request_event(
        {
            "type": "request",
            "level": "info",
            "phase": "start",
            "requestId": request_id,
            "method": method.upper(),
            "path": path,
            "status": None,
            "ok": None,
            "ms": None,
            "message": f"{method.upper()} {path}",
            "detail": {
                "url": url,
                "method": method.upper(),
                "requestHeaders": request_headers,
                "requestBody": request_body,
                "responseHeaders": {},
                "responseBody": "",
                "error": "",
            },
        }
    )
    try:
        response = sess.request(method=method.upper(), url=url, **kwargs)
    except Exception as exc:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        _log_request_event(
            {
                "type": "request",
                "level": "error",
                "phase": "finish",
                "requestId": request_id,
                "method": method.upper(),
                "path": path,
                "status": None,
                "ok": False,
                "ms": elapsed_ms,
                "message": f"{method.upper()} {path} -> ERROR {exc}",
                "detail": {
                    "url": url,
                    "method": method.upper(),
                    "requestHeaders": request_headers,
                    "requestBody": request_body,
                    "responseHeaders": {},
                    "responseBody": "",
                    "error": str(exc),
                },
            }
        )
        raise
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    _log_request_event(
        {
            "type": "request",
            "level": "info" if response.ok else "error",
            "phase": "finish",
            "requestId": request_id,
            "method": method.upper(),
            "path": path,
            "status": response.status_code,
            "ok": response.ok,
            "ms": elapsed_ms,
            "message": f"{method.upper()} {path} -> {response.status_code} ({elapsed_ms}ms)",
            "detail": {
                "url": url,
                "method": method.upper(),
                "requestHeaders": request_headers,
                "requestBody": request_body,
                "responseHeaders": dict(response.headers),
                "responseBody": "",
                "error": "",
            },
        }
    )
    if deadline is not None:
        deadline(None, response.status_code)
    return response


def http_get(url: str, **kwargs):
    return _request("GET", url, **kwargs)


def http_post(url: str, **kwargs):
    return _request("POST", url, **kwargs)


class JwxtError(RuntimeError):
    """教务接口返回了非预期数据（非 JSON、结构不符等）。"""


class JwxtFormatError(JwxtError):
    """A successful HTTP response does not conform to the expected schema."""


class SessionExpiredError(JwxtError):
    """正方教务会话过期。

    正方在会话失效时并不会返回错误码，而是返回 HTTP 200 + 登录页 HTML。
    任何把这种响应当成正常数据继续解析的做法都会静默产出一个空结果
    （0 门课 / 空教学班），所以统一在这里显式抛错。
    """


_LOGIN_PAGE_SNIFF_LIMIT = 20000


def looks_like_login_page(response) -> bool:
    """判断响应体是否是正方登录页（会话过期的唯一信号）。"""
    try:
        text = response.text or ""
    except Exception:
        return False
    if not text:
        return False
    head = text[:_LOGIN_PAGE_SNIFF_LIMIT]
    if not re.search(r"<form|<input", head, flags=re.I):
        return False
    if re.search(r"login_slogin\.html", head, flags=re.I) and re.search(
        r"<form", head, flags=re.I
    ):
        return True
    has_password_input = re.search(r"type=['\"]password['\"]", head, flags=re.I)
    has_account_input = re.search(
        r"(?:id|name)=['\"](?:yhm|mm)['\"]", head, flags=re.I
    )
    return bool(has_password_input and has_account_input)


def ensure_session_valid(response, context: str = "请求"):
    """会话过期（HTTP 200 登录页）时抛 SessionExpiredError，否则原样返回。"""
    global is_authenticated
    if not looks_like_login_page(response):
        return response
    is_authenticated = False
    message = f"{context}：教务会话已过期（返回登录页），请重新登录后重试"
    _log_request_event(
        {
            "type": "business",
            "level": "error",
            "phase": "finish",
            "message": message,
            "ok": False,
            "status": getattr(response, "status_code", None),
            "detail": {
                "url": getattr(response, "url", ""),
                "responseBody": _truncate_text(getattr(response, "text", ""), 2000),
                "error": "session expired: received login page instead of data",
            },
        }
    )
    raise SessionExpiredError(message)


def response_json(response, context: str = "请求"):
    """解析 JSON 响应；登录页与会话过期会显式抛错而不是静默返回空数据。"""
    ensure_session_valid(response, context)
    if not 200 <= response.status_code < 300:
        raise JwxtError(f"{context}返回 HTTP {response.status_code}，请稍后重试。")
    try:
        return response.json()
    except ValueError as exc:
        content_type = (response.headers or {}).get("Content-Type", "")
        raise JwxtFormatError(
            f"{context}返回非 JSON 数据（HTTP {response.status_code}"
            f"{', ' + content_type if content_type else ''}）。请稍后刷新。"
        ) from exc


def rsa_encryption(n, e, msg):
    key = rsa.PublicKey(
        int.from_bytes(base64.b64decode(n), "big"),
        int.from_bytes(base64.b64decode(e), "big"),
    )
    return rsa.encrypt(msg.encode("UTF-8"), key)


def reset_runtime_state():
    global bh_id, xsbj, njdm_id, xkxnm, xkxqm, xqh_id, jg_id, zyfx_id, xbm
    global xslbdm, mzm, xz, ccdm, max_credit_limit, current_credit_display, xkly, xklc
    bh_id = ""
    xsbj = ""
    njdm_id = ""
    xkxnm = ""
    xkxqm = ""
    xqh_id = ""
    jg_id = ""
    zyfx_id = ""
    xbm = ""
    xslbdm = ""
    mzm = ""
    xz = ""
    ccdm = ""
    max_credit_limit = None
    current_credit_display = None
    xkly = "1"
    xklc = "2"


def mask_student_number(student_number: str):
    if len(student_number) <= 4:
        return "*" * len(student_number)
    return f"{student_number[:2]}{'*' * (len(student_number) - 4)}{student_number[-2:]}"


def first_non_empty(*values) -> str:
    for value in values:
        if value not in (None, ""):
            text = str(value).strip()
            if text:
                return text
    return ""


def format_credit_text(credit_value) -> str:
    if credit_value in (None, ""):
        return ""
    value = parse_credit_number(credit_value)
    if value is None:
        return str(credit_value).strip()
    # 学分可为 0.25 等小数。保留数值精度，整数学分仍按 2.0 展示。
    return str(value)


def get_course_credit_text(course_info_list) -> str:
    if not course_info_list:
        return ""
    first = course_info_list[0]
    return format_credit_text(first_non_empty(first.get("xf"), first.get("jxbxf")))


def parse_teacher_display(jsxx: str) -> tuple[str, str]:
    if not jsxx:
        return "", ""
    names = []
    titles = []
    for teacher in jsxx.split(";"):
        teacher = teacher.strip()
        if not teacher:
            continue
        parts = [part.strip() for part in teacher.split("/")]
        if len(parts) >= 2 and parts[1]:
            names.append(parts[1])
        elif parts and parts[0]:
            names.append(parts[0])
        if len(parts) >= 3 and parts[2]:
            titles.append(parts[2])
    return "、".join(names), "、".join(titles)


def parse_teacher_jgh_id(jsxx: str) -> str:
    if not jsxx:
        return ""
    ids = []
    for teacher in jsxx.split(";"):
        teacher = teacher.strip()
        if not teacher:
            continue
        parts = [part.strip() for part in teacher.split("/")]
        if parts and parts[0]:
            ids.append(parts[0])
    return ";".join(ids)


def extract_class_no(jxbmc: str) -> str:
    if not jxbmc:
        return ""
    match = re.search(r"-(\d{5})\s*$", jxbmc)
    return match.group(1) if match else ""


_SLOT_SEGMENT = re.compile(
    r"(?:星期|周)([一二两三四五六日天七1-7])第?([^{}节星期]+)节\{([^{}]*)\}"
)
_SLOT_RANGE = re.compile(r"([0-9]{1,2})(?:[-–—~至]([0-9]{1,2}))?")
_SLOT_WEEKS = re.compile(
    r"第?([0-9]{1,2})(?:周?[-–—~至]第?([0-9]{1,2}))?周?(?:\(([单双])周?\)周?|([单双])周?)?"
)


def _slot_numbers(text, *, weeks):
    # Each week range owns its own parity, e.g. 1-8周(单),9-16周(双).
    numbers = set()
    complete = True
    pattern, maximum = (_SLOT_WEEKS, 53) if weeks else (_SLOT_RANGE, 24)
    for part in re.split(r"[,;、]", text):
        match = pattern.fullmatch(part)
        if not match:
            complete = False
            continue
        start, end = int(match[1]), int(match[2] or match[1])
        if not 1 <= start <= end <= maximum:
            complete = False
            continue
        parity = {"单": 1, "双": 0}.get(match[3] or match[4]) if weeks else None
        values = {v for v in range(start, end + 1) if parity is None or v % 2 == parity}
        if not values:
            complete = False
        numbers.update(values)
    return sorted(numbers), complete and bool(numbers)


def parse_sksj_details(sksj_str):
    """Keep recognized slots even when other meetings need manual review."""
    if not isinstance(sksj_str, str) or not sksj_str:
        return [], False
    text = html.unescape(sksj_str).translate(str.maketrans(
        "，；（）｛｝－～０１２３４５６７８９", ",;(){}-~0123456789"
    ))
    text = re.sub(r"\s+", "", re.sub(r"<br\s*/?>", ";", text, flags=re.I))
    slots = set()
    last, complete = 0, True
    for match in _SLOT_SEGMENT.finditer(text):
        if text[last:match.start()].strip(",;、"):
            complete = False
        last = match.end()
        day = int(match[1]) if match[1].isdigit() else num_map.get(match[1], 7)
        periods, periods_ok = _slot_numbers(match[2], weeks=False)
        weeks, weeks_ok = _slot_numbers(match[3], weeks=True)
        complete &= periods_ok and weeks_ok
        slots.update((week, day, period) for week in weeks for period in periods)
    return sorted(slots), bool(slots and complete and not text[last:].strip(",;、"))


def parse_sksj_to_slots(sksj_str):
    return parse_sksj_details(sksj_str)[0]


def _period_ranges(text):
    """Parse "3-4节" / "第1,2节" / "5" style period text into [(start, end)]."""
    cleaned = re.sub(r"[第节\\s]", "", str(text or ""))
    blocks = []
    for part in re.split(r"[,;、，；]", cleaned):
        match = _SLOT_RANGE.fullmatch(part.strip())
        if not match:
            continue
        start = int(match[1])
        end = int(match[2] or match[1])
        if 1 <= start <= end <= 24:
            blocks.append((start, end))
    return blocks


def term_timetable_to_timetable(term_items, year, term):
    """Convert the published term timetable (xskbcx, readable after course selection
    closes) into the weekly grid shape. Read-only fallback: no ids needed for selecting.
    """
    entries = []
    seen_course = set()
    for item in term_items or []:
        day = item.get("weekday") or 0
        text = str(item.get("periods") or "")
        slots = set()
        weeks = item.get("weeks") or []
        if 1 <= day <= 7:
            for start, end in _period_ranges(text):
                for period in range(start, end + 1):
                    for week in weeks:
                        slots.add((week, day, period))
        day_label = "周" + "一二三四五六日"[day - 1] if 1 <= day <= 7 else ""
        entries.append({
            "name": item.get("name") or "",
            "categoryId": "",
            "kchId": item.get("code") or "",
            "jxbId": "",
            "doJxbId": "",
            "classNo": "",
            "creditText": "",
            "creditValue": None,
            "cxbj": "0",
            "kklxmc": "",
            "zixf": "0",
            "sxbj": "1",
            "sfktk": "0",
            "teacherName": item.get("teacher") or "",
            "teacherTitle": "",
            "location": item.get("location") or "",
            "sksj": " ".join(v for v in (day_label,
                ("第" + text + "节" if text else ""),
                item.get("weeksText") or "") if v),
            "slots": sorted(slots),
            "timeComplete": bool(slots),
            "rawData": None,
        })
        if item.get("code"):
            seen_course.add(item.get("code"))
    return {
        "entries": entries,
        "selectedCourseIds": sorted(seen_course),
        "selectedClassIds": [],
        "selectedDoJxbIds": [],
        "maxCredit": 32.0,
        "currentCredit": 0.0,
        "readonly": True,
        "source": "published",
        "termLabel": f"{year}-{term}",
    }


def published_term_label():
    """Year/term of the published timetable. Prefer the selection page context;
    fall back to the current calendar term when the selection context is empty
    (e.g. course selection is closed, so the index page never fills xkxnm/xkxqm)."""
    yn = re.sub(r"\D", "", str(xkxnm or ""))
    if len(yn) >= 4:
        return yn[:4], ("1" if str(xkxqm) == "3" else "2")
    from datetime import date
    today = date.today()
    month = today.month
    if month >= 8:
        return str(today.year), "1"
    if month == 1:
        return str(today.year - 1), "1"
    return str(today.year - 1), "2"


def _login_read(url, stage, referrer=None, *, submitted=False):
    # One retry for transient failures on idempotent reads only.
    headers = {**header, **({"Referer": referrer} if referrer else {})}
    suffix = "登录结果待确认，请稍后再试。" if submitted else "尚未向教务系统提交账号密码。"
    for attempt in range(2):
        try:
            res = http_get(url, headers=headers, timeout=(8, REQ_TIMEOUT["login"]), allow_redirects=False)
        except requests.exceptions.SSLError as exc:
            raise JwxtError(f"{stage}的安全连接中断。{suffix}") from exc
        except (requests.Timeout, requests.ConnectionError) as exc:
            if attempt:
                raise JwxtError(f"{stage}连接失败或超时。{suffix}") from exc
        else:
            if res.status_code == 200:
                return res
            if res.status_code not in (502, 503, 504) or attempt:
                raise JwxtError(f"{stage}返回 HTTP {res.status_code}。{suffix}")
        time.sleep(1)


def _login_prepare():
    url = base_url + "/jwglxt/xtgl/login_slogin.html"
    page = _login_read(url, "打开登录页")
    inputs = _extract_hidden_inputs(page.text)
    if not {"yhm", "mm"}.issubset(inputs):
        raise JwxtError("未识别教务登录表单，请在学校官网确认是否需要统一认证。未提交密码。")
    key_res = _login_read(base_url + "/jwglxt/xtgl/login_getPublicKey.html", "获取登录公钥", url)
    try:
        key = key_res.json()
    except ValueError as exc:
        raise JwxtError("教务登录公钥响应无效，未提交密码。") from exc
    if not isinstance(key, dict) or not key.get("modulus") or not key.get("exponent"):
        raise JwxtError("教务登录公钥不完整，未提交密码。")
    return url, inputs.get("csrftoken", ""), key


def do_login(log_func, debug_func):
    debug_func("正在建立教务会话并获取登录公钥…")
    url, csrf, key = _login_prepare()
    mm = base64.b64encode(rsa_encryption(key["modulus"], key["exponent"], PASSWORD)).decode()
    form = {"language": "zh_CN", "yhm": STUDENT_NUMBER, "mm": mm}
    if csrf:
        form["csrftoken"] = csrf
    debug_func("正在提交登录表单…")
    try:
        req = http_post(url, headers={**header, "Referer": url, "Origin": base_url},
                        data=form, allow_redirects=False, timeout=(8, REQ_TIMEOUT["login"]))
    except requests.RequestException as exc:
        raise JwxtError("提交登录表单时连接异常，结果未知，未自动重试。") from exc
    if req.status_code not in (302, 303):
        if req.status_code == 200:
            for marker, reason in (("验证码错误", "需在官网完成验证码"),
                                   ("验证码不正确", "需在官网完成验证码"),
                                   ("用户名或密码不正确", "用户名或密码不正确"),
                                   ("用户名或密码错误", "用户名或密码错误"),
                                   ("密码错误次数过多", "请暂停尝试并到官网查看账号状态")):
                if marker in req.text:
                    raise JwxtError("教务系统提示：" + reason)
            raise JwxtError("教务系统返回登录页，请在官网查看是否需要验证。未自动重试。")
        raise JwxtError(f"提交登录表单返回 HTTP {req.status_code}，未自动重试。")
    identity = _login_read(
        base_url + "/jwglxt/xtgl/index_cxYhxxIndex.html?xt=jw&localeKey=zh_CN&gnmkdm=index",
        "确认账号登录状态", url, submitted=True,
    )
    found = re.search(r'''xh_id=([^&"'\s]+)''', identity.text)
    if (looks_like_login_page(identity) or (found and found.group(1) != STUDENT_NUMBER)
            or (not found and "media-heading" not in identity.text)):
        raise JwxtError("尚未确认教务登录状态，请在学校官网检查验证提示。")
    log_func("已确认教务登录成功。")
    return True


def parse_credit_number(value):
    try:
        credit = float(value)
    except (TypeError, ValueError):
        return None
    return credit if math.isfinite(credit) and credit >= 0 else None


def fetch_big_list(log_func, debug_func):
    global bh_id, xsbj, njdm_id, xkxnm, xkxqm, xqh_id, jg_id, zyfx_id, xbm
    global xslbdm, mzm, xz, ccdm, max_credit_limit, current_credit_display, xkly, xklc
    try:
        text = ensure_session_valid(
            http_get(
                base_url + "/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html?gnmkdm=N253512",
                timeout=REQ_TIMEOUT["big_list"],
            ),
            "选课首页",
        ).text
        if "您不在可选课名单中" in text:
            log_func("错误：当前不在选课名单中")
            return []
        # 首页学分可能随选退课变化，每次刷新都重新读取，区分 0 和缺项。
        fields = _extract_hidden_inputs(text)
        max_credit_limit = parse_credit_number(fields.get("xkzgxf"))
        current_credit_display = parse_credit_number(fields.get("zxfs"))
        if bh_id == "":
            try:
                bh_id = re.findall(r'id="bh_id" value="(.*)"', text)[0]
                xsbj = re.findall(r'id="xsbj" value="(.*)"', text)[0]
                njdm_id = re.findall(r'id="njdm_id" value="(.*)"', text)[0]
                xkxnm = re.findall(r'id="xkxnm" value="(.*)"', text)[0]
                xkxqm = re.findall(r'id="xkxqm" value="(.*)"', text)[0]
                xqh_id = re.findall(r'id="xqh_id" value="(.*)"', text)[0]
                jg_id = re.findall(r'id="jg_id_1" value="(.*)"', text)[0]
                zyfx_id = re.findall(r'id="zyfx_id" value="(.*)"', text)[0]
                xbm = re.findall(r'id="xbm" value="(.*)"', text)[0]
                xslbdm = re.findall(r'id="xslbdm" value="(.*)"', text)[0]
                mzm = re.findall(r'id="mzm" value="(.*)"', text)[0]
                xz = re.findall(r'id="xz" value="(.*)"', text)[0]
                ccdm = re.findall(r'id="ccdm" value="(.*)"', text)[0]
                try:
                    first_kklxdm = re.findall(r'id="firstKklxdm" value="(.*?)"', text)[0]
                    first_xkkz_id = re.findall(r'id="firstXkkzId" value="(.*?)"', text)[0]
                    page_zyh_id = re.findall(r'id="zyh_id" value="(.*?)"', text)[0]
                    xszxzt = re.findall(r'id="xszxzt" value="(.*?)"', text)[0]
                    display_text = http_post(
                        url=base_url
                        + "/jwglxt/xsxk/zzxkyzb_cxZzxkYzbDisplay.html?gnmkdm=N253512",
                        data={
                            "xkkz_id": first_xkkz_id,
                            "kklxdm": first_kklxdm,
                            "xszxzt": xszxzt,
                            "njdm_id": njdm_id,
                            "zyh_id": page_zyh_id,
                            "kspage": "0",
                            "jspage": "0",
                        },
                        timeout=REQ_TIMEOUT["big_list"],
                    ).text
                    xklc_match = re.findall(r'id="xklc" value="(.*?)"', display_text)
                    if xklc_match and xklc_match[0]:
                        xklc = xklc_match[0]
                        debug_func(f"选课轮次 xklc={xklc}")
                except SessionExpiredError:
                    raise
                except Exception:
                    debug_func("获取选课轮次失败，沿用默认 xklc")
                debug_func("页面参数解析成功")
            except SessionExpiredError:
                raise
            except Exception as exc:
                raise JwxtError(
                    f"解析选课首页参数失败（可能登录态无效或页面结构变更）: {exc}"
                ) from exc
        lst = re.findall(r'onclick="queryCourse\((.*)\)', text)
        if lst:
            lst = [item.replace("'", "").split(",")[1:] for item in lst]
            final_list = []
            for index, label in enumerate(
                re.findall(r'role="tab" data-toggle="tab">(.*)</a>', text)
            ):
                final_list.append([label] + lst[index])
            return final_list
        first_kklxmc = re.findall(r'id="firstKklxmc" value="(.*?)"', text)
        first_kklxdm = re.findall(r'id="firstKklxdm" value="(.*?)"', text)
        first_xkkz_id = re.findall(r'id="firstXkkzId" value="(.*?)"', text)
        first_njdm_id = re.findall(r'id="firstNjdmId" value="(.*?)"', text)
        first_zyh_id = re.findall(r'id="firstZyhId" value="(.*?)"', text)
        first_xkkz_xh = re.findall(r'id="firstXkkzXh" value="(.*?)"', text)
        if first_kklxdm and first_kklxmc:
            xkly = "0"
            return [[
                first_kklxmc[0],
                first_kklxdm[0],
                first_xkkz_id[0] if first_xkkz_id else "",
                first_njdm_id[0] if first_njdm_id else njdm_id,
                first_zyh_id[0] if first_zyh_id else "",
                first_xkkz_xh[0] if first_xkkz_xh else "",
            ]]
        return []
    except JwxtError:
        raise
    except Exception as exc:
        log_func(f"获取列表异常: {exc}")
        debug_func(f"获取大类异常: {exc}")
        return []


def fetch_small_list(target, log_func, debug_func, page=1, remote_filters=None, *,
                     page_size=COURSE_PAGE_SIZE, offset=None):
    rwlx = "1" if target[0] == "主修课程" else "2"
    zyh_id = target[4]
    kklxdm = target[1]
    grade = target[3]
    xkkz_id = target[2]
    start = ((page - 1) * page_size if offset is None else offset) + 1
    end = start + page_size - 1
    data = {
        "xklc": xklc,
        "rwlx": rwlx,
        "xkly": xkly,
        "bklx_id": "0",
        "sfkkjyxdxnxq": "0",
        "xqh_id": xqh_id,
        "jg_id": jg_id,
        "njdm_id_1": grade,
        "zyh_id_1": zyh_id,
        "zyh_id": zyh_id,
        "zyfx_id": zyfx_id,
        "njdm_id": grade,
        "bh_id": bh_id,
        "bjgkczxbbjwcx": "0",
        "xbm": xbm,
        "xslbdm": xslbdm,
        "mzm": mzm,
        "xz": xz,
        "ccdm": ccdm,
        "xsbj": xsbj,
        "sfkknj": "1",
        "sfkkzy": "1",
        "kzybkxy": "0",
        "sfznkx": "0",
        "zdkxms": "1",
        "sfkxq": "0",
        "sfkcfx": "0",
        "kkbk": "1",
        "kkbkdj": "0",
        "sfkgbcx": "1",
        "sfrxtgkcxd": "1",
        "tykczgxdcs": "0",
        "xkxnm": xkxnm,
        "xkxqm": xkxqm,
        "kklxdm": kklxdm,
        "bbhzxjxb": "0",
        "xkkz_id": xkkz_id,
        "xkkz_xh": target[5] if len(target) > 5 else "",
        "rlkz": "0",
        "xkzgbj": "0",
        "kspage": str(start),
        "jspage": str(end),
        "jxbzb": "",
    }
    data.update(build_remote_filter_params(remote_filters))
    try:
        req = response_json(
            http_post(
                url=base_url
                + "/jwglxt/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html?gnmkdm=N253512",
                data=data,
                timeout=REQ_TIMEOUT["small_list"],
            ),
            f"课程列表({target[0]} 第{page}页)",
        )
    except SessionExpiredError:
        raise
    except requests.Timeout as exc:
        raise JwxtError(
            f"获取课程列表超时（{target[0]} 第{page}页），请稍后重试"
        ) from exc
    except JwxtError:
        raise
    except Exception as exc:
        raise JwxtError(f"获取课程列表失败（{target[0]} 第{page}页）: {exc}") from exc
    if not isinstance(req, dict) or not isinstance(req.get("tmpList"), list):
        raise JwxtFormatError(
            f"{target[0]}第 {page} 页未返回课程列表，请检查选课开放时间或稍后重新筛选。"
        )
    smart = smart_read_timeout.get() is not None
    if smart and (
        req.get("success") is False or req.get("error") or
        (not req["tmpList"] and str(req.get("flag", "")).lower() in ("0", "false", "error", "fail"))
    ):
        raise JwxtError(f"{target[0]}第 {page} 页查询被拒绝，请检查教务系统提示和选课开放时间。")
    ret_data = {}
    for clz in req["tmpList"]:
        if (not isinstance(clz, dict) or type(clz.get("kch_id")) not in (str, int)
                or not str(clz["kch_id"]).strip()):
            raise JwxtFormatError(f"{target[0]}第 {page} 页含无效课号，请稍后重新筛选。")
        # Smart previews use string keys. Group before counting distinct courses
        # so a numeric code and its string form cannot overwrite each other.
        code = str(clz["kch_id"]).strip() if smart else clz["kch_id"]
        ret_data.setdefault(code, []).append(clz)
    item_count = len(req["tmpList"])
    return {
        "courses": ret_data,
        "page": page,
        "count": item_count,
        "has_more": item_count >= page_size,
        "next_page": page + 1,
    }


def fetch_class_detail_and_plan(
    kklxdm,
    kch_id,
    zyh_id,
    xkkz_id,
    rwlx,
    log_func,
    debug_func,
    remote_filters=None,
):
    data = {
        "rwlx": rwlx,
        "xklc": xklc,
        "xkly": xkly,
        "bklx_id": "0",
        "sfkkjyxdxnxq": "0",
        "xqh_id": xqh_id,
        "jg_id": jg_id,
        "zyh_id": zyh_id,
        "zyfx_id": zyfx_id,
        "njdm_id": njdm_id,
        "bh_id": bh_id,
        "xbm": xbm,
        "xslbdm": xslbdm,
        "mzm": mzm,
        "xz": xz,
        "ccdm": ccdm,
        "xsbj": xsbj,
        "sfkknj": "1",
        "sfkkzy": "1",
        "kzybkxy": "0",
        "sfznkx": "0",
        "zdkxms": "1",
        "sfkxq": "0",
        "sfkcfx": "0",
        "bbhzxjxb": "0",
        "kkbk": "0",
        "kkbkdj": "0",
        "xkxnm": xkxnm,
        "xkxqm": xkxqm,
        "xkxskcgskg": "0",
        "rlkz": "0",
        "kklxdm": kklxdm,
        "kch_id": kch_id,
        "jxbzcxskg": "0",
        "xkkz_id": xkkz_id,
        "cxbj": "0",
        "fxbj": "0",
    }
    data.update(build_remote_filter_params(remote_filters))
    try:
        return response_json(
            http_post(
                url=base_url
                + "/jwglxt/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html?gnmkdm=N253512",
                data=data,
                timeout=REQ_TIMEOUT["class_detail"],
            ),
            f"教学班列表(KCH={kch_id})",
        )
    except requests.Timeout:
        if smart_read_timeout.get() is not None:
            raise
        debug_func(f"教学班查询超时（课号 {kch_id}）")
        return None
    except SessionExpiredError:
        raise
    except JwxtError:
        raise
    except Exception as exc:
        if smart_read_timeout.get() is not None:
            raise
        debug_func(f"查询详情异常: {exc}")
        return None


def execute_choose(
    jxb_id, kch_id, kcmc, rwlx, xkkz_id, grade, zyh_id, kklxdm, debug_func
):
    data = {
        "jxb_ids": jxb_id,
        "kch_id": kch_id,
        "kcmc": kcmc,
        "rwlx": rwlx,
        "rlkz": "0",
        "rlzlkz": "0",
        "sxbj": "0",
        "xxkbj": "0",
        "qz": "0",
        "cxbj": "0",
        "xkkz_id": xkkz_id,
        "njdm_id": grade,
        "zyh_id": zyh_id,
        "kklxdm": kklxdm,
        "xklc": "1",
        "xkxnm": xkxnm,
        "xkxqm": xkxqm,
    }
    try:
        debug_func(f"发送选课请求: JXB={jxb_id}")
        return http_post(
            url=base_url + "/jwglxt/xsxk/zzxkyzbjk_xkBcZyZzxkYzb.html?gnmkdm=N253512",
            data=data,
            timeout=REQ_TIMEOUT["choose"],
        )
    except SessionExpiredError:
        raise
    except Exception as exc:
        debug_func(f"选课请求异常: {exc}")
        return None


def execute_withdraw(jxb_id, kch_id, debug_func):
    data = {
        "kch_id": kch_id,
        "jxb_ids": jxb_id,
        "xkxnm": xkxnm,
        "xkxqm": xkxqm,
        "txbsfrl": "0",
    }
    try:
        debug_func(f"发送退课请求: JXB={jxb_id}")
        return http_post(
            url=base_url + "/jwglxt/xsxk/zzxkyzb_tuikBcZzxkYzb.html?gnmkdm=N253512",
            data=data,
            timeout=REQ_TIMEOUT["withdraw"],
        )
    except SessionExpiredError:
        raise
    except Exception as exc:
        debug_func(f"退课请求异常: {exc}")
        return None


_COURSE_DETAIL_FIELDS = {
    "课程代码": "code",
    "课程名称": "name",
    "课程英文名称": "englishName",
    "开课学院": "academy",
    "学分": "credits",
    "课程类别": "category",
    "课程归属": "ownership",
    "开课学期": "term",
    "成绩录入级别": "gradeLevel",
    "可否申请免听": "canAudit",
    "统一安排补考否": "makeupExam",
    "可否快速选课": "quickSelect",
    "课程启用年级": "startYear",
    "是否是实践课": "isPractice",
    "是否可补考": "canRetake",
    "面向对象": "targetAudience",
    "周学时": "weeklyHours",
    "预修课": "prerequisites",
    "课程简介": "introduction",
    "教学大纲": "syllabus",
}

_TEACHER_DETAIL_FIELDS = {
    "教师姓名": "name",
    "姓名拼音": "pinyin",
    "性别": "gender",
    "所在单位": "department",
    "最高学历": "education",
    "电子邮箱": "email",
    "研究方向": "research",
    "科室名称": "office",
    "职称": "title",
    "教师简介": "introduction",
}

_TD_ROW_RE = re.compile(
    r"<td[^>]*>\s*([^<{]+?)\s*<!--.*?-->\s*</td>\s*"
    r"<td[^>]*align=\"left\">(.*?)</td>",
    re.DOTALL,
)
_TD_ROW_WIDE_RE = re.compile(
    r"<td[^>]*>\s*([^<{]+?)\s*<!--.*?-->\s*</td>\s*"
    r"<td[^>]*colspan=\"\d+\">(.*?)</td>",
    re.DOTALL,
)
_LABEL_VALUE_RE = re.compile(
    r"<label[^>]*>\s*([^<{]+?)\s*<!--.*?-->\s*</label>\s*<div[^>]*>(.*?)</div>",
    re.DOTALL,
)


def _strip_tags(s):
    return html.unescape(re.sub(r"<[^>]+>", "", s)).strip()


def fetch_course_detail(kch_id, debug_func=print):
    try:
        debug_func(f"查询课程详情: KCH={kch_id}")
        resp = http_post(
            url=base_url + "/jwglxt/xkgl/common_cxKcxxModel.html?gnmkdm=N253512",
            data={"kch_id": kch_id},
            timeout=REQ_TIMEOUT["course_detail"],
        )
        ensure_session_valid(resp, f"课程详情(KCH={kch_id})")
        text = resp.text
        result = {}
        for label, raw_val in _TD_ROW_RE.findall(text):
            key = _COURSE_DETAIL_FIELDS.get(label.strip())
            if key:
                result[key] = _strip_tags(raw_val)
        for label, raw_val in _TD_ROW_WIDE_RE.findall(text):
            key = _COURSE_DETAIL_FIELDS.get(label.strip())
            if key:
                result[key] = _strip_tags(raw_val)
        if not result:
            raise JwxtError(
                f"课程详情解析为空(KCH={kch_id})，可能页面结构变更或会话异常"
            )
        return result
    except JwxtError:
        raise
    except Exception as exc:
        debug_func(f"查询课程详情异常: {exc}")
        return None


def fetch_teacher_detail(jgh_id, kch_id, debug_func=print):
    try:
        debug_func(f"查询教师详情: JGH={jgh_id} KCH={kch_id}")
        resp = http_post(
            url=base_url + "/jwglxt/xkgl/common_cxJsxxModel.html?gnmkdm=N253512",
            data={"jgh_id": jgh_id, "kch_id": kch_id},
            timeout=REQ_TIMEOUT["teacher_detail"],
        )
        ensure_session_valid(resp, f"教师详情(JGH={jgh_id})")
        text = resp.text
        result = {}
        for label, raw_val in _LABEL_VALUE_RE.findall(text):
            key = _TEACHER_DETAIL_FIELDS.get(label.strip())
            if key:
                result[key] = _strip_tags(raw_val)
        if not result:
            raise JwxtError(
                f"教师详情解析为空(JGH={jgh_id})，可能页面结构变更或会话异常"
            )
        return result
    except JwxtError:
        raise
    except Exception as exc:
        debug_func(f"查询教师详情异常: {exc}")
        return None


def fetch_academic_course_basic_info(kch_id, debug_func=print):
    try:
        debug_func(f"查询学业课程基本信息: KCH={kch_id}")
        ts = int(time.time() * 1000)
        url = (
            base_url
            + f"/jwglxt/jxjhgl/common_cxKcJbxx.html?id={kch_id}&time={ts}&gnmkdm=N105515"
        )
        resp = http_post(url, timeout=REQ_TIMEOUT["course_detail"])
        ensure_session_valid(resp, f"学业课程基本信息(KCH={kch_id})")
        if not 200 <= resp.status_code < 300:
            raise JwxtError(f"学业课程基本信息返回 HTTP {resp.status_code}，请稍后重试。")
        text = resp.text

        result = {"kchId": kch_id}

        labels = {
            "课程代码": "courseCode",
            "课程中文名称": "name",
            "课程英文名称": "englishName",
            "开课部门": "academy",
            "学分": "credits",
            "课程类别": "category",
            "课程归属": "ownership",
            "课程负责人": "director",
            "是否实践课标记": "isPracticeText",
            "实践周数": "practiceWeeks",
            "预修要求": "prerequisites",
            "成绩录入级别": "gradeLevel",
            "申请免听标记": "canAudit",
            "统一安排补考标记": "makeupExam",
            "快速选课标记": "quickSelect",
            "课程启用年级": "startYear",
            "面向对象": "targetAudience",
            "备注": "remarks",
            "中文课程简介": "introductionZh",
            "英文课程简介": "introductionEn",
            "中文教学大纲": "syllabusZh",
            "英文教学大纲": "syllabusEn",
        }

        for label_key, field_name in labels.items():
            m = re.search(
                r"<td[^>]*>\s*"
                + re.escape(label_key)
                + r"\s*</td>\s*<th[^>]*>\s*(.*?)\s*</th>",
                text,
                re.DOTALL,
            )
            if m:
                result[field_name] = _strip_tags(m.group(1))

        hours_m = re.search(r"课程学时[：:]\s*([\d.]+)", text)
        if hours_m:
            result["totalHours"] = hours_m.group(1)

        hour_rows = re.findall(
            r"<td[^>]*class=\"align-center\"[^>]*>\s*(.*?)\s*</td>"
            r"\s*<td[^>]*class=\"align-center\"[^>]*>\s*(.*?)\s*</td>"
            r"\s*<td[^>]*class=\"align-center\"[^>]*>\s*(.*?)\s*</td>"
            r"\s*<td[^>]*class=\"align-center\"[^>]*>\s*(.*?)\s*</td>",
            text,
            re.DOTALL,
        )
        if hour_rows:
            result["hoursBreakdown"] = [
                {
                    "item": _strip_tags(r[0]),
                    "weekly": _strip_tags(r[1]),
                    "total": _strip_tags(r[2]),
                    "mark": _strip_tags(r[3]),
                }
                for r in hour_rows
            ]

        return result
    except JwxtError:
        raise
    except Exception as exc:
        debug_func(f"查询学业课程基本信息异常: {exc}")
        return None


def merge_class_data(class_list_req, course_info_list):
    final_data = []
    detail_by_jxb_id = {
        item.get("jxb_id"): item for item in course_info_list if item.get("jxb_id")
    }
    if detail_by_jxb_id:
        for clz in class_list_req:
            detail = detail_by_jxb_id.get(clz.get("jxb_id"))
            if detail is not None:
                final_data.append([clz, detail])
    if final_data:
        return final_data
    for clz, detail in zip(class_list_req, course_info_list):
        final_data.append([clz, detail])
    return final_data


def _candidate_terms():
    """候选学年学期：当前自然学年 + 相邻学年，学期用朝晖码 3(第1学期)/12(第2学期)。"""
    from datetime import date
    today = date.today()
    year = today.year
    terms = []
    for y in (year, year - 1, year + 1):
        for q in ("3", "12"):
            terms.append((str(y), q))
    return terms


def _query_choosed(xnm, xqm, log_func=None):
    data = {
        "jg_id": jg_id,
        "njdm_id": njdm_id,
        "zyfx_id": zyfx_id,
        "bh_id": bh_id,
        "xz": xz,
        "ccdm": ccdm,
        "xqh_id": xqh_id,
        "xkxnm": str(xnm),
        "xkxqm": str(xqm),
        "xkly": xkly,
    }
    response = http_post(
        url=base_url + "/jwglxt/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html?gnmkdm=N253512",
        data=data,
        timeout=REQ_TIMEOUT["choosed_list"],
    )
    items = response_json(response, "已选课程列表")
    if not isinstance(items, list) or any(not isinstance(row, dict) for row in items):
        raise JwxtError("已选课程列表格式异常，请重新加载课表")
    return items


def _rows_in_selection_window(items):
    """isInxksj=1 表示该课处于「选课时间」内，即本轮选课。空列表视为不在窗口。"""
    for row in items:
        if str(row.get("isInxksj")) == "1":
            return True
    return False


def _term_order(xqm):
    return 2 if str(xqm) == "12" else 1


def detect_selection_term(log_func=None):
    """定位「本轮选课」学期。

    优先返回 isInxksj=1（正处于选课时间）的学期；
    若选课窗口已关闭（isInxksj 全为 0），退回「有选课记录中最靠后的学期」=
    最近一轮选课的目标学期（例如秋季学期正在选下一年春季课）。
    只在探测到非空已选列表时才返回，避免把空学期当成本轮。
    """
    found = []
    for xnm, xqm in _candidate_terms():
        try:
            items = _query_choosed(xnm, xqm, log_func)
        except Exception:
            continue
        if not items:
            continue
        found.append((str(xnm), str(xqm), items))
    if not found:
        return None
    # 1) 正在选课的学期最优先
    for xnm, xqm, items in found:
        if _rows_in_selection_window(items):
            if log_func:
                log_func(f"本轮选课学期: {xnm} 第{qm_label(xqm)}学期（选课中），已选 {len(items)} 门")
            return xnm, xqm
    # 2) 窗口关闭时，取最靠后的学期作为最近一轮选课
    xnm, xqm, items = max(found, key=lambda t: (int(t[0]), _term_order(t[1])))
    if log_func:
        log_func(f"本轮选课学期: {xnm} 第{qm_label(xqm)}学期（最近一轮），已选 {len(items)} 门")
    return xnm, xqm
def fetch_choosed_list(log_func=None, debug_func=None):
    """单次读取「已选课程列表」，使用当前 xkxnm/xkxqm 上下文（不做学期探测）。
    学期定位由 detect_selection_term() 在显示层完成。"""
    data = {
        "jg_id": jg_id,
        "njdm_id": njdm_id,
        "zyfx_id": zyfx_id,
        "bh_id": bh_id,
        "xz": xz,
        "ccdm": ccdm,
        "xqh_id": xqh_id,
        "xkxnm": xkxnm,
        "xkxqm": xkxqm,
        "xkly": xkly,
    }
    try:
        response = http_post(
            url=base_url
            + "/jwglxt/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html?gnmkdm=N253512",
            data=data,
            timeout=REQ_TIMEOUT["choosed_list"],
        )
        items = response_json(response, "已选课程列表")
        if not isinstance(items, list) or any(not isinstance(row, dict) for row in items):
            raise JwxtError("已选课程列表格式异常，请重新加载课表")
        return items
    except JwxtError:
        raise
    except Exception as exc:
        if log_func:
            log_func(f"获取已选课程失败: {exc}")
        raise JwxtError("获取已选课程失败，请重新加载课表") from exc

def qm_label(xqm):
    return "1" if str(xqm) == "3" else ("2" if str(xqm) == "12" else str(xqm))

def _extract_hidden_inputs(text: str) -> dict:
    values = {}
    for tag in re.findall(r"<input\b[^>]*>", text, flags=re.I):
        name_match = re.search(r"\bname=['\"]([^'\"]*)", tag, flags=re.I)
        id_match = re.search(r"\bid=['\"]([^'\"]*)", tag, flags=re.I)
        value_match = re.search(r"\bvalue=['\"]([^'\"]*)", tag, flags=re.I)
        key = name_match or id_match
        if key:
            values[key.group(1)] = html.unescape(
                value_match.group(1) if value_match else ""
            )
    return values


def _clean_academic_node_label(raw_label: str) -> str:
    label = raw_label.replace("&nbsp;", " ")
    label = re.sub(r"\"\s*\+\s*\$\.i18n\.get\('yqxf'\).*?\+\s*\"", "要求学分", label)
    label = re.sub(r"\"\s*\+\s*\$\.i18n\.get\('hdxf'\).*?\+\s*\"", "获得学分", label)
    label = re.sub(r"\"\s*\+\s*\$\.i18n\.get\('whdxf'\).*?\+\s*\"", "未获得学分", label)
    label = re.sub(r"\"\s*\+\s*\$\.i18n\.get\('.*?'\).*?\+\s*\"", " ", label)
    label = re.sub(r"<[^>]*>", " ", label)
    label = re.sub(r"[\"+]", " ", label)
    label = html.unescape(label)
    label = re.sub(r"\s+", " ", label).strip()
    label = re.sub(r"\s*(要求学分|获得学分|未获得学分):.*$", "", label).strip()
    return label


def _academic_credit_status(
    earned: str, required: str, passed: bool
) -> tuple[str, str]:
    earned_value = parse_credit_number(earned)
    required_value = parse_credit_number(required)
    if earned_value is None or required_value is None:
        return ("unknown", "未知")
    if earned_value < required_value:
        return ("not_full", "学分未满")
    if not passed:
        return ("node_failed", "节点未过")
    if earned_value == required_value:
        return ("full", "学分已满")
    return ("overflow", "学分超出")


def _academic_substitute_status(value: str) -> tuple[str, str]:
    parts = [part for part in str(value or "").split(",") if part]
    if "1" in parts:
        return ("external_course", "校外课程替代节点")
    if "2" in parts:
        return ("internal_course", "校内课程替代节点")
    if "3" in parts:
        return ("node", "节点替代")
    return ("none", "")


def _academic_course_status(code, max_score="") -> tuple[str, str]:
    raw = str(code or "")
    if raw == "1" or max_score == "未开放":
        return ("studying", "在修")
    if raw == "2":
        return ("failed", "未过")
    if raw == "3":
        return ("not_started", "未修")
    if raw in ("4", "21"):
        return ("passed", "已修")
    if raw in ("5", "6", "7", "8", "9"):
        return ("substituted", "课程替代")
    if raw == "10":
        return ("warning_ignored", "预警不审核")
    return ("unknown", raw)


def parse_academic_page(text: str) -> dict:
    original_page = text
    hidden = _extract_hidden_inputs(text)
    # The registrar emits both HTML and quoted HTML fragments inside scripts.
    # Normalize only the node attributes used by this parser.
    def normalize_title(match):
        attrs = _extract_hidden_inputs_for_tag(match.group(0))
        if "title1" not in attrs.get("class", "").split() or not attrs.get("id", "").startswith("p"):
            return match.group(0)
        fields = ("id", "yxxf", "yqzdxf", "sftg")
        return "<p class='title1' " + " ".join(f"{k}='{attrs.get(k, '')}'" for k in fields) + ">"
    def _extract_hidden_inputs_for_tag(tag):
        return {k.lower(): v for k, _, v in re.findall(r"""([\w:-]+)\s*=\s*(['"])(.*?)\2""", tag, re.S)}
    text = re.sub(r"<p\b[^>]*>", normalize_title, text, flags=re.I)
    gpa_match = re.search(
        r'name=["\']showGpa["\'].*?<font[^>]*color:\s*red[^>]*>\s*([0-9.]+)',
        text,
        re.S,
    )
    plan_counts_match = re.search(
        r"计划总课程.*?&nbsp;([0-9]+)&nbsp;.*?通过.*?&nbsp;([0-9]+)&nbsp;.*?未通过.*?&nbsp;([0-9]+)&nbsp;.*?未修.*?&nbsp;([0-9]+)&nbsp;.*?在读\s*&nbsp;([0-9]+)",
        text,
        re.S,
    )
    outside_counts_match = re.search(
        r"计划外.*?通过.*?&nbsp;([0-9]+)&nbsp;.*?未通过.*?&nbsp;([0-9]+)&nbsp;",
        text,
        re.S,
    )
    node_pattern = re.compile(
        r"""<li\b[^>]*?\bid\s*=\s*['"]li(?P<li_id>[^'"]*)['"](?P<body>.*?)<span\b[^>]*?\bid\s*=\s*['"]showKc""", re.S | re.I
    )
    nodes_by_id = {}
    for match in node_pattern.finditer(text):
        body = match.group("body")
        p_match = re.search(
            r"<p class='title1' id='p(?P<p_id>[^']*)' yxxf='(?P<earned>[^']*)' "
            r"yqzdxf='(?P<required>[^']*)' sftg='(?P<passed>[^']*)'>(?P<label>.*?)$",
            body,
            re.S,
        )
        if not p_match:
            continue
        node_id = p_match.group("p_id") or match.group("li_id")
        if node_id in nodes_by_id:
            continue
        parent_match = re.search(r"""fxfyqjd_id\s*=\s*['"]([^'"]*)['"]""", body)
        jdkcsx_match = re.search(r"""jdkcsx\s*=\s*['"]([^'"]*)['"]""", body)
        sfmjd_match = re.search(r"""sfmjd\s*=\s*['"]([^'"]*)['"]""", body)
        thzt_match = re.search(
            rf"id\s*=\s*'thzt{re.escape(node_id)}' value='([^']*)'", text
        )
        credit_status, credit_status_text = _academic_credit_status(
            p_match.group("earned"),
            p_match.group("required"),
            p_match.group("passed") == "1",
        )
        substitute_status, substitute_status_text = _academic_substitute_status(
            thzt_match.group(1) if thzt_match else ""
        )
        nodes_by_id[node_id] = {
            "id": node_id,
            "parentId": parent_match.group(1) if parent_match else "",
            "name": _clean_academic_node_label(p_match.group("label")) or node_id,
            "earnedCredit": format_credit_text(p_match.group("earned")),
            "requiredCredit": format_credit_text(p_match.group("required")),
            "passed": p_match.group("passed") == "1",
            "creditStatus": credit_status,
            "creditStatusText": credit_status_text,
            "substituteStatus": substitute_status,
            "substituteStatusText": substitute_status_text,
            "courseSource": jdkcsx_match.group(1) if jdkcsx_match else "",
            "isLeaf": (sfmjd_match.group(1) if sfmjd_match else "") == "1",
            "children": [],
            "courses": [],
        }
    for node in nodes_by_id.values():
        parent = nodes_by_id.get(node["parentId"])
        if parent:
            parent["children"].append(node)
    roots = [
        node for node in nodes_by_id.values() if not nodes_by_id.get(node["parentId"])
    ]
    return {
        "params": {
            key: hidden.get(key, "")
            for key in [
                "xh_id",
                "cjlrxn",
                "cjlrxq",
                "bkcjlrxn",
                "bkcjlrxq",
                "xscjcxkz",
                "cjcxkzzt",
                "cjztkz",
                "cjzt",
            ]
        },
        "rawHtml": original_page,  # private preview only
        "rawDetailJson": [],
        "summary": {
            "serverGpa": gpa_match.group(1) if gpa_match else "",
            "planTotalCourses": int(plan_counts_match.group(1))
            if plan_counts_match
            else None,
            "planPassedCourses": int(plan_counts_match.group(2))
            if plan_counts_match
            else None,
            "planFailedCourses": int(plan_counts_match.group(3))
            if plan_counts_match
            else None,
            "planUnstartedCourses": int(plan_counts_match.group(4))
            if plan_counts_match
            else None,
            "planStudyingCourses": int(plan_counts_match.group(5))
            if plan_counts_match
            else None,
            "outsidePassedCourses": int(outside_counts_match.group(1))
            if outside_counts_match
            else None,
            "outsideFailedCourses": int(outside_counts_match.group(2))
            if outside_counts_match
            else None,
        },
        "nodes": roots,
        "flatNodes": list(nodes_by_id.values()),
    }


def normalize_academic_course(item: dict) -> dict:
    if not isinstance(item, dict):
        return {}
    credit_text = format_credit_text(item.get("XF"))
    credit_value = parse_credit_number(credit_text)
    max_score = first_non_empty(item.get("MAXCJ"))
    status_type, status_text = _academic_course_status(item.get("XDZT"), max_score)
    return {
        "kchId": str(item.get("KCH_ID") or item.get("KCH") or ""),
        "kch": str(item.get("KCH") or item.get("KCH_ID") or ""),
        "name": str(item.get("KCMC") or ""),
        "englishName": str(item.get("KCYWMC") or ""),
        "creditText": credit_text,
        "creditValue": credit_value,
        "statusCode": str(item.get("XDZT") or ""),
        "statusType": status_type,
        "status": status_text,
        "score": first_non_empty(item.get("CJ")),
        "maxScore": max_score,
        "gradePoint": first_non_empty(item.get("JD")),
        "academicYear": str(item.get("XNMC") or item.get("JYXDXNMC") or ""),
        "term": str(item.get("XQMMC") or item.get("JYXDXQMC") or ""),
        "termUncertain": not (item.get("XNMC") and item.get("XQMMC")),
        "suggestedYear": str(item.get("JYXDXNMC") or ""),
        "suggestedTerm": str(item.get("JYXDXQMC") or ""),
        "courseCategory": str(item.get("KCLBMC") or ""),
        "courseNature": str(item.get("KCXZMC") or ""),
        "courseFormat": str(item.get("KCGSMC") or ""),
        "hoursText": str(item.get("XSXXXX") or ""),
        "planned": str(item.get("SFJHKC") or ""),
    }


def _academic_node_courses_payload(node, params):
    payload = {
        "fromXh_id": "",
        "xfyqjd_id": node["id"],
        "xh_id": params.get("xh_id", ""),
    }
    if node["id"] in ("qtkcxfyq", "cxcyqkxfyq"):
        payload.update(
            {
                "cjlrxn": params.get("cjlrxn", ""),
                "cjlrxq": params.get("cjlrxq", ""),
                "bkcjlrxn": params.get("bkcjlrxn", ""),
                "bkcjlrxq": params.get("bkcjlrxq", ""),
                "xscjcxkz": params.get("xscjcxkz", ""),
                "cjcxkzzt": params.get("cjcxkzzt", ""),
                "cjztkz": params.get("cjztkz", ""),
                "cjzt": params.get("cjzt", ""),
            }
        )
    return payload


def _academic_node_courses_endpoint(node):
    return (
        "xsxyqk_cxJxzxjhxfyqKcxx.html"
        if node["courseSource"] == "1" or node["id"] in ("qtkcxfyq", "cxcyqkxfyq")
        else "xsxyqk_cxJxzxjhxfyqFKcxx.html"
    )


def _academic_rows(rows, context, known_fields):
    # Empty lists are valid. A server error object inside a list is not a blank course.
    if not isinstance(rows, list) or any(
        not isinstance(row, dict) or known_fields.isdisjoint(row) for row in rows
    ):
        raise JwxtError(f"{context}返回的数据格式异常，请稍后重试。")
    return rows


def _fetch_academic_node_rows(endpoint, payload):
    context = "学业课程明细"
    response = http_post(
        base_url + f"/jwglxt/xsxy/{endpoint}?gnmkdm=N105515",
        data=payload,
        timeout=REQ_TIMEOUT["academic_detail"],
    )
    return _academic_rows(
        response_json(response, context), context,
        {"KCH_ID", "KCH", "KCMC", "KCYWMC", "XF", "XDZT", "CJ", "MAXCJ", "JD"},
    )


def fetch_academic_node_courses(
    node_id, course_source, params, log_func=None, debug_func=None
):
    proxy_node = {"id": node_id, "courseSource": course_source}
    payload = _academic_node_courses_payload(proxy_node, params)
    endpoint = _academic_node_courses_endpoint(proxy_node)
    if debug_func:
        debug_func(f"POST 学业情况课程明细: {node_id}")
    try:
        courses = _fetch_academic_node_rows(endpoint, payload)
        return [normalize_academic_course(item) for item in courses]
    except JwxtError:
        raise
    except Exception as exc:
        raise JwxtError("课程明细加载失败，请稍后再试。") from exc


def fetch_academic_gpa_detail(xh_id="", log_func=None, debug_func=None):
    try:
        if debug_func:
            debug_func("获取 GPA 明细")
        ts = int(time.time() * 1000)
        data = {
            "xh_id": xh_id or STUDENT_NUMBER,
            "_search": "false",
            "nd": str(ts),
            "queryModel.showCount": "15",
            "queryModel.currentPage": "1",
            "queryModel.sortName": " ",
            "queryModel.sortOrder": "asc",
            "time": "0",
        }
        resp = http_post(
            base_url
            + "/jwglxt/xsxy/xsxyqk_cxKczxAllIndex.html?doType=query&gnmkdm=N105515",
            data=data,
            timeout=REQ_TIMEOUT["academic_detail"],
        )
        result = response_json(resp, "GPA 明细")
        items = result.get("items") if isinstance(result, dict) else None
        if items is None and isinstance(result, dict) and result.get("totalResult") in (0, "0"):
            return []
        items = _academic_rows(items, "GPA 明细", {"gpa", "hdxf", "kcxzdm", "kcxzmc", "year"})
        return [
            {
                "gpa": item.get("gpa", ""),
                "credits": item.get("hdxf", ""),
                "courseNatureCode": item.get("kcxzdm", ""),
                "courseNature": item.get("kcxzmc", ""),
                "year": item.get("year", ""),
            }
            for item in items
        ]
    except SessionExpiredError:
        raise
    except JwxtError:
        raise
    except Exception as exc:
        if log_func:
            log_func(f"获取 GPA 明细失败: {exc}")
        if debug_func:
            debug_func(f"GPA 明细异常: {exc}")
        raise JwxtError("绩点明细加载失败，请稍后再试。") from exc


def fetch_academic_status(tree_only=False, log_func=None, debug_func=None):
    try:
        url = base_url + "/jwglxt/xsxy/xsxyqk_cxXsxyqkIndex.html?gnmkdm=N105515&layout=default"
        for attempt in range(2):
            try:
                res = http_get(url, timeout=(8, REQ_TIMEOUT["academic_status"]))
            except (requests.Timeout, requests.ConnectionError):
                if attempt:
                    raise
            else:
                if res.status_code not in (502, 503, 504) or attempt:
                    break
            time.sleep(1.5)
        if res.status_code != 200:
            raise JwxtError(f"学业情况返回 HTTP {res.status_code}，未取得学分。请稍后刷新。")
        page = ensure_session_valid(res, "学业情况页面").text
        parsed = parse_academic_page(page)
        if not parsed.get("nodes"):
            raise JwxtError("教务页面未返回可识别的培养方案，无法判断学分。请核对教务官网。")
        params = parsed["params"]
        parsed["rawDetailJson"] = []
        if not tree_only:
            for node in parsed["flatNodes"]:
                if not node["isLeaf"]:
                    continue
                payload = _academic_node_courses_payload(node, params)
                endpoint = _academic_node_courses_endpoint(node)
                if debug_func:
                    debug_func(f"POST 学业情况课程明细: {node['name']}")
                try:
                    courses = _fetch_academic_node_rows(endpoint, payload)
                    node["courses"] = [
                        normalize_academic_course(item) for item in courses
                    ]
                    parsed["rawDetailJson"].append(
                        {
                            "nodeId": node["id"],
                            "nodeName": node["name"],
                            "endpoint": endpoint,
                            "payload": payload,
                            "response": courses,
                        }
                    )
                except SessionExpiredError:
                    raise
                except JwxtError as exc:
                    if debug_func:
                        debug_func(f"节点课程明细异常: {exc}")
                    node["courses"] = []
                    node["loadFailed"] = True
        parsed.pop("flatNodes", None)
        return parsed
    except JwxtError:
        raise
    except Exception as exc:
        if log_func:
            log_func(f"获取学业情况失败: {exc}")
        if debug_func:
            debug_func(f"学业情况异常: {exc}")
        raise JwxtError("学业情况连接或解析失败，未取得学分。请稍后刷新。") from exc
