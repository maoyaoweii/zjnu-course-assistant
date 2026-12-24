import re
import secrets
import threading
import time
import queue
import json
from urllib.parse import urlsplit

from jwxt import core
from jwxt.web import awards as awards_rules
from jwxt.web.grab import GrabTaskMixin
from jwxt.web.schedule import ScheduleMixin
from jwxt.web.grades import GradesMixin
from jwxt.web.term import TermMixin
from jwxt.web.smart_read import SmartReadMixin
from jwxt.web.session_store import SESSION_STORE

LOGIN_URL = "https://jwxt.zjnu.edu.cn"


class SmartPreflightError(ValueError):
    """A smart selection was rejected before the school write was called."""


class JWXTWebService(GrabTaskMixin, ScheduleMixin, GradesMixin, TermMixin, SmartReadMixin):
    def __init__(self):
        self.mod = core
        self._new_smart_session()
        self.lock = threading.RLock()
        self.logs = []
        self.next_log_id = 1
        self.big_list_cache = []
        self.course_info_cache = {}
        self.course_search_cache = {}
        self.class_cache = {}
        self.timetable_cache = None
        self.academic_status_cache = None
        self.academic_node_courses_cache = {}
        self.grades_cache = None
        self.term_cache = {}
        self.grab_tasks = {}
        self.next_grab_task_id = 1
        self.scheduler_started = False
        self.disable_ssl_verify = not bool(self.mod.sess.verify)
        self.log_subscribers = []
        self.event_subscribers = []
        self.mod.set_request_logger(self._log_renderable)
        self._start_scheduler()

    def _start_scheduler(self):
        if self.scheduler_started:
            return
        self.scheduler_started = True
        thread = threading.Thread(target=self._scheduler_loop, daemon=True)
        thread.start()

    def _scheduler_loop(self):
        while True:
            time.sleep(1)
            try:
                self._scheduler_tick()
            except Exception as exc:
                self._log_system(f"抢课调度异常: {exc}", level="error")

    def _plain(self, renderable) -> str:
        if isinstance(renderable, dict):
            return str(renderable.get("message") or "")
        if hasattr(renderable, "plain"):
            return str(renderable.plain)
        return str(renderable)

    def _append_log(self, payload):
        entry = {
            "id": self.next_log_id,
            "timestamp": time.strftime("%H:%M:%S", time.localtime()),
            "message": self._plain(payload),
            "type": "business",
            "level": "info",
            "detail": None,
        }
        if isinstance(payload, dict):
            entry.update(
                {
                    "type": payload.get("type", "business"),
                    "level": payload.get("level", "info"),
                    "phase": payload.get("phase"),
                    "requestId": payload.get("requestId"),
                    "message": payload.get("message") or entry["message"],
                    "method": payload.get("method"),
                    "path": payload.get("path"),
                    "status": payload.get("status"),
                    "ok": payload.get("ok"),
                    "ms": payload.get("ms"),
                    "detail": payload.get("detail"),
                }
            )
        self.logs.append(entry)
        self._publish_log_event(entry)
        self.next_log_id += 1
        if len(self.logs) > 500:
            self.logs = self.logs[-500:]

    def _publish_log_event(self, entry: dict):
        alive = []
        for subscriber in self.log_subscribers:
            try:
                subscriber.put_nowait(entry)
                alive.append(subscriber)
            except Exception:
                continue
        self.log_subscribers = alive

    def subscribe_logs(self):
        q = queue.Queue()
        with self.lock:
            self.log_subscribers.append(q)
            snapshot = self.logs[-200:]
        return q, snapshot

    def unsubscribe_logs(self, subscriber):
        with self.lock:
            self.log_subscribers = [
                item for item in self.log_subscribers if item is not subscriber
            ]

    def _publish_event(self, event_type: str, payload: dict):
        with self.lock:
            alive = []
            for subscriber in self.event_subscribers:
                try:
                    subscriber.put_nowait({"type": event_type, "payload": payload})
                    alive.append(subscriber)
                except Exception:
                    pass
            self.event_subscribers = alive

    def subscribe_events(self):
        q = queue.Queue(maxsize=500)
        with self.lock:
            self.event_subscribers.append(q)
            snapshot = self.event_snapshot()
        return q, snapshot

    def unsubscribe_events(self, subscriber):
        with self.lock:
            self.event_subscribers = [
                item for item in self.event_subscribers if item is not subscriber
            ]

    def event_snapshot(self):
        snapshot = {"grabTasks": self.list_grab_tasks()}
        if self.mod.is_authenticated:
            snapshot["tree"] = self.tree_state()
            if self.timetable_cache is not None:
                snapshot["timetable"] = self.timetable_cache
        return snapshot

    def _log_renderable(self, renderable):
        with self.lock:
            self._append_log(renderable)

    def _log_debug(self, message: str):
        self._log_renderable({"type": "debug", "level": "debug", "message": message})

    def _log_info(self, message: str):
        self._log_business(message)

    def _log_business(self, message: str, level: str = "info"):
        self._log_renderable({"type": "business", "level": level, "message": message})

    def _log_warn(self, message: str):
        self._log_business(message, level="warn")

    def _log_system(self, message: str, level: str = "info"):
        self._log_renderable({"type": "system", "level": level, "message": message})

    def bootstrap(self):
        with self.lock:
            load_warning = None
            authenticated = bool(self.mod.is_authenticated)
            session_expired = False
            categories = {"items": []}
            timetable = None
            tree = {"items": []}
            if authenticated:
                try:
                    categories = self.fetch_categories(refresh=False)
                    timetable = self.timetable_for_display(refresh=False)
                    tree = self.tree_state()
                except core.SessionExpiredError as exc:
                    # 会话已在服务端失效：不要直接 500/401，回到登录页并告知原因。
                    session_expired = True
                    authenticated = False
                    self._log_business(f"会话已过期: {exc}", level="error")
                    categories = {"items": []}
                    timetable = None
                    tree = {"items": []}
                except (core.JwxtError, OSError):
                    timetable = self._published_timetable_fallback()
                    if timetable:
                        load_warning = timetable.get("warning")
                        self._log_warn("选课数据暂不可用，已改用学校已发布学期课表显示")
                    else:
                        load_warning = "暂时无法同步选课数据，请稍后刷新课表和课程列表。"
                        self._log_warn(load_warning)
            return {
                "addressChoices": [
                    {"id": choice_id, "url": url, "description": desc}
                    for choice_id, url, desc in self.mod.ADDRESS_CHOICES
                    if url == LOGIN_URL
                ],
                "savedCredentials": {"available": False, "studentNumber": "", "masked": ""},
                "accountLabel": self.mod.mask_student_number(self.mod.STUDENT_NUMBER)
                if authenticated and self.mod.STUDENT_NUMBER else "",
                "loadWarning": load_warning,
                "authenticated": authenticated,
                "smartSession": self._smart_session if authenticated and
                    self._smart_account == self.mod.STUDENT_NUMBER else "",
                "sessionExpired": session_expired,
                "sessionManagedByBackend": True,
                "baseUrl": self.mod.base_url,
                "disableSslVerify": self.disable_ssl_verify,
                "timeout": dict(self.mod.REQ_TIMEOUT),
                "categories": categories,
                "tree": tree,
                "timetable": timetable,
            }

    def _require_auth(self):
        if not self.mod.is_authenticated:
            raise PermissionError("尚未登录")

    def _reset_account_data(self):
        if any(t.get("status") in {"running", "waiting"} for t in self.grab_tasks.values()):
            raise ValueError("请先停止等待中或运行中的任务，再退出或切换账号。")
        self.mod.is_authenticated = False
        self.mod.PASSWORD = ""
        self.mod.STUDENT_NUMBER = ""
        self._student_info_cache = None
        self._new_smart_session()
        self.big_list_cache = []
        self.course_info_cache = {}
        self.course_search_cache = {}
        self.class_cache = {}
        self.timetable_cache = None
        self.academic_status_cache = None
        self.academic_node_courses_cache = {}
        self.grades_cache = None
        self.term_cache = {}
        self.grab_tasks.clear()
        self.logs.clear()
        if hasattr(self, "schedule_candidates"):
            del self.schedule_candidates
        self._ensure_schedule_state()

    def _save_jwxt_session(self):
        """把当前教务 cookie 存到本机（不存密码），重启后免登录。"""
        try:
            cookies = SESSION_STORE.dump_cookies(self.mod.sess.cookies)
            if cookies:
                SESSION_STORE.set("jwxt", {
                    "cookies": cookies,
                    "studentNumber": getattr(self.mod, "STUDENT_NUMBER", ""),
                    "baseUrl": getattr(self.mod, "base_url", LOGIN_URL),
                    "savedAt": int(time.time()),
                })
        except Exception:
            pass

    def restore_saved_session(self):
        """启动时恢复上次教务登录态。返回是否恢复了 cookie。"""
        data = SESSION_STORE.get("jwxt") or {}
        cookies = data.get("cookies") or []
        if not cookies:
            return False
        try:
            self.mod.sess.cookies.clear()
            SESSION_STORE.restore_cookies(self.mod.sess.cookies, cookies)
            number = str(data.get("studentNumber") or "")
            if number:
                setattr(self.mod, "STUDENT_NUMBER", number)
            setattr(self.mod, "base_url", str(data.get("baseUrl") or LOGIN_URL))
            setattr(self.mod, "is_authenticated", True)
            self._log_info("已恢复上次教务登录态，直接使用（如失效请重新登录）")
            return True
        except Exception:
            return False

    def logout(self):
        with self.lock:
            self._reset_account_data()
            self.mod.reset_runtime_state()
            self.mod.sess.cookies.clear()
            try:
                SESSION_STORE.clear("jwxt")
            except Exception:
                pass
            self._publish_event("logout", {})
            return {"ok": True}

    def login(self, payload: dict):
        with self.lock:
            if payload.get("useSaved"):
                raise ValueError("请重新输入登录信息。")
            student_number = str(payload.get("studentNumber") or "").strip()
            password = str(payload.get("password") or "")
            base_url = (
                str(payload.get("baseUrl") or self.mod.base_url).strip().rstrip("/")
            )
            if payload.get("saveCredentials"):
                raise ValueError("本版本不保存明文密码，请取消保存凭据。")
            if not student_number or not password:
                raise ValueError("学号和密码不能为空")
            if not base_url:
                raise ValueError("base_url 不能为空")
            if base_url != LOGIN_URL or payload.get("disableSslVerify"):
                raise ValueError("账号密码登录请使用 HTTPS 教务地址，并保持 SSL 验证开启。")
            self._reset_account_data()
            self.disable_ssl_verify = bool(payload.get("disableSslVerify"))
            self.mod.sess.verify = not self.disable_ssl_verify
            setattr(self.mod, "base_url", base_url)
            setattr(self.mod, "STUDENT_NUMBER", student_number)
            setattr(self.mod, "PASSWORD", password)
            self.mod.reset_runtime_state()
            self.mod.sess.cookies.clear()
            self._log_info(
                f"尝试登录 {self.mod.mask_student_number(student_number)} @ {base_url}"
            )
            self.mod.is_authenticated = False
            try:
                ok = self.mod.do_login(self._log_renderable, self._log_debug)
            except core.JwxtError as exc:
                self._log_business(str(exc), level="error")
                return {"ok": False, "message": str(exc)}
            finally:
                self.mod.PASSWORD = ""
            setattr(self.mod, "is_authenticated", ok)
            if not ok:
                self._log_business(
                    f"登录失败 {self.mod.mask_student_number(student_number)}",
                    level="error",
                )
                return {"ok": False, "message": "登录失败"}
            try:
                categories = self.fetch_categories(refresh=True)
                timetable = self.fetch_timetable(refresh=True)
                tree = self.tree_state()
            except core.SessionExpiredError:
                self.mod.is_authenticated = False
                return {"ok": False, "message": "登录后会话已失效，请在教务官网核对登录状态。"}
            except Exception:
                self._log_warn("账号已登录，但选课数据暂时无法加载，请稍后刷新。")
                categories = {"items": []}
                timetable = None
                tree = {"items": []}
            self._new_smart_session()
            self._save_jwxt_session()
            return {
                "ok": True,
                "message": "登录成功",
                "smartSession": self._smart_session,
                "categories": categories,
                "tree": tree,
                "timetable": timetable,
            }

    _COOKIE_SPLIT_RE = re.compile(r"[\n;]+")
    _COOKIE_HEADER_RE = re.compile(r"(?im)^\s*cookie\s*:\s*")

    def _parse_cookie_text(self, text):
        text = self._COOKIE_HEADER_RE.sub("", (text or "").strip())
        pairs = []
        for part in self._COOKIE_SPLIT_RE.split(text):
            part = part.strip()
            if not part or "=" not in part:
                continue
            name, _, value = part.partition("=")
            name = name.strip()
            value = value.strip().strip('"').strip("'")
            if name:
                pairs.append((name, value))
        return pairs

    def _assign_cookie_paths(self, pairs):
        """Same-name cookies (e.g. duplicate JSESSIONID set at different paths by
        the server) get distinct paths so requests sends them all. Browser order
        is longer-path first; we mirror that: 1st occurrence -> /jwglxt,
        2nd -> /, anything beyond -> /jwglxt/<n>.
        """
        from collections import Counter

        counts = Counter(name for name, _ in pairs)
        dup_paths = ["/jwglxt", "/"]
        result = []
        occurrence = {}
        for name, value in pairs:
            if counts[name] == 1:
                path = "/"
            else:
                idx = occurrence.get(name, 0)
                occurrence[name] = idx + 1
                path = dup_paths[idx] if idx < len(dup_paths) else f"/jwglxt/{idx + 1}"
            result.append((name, value, path))
        return result

    def login_with_cookie(self, payload: dict):
        with self.lock:
            base_url = (
                str(payload.get("baseUrl") or self.mod.base_url).strip().rstrip("/")
            )
            cookie_text = str(payload.get("cookies") or "").strip()
            if not cookie_text:
                raise ValueError("Cookie 不能为空")
            if not base_url:
                raise ValueError("baseUrl 不能为空")
            pairs = self._parse_cookie_text(cookie_text)
            if base_url != LOGIN_URL or payload.get("disableSslVerify"):
                raise ValueError("请使用 HTTPS 教务地址并保持 SSL 验证开启。")
            if not pairs:
                raise ValueError("无法解析出有效 cookie")
            self._reset_account_data()
            self.disable_ssl_verify = bool(payload.get("disableSslVerify"))
            self.mod.sess.verify = not self.disable_ssl_verify
            setattr(self.mod, "base_url", base_url)
            self.mod.reset_runtime_state()
            self.mod.sess.cookies.clear()
            host = urlsplit(base_url).hostname or ""
            cookie_items = self._assign_cookie_paths(pairs)
            for name, value, path in cookie_items:
                self.mod.sess.cookies.set(name, value, domain=host, path=path)
            self._log_info(
                f"Cookie 登录: 注入 {len(pairs)} 个 cookie @ {base_url}，尝试验证会话"
            )
            try:
                text = self.mod.http_get(
                    base_url
                    + "/jwglxt/xtgl/index_cxYhxxIndex.html?xt=jw&localeKey=zh_CN&gnmkdm=index",
                    timeout=self.mod.REQ_TIMEOUT["cookie_verify"],
                ).text
            except Exception:
                self.mod.sess.cookies.clear()
                return {"ok": False, "message": "教务系统暂时无法验证会话，请稍后重试。"}
            is_login_page = 'name="yhm"' in text or 'id="yhm"' in text
            student_number_match = re.search(r'xh_id=([^&"\s]+)', text)
            student_number = (
                student_number_match.group(1) if student_number_match else ""
            )
            has_auth_marker = bool(student_number) or 'class="media-heading"' in text
            if is_login_page or not has_auth_marker:
                self.mod.sess.cookies.clear()
                setattr(self.mod, "is_authenticated", False)
                self._log_business("Cookie 登录失败：会话无效或已过期", level="error")
                return {"ok": False, "message": "Cookie 无效或会话已过期"}
            setattr(self.mod, "is_authenticated", True)
            setattr(self.mod, "STUDENT_NUMBER", student_number)
            if hasattr(self.mod, "PASSWORD"):
                setattr(self.mod, "PASSWORD", "")
            label = (
                self.mod.mask_student_number(student_number)
                if student_number
                else "未知账号"
            )
            self._log_info(f"Cookie 登录成功：{label}")
            try:
                categories = self.fetch_categories(refresh=True)
                timetable = self.fetch_timetable(refresh=True)
                tree = self.tree_state()
            except core.SessionExpiredError:
                setattr(self.mod, "is_authenticated", False)
                self._log_business(
                    "Cookie 登录失败：拉取课程大类时被重定向到登录页", level="error"
                )
                return {"ok": False, "message": "Cookie 无效或会话已过期"}
            except Exception:
                categories = {"items": []}
                timetable = None
                tree = {"items": []}
            self._new_smart_session()
            self._save_jwxt_session()
            return {
                "ok": True,
                "message": "Cookie 登录成功",
                "smartSession": self._smart_session,
                "accountLabel": label,
                "categories": categories,
                "tree": tree,
                "timetable": timetable,
            }

    def update_settings(self, payload: dict):
        with self.lock:
            if payload.get("disableSslVerify"):
                raise ValueError("本地版要求开启 SSL 验证。")
            overrides = payload.get("timeout", {})
            if not isinstance(overrides, dict):
                raise ValueError("无效的超时设置")
            changes = {}
            for key, value in overrides.items():
                if key in self.mod.REQ_TIMEOUT:
                    seconds = int(value)
                    if not 1 <= seconds <= 120:
                        raise ValueError("请求超时范围为 1 至 120 秒")
                    changes[key] = seconds
            self.mod.REQ_TIMEOUT.update(changes)
            return {"ok": True, "disableSslVerify": False}

    def get_settings(self):
        return {
            "disableSslVerify": self.disable_ssl_verify,
            "timeout": dict(self.mod.REQ_TIMEOUT),
        }

    def fetch_categories(self, refresh: bool = False):
        with self.lock:
            self._require_auth()
            if refresh or not self.big_list_cache:
                self._log_info(
                    "刷新课程大类列表" if refresh else "课程大类缓存未命中，开始加载"
                )
                self.big_list_cache = self.mod.fetch_big_list(
                    self._log_renderable, self._log_debug
                )
                self._clear_smart_reads()
                self.course_info_cache = {}
                self.course_search_cache = {}
                self.class_cache = {}
                self.timetable_cache = None
                self._log_info(f"课程大类列表已加载: {len(self.big_list_cache)} 个")
            return {
                "items": [
                    {
                        "id": idx,
                        "name": target[0],
                        "kklxdm": target[1],
                        "xkkzId": target[2],
                        "grade": target[3],
                        "zyhId": target[4],
                    }
                    for idx, target in enumerate(self.big_list_cache)
                ]
            }

    def _get_target(self, category_id: int):
        try:
            return self.big_list_cache[category_id]
        except Exception as exc:
            raise ValueError("无效分类") from exc

    def _course_result_item(
        self, category_id: int, kch_id: str, course_info_list: list
    ):
        first = course_info_list[0] if course_info_list else {}
        credit_text = self.mod.get_course_credit_text(course_info_list)
        return {
            "categoryId": category_id,
            "courseNo": kch_id,
            "kchId": kch_id,
            "courseName": first.get("kcmc", kch_id),
            "creditText": credit_text,
            "creditValue": self._to_float_or_none(credit_text),
            "classCount": len(course_info_list),
        }

    def _merge_course_info(self, category_id: int, kch_id: str, course_info_list: list):
        course_bucket = self.course_info_cache.setdefault(category_id, {})
        existing = course_bucket.get(kch_id, [])
        merged_by_jxb_id = {
            self._course_item_key(item, index, "existing"): item
            for index, item in enumerate(existing)
        }
        for index, item in enumerate(course_info_list):
            merged_by_jxb_id[self._course_item_key(item, index, "new")] = item
        merged = list(merged_by_jxb_id.values())
        course_bucket[kch_id] = merged
        return merged

    def _query_courses(
        self,
        category_id: int,
        page: int,
        filters: dict | None,
        log_prefix: str,
        page_state: dict | None = None,
    ):
        target = self._get_target(category_id)
        filter_key, normalized_filters = self._filter_key(filters or {})
        self._log_info(f"{log_prefix}: {target[0]} 第 {page} 页")
        result = self.mod.fetch_small_list(
            target,
            self._log_renderable,
            self._log_debug,
            page,
            remote_filters=normalized_filters,
        )
        items = []
        course_ids = []
        for kch_id, course_info_list in result.get("courses", {}).items():
            merged = self._merge_course_info(category_id, kch_id, course_info_list)
            course_ids.append(kch_id)
            items.append(self._course_result_item(category_id, kch_id, merged))
        if page_state is not None:
            if page not in page_state["loadedPages"]:
                page_state["loadedPages"].append(page)
            page_state["hasMore"] = result.get("has_more", False)
            page_state["nextPage"] = result.get("next_page", page + 1)
        self._log_info(
            f"搜索完成: {target[0]} 第{result.get('page', page)}页 · {len(items)}门"
        )
        return {
            "categoryId": category_id,
            "page": result.get("page", page),
            "count": result.get("count", 0),
            "hasMore": result.get("has_more", False),
            "nextPage": result.get("next_page", page + 1),
            "filterKey": filter_key,
            "courseIds": course_ids,
            "courses": items,
        }

    def fetch_courses(self, category_id: int, page: int):
        with self.lock:
            self._require_auth()
            target = self._get_target(category_id)
            return self.search_courses(
                category_id,
                page,
                {"majorIds": [target[4]]} if target[4] else {},
            )

    def _filter_key(self, filters: dict):
        list_fields = [
            "collegeIds",
            "majorIds",
            "teachingCollegeIds",
            "gradeIds",
            "courseCategoryIds",
            "courseNatureIds",
            "courseOwnershipIds",
            "teachingModeIds",
            "weekdayIds",
            "periodIds",
            "credits",
            "classNames",
            "recommended",
            "hasCapacity",
            "timeConflict",
            "retake",
        ]
        normalized: dict = {
            "keyword": str(filters.get("keyword") or "").strip(),
        }
        for field in list_fields:
            normalized[field] = [
                str(item).strip()
                for item in filters.get(field) or []
                if str(item).strip()
            ]
        return json.dumps(normalized, ensure_ascii=False, sort_keys=True), normalized

    def search_courses(self, category_id: int, page: int, filters: dict):
        with self.lock:
            self._require_auth()
            filter_key, normalized_filters = self._filter_key(filters or {})
            cache_key = (category_id, filter_key)
            search_bucket = self.course_search_cache.setdefault(
                cache_key,
                {"loadedPages": [], "hasMore": True, "nextPage": 1},
            )
            return self._query_courses(
                category_id, page, normalized_filters, "远程搜索课程", search_bucket
            )

    def fetch_filter_options(
        self,
        option_type: str,
        page: int = 1,
        query: str = "",
        parent: dict | None = None,
    ):
        with self.lock:
            self._require_auth()
            extra = {}
            if option_type == "major" and parent and parent.get("collegeId"):
                extra["jg_id_list[0]"] = str(parent["collegeId"])
            self._log_debug(f"加载筛选选项: {option_type} 第 {page} 页")
            data = self.mod.fetch_filter_options(
                option_type, page=page, query=query, extra=extra
            )
            items = data.get("items") if isinstance(data, dict) else []
            normalized_items = [
                self._normalize_filter_option(option_type, item) for item in items or []
            ]
            if query and normalized_items:
                needle = query.lower()
                normalized_items = [
                    item
                    for item in normalized_items
                    if needle in item["label"].lower()
                    or needle in item["value"].lower()
                ]
            return {
                "type": option_type,
                "page": page,
                "hasMore": bool(items) and len(items) >= 20,
                "items": normalized_items,
            }

    def _normalize_filter_option(self, option_type: str, item: dict):
        mappings = {
            "college": ("jg_id", "jgmc"),
            "major": ("zyh_id", "zymc"),
            "teachingCollege": ("jg_id", "jgmc"),
            "courseCategory": ("kclbdm", "kclbmc"),
            "courseNature": ("dm", "mc"),
            "courseOwnership": ("kcgsdm", "kcgsmc"),
            "teachingMode": ("dm", "mc"),
            "weekday": ("dm", "mc"),
            "period": ("dm", "dm"),
        }
        key_field, text_field = mappings.get(option_type, ("key", "text"))
        value = str(item.get(key_field) or "")
        label = str(item.get(text_field) or value)
        display_label = label
        if option_type == "major":
            display_label = str(item.get("zymc1") or item.get("zyjc") or label)
        return {
            "value": value,
            "label": label,
            "displayLabel": display_label,
            "raw": item,
        }

    def _course_summary(self, category_id: int, kch_id: str, course_info_list: list):
        first = course_info_list[0] if course_info_list else {}
        credit_text = self.mod.get_course_credit_text(course_info_list)
        classes = []
        if (category_id, kch_id) in self.class_cache:
            course_name = first.get("kcmc", kch_id)
            classes = [
                self._normalize_class(index, course_name, clz, detail)
                for index, (clz, detail) in enumerate(
                    self.class_cache[(category_id, kch_id)], start=1
                )
            ]
        return {
            "kchId": kch_id,
            "courseName": first.get("kcmc", kch_id),
            "creditText": credit_text,
            "creditValue": self._to_float_or_none(credit_text),
            "classCount": len(course_info_list),
            "classesLoaded": (category_id, kch_id) in self.class_cache,
            "classes": classes,
        }

    def tree_state(self):
        with self.lock:
            self._require_auth()
            items = []
            categories = self.fetch_categories(refresh=False)["items"]
            for category in categories:
                items.append(
                    {
                        **category,
                        # Frontend tabs own their query filters; on reload we only
                        # restore category metadata and let each tab fetch courses
                        # again when the user expands a category.
                        "coursesLoaded": False,
                        "hasMore": True,
                        "nextPage": 1,
                        "loadedPages": [],
                        "courses": [],
                    }
                )
            return {"items": items, "updatedAt": time.time()}

    def fetch_classes(self, category_id: int, kch_id: str, refresh: bool = False):
        with self.lock:
            self._require_auth()
            if refresh:
                self.class_cache.pop((category_id, kch_id), None)
                self._log_info(f"刷新教学班详情: {kch_id}")
            else:
                self._log_info(f"加载教学班详情: {kch_id}")
            self._ensure_course_info(category_id, kch_id)
            target = self._get_target(category_id)
            course_info_list = self.course_info_cache.get(category_id, {}).get(kch_id)
            if not course_info_list:
                raise ValueError("请先加载该分类下的课程")
            rwlx = "1" if target[0] == "主修课程" else "2"
            class_list_req = self.mod.fetch_class_detail_and_plan(
                target[1],
                kch_id,
                target[4],
                target[2],
                rwlx,
                self._log_renderable,
                self._log_debug,
            )
            if class_list_req is None:
                # 请求异常（非“该课程无教学班”）：必须显式报错，不能显示空列表。
                raise core.JwxtError(
                    f"加载教学班失败: {kch_id or '-'}（请求异常，详见日志）"
                )
            final_data = (
                []
                if not class_list_req
                else self.mod.merge_class_data(class_list_req, course_info_list)
            )
            final_data.sort(
                key=lambda x: int(x[0].get("jxbrl", 0)) - int(x[1].get("yxzrs", 0)),
                reverse=True,
            )
            self.class_cache[(category_id, kch_id)] = final_data
            course_name = course_info_list[0].get("kcmc", kch_id)
            credit_text = self.mod.get_course_credit_text(course_info_list)
            return {
                "categoryId": category_id,
                "kchId": kch_id,
                "courseName": course_name,
                "creditText": credit_text,
                "creditValue": self._to_float_or_none(credit_text),
                "classes": [
                    self._normalize_class(index, course_name, clz, detail)
                    for index, (clz, detail) in enumerate(final_data, start=1)
                ],
            }

    def fetch_course_detail(self, kch_id: str):
        with self.lock:
            self._require_auth()
            self._log_info(f"查询课程详情: {kch_id}")
            result = core.fetch_course_detail(kch_id, self._log_debug)
            if result is None:
                raise ValueError("查询课程详情失败")
            return {"kchId": kch_id, "detail": result}

    def fetch_teacher_detail(self, jgh_id: str, kch_id: str):
        with self.lock:
            self._require_auth()
            self._log_info(f"查询教师详情: {jgh_id}")
            result = core.fetch_teacher_detail(jgh_id, kch_id, self._log_debug)
            if result is None:
                raise ValueError("查询教师详情失败")
            return {"jghId": jgh_id, "kchId": kch_id, "detail": result}

    def _ensure_course_info(self, category_id: int, kch_id: str):
        course_bucket = self.course_info_cache.setdefault(category_id, {})
        if course_bucket.get(kch_id):
            return
        self._log_debug(f"课程基础信息缓存未命中: category={category_id} kch={kch_id}")
        target = self._get_target(category_id)
        rwlx = "1" if target[0] == "主修课程" else "2"
        class_list_req = self.mod.fetch_class_detail_and_plan(
            target[1],
            kch_id,
            target[4],
            target[2],
            rwlx,
            self._log_renderable,
            self._log_debug,
        )
        if not class_list_req:
            self._log_warn(f"课程基础信息为空: category={category_id} kch={kch_id}")
            return
        course_bucket[kch_id] = class_list_req

    def load_all_courses(self, category_id: int):
        with self.lock:
            target = self._get_target(category_id)
            default_filter_key, _ = self._filter_key(
                {"majorIds": [target[4]]} if target[4] else {}
            )
            cache_key = (category_id, default_filter_key)
            page = self.course_search_cache.get(cache_key, {}).get("nextPage", 1)
            if self.course_info_cache.get(
                category_id
            ) and not self.course_search_cache.get(cache_key, {}).get("hasMore", False):
                self._log_debug(f"课程大类已完整加载: category={category_id}")
                return self.tree_state()
            self._log_info(f"开始加载大类全部课程: category={category_id}")
            while True:
                result = self.fetch_courses(category_id, page)
                if not result.get("hasMore"):
                    count = len(self.course_info_cache.get(category_id, {}))
                    self._log_info(
                        f"大类全部课程加载完成: category={category_id}，{count} 门课程"
                    )
                    return self.tree_state()
                page = result.get("nextPage", page + 1)

    def fetch_timetable(self, refresh: bool = False):
        with self.lock:
            self._require_auth()
            if not refresh and self.timetable_cache is not None:
                return self.timetable_cache
            self._log_info("刷新已选课程" if refresh else "课表缓存未命中，开始加载")
            choosed = self.mod.fetch_choosed_list(self._log_renderable, self._log_debug)
            selected_course_ids = set()
            selected_class_ids = set()
            selected_do_jxb_ids = set()
            entries = []
            summed_credit = 0.0
            credits_complete = True
            for item in choosed:
                jxbmc = item.get("jxbmc") or ""
                course_name = item.get("kcmc") or jxbmc
                sksj = (item.get("sksj") or "").replace("<br/>", ", ")
                teacher_name, teacher_title = self.mod.parse_teacher_display(
                    item.get("jsxx", "")
                )
                location = (item.get("jxdd") or "").replace("<br/>", ", ")
                cxbj = item.get("cxbj", "0")
                kklxmc = item.get("kklxmc", "")
                zixf = item.get("zixf", "0")
                sxbj = str(item.get("sxbj", "0"))
                sfktk = item.get("sfktk", "0")
                kch_id = str(item.get("t_kch_id") or item.get("kch_id") or "")
                jxb_id = str(item.get("jxb_id") or "")
                do_jxb_id = str(
                    item.get("do_jxb_id") or item.get("right_do_jxb_id") or ""
                )
                class_no = self.mod.extract_class_no(jxbmc) or str(
                    item.get("jxbh") or item.get("right_jxb_id") or jxb_id
                )
                if kch_id:
                    selected_course_ids.add(kch_id)
                if jxb_id:
                    selected_class_ids.add(jxb_id)
                if do_jxb_id:
                    selected_do_jxb_ids.add(do_jxb_id)
                credit_value = self.mod.parse_credit_number(item.get("xf"))
                if credit_value is None:
                    credit_value = self.mod.parse_credit_number(item.get("jxbxf"))
                if credit_value is None:
                    credits_complete = False
                else:
                    summed_credit += credit_value
                slots, time_complete = core.parse_sksj_details(sksj)
                entries.append(
                    {
                        "name": course_name,
                        "categoryId": self._resolve_category_for_course(kch_id),
                        "kchId": kch_id,
                        "jxbId": jxb_id,
                        "doJxbId": do_jxb_id,
                        "classNo": class_no,
                        "creditText": self.mod.format_credit_text(credit_value),
                        "creditValue": credit_value,
                        "cxbj": cxbj,
                        "kklxmc": kklxmc,
                        "zixf": zixf,
                        "sxbj": sxbj,
                        "sfktk": sfktk,
                        "teacherName": teacher_name,
                        "teacherTitle": teacher_title,
                        "location": location,
                        "sksj": sksj,
                        "slots": slots,
                        "timeComplete": time_complete,
                        "rawData": item,
                    }
                )
            max_credit = self.mod.max_credit_limit
            if max_credit is None:
                max_credit = 32.0
            # 首页总学分是旧快照。仅当课表缺少学分明细时才用它兜底。
            current_credit = round(summed_credit, 6)
            if not credits_complete and self.mod.current_credit_display is not None:
                current_credit = self.mod.current_credit_display
            self.timetable_cache = {
                "entries": entries,
                "selectedCourseIds": sorted(selected_course_ids),
                "selectedClassIds": sorted(selected_class_ids),
                "selectedDoJxbIds": sorted(selected_do_jxb_ids),
                "maxCredit": max_credit,
                "currentCredit": current_credit,
            }
            self._log_info(
                f"已选课程加载完成: {len(entries)} 门，学分 {current_credit:.1f}/{max_credit:.1f}"
            )
            return self.timetable_cache

    def _published_timetable_fallback(self):
        """选课关闭或本轮已选读取失败时，用学校已发布学期课表(xskbcx)生成只读周课表。

        选课接口(xsxk)在选课期结束后可能无数据或报错，但学期课表与选课无关，
        仍然可以读取，用它兜底可避免课表看起来像「没课了」。"""
        label = self.mod.published_term_label()
        if not label:
            return None
        year, term = label
        try:
            result = self.fetch_term_timetable(year, term, refresh=False)
        except Exception:  # 兜底尽力而为：任何失败都退回“无兜底”，不影响主流程
            return None
        items = result.get("items") or []
        if not items:
            return None
        timetable = self.mod.term_timetable_to_timetable(items, year, term)
        if not timetable["entries"]:
            return None
        timetable["warning"] = "选课已关闭或选课数据暂不可用，以下为学校已发布的学期课表（只读）。"
        return timetable

    def timetable_for_display(self, refresh: bool = False):
        """展示用课表（本轮已选）：先定位当前处于选课窗口的学期，再按该学期读取；
        读取失败或选课期外无法定位时，退回学校已发布学期课表的只读视图。"""
        try:
            if not str(self.mod.xkxnm or "").strip():
                term = self.mod.detect_selection_term(self._log_renderable)
                if term:
                    self.mod.xkxnm, self.mod.xkxqm = term
            self.timetable_cache = None if refresh else self.timetable_cache
            table = self.fetch_timetable(refresh=refresh)
        except (core.JwxtError, OSError):
            fallback = self._published_timetable_fallback()
            if fallback:
                self._log_warn("选课数据暂不可用，已改用学校已发布学期课表显示")
                return fallback
            raise
        if not table.get("entries") and not str(self.mod.xkxqm or "").strip():
            fallback = self._published_timetable_fallback()
            if fallback:
                return fallback
        return table

    def form_profile(self):
        """自动填写用的个人信息（姓名/学号/班级/年级/绩点），来自教务已登录数据。"""
        with self.lock:
            self._require_auth()
            info = {}
            try:
                info = self.fetch_student_info()
            except Exception:
                info = {}
            summary = {}
            try:
                summary = (self.fetch_academic_status(refresh=False, tree_only=True) or {}).get("summary") or {}
            except Exception:
                summary = {}
            derived = awards_rules.derive_profile(self.mod.STUDENT_NUMBER, summary).get("derived", {})
            number = str(info.get("studentNumber") or self.mod.STUDENT_NUMBER or "")
            fields = []

            def add(label, value):
                v = str(value or "").strip()
                if v:
                    fields.append({"label": label, "value": v})

            add("姓名", info.get("name"))
            add("学号", number)
            add("班级", info.get("className"))
            add("学院", info.get("college"))
            add("专业", info.get("major"))
            add("年级", derived.get("grade"))
            add("绩点", derived.get("gpa") or summary.get("serverGpa"))
            if summary.get("planPassedCourses") is not None:
                add("已通过课程数", summary.get("planPassedCourses"))
            if summary.get("planStudyingCourses") is not None:
                add("在修课程数", summary.get("planStudyingCourses"))
            return {"fields": fields, "studentNumber": number, "gpa": derived.get("gpa") or summary.get("serverGpa") or ""}

    def awards_auto_profile(self):
        """评优评先自动填充：从已登录的教务会话读取学号与学业概要，推导可自动项。
        只读、只导可确认项；综测排名/签约/违纪无法从教务取得，保持未知。"""
        with self.lock:
            self._require_auth()
            summary = {}
            try:
                data = self.fetch_academic_status(refresh=False, tree_only=True)
                summary = data.get("summary") or {}
            except Exception:
                summary = {}
            return awards_rules.derive_profile(self.mod.STUDENT_NUMBER, summary)

    def my_plan(self):
        """我的培养方案（从教务系统学业数据直接摘录，供软件内阅读，不依赖被 IP 墙的网页）。"""
        with self.lock:
            self._require_auth()
            data = self.fetch_academic_status(refresh=False, tree_only=True)
            nodes = data.get("nodes") or []
            def pick(n):
                return {"name": n.get("name"), "earnedCredit": n.get("earnedCredit"),
                        "requiredCredit": n.get("requiredCredit"), "passed": n.get("passed"),
                        "isLeaf": n.get("isLeaf"),
                        "children": [pick(c) for c in (n.get("children") or [])]}
            return {"summary": data.get("summary") or {},
                    "nodes": [pick(n) for n in nodes],
                    "source": "教务系统 · 学业情况（培养方案执行计划）"}

    def fetch_academic_course_basic_info(self, kch_id: str):
        with self.lock:
            self._require_auth()
            result = self.mod.fetch_academic_course_basic_info(kch_id, self._log_debug)
            if result is None:
                raise ValueError("查询学业课程基本信息失败")
            return result

    def fetch_academic_status(self, refresh: bool = False, tree_only: bool = True):
        with self.lock:
            self._require_auth()
            cache_status = "hit"
            if (refresh or not (self.academic_status_cache or {}).get("nodes")
                    or (not tree_only and not self.academic_status_cache.get("complete"))):
                cache_status = "refresh" if refresh else "miss"
                self._log_debug(
                    "学业情况缓存刷新" if refresh else "学业情况缓存未命中，开始拉取"
                )
                data = self.mod.fetch_academic_status(
                    tree_only=tree_only,
                    log_func=self._log_renderable,
                    debug_func=self._log_debug,
                )
                if not data.get("nodes"):
                    raise core.JwxtError("未取得有效学分，原有数据已保留。")
                self.academic_node_courses_cache = {}
                def has_failure(nodes):
                    return any(n.get("loadFailed") or has_failure(n.get("children") or [])
                               for n in nodes)
                data["partial"] = has_failure(data["nodes"])
                data["complete"] = not tree_only and not data["partial"]
                data["updatedAt"] = time.time()
                self.academic_status_cache = data
                nodes = data.get("nodes") or []
                self._log_info(f"学业情况加载完成: {len(nodes)} 个根节点")
            else:
                self._log_debug("学业情况缓存命中")
            cached = self.academic_status_cache or {"params": {}, "nodes": []}
            return {
                **{k: v for k, v in cached.items() if k not in {"params", "flatNodes"}},
                "loadedCourses": dict(self.academic_node_courses_cache),
                "fromCache": cache_status == "hit",
                "cacheStatus": cache_status,
            }

    def fetch_academic_gpa_detail(self):
        with self.lock:
            self._require_auth()
            self._log_info("获取 GPA 明细")
            xh_id = ""
            if self.academic_status_cache:
                xh_id = self.academic_status_cache.get("params", {}).get("xh_id", "")
            return self.mod.fetch_academic_gpa_detail(
                xh_id=xh_id, debug_func=self._log_debug
            )

    def fetch_academic_node_courses(self, node_id: str, refresh: bool = False):
        with self.lock:
            self._require_auth()
            cached = self.academic_status_cache
            if cached is None:
                raise ValueError("请先加载学业情况")

            if not refresh and node_id in self.academic_node_courses_cache:
                return self.academic_node_courses_cache[node_id]

            params = cached.get("params", {})
            nodes = cached.get("nodes", [])
            flat = []

            def _walk(items):
                for n in items:
                    flat.append(n)
                    _walk(n.get("children", []))

            _walk(nodes)
            node = next((n for n in flat if n["id"] == node_id), None)
            if node is None:
                raise ValueError(f"未找到节点: {node_id}")
            self._log_info(f"展开学业情况节点: {node['name']}")
            courses = self.mod.fetch_academic_node_courses(
                node_id, node.get("courseSource", ""), params, self._log_debug
            )
            self.academic_node_courses_cache[node_id] = courses
            return courses

    @staticmethod
    def _operation_ids(payload):
        values = (payload.get("kchId"), payload.get("doJxbId"))
        if any(type(value) not in (str, int) or not str(value).strip() for value in values):
            raise ValueError("缺少有效的课程号或教学班选课 ID")
        return tuple(str(value).strip() for value in values)

    def _new_smart_session(self):
        # This nonce only identifies a login generation, including same-user re-logins.
        self._clear_smart_reads()
        self._smart_account = self.mod.STUDENT_NUMBER if self.mod.is_authenticated else ""
        self._smart_session = secrets.token_urlsafe(24) if self._smart_account else ""

    def _check_smart_session(self, expected):
        if (not self.mod.is_authenticated or not self._smart_session
                or self._smart_account != self.mod.STUDENT_NUMBER
                or not isinstance(expected, dict) or expected.get("session") != self._smart_session):
            raise ValueError("登录账号或会话已变化，请重新登录并筛选。")
        if any(t.get("status") in {"waiting", "running"} for t in self.grab_tasks.values()):
            raise ValueError("请先停止等待中或运行中的抢课任务。")

    def _fresh_smart_class(self, category_id, code, name, choose_id, stable_id=""):
        # The regular class view joins the latest meeting info to cached counts.
        # For a mutation both sides must be current and joined by ID, never row order.
        target = self._get_target(category_id)
        listing = self.mod.fetch_small_list(
            target, self._log_renderable, self._log_debug, 1, remote_filters={"keyword": name}
        )
        rows = listing["courses"].get(code, [])
        if not rows or any(row.get("kcmc") != name or str(row.get("kch_id")) != code for row in rows):
            raise ValueError("课程名称或课号已变化，无法确认本轮课程。")
        classes = self.mod.fetch_class_detail_and_plan(
            target[1], code, target[4], target[2], "1" if target[0] == "主修课程" else "2",
            self._log_renderable, self._log_debug,
        )
        matches = []
        for clz in classes or []:
            for detail in rows:
                class_ids = {str(r["jxb_id"]) for r in (clz, detail) if r.get("jxb_id")}
                choose_ids = {str(r["do_jxb_id"]) for r in (clz, detail) if r.get("do_jxb_id")}
                if len(class_ids) > 1:
                    continue
                if stable_id:
                    # The school can issue a new operation ID on every read.
                    # The stable class ID must agree on BOTH fresh responses.
                    if not all(str(r.get("jxb_id") or "") == stable_id for r in (clz, detail)):
                        continue
                    if not str(clz.get("do_jxb_id") or "").strip() or len(choose_ids) != 1:
                        raise ValueError("无法核实最新教学班操作标识，请重新筛选。")
                elif choose_ids != {choose_id}:
                    continue
                if not any(clz.get(key) and str(clz[key]) == str(detail.get(key) or "")
                           for key in ("jxb_id", "do_jxb_id")):
                    continue
                if (str(clz.get("kch_id") or code) != code or (clz.get("kcmc") or name) != name):
                    raise ValueError("教学班所属课程已变化，请重新筛选。")
                matches.append((clz, detail))
        if len(matches) != 1:
            raise ValueError("无法唯一确认教学班，请重新筛选。")
        clz, detail = matches[0]
        section = self._normalize_class(1, name, clz, detail)
        for source in (clz, detail):
            count, limit = source.get("yxzrs"), source.get("jxbrl")
            if count not in (None, "") and limit not in (None, ""):
                self._require_capacity(count, limit)
        self._require_capacity(section["selectedCount"], section["capacity"])
        return section

    @staticmethod
    def _require_capacity(count, limit):
        if not all(str(v).isdecimal() for v in (count, limit)) or int(count) >= int(limit):
            raise ValueError("教学班已满或余量无法核实，请重新筛选。")

    def _guard_smart_choice(self, expected, category_id, code, name, choose_id):
        self._check_smart_session(expected)
        if (not name.strip() or not str(expected.get("classNo") or "").strip()
                or any(not isinstance(expected.get(key), str)
                       for key in ("classNo", "teacherName", "sksj", "location"))
                or any(type(expected.get(k)) not in (int, float)
                       or core.parse_credit_number(expected[k]) is None
                       for k in ("currentCredit", "creditValue"))
                or not isinstance(expected.get("enrolled"), list)
                or not all(isinstance(v, str) for v in expected["enrolled"])):
            raise ValueError("补选预览信息不完整，请重新筛选。")
        table = self.fetch_timetable(refresh=True)
        entries = table["entries"]
        signature = sorted("|".join(str(e.get(k) or "") for k in ("kchId", "classNo", "sksj"))
                           for e in entries)
        current = core.parse_credit_number(table.get("currentCredit"))
        maximum = core.parse_credit_number(table.get("maxCredit"))
        if (current is None or maximum is None or current != expected["currentCredit"]
                or signature != sorted(expected["enrolled"])):
            raise ValueError("已选课表或当前学分已变化，请重新筛选。")
        if (any(core.parse_credit_number(e.get("creditValue")) is None for e in entries)
                or current + expected["creditValue"] > maximum + 1e-7):
            raise ValueError("学分信息不完整或超过本轮上限，请核对课表。")
        if (code in table.get("selectedCourseIds", []) or choose_id in table.get("selectedDoJxbIds", [])
                or any(str(e.get("kchId")) == code or str(e.get("doJxbId")) == choose_id
                       or e.get("name") == name for e in entries)):
            raise ValueError("已有同一课程或同名课程，请勿重复补选。")
        stable_id = expected.get("jxbId", "")
        if not isinstance(stable_id, str) or stable_id != stable_id.strip():
            raise ValueError("教学班编号格式异常，请重新筛选。")
        if stable_id:
            catalog = self._smart_active.get(category_id)
            preview = catalog.classes.get(code) if catalog and catalog.finished else None
            matches = [r for r in preview[0]["classes"] if r["jxbId"] == stable_id] if preview else []
            if (len(matches) != 1 or matches[0]["doJxbId"] != choose_id
                    or matches[0]["classNo"] != expected["classNo"]
                    or tuple(self._get_target(category_id)) != catalog.target):
                raise ValueError("无法核实原筛选结果与教学班的对应关系，请重新筛选。")
        section = self._fresh_smart_class(category_id, code, name, choose_id, stable_id)
        if "remark" in expected and (section.get("remark") or "") != expected["remark"]:
            raise ValueError("教学班开课备注已变化，请重新筛选并核对限选要求。")
        if (section["kchId"] != code or section["courseName"] != name
                or (stable_id and section["jxbId"] != stable_id)
                or (not stable_id and section["doJxbId"] != choose_id)
                or section["doJxbId"] in table.get("selectedDoJxbIds", [])
                or core.parse_credit_number(section["creditText"]) != expected["creditValue"]
                or any(section[k] != expected[k] for k in ("classNo", "teacherName", "sksj", "location"))):
            raise ValueError("教学班信息、时间或学分已变化，请重新筛选。")
        if not section["timeComplete"] or not section["slots"]:
            raise ValueError("上课时间未完全确定，请手动核对。")
        context = self._build_conflict_context(table)
        if (section["jxbId"] in context["selectedClassIds"]
                or any(tuple(slot) in context["occupiedSlots"] for slot in section["slots"])):
            raise ValueError("该教学班已选或与已选课表冲突，请重新筛选。")
        self._check_smart_session(expected)
        return section["doJxbId"]

    def choose_class(self, payload: dict):
        with self.lock:
            self._require_auth()
            category_value = payload.get("categoryId")
            if not str(category_value).isdecimal():
                raise ValueError("缺少有效的 categoryId")
            category_id = int(category_value)
            kch_id, do_jxb_id = self._operation_ids(payload)
            course_name = str(payload.get("courseName", ""))
            if "smartSelection" in payload:
                try:
                    do_jxb_id = self._guard_smart_choice(
                        payload["smartSelection"], category_id, kch_id, course_name, do_jxb_id
                    )
                except core.SessionExpiredError:
                    raise
                except ValueError as exc:
                    raise SmartPreflightError(str(exc)) from exc
                except (core.JwxtError, OSError, AttributeError, IndexError, KeyError,
                        TypeError, OverflowError) as exc:
                    raise SmartPreflightError("补选前无法核实课表或教学班，未提交。请重新筛选。") from exc
            target = self._get_target(category_id)
            rwlx = "1" if target[0] == "主修课程" else "2"
            self._log_info(f"提交选课: {course_name or kch_id}")
            res = self.mod.execute_choose(
                do_jxb_id,
                kch_id,
                course_name,
                rwlx,
                target[2],
                target[3],
                target[4],
                target[1],
                self._log_debug,
            )
            return self._response_with_timetable(
                res, action="选课", subject=course_name or kch_id
            )

    def withdraw_class(self, payload: dict):
        with self.lock:
            self._require_auth()
            kch_id, do_jxb_id = self._operation_ids(payload)
            remaining = None
            if "withdrawSelection" in payload:
                expected = payload["withdrawSelection"]
                self._check_smart_session(expected)
                fields = ("jxbId", "classNo", "name")
                if not all(isinstance(expected.get(k), str) and expected[k].strip() for k in fields):
                    raise ValueError("退课信息不完整，请刷新本轮已选。")
                # A table refresh can also rotate the withdrawal ID.
                current = self.fetch_timetable(refresh=True)
                matches = [row for row in current["entries"]
                           if row["kchId"] == kch_id and row["jxbId"] == expected["jxbId"]]
                if (len(matches) != 1 or not matches[0]["doJxbId"]
                        or any(matches[0][k] != expected[k] for k in fields)
                        or str(matches[0]["sfktk"]) != "1"):
                    raise ValueError("教学班已变化或当前不可退，请核对本轮已选。")
                self._check_smart_session(expected)
                do_jxb_id = matches[0]["doJxbId"]
                # Operation IDs rotate on refresh. Compare the other stable rows,
                # including multiplicity, to detect partial or stale reads.
                rows = current["entries"]
                if (all(r["kchId"].strip() and r["jxbId"].strip() for r in rows)
                        and sum(r["jxbId"] == expected["jxbId"] for r in rows) == 1):
                    remaining = sorted((r["kchId"], r["jxbId"]) for r in rows if r is not matches[0])
            self._log_info(f"提交退课: {kch_id or '-'}")
            res = self.mod.execute_withdraw(do_jxb_id, kch_id, self._log_debug)
            return self._response_with_timetable(res, action="退课", subject=kch_id,
                                                 expected_remaining=remaining)

    def _response_with_timetable(self, res, action: str = "操作", subject: str = "",
                                 *, expected_remaining=None):
        # 请求可能已经生效。刷新失败后，旧缓存也不能作为继续提交的依据。
        self.timetable_cache = None
        payload = {}
        if res is not None:
            try:
                payload = core.response_json(res, action)
            except core.SessionExpiredError:
                raise
            except core.JwxtError:
                pass
        ok, message = self._parse_operation_result(payload, res)
        try:
            timetable = self.fetch_timetable(refresh=True)
            # The withdrawal endpoint can acknowledge with the JSON string "1".
            # Only a verified before/after difference can confirm this response.
            if (action == "退课" and expected_remaining is not None and payload == "1"
                    and res is not None and 200 <= res.status_code < 300):
                actual = sorted((r["kchId"], r["jxbId"]) for r in timetable["entries"])
                if actual == expected_remaining:
                    ok, message = True, "退课成功，已核对本轮已选"
                else:
                    message = "退课后的已选课程与预期不一致"
        except core.SessionExpiredError:
            raise
        except core.JwxtError:
            timetable = None
            message = "教务系统已返回成功，但课表刷新失败" if ok else "课表刷新失败"
            ok = None
        if ok is None:
            message = f"{action}结果待核对（{message}），请先核对课表，勿重复提交"
            self._log_business(message, level="warn")
        elif ok:
            self._log_info(f"{action}成功: {subject or '-'}")
        else:
            self._log_business(
                f"{action}失败: {subject or '-'} / {message}", level="warn"
            )
        return {
            "ok": ok is True,
            "uncertain": ok is None,
            "message": message,
            "payload": payload,
            "timetable": timetable,
        }

    def _parse_operation_result(self, payload, res):
        """只有明确失败才允许自动尝试备选班。None 表示无法确认提交结果。"""
        if res is None:
            return None, "未收到响应"
        if not 200 <= res.status_code < 300:
            return None, f"HTTP {res.status_code}"
        if isinstance(payload, dict):
            flag = str(payload.get("flag", "")).strip()
            message = str(payload.get("msg") or payload.get("message") or "").strip()
            if flag in ("1", "3"):
                return True, message or "操作成功"
            if flag == "0":
                return False, message or "操作失败"
        return None, "未能识别教务系统的结果标志"

    def get_logs(self, since: int):
        with self.lock:
            items = [item for item in self.logs if item["id"] > since]
            if since <= 0 and not items:
                items = self.logs[-200:]
            return {"items": items}

    def clear_logs(self):
        with self.lock:
            self.logs = []
            self.next_log_id = 1
            self._log_info("日志已清空")
            return {"ok": True}

    def _normalize_class(self, index: int, course_name: str, clz: dict, detail: dict):
        class_no = self.mod.extract_class_no(
            self.mod.first_non_empty(clz.get("jxbmc"), detail.get("jxbmc"), course_name)
        ) or self.mod.first_non_empty(
            clz.get("jxbh"), detail.get("jxbh"), clz.get("jxb_id"), detail.get("jxb_id")
        )
        teacher_name, teacher_title = self.mod.parse_teacher_display(
            self.mod.first_non_empty(clz.get("jsxx"), detail.get("jsxx"))
        )
        teacher_jgh_id = self.mod.parse_teacher_jgh_id(
            self.mod.first_non_empty(clz.get("jsxx"), detail.get("jsxx"))
        )
        sksj = self.mod.first_non_empty(clz.get("sksj"), detail.get("sksj")).replace(
            "<br/>", ", "
        )
        location = self.mod.first_non_empty(
            clz.get("jxdd"), detail.get("jxdd")
        ).replace("<br/>", ", ")
        selected_count = (
            self.mod.first_non_empty(detail.get("yxzrs"), clz.get("yxzrs")) or "?"
        )
        capacity = (
            self.mod.first_non_empty(
                clz.get("jxbrl"),
                detail.get("jxbrl"),
                clz.get("jxbrs"),
                detail.get("jxbrs"),
            )
            or "?"
        )
        slots, time_complete = core.parse_sksj_details(sksj)
        return {
            "index": index,
            "courseName": course_name,
            "kchId": str(detail.get("kch_id") or clz.get("kch_id") or ""),
            "jxbId": str(clz.get("jxb_id") or detail.get("jxb_id") or ""),
            "doJxbId": str(clz.get("do_jxb_id") or detail.get("do_jxb_id") or ""),
            "classNo": str(class_no),
            "creditText": self.mod.format_credit_text(
                self.mod.first_non_empty(
                    clz.get("xf"), detail.get("xf"), clz.get("jxbxf"), detail.get("jxbxf")
                )
            ),
            "teacherName": teacher_name,
            "teacherTitle": teacher_title,
            "teacherJghId": teacher_jgh_id,
            "sksj": sksj,
            "slots": slots,
            "timeComplete": time_complete,
            "location": location,
            "selectedCount": str(selected_count),
            "capacity": str(capacity),
            "courseProperty": self.mod.first_non_empty(
                clz.get("kcxzmc"),
                detail.get("kcxzmc"),
                clz.get("kclbmc"),
                detail.get("kclbmc"),
                clz.get("kcxz"),
                detail.get("kcxz"),
            )
            or "未标注性质",
            "academy": self.mod.first_non_empty(
                clz.get("kkxymc"), detail.get("kkxymc")
            ),
            "remark": self.mod.first_non_empty(clz.get("xkbz"), detail.get("xkbz")),
        }

    def _to_float_or_none(self, value):
        if value in (None, ""):
            return None
        try:
            return float(value)
        except Exception:
            return None

    def _course_item_key(self, item: dict, index: int, prefix: str):
        return str(
            item.get("jxb_id")
            or item.get("do_jxb_id")
            or item.get("jxbh")
            or item.get("jxbmc")
            or f"{prefix}:{index}"
        )
