"""学工系统（xsfw · 学生活动 xshdapp）个人数据读取连接器。

数据来源（2026-12-24 本人会话实测）：
- 心理活动「申请历史」：POST https://xsfw.zjnu.edu.cn/xsfw/sys/xshdapp/modules/hdll/hdsqjlbg.do
  body: requestParamStr={"PAGENUM": n, "PAGESIZE": m}
  返回 {"code":"0","datas":{"hdsqjlbg":{"totalSize":N,"pageSize":P,"rows":[...]}}}
  行字段：HDDM(活动代码)、HDLXDM_DISPLAY(活动类型)、CJ(学时认定)、SQSJ(申请时间)、
  SHZT_DISPLAY(审核状态)、HDMC(活动名，不外传)、SQCS、SHYJ 等。
- 进入该子应用前，需要用已登录的统一认证会话做一次 SSO，并按页面自身的做法切换应用角色
  （changeAppRole + setXgCommonAppRole），否则 xshdapp 的 .do 接口返回 403。

设计原则：
- 不保存账号密码/验证码/令牌；只用调用方注入的已登录 CasClient 会话读取本人记录。
- 不向前端传递活动主题、申请陈述、审核意见等明细，只返回汇总。
- 未登录 / 待确认时绝不发请求，也不编造数值。
- 缓存按「教务账号」隔离；账号或会话变化时丢弃旧缓存与迟到的结果。

状态口径：ok(已同步) / empty(确认无记录) / partial(部分结果) / unavailable(暂不可用) /
need_login(未登录) / unconfirmed(待本人确认)。
"""
import json
import re
import threading
import time

import requests
from urllib.parse import parse_qs, urlsplit

_EHALL = "https://ehall.zjnu.edu.cn"
_AUTH = "https://authserver.zjnu.edu.cn/authserver/login"
_DESKTOP = _EHALL + "/jsonp/userDesktopInfo.json"
_APPS = _EHALL + "/jsonp/serviceCenterData.json"
_XSFW = "https://xsfw.zjnu.edu.cn"
_PSY_PAGE = _XSFW + "/xsfw/sys/xshdapp/*default/index.do"
_PSY_TABLE = _XSFW + "/xsfw/sys/xshdapp/modules/hdll/hdsqjlbg.do"
_APP_CONFIG = _XSFW + "/xsfw/sys/swpubapp/indexmenu/getAppConfig.do"
_CHANGE_ROLE = _XSFW + "/xsfw/sys/funauthapp/api/changeAppRole/xshdapp/{role}.do"
_COMMON_ROLE = _XSFW + "/xsfw/sys/swpubapp/userinfo/setXgCommonAppRole.do"
_CHANGE_ROLE_APP = _XSFW + "/xsfw/sys/funauthapp/api/changeAppRole/{app}/{role}.do"
_XSFW_SYS = _XSFW + "/xsfw/sys/{app}/"
_AWARD_QUERY = _XSFW + "/xsfw/sys/jxjapp/modules/apply/cxxsysqjxjjl.do"
_HONOR_QUERY = _XSFW + "/xsfw/sys/rychapp/modules/apply/xsdcxysqrychxx.do"
_EVAL_CTRL = _XSFW + "/xsfw/sys/zhcptybbapp/modules/evaluationApplyController/"
_EVAL_YEAR = _EVAL_CTRL + "getCpxnxq.do"
_EVAL_RESULT = _EVAL_CTRL + "getStudentZhcpDetail.do"
_SJCX = "https://sjcx.zjnu.edu.cn"
_SJCX_CAS = _SJCX + "/prod-api/cas/jasig/casLogin"
_SJCX_LIST = _SJCX + "/prod-api/results/apply/auditedPageQuery"
_SJCX_DICT = _SJCX + "/prod-api/system/dictData/page"
_SJCX_DICT_TYPE = "customize_form_template"
_APP_ID = "4805589443814173"
_APP_NAME = "xshdapp"
_TTL = 120          # 个人数据短时缓存（秒）
_PAGE_SIZE = 100
_MAX_PAGES = 20     # 防止重复页死循环
_TIMEOUT = (5, 25)

