"""Read the signed-in student's grades. Never send an account ID or return raw records."""

import html
import re
import time

from jwxt import core


# Common Zhengfang endpoint, not yet verified against a live ZJNU session.
_GRADES_PATH = "/jwglxt/cjcx/cjcx_cxDgXscj.html?doType=query&gnmkdm=N305005"
_PAGE_SIZE = 100
_MAX_PAGES = 30


def _text(*values):
    for value in values:
        if type(value) not in (str, int, float):
            continue
        text = html.unescape(re.sub(r"<[^>]+>", "", str(value))).strip()
        if text and text.lower() not in {"null", "undefined", "nan", "infinity"}:
            return text
    return ""


def _number(value):
    value = _text(value)
    return core.parse_credit_number(value) if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value) else None


def _grade_fields(credit, score, point):
    value = _number(score)
    return {
        "creditValue": _number(credit),
        "score": score,
        "scoreValue": value if value is not None and value <= 100 else None,
        "gradePoint": _number(point),
    }


def _transcript_row(row, account):
    if not isinstance(row, dict):
        raise core.JwxtError("成绩行格式异常")
    row = {key.lower(): v for key, v in row.items()}
    if account and _text(row.get("xh")) not in ("", account):
        raise core.SessionExpiredError("成绩账号与当前登录不一致，请重新登录。")
    name = _text(row.get("kcmc"))
    code = _text(row.get("kch"))
    course_id = _text(row.get("kch_id"))
    if not (name or code or course_id) or not {"cj", "jd", "sfjg"}.intersection(row):
        raise core.JwxtError("成绩字段无法识别")

    year = _text(row.get("xnmmc"), row.get("xnmc"), row.get("xnm"))
    if re.fullmatch(r"[0-9]{4}", year):
        year = f"{year}-{int(year) + 1}"
    term_code = _text(row.get("xqm"))
    term = _text(row.get("xqmmc")) or {"3": "1", "12": "2"}.get(term_code, "")
    score = _text(row.get("cj"))
    fields = _grade_fields(row.get("xf"), score, row.get("jd"))
    # A numeric score is a recorded result, not evidence of passing or earning credit.
    flag = _text(row.get("sfjg"))
    status = "unknown"
    if flag in ("1", "是", "通过") or (not flag and score in ("合格", "通过", "及格")):
        status = "passed"
    elif flag in ("0", "否", "未通过") or (not flag and score in ("不合格", "不通过", "不及格")):
        status = "failed"
    elif not flag and (fields["scoreValue"] is not None or score in ("优秀", "良好", "中等", "优", "良", "中")):
        status = "recorded"
    if score in ("未开放", "未录入", "未公布", "缓考", "在修", "待定"):
        status = "unknown"
        fields["gradePoint"] = None
    return {
        "name": name, "kch": code, "kchId": course_id,
        "academicYear": year, "term": term,
        "courseNature": _text(row.get("kcxzmc")),
        "examType": _text(row.get("ksxzmc")),
        "statusType": status,
        **fields,
    }


def _count(data, key):
    value = data.get(key)
    if value in (None, ""):
        return None
    if not re.fullmatch(r"[0-9]{1,8}", _text(value)):
        raise core.JwxtError("成绩分页信息异常")
    return int(value)