APPS = {
    "psych_activity": {"appId": "4805589443814173", "name": "心理活动", "group": "学工系统"},
    "psych_survey": {"appId": "7394588251621825", "name": "心理普查", "group": "学工系统"},
    "award": {"appId": "7394603407121063", "name": "奖学金", "group": "学工系统"},
    "honor": {"appId": "7394602551460952", "name": "荣誉称号", "group": "学工系统"},
    "evaluation": {"appId": "7394619095598374", "name": "综合测评", "group": "学工系统"},
    "volunteer": {"appId": "5634984210249558", "name": "志愿服务活动、时间申报", "group": "团委"},
    "milano": {"appId": "7238632237656997", "name": "米兰花心理健康服务平台", "group": "统一身份认证"},
}

_APP_LINKS = {
    "psych_activity": "xshdapp", "award": "jxjapp", "honor": "rychapp", "evaluation": "zhcptybbapp",
}

# 与前端粘贴解析器一致的认定口径（tests/affairs-progress.test.mjs）
PSY_TYPES = re.compile(
    r"^(?:心理测试|心理团体|心理班会|心理讲座[、,，]培训|院心理健康教育活动"
    r"|心理类竞赛|学院特色心理立项活动|心理服务体验)$")
PASS_STATUS = {"无需审核", "已通过", "审核通过", "通过"}
REJECT_WORDS = ("未通过", "不通过", "驳回", "拒绝", "撤销", "撤回", "取消", "作废")
PENDING_WORDS = ("待审核", "审核中", "待审", "未审核", "待认定", "未认定")
_NUMBER = re.compile(r"^\d{1,3}(?:\.\d{1,2})?$")
_DATE = re.compile(r"^(20\d{2})[-/](\d{1,2})")

_ITEM_KEYS = ("psychHours", "psychSurvey", "awards", "honors", "evaluation", "volunteer", "lecture", "achievements")
_UNSET = object()

# 尚未接入自动读取的项目：如实标注，不显示「登录后即可读取」
_NOT_CONNECTED = {
    "psychSurvey": "心理普查结果不在本工具读取范围（不读取心理测评/咨询内容）。",
    "awards": "奖学金申请/获奖记录尚未接入自动读取，请在学校奖学金「我的申请」查看。",
    "honors": "荣誉称号申请记录尚未接入自动读取，请在学校荣誉称号「我的申请」查看。",
    "evaluation": "综合测评成绩与排名尚未接入自动读取，请在学校综合测评页面查看。",
    "volunteer": "志愿服务时长尚未接入自动读取，请在团委志愿服务平台核对。",
    "lecture": "个人讲座章暂无电子记录来源，按学院纸质盖章记录手填。",
    "achievements": "本科生实践创新管理系统「我的成果」尚未纳入。",
}


def _status(state, note="", data=None):
    return {"state": state, "note": note, "data": data if data is not None else []}


def app_url(key, meta):
    if key in _APP_LINKS:
        return f"https://xsfw.zjnu.edu.cn/xsfw/sys/{_APP_LINKS[key]}/*default/index.do"
    return _EHALL + "/appShow?appId=" + meta["appId"]


def parse_hours(value):
    """学时认定数值：支持合法小数与 0，拒绝负数/空值/异常格式。"""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        text = str(value)
    else:
        text = str(value).strip()
    if not _NUMBER.match(text):
        return None
    return float(text)


def _status_kind(text):
    """通过 / 拒绝 / 待定 / 未知 四类。不认识的按未知单列（不计入合计）。"""
    s = text.strip()
    if s in PASS_STATUS:
        return "pass"
    if any(w in s for w in REJECT_WORDS):
        return "reject"
    if any(w in s for w in PENDING_WORDS):
        return "pending"
    return "unknown"


def summarize_psych(rows):
    """把申请历史行汇总为认定学时。只返回汇总，不保留任何明细。

    规则：
    - 只统计「心理活动类」且审核状态为通过的记录；
    - 学时取 CJ（学时认定），允许小数与 0，异常值计入 unknown 不计入合计；
    - 同一 HDDM 只计一次（重复行计入 duplicates）；
    - 状态/类型无法识别的单列，不悄悄漏算也不并入学时。
    """
    total = 0.0
    recognized = 0
    duplicates = 0
    pending = 0
    rejected = 0
    unknown = 0
    seen = set()
    from_year, to_year = "", ""
    for row in rows:
        if not isinstance(row, dict):
            unknown += 1
            continue
        hddm = str(row.get("HDDM") or "").strip()
        kind = str(row.get("HDLXDM_DISPLAY") or "").strip()
        status = str(row.get("SHZT_DISPLAY") or "").strip()
        if not kind or not PSY_TYPES.match(kind):
            # 不属于心理活动类的记录不参与合计，也不算未知
            continue
        if status:
            cls = _status_kind(status)
            if cls == "reject":
                rejected += 1
                continue
            if cls == "pending":
                pending += 1
                continue
            if cls == "unknown":
                unknown += 1
                continue
        else:
            pending += 1
            continue
        hours = parse_hours(row.get("CJ"))
        if hours is None:
            if str(row.get("CJ") or "").strip() == "":
                pending += 1
            else:
                unknown += 1
            continue
        key = hddm or ("%s|%s|%s" % (row.get("SQSJ") or "", kind, hours))
        if key in seen:
            duplicates += 1
            continue
        seen.add(key)
        recognized += 1
        total += hours
        m = _DATE.match(str(row.get("SQSJ") or ""))
        if m:
            ym = "%04d-%02d" % (int(m.group(1)), int(m.group(2)))
            if not from_year or ym < from_year:
                from_year = ym
            if ym > to_year:
                to_year = ym
    scope = {"from": from_year, "to": to_year} if (from_year or to_year) else None
    return {
        "totalHours": round(total, 2),
        "recognizedCount": recognized,
        "skippedCount": pending + rejected + unknown,
        "pendingCount": pending,
        "rejectedCount": rejected,
        "unknownCount": unknown,
        "duplicates": duplicates,
        "scope": scope,
    }


def _find_rows(payload):
    """从响应 JSON 取 hdsqjlbg 的 rows/totalSize/pageSize；结构异常返回 None。"""
    if not isinstance(payload, dict):
        return None
    datas = payload.get("datas")
    if not isinstance(datas, dict):
        return None
    table = datas.get("hdsqjlbg")
    if not isinstance(table, dict):
        return None
    rows = table.get("rows")
    if not isinstance(rows, list):
        return None
    return table