def _read_transcript(mod):
    items = []
    total = pages = None
    previous = []
    for page in range(1, _MAX_PAGES + 1):
        response = mod.http_post(
            mod.base_url + _GRADES_PATH,
            headers={"X-Requested-With": "XMLHttpRequest"},
            data={
                "xnm": "", "xqm": "", "_search": "false",
                "nd": str(int(time.time() * 1000)),
                "queryModel.showCount": str(_PAGE_SIZE),
                "queryModel.currentPage": str(page),
                "queryModel.sortName": "", "queryModel.sortOrder": "asc", "time": "0",
            },
            timeout=(8, mod.REQ_TIMEOUT["academic_detail"]),
        )
        if response.status_code == 401:
            raise core.SessionExpiredError("教务会话已过期，请重新登录。")
        data = mod.response_json(response, "成绩查询")
        if not isinstance(data, dict) or data.get("error") or data.get("success") is False:
            raise core.JwxtError("未取得成绩列表")
        count = _count(data, "totalResult")
        last = _count(data, "totalPage")
        if page == 1:
            total, pages = count, last
        if (count, last) != (total, pages) or _count(data, "currentPage") not in (None, page):
            raise core.JwxtError("成绩列表在查询过程中已变化")
        rows = data.get("items", [] if total == 0 else None)
        if not isinstance(rows, list):
            raise core.JwxtError("无法识别成绩列表")
        batch = [_transcript_row(row, mod.STUDENT_NUMBER) for row in rows]
        if batch and batch == previous:
            raise core.JwxtError("重复的成绩页")
        if not batch and pages and page > 1:
            raise core.JwxtError("成绩分页不完整")
        previous = batch
        items.extend(batch)
        if total is not None:
            if len(items) == total and (not pages or page == pages):
                return items
            if len(items) > total or (pages is not None and page >= pages):
                raise core.JwxtError("成绩条数不一致")
        elif (pages is not None and page >= pages) or (pages is None and len(batch) < _PAGE_SIZE):
            return items
        if not batch:
            break
    raise core.JwxtError("未能完整读取成绩")


def _plan_records(academic, loaded):
    """Use the newest cached node details without issuing any extra JWXT requests."""
    pending = list(academic.get("nodes") or [])
    result = []
    while pending:
        node = pending.pop()
        pending.extend(node.get("children") or [])
        for course in loaded.get(node["id"], node.get("courses") or []):
            if course.get("statusType") not in ("passed", "failed"):
                continue
            score = _text(course.get("score"), course.get("maxScore"))
            if "未开放" in (score, course.get("maxScore")):
                continue
            year, term = _text(course.get("academicYear")), _text(course.get("term"))
            # normalize_academic_course can substitute suggested terms for missing dates.
            uncertain = bool((year and year == course.get("suggestedYear"))
                             or (term and term == course.get("suggestedTerm")))
            item = {
                "name": _text(course.get("name")),
                "kch": _text(course.get("kch")), "kchId": _text(course.get("kchId")),
                "courseNature": _text(course.get("courseNature")),
                "academicYear": year, "term": term, "termUncertain": uncertain,
                "examType": "最高成绩" if score and not _text(course.get("score")) else "",
                "statusType": course["statusType"],
                **_grade_fields(course.get("creditValue"), score, course.get("gradePoint")),
            }
            if item not in result:
                result.append(item)
    return result


class GradesMixin:
    def fetch_grades(self, refresh: bool = False):
        with self.lock:
            self._require_auth()
            cached = self.grades_cache
            if cached is None or refresh:
                try:
                    items = _read_transcript(self.mod)
                except core.SessionExpiredError:
                    self.mod.is_authenticated = False
                    self.grades_cache = None
                    raise
                except (core.JwxtError, OSError):
                    warning = "暂时无法完整读取教务成绩。"
                else:
                    if items:
                        self.grades_cache = {
                            "source": "transcript", "items": items, "updatedAt": time.time(),
                            "partial": False, "warning": "",
                        }
                        return {**self.grades_cache, "fromCache": False}
                    warning = "教务成绩查询未返回记录。"
                if cached and cached.get("items"):
                    self.grades_cache = {**cached, "warning": warning + "已保留上次查询结果。"}
                else:
                    # Memoize the failed attempt only. The plan may change at any time.
                    self.grades_cache = {"warning": warning}
            if self.grades_cache.get("items"):
                return {**self.grades_cache, "fromCache": True}
            academic = self.academic_status_cache or {}
            return {
                "source": "academic",
                "items": _plan_records(academic, self.academic_node_courses_cache),
                "updatedAt": academic.get("updatedAt"),
                "fromCache": True, "partial": not academic.get("complete", False),
                "warning": self.grades_cache["warning"],
            }