class PersonalStore:
    """只读个人数据连接器。会话由本地登录层提供，未确认登录时不发任何请求。"""

    def __init__(self, session=None, ttl=_TTL, clock=time.time):
        self._sess = session
        self._owner = ""
        self._ttl = ttl
        self._clock = clock
        self._cache = {}          # owner -> {"result":..., "updated":...}
        self._lock = threading.RLock()
        self._inflight = {}       # owner -> threading.Event
        self._gen = 0             # 会话代数：换会话/清空时 +1，用于丢弃迟到结果

    # ---- 会话与缓存 -----------------------------------------------------
    def set_session(self, session, owner=None):
        """注入已确认登录的 CasClient。换会话/清空时丢弃旧缓存。"""
        with self._lock:
            if session is None:
                self._sess = None
                self._owner = ""
                self._cache.clear()
                self._gen += 1
                return
            if owner is None:
                owner = self._current_owner()
            if session is not self._sess or (owner and owner != self._owner):
                self._cache.clear()
            self._gen += 1
            self._sess = session
            if owner:
                self._owner = owner

    @staticmethod
    def _current_owner():
        try:
            from jwxt import core
            return str(getattr(core, "STUDENT_NUMBER", "") or "")
        except Exception:
            return ""

    def has_login(self):
        """只认「已确认」的门户会话；restored/pending 不算。"""
        sess = self._sess
        if sess is None:
            return False
        phase = getattr(sess, "phase", "")
        if phase:
            return phase == "ok"
        try:
            if hasattr(sess, "logged_in"):
                return bool(sess.logged_in())
            return sess.get(_DESKTOP, timeout=8).json().get("hasLogin") is True
        except Exception:
            return False

    def _has_login(self):
        return self.has_login()

    def catalog(self):
        """公开应用清单（免登录），用于展示可接入的学工应用。"""
        try:
            r = requests.Session()
            r.trust_env = False
            data = r.get(_APPS, timeout=10).json()
        except (requests.RequestException, ValueError, OSError):
            data = {}
        rows = (data.get("searchResult") or []) if isinstance(data, dict) else []
        out = []
        for key, meta in APPS.items():
            hit = next((x for x in rows if str(x.get("appId")) == meta["appId"]), None)
            out.append({**meta, "key": key, "available": bool(hit),
                        "url": app_url(key, meta)})
        return {"state": "ok", "apps": out, "catalogVerified": bool(rows)}

    # ---- 读取 -----------------------------------------------------------
    def read_all(self, force=False, session=_UNSET, owner=None):
        """读取个人数据汇总。未确认登录一律返回明确状态，不发请求、不编造。"""
        sess = self._sess if session is _UNSET else session
        owner = str(owner if owner is not None else self._owner or self._current_owner() or "")
        if sess is None:
            return self._need_login()
        phase = getattr(sess, "phase", "")
        if phase and phase != "ok":
            return self._unconfirmed(owner)

        now = self._clock()
        with self._lock:
            gen = self._gen
            cached = self._cache.get(owner)
            if not force and cached and now - cached["updated"] < self._ttl:
                return {**cached["result"], "fromCache": True}
            key = (gen, owner)
            waiter = self._inflight.get(key)
            if waiter is None:
                waiter = threading.Event()
                self._inflight[key] = waiter
                leader = True
            else:
                leader = False

        if not leader:
            finished = waiter.wait(timeout=40)
            with self._lock:
                cached = self._cache.get(owner) if finished and gen == self._gen else None
                if cached and self._clock() - cached["updated"] < self._ttl:
                    return {**cached["result"], "fromCache": True}
            return self._unavailable("同一账号的数据正在读取，请稍后点刷新。")

        try:
            try:
                result = self._fetch(sess, owner)
            except Exception:
                return self._unavailable("读取个人数据失败，请稍后重试。")
            with self._lock:
                current = self._current_owner()
                if self._gen != gen or (owner and current and current != owner):
                    return self._unavailable("账号或认证会话已变化，本次结果已丢弃，请重新读取。")
                public = {k: v for k, v in result.items() if not k.startswith("_")}
                if result.get("_cacheable"):
                    self._cache[owner] = {"result": public, "updated": self._clock()}
                    return {**public, "fromCache": False}
                return public
        finally:
            # Publish the result before waking other reads of the same session.
            with self._lock:
                self._inflight.pop(key, None)
                waiter.set()

    # ---- 状态构造 -------------------------------------------------------
    def _items(self, state, note):
        items = {k: _status(state, note) for k in _ITEM_KEYS}
        return items

    def _need_login(self):
        return {
            "state": "need_login",
            "note": "个人学时/评优/综测数据在学工系统内，需你本人登录一站通后由本地会话读取；本工具不保存密码、不绕过验证码。",
            "loginUrl": _AUTH,
            "items": self._items("need_login", "登录一站通后可读"),
        }

    def _unconfirmed(self, owner):
        return {
            "state": "unconfirmed",
            "note": "门户登录状态待本人确认，暂不读取个人数据。请到「统一认证」检查登录状态。",
            "items": self._items("unconfirmed", "门户待确认，未读取"),
        }

    def _unavailable(self, note):
        return {
            "state": "unavailable",
            "note": note,
            "items": {**self._items("unavailable", note),
                      "psychHours": {**_status("unavailable", note),
                                     "source": "学工系统 · 心理活动申请历史（学时认定）"}},
        }

    def _other_items(self):
        return {k: _status("not_connected", _NOT_CONNECTED[k]) for k in
                ("psychSurvey", "awards", "honors", "evaluation", "volunteer", "lecture", "achievements")}

    # ---- 其他学工应用（奖学金 / 荣誉称号 / 综合测评） --------------------
    @staticmethod
    def _enter_app(s, app, ua):
        """进入 xsfw 子应用：SSO → getAppConfig 取角色 → changeAppRole。成功返回 True。"""
        page_url = _XSFW_SYS.format(app=app) + "*default/index.do"
        headers = {"User-Agent": (ua or {}).get("User-Agent", "Mozilla/5.0"),
                   "Referer": page_url, "X-Requested-With": "XMLHttpRequest"}
        try:
            r = s.get(_AUTH, params={"service": page_url}, timeout=_TIMEOUT, allow_redirects=True)
            if r.status_code != 200:
                return False
            m = re.search(r'APPID\s*:\s*"([^"]+)"', r.text or "")
            if not m:
                return False
            cfg = s.post(_APP_CONFIG, params={"appId": m.group(1), "appName": app},
                         timeout=_TIMEOUT).json()
            roles = ((cfg.get("HEADER") or {}).get("dropMenu") or []) if isinstance(cfg, dict) else []
            role = str(roles[0].get("id") or "") if roles and isinstance(roles[0], dict) else ""
            if not role:
                return False
            s.post(_CHANGE_ROLE_APP.format(app=app, role=role), timeout=_TIMEOUT, headers=headers)
            s.post(_COMMON_ROLE, data={"requestParamStr": json.dumps({"ROLEID": role})},
                   timeout=_TIMEOUT, headers=headers)
            return True
        except (requests.RequestException, ValueError, OSError, KeyError, IndexError):
            return False

    def _fetch_others(self, s, ua, owner):
        """奖学金 / 荣誉称号 / 综合测评 的只读汇总。拿不到就标 unavailable 或 not_connected。"""
        out = self._other_items()
        for key in ("awards", "honors", "evaluation", "achievements"):
            out[key] = _status("unavailable", "该项未返回可核对的数据。")
        now = int(self._clock())
        # 奖学金（我的申请）：POST XSBH
        try:
            if self._enter_app(s, "jxjapp", ua):
                r = s.post(_AWARD_QUERY, data={"XSBH": owner}, timeout=_TIMEOUT,
                           headers={"User-Agent": (ua or {}).get("User-Agent", "Mozilla/5.0")})
                j = r.json() if r.status_code == 200 else None
                d = ((j or {}).get("datas") or {}).get("cxxsysqjxjjl") or {}
                if isinstance(d, dict) and str(d.get("totalSize")).isdigit():
                    total = int(d["totalSize"])
                    out["awards"] = {"state": "empty" if total == 0 else "pending", "data": [],
                                     "totalCount": total, "updatedAt": now,
                                     "source": "学工系统 · 奖学金「我的申请」",
                                     "note": "没有奖学金申请记录（学工系统确认）。" if total == 0
                                             else "有 %d 条奖学金申请记录；字段格式尚未核对，不展示明细。" % total}
        except (requests.RequestException, ValueError, OSError):
            out["awards"] = {**_status("unavailable", "奖学金申请记录暂时无法读取，请稍后点刷新。"),
                             "source": "学工系统 · 奖学金「我的申请」"}
        # 荣誉称号（我的申请）：POST XSBH
        try:
            if self._enter_app(s, "rychapp", ua):
                r = s.post(_HONOR_QUERY, data={"XSBH": owner}, timeout=_TIMEOUT,
                           headers={"User-Agent": (ua or {}).get("User-Agent", "Mozilla/5.0")})
                j = r.json() if r.status_code == 200 else None
                d = ((j or {}).get("datas") or {}).get("xsdcxysqrychxx") or {}
                if isinstance(d, dict) and str(d.get("totalSize")).isdigit():
                    total = int(d["totalSize"])
                    out["honors"] = {"state": "empty" if total == 0 else "pending", "data": [],
                                     "totalCount": total, "updatedAt": now,
                                     "source": "学工系统 · 荣誉称号「我的申请」",
                                     "note": "没有荣誉称号申请记录（学工系统确认）。" if total == 0
                                             else "有 %d 条荣誉称号申请记录；字段格式尚未核对，不展示明细。" % total}
        except (requests.RequestException, ValueError, OSError):
            out["honors"] = {**_status("unavailable", "荣誉称号申请记录暂时无法读取，请稍后点刷新。"),
                             "source": "学工系统 · 荣誉称号「我的申请」"}
        # 综合测评：学年 + 我的测评结果
        try:
            if self._enter_app(s, "zhcptybbapp", ua):
                yr = s.post(_EVAL_YEAR, timeout=_TIMEOUT).json()
                label = ""
                if isinstance(yr, dict) and str(yr.get("code")) == "0":
                    sz = ((yr.get("data") or {}).get("SZXX") or {})
                    label = str(sz.get("CPXN_DISPLAY") or "")
                res = s.post(_EVAL_RESULT, timeout=_TIMEOUT).json()
                d = (res or {}).get("data") if isinstance(res, dict) else None
                if isinstance(d, dict) and d.get("EMPTY") is True:
                    out["evaluation"] = {"state": "empty", "data": [], "year": label, "updatedAt": now,
                                         "source": "学工系统 · 综合测评",
                                         "note": ("%s 暂无综合测评结果（学工系统确认）。" % label) if label
                                                 else "暂无综合测评结果（学工系统确认）。"}
                elif isinstance(d, dict) and d:
                    out["evaluation"] = {"state": "pending", "data": [], "year": label, "updatedAt": now,
                                         "source": "学工系统 · 综合测评",
                                         "note": "已读到综合测评结果；名次/分数字段尚未核对，不展示数值。"}
        except (requests.RequestException, ValueError, OSError):
            out["evaluation"] = {**_status("unavailable", "综合测评结果暂时无法读取，请稍后点刷新。"),
                                 "source": "学工系统 · 综合测评"}
        # 本科生实践创新管理系统「我的成果」（CAS 换 token → auditedPageQuery）
        try:
            tok_r = s.get(_AUTH, params={"service": _SJCX_CAS}, timeout=_TIMEOUT, allow_redirects=True)
            token = ""
            if tok_r.status_code == 200:
                try:
                    token = (parse_qs(urlsplit(tok_r.url).query).get("token") or [""])[0]
                except (ValueError, AttributeError):
                    token = ""
            if token:
                hdr = {"User-Agent": (ua or {}).get("User-Agent", "Mozilla/5.0"),
                       "Authorization": "Bearer " + token}
                recs, total, ok = [], 0, False
                page = 1
                while page <= 5:
                    rr = s.post(_SJCX_LIST, json={"pageNum": page, "pageSize": 100,
                                                   "bizType": "", "excludeBizType": ""},
                                headers={**hdr, "Content-Type": "application/json;charset=utf-8"},
                                timeout=_TIMEOUT)
                    if rr.status_code != 200:
                        break
                    j = rr.json()
                    if not isinstance(j, dict) or j.get("code") != 0:
                        break
                    d = j.get("data") or {}
                    batch = d.get("records") if isinstance(d, dict) else None
                    if not isinstance(batch, list) or not str(d.get("total")).isdigit():
                        break
                    if not all(isinstance(row, dict) for row in batch):
                        break
                    total = int(d["total"])
                    if total < len(recs) + len(batch):
                        break
                    recs.extend(batch)
                    ok = True
                    if len(recs) >= total or len(batch) < 100:
                        break
                    page += 1
                if ok:
                    labels = {}
                    try:
                        dd = s.get(_SJCX_DICT, params={"pageNum": 1, "pageSize": 100,
                                                        "dictType": _SJCX_DICT_TYPE},
                                   headers=hdr, timeout=_TIMEOUT).json()
                        for row in ((dd.get("data") or {}).get("records") or []):
                            labels[str(row.get("dictValue"))] = str(row.get("dictLabel") or "").strip()
                    except (requests.RequestException, ValueError, OSError):
                        labels = {}
                    extra = {}
                    for dt in ("c_grade_report", "competition_reward_award_level_status", "c_level"):
                        try:
                            q = s.get(_SJCX_DICT, params={"pageNum": 1, "pageSize": 100, "dictType": dt},
                                      headers=hdr, timeout=_TIMEOUT).json()
                            extra[dt] = {str(r0.get("dictValue")): str(r0.get("dictLabel") or "").strip()
                                         for r0 in ((q.get("data") or {}).get("records") or [])}
                        except (requests.RequestException, ValueError, OSError):
                            extra[dt] = {}
                    by_type, by_status = {}, {}
                    items = []
                    for row in recs:
                        if not isinstance(row, dict):
                            continue
                        btype = str(row.get("bizType"))
                        tname = labels.get(btype, "类型 " + btype)
                        by_type[tname] = by_type.get(tname, 0) + 1
                        st = str(row.get("currentAuditStatus") or "").strip() or "未知状态"
                        by_status[st] = by_status.get(st, 0) + 1
                        cols = {}
                        for c0 in (row.get("dataColumnList") or []):
                            if isinstance(c0, dict) and c0.get("columnCode"):
                                cols[str(c0["columnCode"])] = c0.get("content")
                        date = str(row.get("createTime") or "")[:10]
                        item = {"id": str(row.get("resultApplyId") or ""),
                                "name": str(row.get("name") or "").strip() or "（未命名）",
                                "type": tname, "status": st, "date": date}
                        if btype == "16" or btype == "19":
                            g = extra.get("c_grade_report", {}).get(str(cols.get("competition_grade") or ""))
                            a = extra.get("competition_reward_award_level_status", {}).get(str(cols.get("reward_level") or ""))
                            if g: item["grade"] = g
                            if a: item["award"] = a
                            if cols.get("year"): item["year"] = str(cols.get("year"))
                        elif btype == "31":
                            if cols.get("registration_number"):
                                item["registration"] = str(cols.get("registration_number"))
                        items.append(item)
                    items.sort(key=lambda x: x.get("date") or "", reverse=True)
                    out["achievements"] = {
                        "state": "partial" if len(recs) < total else ("empty" if total == 0 else "ok"),
                        "data": [], "totalCount": total,
                        "byType": [{"label": k, "count": v} for k, v in sorted(by_type.items(), key=lambda kv: -kv[1])],
                        "byStatus": [{"label": k, "count": v} for k, v in sorted(by_status.items(), key=lambda kv: -kv[1])],
                        "items": items,
                        "updatedAt": now,
                        "source": "本科生实践创新管理系统 · 我的成果",
                        "note": "没有成果记录（学校系统确认）。" if total == 0 else "",
                    }
                else:
                    out["achievements"] = {**_status("unavailable", "我的成果暂时无法读取，请稍后重试。"),
                                           "source": "本科生实践创新管理系统 · 我的成果"}
            else:
                out["achievements"] = {**_status("unavailable", "我的成果单点登录未返回令牌，请稍后重试。"),
                                       "source": "本科生实践创新管理系统 · 我的成果"}
        except Exception:
            out["achievements"] = {**_status("unavailable", "我的成果暂时无法读取，请稍后重试。"),
                                   "source": "本科生实践创新管理系统 · 我的成果"}
        return out

    # ---- 学工读取 -------------------------------------------------------
    def _fetch(self, sess, owner):
        """用已确认的 CAS 会话读 xsfw 心理活动申请历史。只返回汇总。"""
        s = getattr(sess, "s", None)
        if s is None:
            return self._unavailable("缺少本机会话，无法读取学工数据。")
        headers = {"User-Agent": getattr(sess, "ua", {}).get("User-Agent", "Mozilla/5.0"),
                   "Referer": _PSY_PAGE, "X-Requested-With": "XMLHttpRequest"}
        try:
            s.get(_AUTH, params={"service": _PSY_PAGE}, timeout=_TIMEOUT, allow_redirects=True)
            cfg = s.post(_APP_CONFIG, params={"appId": _APP_ID, "appName": _APP_NAME},
                         timeout=_TIMEOUT).json()
        except (requests.RequestException, ValueError, OSError):
            return self._unavailable("学工系统暂时无法连接，请稍后重试。")
        roles = ((cfg.get("HEADER") or {}).get("dropMenu") or []) if isinstance(cfg, dict) else []
        role_id = str(roles[0].get("id") or "") if roles and isinstance(roles[0], dict) else ""
        if not role_id:
            return self._unavailable("学工系统未返回可用角色，无法读取申请历史。")
        try:
            s.post(_CHANGE_ROLE.format(role=role_id), timeout=_TIMEOUT, headers=headers)
            s.post(_COMMON_ROLE, data={"requestParamStr": json.dumps({"ROLEID": role_id})},
                   timeout=_TIMEOUT, headers=headers)
        except (requests.RequestException, OSError):
            return self._unavailable("学工系统角色切换失败，请稍后重试。")

        rows, total, partial, failure = [], None, False, ""
        page, seen_pages = 1, set()
        form_headers = {**headers,
                        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"}
        while page <= _MAX_PAGES:
            body = "requestParamStr=" + json.dumps({"PAGENUM": page, "PAGESIZE": _PAGE_SIZE})
            try:
                r = s.post(_PSY_TABLE, data=body.encode("utf-8"), headers=form_headers,
                           timeout=_TIMEOUT)
                if r.status_code != 200:
                    partial, failure = True, "http_%s" % r.status_code
                    break
                data = r.json()
            except (requests.RequestException, ValueError, OSError):
                partial, failure = True, "transport"
                break
            if not isinstance(data, dict) or str(data.get("code")) != "0":
                partial, failure = True, "biz_error"
                break
            table = _find_rows(data)
            if table is None:
                partial, failure = True, "invalid_shape"
                break
            page_rows = table.get("rows") or []
            if total is None:
                try:
                    total = int(table.get("totalSize") or 0)
                except (TypeError, ValueError):
                    total = 0
            sig = tuple("%s|%s" % (r0.get("HDDM") or "", r0.get("SQSJ") or "")
                        for r0 in page_rows if isinstance(r0, dict))
            if sig and sig in seen_pages:
                partial = True   # 重复页：停止，不覆盖完整结果
                break
            seen_pages.add(sig)
            rows.extend(page_rows)
            page += 1
            if not page_rows or len(rows) >= total or len(page_rows) < _PAGE_SIZE:
                break
        if partial and not rows:
            if failure in ("invalid_shape", "transport"):
                return self._unavailable("学工系统返回内容异常（可能是登录已失效），请重新登录后再试。")
            return self._unavailable("学工系统暂时无法读取申请历史，请稍后重试。")
        complete = (not partial) and (total is None or len(rows) >= total)

        summary = summarize_psych(rows)
        now = int(self._clock())
        item = {
            "state": "ok" if summary["recognizedCount"] > 0 else "empty",
            "note": "",
            "data": [],
            "source": "学工系统 · 心理活动申请历史（学时认定）",
            **summary,
            "updatedAt": now,
            "complete": complete,
            "fromCache": False,
        }
        if not complete:
            item["state"] = "partial"
            item["note"] = "只读到部分申请历史，合计仅供参考。"
        elif item["state"] == "empty":
            item["note"] = "申请历史中没有已认定的心理活动记录。"

        extras = self._fetch_others(s, getattr(sess, "ua", {}), owner)
        top_state = "ok" if complete else "partial"
        result = {
            "state": top_state,
            "note": "" if complete else item["note"],
            "updatedAt": now,
            "fromCache": False,
            "items": {"psychHours": item, **extras},
            "_cacheable": bool(complete),
        }
        return result
