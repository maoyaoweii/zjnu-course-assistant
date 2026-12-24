"""自动排课：候选池、规则求值、方案枚举与执行。

设计要点（与 docs 中的讨论一致）：
- 冲突判定按 (周, 日, 节) 单元格做位运算，单双周/部分周天然不冲突。
- 默认硬规则：不冲突、每门课恰好一个班、学分上限；约束把搜索空间从
  「每个教学班选/不选」(2^N) 压缩成「每门课挑一个班」(Π 班数)。
- 软规则按列表顺序逐项比较，只有前面各项都相同时才看下一项。
- 按每门课的上课时段合并相同课表，再从同课表的不同教学班组合中选择代表。
"""

from __future__ import annotations

import copy
import time

from jwxt.core import SessionExpiredError

MAX_WEEK = 19
MAX_DAY = 7
MAX_JIECI = 13
CELLS_PER_WEEK = MAX_DAY * MAX_JIECI
TOTAL_CELLS = MAX_WEEK * CELLS_PER_WEEK

WEEKDAY_LABELS = {1: "周一", 2: "周二", 3: "周三", 4: "周四", 5: "周五", 6: "周六", 7: "周日"}

ALL_DAYS = range(1, MAX_DAY + 1)
ALL_PERIODS = range(1, MAX_JIECI + 1)


def time_cells(days, periods):
    return [[day, period] for day in days for period in periods]


STATUS_TYPES = ("selected", "pending")


def timetable_status(entry):
    return "selected" if str(entry.get("sxbj", "1")) == "1" else "pending"


def selected_statuses(value):
    if not isinstance(value, list):
        return list(STATUS_TYPES)
    return [status for status in STATUS_TYPES if status in value]


def paired_rules(hard, soft, label, fields, hard_hint, soft_hint, *, defaults=None):
    """两种规则使用相同的参数，转换时可以直接保留当前配置。"""
    base = {"label": label, "params": fields, "defaults": defaults or {}}
    return [
        {**base, "type": hard, "kind": "hard", "counterpart": soft, "hint": hard_hint},
        {**base, "type": soft, "kind": "soft", "counterpart": hard, "hint": soft_hint},
    ]


def text_rules(hard, soft, label, subject):
    return paired_rules(
        hard, soft, label,
        [
            {"key": "prefer", "kind": "textList", "label": subject, "hardLabel": "只选", "softLabel": "优先"},
            {"key": "avoid", "kind": "textList", "label": subject, "hardLabel": "排除", "softLabel": "回避"},
        ],
        "只选名单中的任意一项均可，排除名单优先。",
        "优先匹配指定内容的课程，尽量减少回避名单中的课程。",
        defaults={"prefer": [], "avoid": []},
    )


RULE_CATALOG = [
    {
        "type": "no_conflict",
        "label": "上课时间不冲突",
        "kind": "hard",
        "builtin": True,
        "defaults": {},
        "params": [],
        "hint": "候选课之间按实际周次判断，单双周可共用同一节课",
    },
    {
        "type": "one_class_per_course",
        "label": "每门课恰好一个教学班",
        "kind": "hard",
        "builtin": True,
        "defaults": {},
        "params": [],
        "hint": "可选课程允许跳过，关闭后所有课程都可跳过",
    },
    *paired_rules(
        "include_selected", "avoid_selected", "已有课程占用",
        [{"key": "statuses", "kind": "statuses", "label": "课表状态"}],
        "所选状态的课表课程会继续占用时间，候选中的课程仍参与重排。",
        "优先减少与所选状态课表课程的时间冲突，候选中的课程仍参与重排。",
        defaults={"statuses": ["selected"]},
    ),
    *paired_rules(
        "avoid_slots", "prefer_free_slots", "时间安排",
        [{"key": "cells", "kind": "timeGrid", "label": "时段"}],
        "排除占用所选时间格的教学班。", "优先空出所选时间格，不单独区分早八或晚课。",
        defaults={"cells": [], "weeks": "all"},
    ),
    *paired_rules(
        "credit_cap", "credits", "学分要求",
        [
            {"key": "min", "kind": "number", "label": "最低学分", "placeholder": "不限"},
            {"key": "max", "kind": "number", "label": "学分上限", "placeholder": "不限"},
            {"key": "target", "kind": "number", "label": "目标学分", "placeholder": "不限"},
        ],
        "限制排入的候选课程总学分。填写目标后必须恰好达到。",
        "优先接近目标或指定区间，全部留空时学分越多越好。",
        defaults={"min": None, "max": None, "target": None},
    ),
    *text_rules("teacher_filter", "teacher_preference", "教师要求", "教师"),
    *text_rules("location_filter", "location_preference", "上课地点", "地点关键词"),
    *text_rules("property_filter", "property_preference", "课程性质", "课程性质"),
    *paired_rules(
        "capacity_min", "capacity", "教学班余量",
        [{"key": "minimum", "kind": "number", "label": "最低余量", "placeholder": "按平均余量排序"}],
        "每个教学班都需达到最低余量。", "优先满足最低余量，留空时平均余量越多越好。",
        defaults={"minimum": None},
    ),
    {
        "type": "free_days",
        "label": "增加空闲天数",
        "kind": "soft",
        "defaults": {"days": []},
        "params": [{"key": "days", "kind": "weekdays", "label": "优先空出的星期"}],
        "hint": "优先空出完整的一天，留空时统计整周",
    },
    {
        "type": "compact",
        "label": "减少课间空档",
        "kind": "soft",
        "defaults": {},
        "params": [],
    },
    {
        "type": "keep_current",
        "label": "保留当前教学班",
        "kind": "soft",
        "defaults": {"statuses": list(STATUS_TYPES)},
        "params": [{"key": "statuses", "kind": "statuses", "label": "保留范围"}],
        "hint": "候选课程中，优先沿用勾选范围内的原教学班。",
    },
    {
        "type": "fewer_courses",
        "label": "减少课程门数",
        "kind": "soft",
        "defaults": {},
        "params": [],
    },
]

RULE_TYPES = {rule["type"]: rule for rule in RULE_CATALOG}
CORE_RULE_TYPES = {"no_conflict", "one_class_per_course", "include_selected", "credit_cap"}
TEXT_FIELDS = {
    "teacher_filter": "teacherName", "teacher_preference": "teacherName",
    "location_filter": "location", "location_preference": "location",
    "property_filter": "property", "property_preference": "property",
}


def rule_kind(rule_type: str) -> str:
    spec = RULE_TYPES.get(rule_type) or {}
    return spec.get("kind") or "hard"


def rule_list(rules) -> list:
    """统一取规则列表；旧格式（hardRules/softRules）由 _normalize_schedule_rules 迁移。"""
    if isinstance(rules, dict):
        listed = rules.get("rules")
        if isinstance(listed, list):
            return [item for item in listed if isinstance(item, dict)]
    return []


def make_rule(rule_type: str, rid: str | None = None, enabled: bool = True, params=None):
    spec = RULE_TYPES[rule_type]
    rule = {
        "id": rid or f"{'rule' if spec.get('builtin') else spec['kind']}-{rule_type}",
        "type": rule_type,
        "enabled": enabled,
        "params": copy.deepcopy(spec.get("defaults") or {}),
    }
    if params:
        rule["params"].update(params)
    return rule


DEFAULT_RULES = {
    "rules": [
        make_rule("no_conflict"),
        make_rule("one_class_per_course"),
        make_rule("include_selected"),
        make_rule("credit_cap"),
        make_rule("prefer_free_slots", params={"cells": time_cells(ALL_DAYS, [1, 2, 11, 12, 13])}),
        make_rule("free_days"),
        make_rule("credits"),
        make_rule("compact"),
        make_rule("capacity"),
        make_rule("keep_current"),
    ]
}


def schedule_cell_mask(slots) -> int:
    """把 [(周, 日, 节), ...] 转成 1729 bit 的整数位图。"""
    mask = 0
    for slot in slots or []:
        try:
            week, day, jieci = int(slot[0]), int(slot[1]), int(slot[2])
        except (IndexError, TypeError, ValueError):
            continue
        if not (1 <= week <= MAX_WEEK and 1 <= day <= MAX_DAY and 1 <= jieci <= MAX_JIECI):
            continue
        mask |= 1 << ((week - 1) * CELLS_PER_WEEK + (day - 1) * MAX_JIECI + (jieci - 1))
    return mask


def _mask_cells(mask: int, limit: int = 6):
    cells = []
    index = 0
    while mask and index < TOTAL_CELLS and len(cells) < limit:
        if mask & 1:
            week = index // CELLS_PER_WEEK + 1
            rest = index % CELLS_PER_WEEK
            cells.append((week, rest // MAX_JIECI + 1, rest % MAX_JIECI + 1))
        mask >>= 1
        index += 1
    return cells


def _format_mask_cells(mask: int, limit: int = 4) -> str:
    cells = _mask_cells(mask, limit)
    if not cells:
        return ""
    text = "、".join(
        f"{WEEKDAY_LABELS[day]}第{jieci}节(第{week}周)" for week, day, jieci in cells
    )
    total = mask.bit_count()
    if total > len(cells):
        text += f" 等 {total} 个时间格"
    return text


def weeks_from_spec(spec) -> list[int]:
    text = str(spec or "all").strip().lower()
    if text in ("", "all", "*"):
        return list(range(1, MAX_WEEK + 1))
    if text in ("odd", "单", "单周"):
        return [week for week in range(1, MAX_WEEK + 1) if week % 2 == 1]
    if text in ("even", "双", "双周"):
        return [week for week in range(1, MAX_WEEK + 1) if week % 2 == 0]
    weeks = []
    for part in text.replace("，", ",").split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start, _, end = part.partition("-")
            try:
                weeks.extend(range(max(1, int(start)), min(MAX_WEEK, int(end)) + 1))
            except ValueError:
                continue
        else:
            try:
                weeks.append(int(part))
            except ValueError:
                continue
    return sorted({week for week in weeks if 1 <= week <= MAX_WEEK}) or list(
        range(1, MAX_WEEK + 1)
    )


def migrate_rule(rule: dict) -> dict:
    """旧版规则保留原参数语义和列表中的相对位置。"""
    kind = rule.get("type")
    params = rule.get("params") if isinstance(rule.get("params"), dict) else {}
    if kind == "include_selected" and "statuses" not in params:
        return {**rule, "params": {"statuses": list(STATUS_TYPES)}}
    legacy_filters = {
        "teacher_allow": ("teacher_filter", "prefer", "names"),
        "teacher_avoid": ("teacher_filter", "avoid", "names"),
        "property_avoid": ("property_filter", "avoid", "values"),
        "location_avoid": ("location_filter", "avoid", "keywords"),
    }
    if kind in legacy_filters:
        new_type, field, old = legacy_filters[kind]
        return {**rule, "type": new_type, "params": {field: params.get(old, [])}}
    if kind in ("no_early", "no_late"):
        early = kind == "no_early"
        periods = params.get("periods") or ([1, 2] if early else [11, 12, 13])
        return {
            **rule,
            "type": "prefer_free_slots",
            "params": {"cells": time_cells(ALL_DAYS, periods), "weeks": "all"},
        }
    if kind in ("day_forbid", "avoid_days"):
        cells = time_cells(params.get("days") or [], ALL_PERIODS)
        if kind == "day_forbid":
            return {**rule, "type": "avoid_slots", "params": {"cells": cells}}
        return {
            **rule,
            "type": "prefer_free_slots", "params": {"cells": cells},
        }
    if kind in ("avoid_slots", "prefer_free_slots") and "cells" not in params:
        cells = time_cells(params.get("days") or [], params.get("periods", [1, 2]) or [])
        return {**rule, "params": {"weeks": params.get("weeks"), "cells": cells}}
    return rule


def valid_time_cells(cells):
    result = set()
    for cell in cells or []:
        if not isinstance(cell, (list, tuple)) or len(cell) != 2:
            continue
        try:
            day, period = map(int, cell)
        except (TypeError, ValueError):
            continue
        if day in ALL_DAYS and period in ALL_PERIODS:
            result.add((day, period))
    return [list(cell) for cell in sorted(result)]


def avoid_rule_mask(params: dict) -> int:
    cells = valid_time_cells(params.get("cells"))
    if "cells" not in params:
        cells = valid_time_cells(time_cells(params.get("days") or [], params.get("periods") or []))
    return schedule_cell_mask(
        (week, day, period)
        for week in weeks_from_spec(params.get("weeks"))
        for day, period in cells
    )


def _to_float(value, default=0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _class_labels(course):
    """课表班号和教学班 ID 可能不同，同课下每个已有班都单独匹配。"""
    entries = course.get("currentClasses")
    if entries is None:
        entries = [{"classNo": course.get("currentClassNo"), "ids": course.get("currentJxbIds", []), "status": "selected"}]
    labels = {}
    for index, cls in enumerate(course.get("classes") or [], 1):
        no = str(cls.get("classNo") or "")
        ids = {value for value in (no, cls.get("jxbId"), cls.get("doJxbId")) if value}
        current = next((entry for entry in entries if ids.intersection(entry["ids"])), None)
        if current is None and no:
            current = next((entry for entry in entries if entry["classNo"] == no), None)
        display = (current or {}).get("classNo") or no
        label = display if len(display) <= 12 and display else f"教学班 {index}"
        labels[no] = (label, (current or {}).get("status"))
    return labels


def matches_filter(field, value, choices):
    if field == "property":
        return value in choices
    return any(keyword in value for keyword in choices)


def filter_hits(kind, params, picks):
    preferred = avoided = 0
    field = TEXT_FIELDS[kind]
    for _, cls in picks:
        value = cls[field]
        if matches_filter(field, value, params["avoid"]):
            avoided += 1
        elif matches_filter(field, value, params["prefer"]):
            preferred += 1
    return preferred, avoided


def credit_limits(params):
    target = params.get("target")
    if target is not None:
        return target, target
    return params.get("min"), params.get("max")


class ScheduleSolver:
    """枚举「每门课挑一个班」的全部可行组合，并按分层软规则排序。"""

    def __init__(
        self,
        courses,
        rules,
        occupied_mask=0,
        max_solutions=20000,
        time_budget_ms=800,
        existing=(),
    ):
        self.rules = rules or DEFAULT_RULES
        self.occupied_floor = int(occupied_mask or 0)
        self.fixed_cells = [set() for _ in range(MAX_DAY + 1)]
        for _, day, period in _mask_cells(self.occupied_floor, TOTAL_CELLS):
            self.fixed_cells[day].add(period)
        self.max_solutions = max(1, int(max_solutions))
        self.deadline = time.perf_counter() + max(50, int(time_budget_ms)) / 1000.0
        self.existing = existing
        self.enabled_rules = [
            migrate_rule(rule) for rule in rule_list(self.rules) if rule.get("enabled", True)
        ]
        self.rule_types = {}
        for rule in self.enabled_rules:
            self.rule_types.setdefault(rule.get("type"), []).append(rule)
        # 内置规则也是普通规则，只是关掉会改变搜索本身的行为
        self.check_conflicts = "no_conflict" in self.rule_types
        self.enforce_one_class = "one_class_per_course" in self.rule_types
        self.filter_rules = [
            rule
            for rule in self.enabled_rules
            if rule_kind(rule.get("type")) == "hard"
            and rule.get("type") not in CORE_RULE_TYPES
        ]
        self.avoid_mask = 0
        for rule in self.rule_types.get("avoid_slots", []):
            self.avoid_mask |= avoid_rule_mask(rule.get("params") or {})
        self._set_preferences(self.rules)
        self.credit_floor = 0
        self.credit_cap = None
        for rule in self.rule_types.get("credit_cap", []):
            lower, upper = credit_limits(rule.get("params") or {})
            if lower is not None:
                self.credit_floor = max(self.credit_floor, lower)
            if upper is not None:
                self.credit_cap = upper if self.credit_cap is None else min(self.credit_cap, upper)
        self.courses = []
        self.total_credits = 0.0
        self.nodes = 0
        self.solutions = []
        self.truncated = False
        self.excluded = {}
        self._prepare(courses)

    # ---------- 预处理 ----------

    def _prepare(self, courses):
        prepared = []
        for course in courses:
            credits = _to_float(course.get("credits"))
            self.total_credits += credits
            pinned = {str(item) for item in (course.get("pinnedClassNos") or []) if item}
            labels = _class_labels(course)
            classes = []
            excluded = []
            for cls in course.get("classes") or []:
                slots = [
                    [int(slot[0]), int(slot[1]), int(slot[2])]
                    for slot in (cls.get("slots") or [])
                    if len(slot) >= 3
                ]
                mask = schedule_cell_mask(slots)
                class_no = str(cls.get("classNo") or "")
                label, status = labels[class_no]
                capacity = cls.get("capacity")
                selected = cls.get("selectedCount")
                try:
                    margin = int(capacity) - int(selected)
                except (TypeError, ValueError):
                    margin = None
                info = {
                    "classNo": class_no,
                    "mask": mask,
                    "margin": margin,
                    "teacherName": str(cls.get("teacherName") or ""),
                    "location": str(cls.get("location") or ""),
                    "property": str(cls.get("courseProperty") or ""),
                }
                reason = ""
                if pinned and class_no not in pinned:
                    reason = "不在锁定的教学班内"
                if not reason:
                    reason = self._hard_block_reason(info)
                if reason:
                    excluded.append({"classNo": class_no, "classLabel": label, "reason": reason})
                    continue
                classes.append(
                    {
                        "classNo": class_no,
                        "jxbId": str(cls.get("jxbId") or ""),
                        "doJxbId": str(cls.get("doJxbId") or ""),
                        "classLabel": label,
                        "current": bool(status),
                        "currentStatus": status,
                        "teacherName": cls.get("teacherName") or "",
                        "location": cls.get("location") or "",
                        "property": cls.get("courseProperty") or "",
                        "sksj": cls.get("sksj") or "",
                        "slots": slots,
                        "mask": mask,
                        "teacherJghId": cls.get("teacherJghId") or "",
                        "capacity": capacity,
                        "selectedCount": selected,
                        "margin": margin,
                        "margin_norm": 0.5
                        if margin is None
                        else max(0.0, min(1.0, margin / 10.0)),
                        "day_cells": sorted({(day, jieci) for _, day, jieci in slots}),
                        "early": any(jieci <= 2 for _, _, jieci in slots),
                        "late": any(jieci >= 11 for _, _, jieci in slots),
                        "signature": (
                            str(cls.get("teacherName") or ""),
                            str(cls.get("location") or ""),
                            tuple(sorted(tuple(slot) for slot in slots)),
                        ),
                    }
                )
            required = self.enforce_one_class and bool(course.get("required", True))
            prepared.append(
                {
                    "key": str(course.get("key") or ""),
                    "categoryId": course.get("categoryId"),
                    "kchId": str(course.get("kchId") or ""),
                    "courseName": course.get("courseName") or "",
                    "credits": credits,
                    "required": required,
                    "pinned": bool(pinned),
                    "classes": classes,
                    "excluded": excluded,
                }
            )
            self.excluded[str(course.get("key") or "")] = excluded
        # MRV：可选班数少的课先排；同数量时学分高的优先（更容易触发上限剪枝）
        self.courses = sorted(
            prepared, key=lambda item: (len(item["classes"]), -item["credits"], item["key"])
        )
        self.infeasible_reason = ""
        if self.credit_floor > self.total_credits + 1e-9:
            self.infeasible_reason = f"全部候选仅 {self.total_credits:g} 学分，低于最低要求 {self.credit_floor:g} 学分"
        if self.credit_cap is not None:
            if self.credit_floor > self.credit_cap:
                self.infeasible_reason = "多条学分要求的范围没有交集"
                return
            required_credits = sum(
                item["credits"] for item in self.courses if item["required"]
            )
            if required_credits > self.credit_cap + 1e-9:
                self.infeasible_reason = (
                    f"必选课程合计 {required_credits:g} 学分，已超过上限 "
                    f"{self.credit_cap:g}，请提高上限或将部分课程设为可选"
                )

    # ---------- 求解 ----------

    def _hard_block_reason(self, info: dict) -> str:
        """按用户添加的硬规则判定单个教学班是否被排除。"""
        for rule in self.filter_rules:
            rule_type = rule.get("type")
            params = rule.get("params") or {}
            if rule_type == "avoid_slots":
                if self.avoid_mask and info["mask"] & self.avoid_mask:
                    return "命中避开时段规则"
            elif rule_type in TEXT_FIELDS:
                field = TEXT_FIELDS[rule_type]
                value = info[field]
                label = RULE_TYPES[rule_type]["label"]
                if matches_filter(field, value, params.get("avoid", [])):
                    return f"{label}命中排除名单"
                if params.get("prefer") and not matches_filter(field, value, params["prefer"]):
                    return f"{label}未命中指定名单"
            elif rule_type == "capacity_min":
                minimum = params.get("minimum")
                if minimum is not None and (info["margin"] is None or info["margin"] < minimum):
                    return f"教学班余量未达到 {minimum:g} 人"
        return ""

    def solve(self, family_limit=30):
        if getattr(self, "infeasible_reason", ""):
            return self._result(family_limit)
        picks = []
        self._dfs(0, self.occupied_floor, 0.0, picks)
        return self._result(family_limit)

    def _conflicts(self, occupied, cls):
        mask = occupied if self.check_conflicts else self.occupied_floor
        return bool(mask & cls["mask"])

    def _dfs(self, index, occupied, credits, picks):
        if len(self.solutions) >= self.max_solutions:
            self.truncated = True
            return
        if time.perf_counter() > self.deadline:
            self.truncated = True
            return
        if index >= len(self.courses):
            if credits >= self.credit_floor - 1e-9:
                self.solutions.append(self._record(picks))
            return
        course = self.courses[index]
        for cls in course["classes"]:
            self.nodes += 1
            if self._conflicts(occupied, cls):
                continue
            next_credits = credits + course["credits"]
            if self.credit_cap is not None and next_credits > self.credit_cap + 1e-9:
                continue
            next_occupied = occupied | cls["mask"]
            if not self._suffix_ok(index + 1, next_occupied, next_credits):
                continue
            picks.append((course, cls))
            self._dfs(index + 1, next_occupied, next_credits, picks)
            picks.pop()
            if self.truncated:
                return
        if course["required"]:
            return
        self._dfs(index + 1, occupied, credits, picks)

    def _suffix_ok(self, start, occupied, credits) -> bool:
        """前向检查：剩余课程是否还有可放的班，学分下界是否超限。"""
        remaining_required = 0.0
        for index in range(start, len(self.courses)):
            course = self.courses[index]
            if course["required"]:
                remaining_required += course["credits"]
            has_room = False
            for cls in course["classes"]:
                if not self._conflicts(occupied, cls):
                    has_room = True
                    break
            if not has_room and course["required"]:
                return False
        return self.credit_cap is None or credits + remaining_required <= self.credit_cap + 1e-9

    # ---------- 指标与打分 ----------

    def _record(self, picks):
        day_cells = [cells.copy() for cells in self.fixed_cells]
        early = late = 0
        credits = 0.0
        margins = []
        teachers = []
        current_hits = 0
        for course, cls in picks:
            credits += course["credits"]
            if cls["early"]:
                early += 1
            if cls["late"]:
                late += 1
            if cls.get("current"):
                current_hits += 1
            for day, jieci in cls["day_cells"]:
                day_cells[day].add(jieci)
            margins.append(cls["margin_norm"])
            teachers.append(cls["teacherName"])
        used_days = [day for day in range(1, MAX_DAY + 1) if day_cells[day]]
        gaps = sum(
            max(day_cells[day]) - min(day_cells[day]) + 1 - len(day_cells[day])
            for day in used_days
        )
        day_counts = [int(bool(cells)) for cells in self.fixed_cells]
        properties = []
        locations = []
        for _, cls in picks:
            for day in {day for day, _jieci in cls["day_cells"]}:
                day_counts[day] += 1
            properties.append(cls.get("property") or "")
            locations.append(cls.get("location") or "")
        metrics = {
            "credits": round(credits, 2),
            "courseCount": len(picks),
            "earlyCount": early,
            "lateCount": late,
            "freeDays": MAX_DAY - len(used_days),
            "gaps": gaps,
            "usedDays": len(used_days),
            "marginNorm": round(sum(margins) / len(margins), 4) if margins else 0.0,
            "teachers": teachers,
            "currentHits": current_hits,
            "dayCounts": day_counts[1:],
            "properties": properties,
            "locations": locations,
        }
        return {
            "picks": list(picks),
            "metrics": metrics,
            "score": self._score(metrics, picks),
            # 方案族只看「课表形状」（每门课的时段），老师/教室/班级号作为族内变体。
            "signature": tuple(
                (course["key"], tuple(sorted(tuple(slot) for slot in cls["slots"])))
                for course, cls in picks
            ),
        }

    def _set_preferences(self, rules):
        self.soft_rules = []
        for raw in rule_list(rules):
            rule = migrate_rule(raw)
            kind = rule.get("type")
            if not rule.get("enabled", True) or rule_kind(kind) != "soft":
                continue
            params = {**RULE_TYPES[kind]["defaults"], **(rule.get("params") or {})}
            preference = {**rule, "params": params}
            if kind == "prefer_free_slots":
                preference["mask"] = avoid_rule_mask(params)
            elif kind == "avoid_selected":
                preference["occupied"] = [
                    entry for entry in self.existing if entry["status"] in params["statuses"]
                ]
            self.soft_rules.append(preference)

    def rerank(self, rules):
        # 只重算每个可行组合的偏好，保留旧方案编号与执行所指向的原始组合。
        ranked = copy.copy(self)
        ranked.rules = rules
        ranked._set_preferences(rules)
        ranked.solutions = [
            {**solution, "score": ranked._score(solution["metrics"], solution["picks"])}
            for solution in self.solutions
        ]
        return ranked

    def _score(self, metrics, picks):
        # 每条规则恰好一项，越大越好。后面的偏好只能用于打破平局。
        return tuple(self._rule_value(rule, metrics, picks) for rule in self.soft_rules)

    def _rule_value(self, rule, metrics, picks):
        kind = rule["type"]
        params = rule["params"]
        if kind == "prefer_free_slots":
            return -sum(1 for _, cls in picks if cls["mask"] & rule["mask"])
        if kind == "avoid_selected":
            return -len({
                entry["key"] for entry in rule["occupied"]
                if any(cls["mask"] & entry["mask"] for _, cls in picks)
            })
        if kind == "free_days":
            days = params["days"] or ALL_DAYS
            return sum(1 for day in days if metrics["dayCounts"][day - 1] == 0)
        if kind == "fewer_courses":
            return -metrics["courseCount"]
        if kind == "credits":
            credits = metrics["credits"]
            lower, upper = credit_limits(params)
            if lower is None and upper is None:
                return credits
            if lower is not None and credits < lower:
                return round(credits - lower, 2)
            if upper is not None and credits > upper:
                return round(upper - credits, 2)
            return 0
        if kind == "compact":
            return -metrics["gaps"]
        if kind == "capacity":
            margins = [cls["margin"] for _, cls in picks]
            if params["minimum"] is not None:
                return -sum(1 for value in margins if value is None or value < params["minimum"])
            known = [max(0, value) for value in margins if value is not None]
            return round(sum(known) / len(known), 2) if known else 0
        if kind == "keep_current":
            return sum(1 for _, cls in picks if cls["currentStatus"] in params["statuses"])
        if kind in TEXT_FIELDS:
            preferred, avoided = filter_hits(kind, params, picks)
            return preferred - avoided
        raise ValueError(f"未支持的偏好规则 {kind}")

    def preference_results(self, solution):
        rows = []
        for rule, score in zip(self.soft_rules, solution["score"]):
            kind = rule["type"]
            params = rule["params"]
            if kind == "free_days":
                text = f"空闲 {score} 天"
            elif kind == "compact":
                text = f"空档 {-score} 节"
            elif kind == "keep_current":
                text = f"保留 {score} 门"
            elif kind == "credits":
                text = f"{solution['metrics']['credits']:g} 学分"
                if any(v is not None for v in credit_limits(params)) and score:
                    text += f" · 差 {-score:g}"
            elif kind == "capacity":
                if params["minimum"] is not None:
                    text = f"未达标 {-score} 门"
                elif any(cls["margin"] is not None for _, cls in solution["picks"]):
                    text = f"平均 {score:g} 人"
                else:
                    text = "暂无余量数据"
            elif kind in TEXT_FIELDS:
                preferred, avoided = filter_hits(kind, params, solution["picks"])
                values = []
                if params["prefer"]:
                    values.append(f"优先 {preferred} 门")
                if params["avoid"]:
                    values.append(f"回避 {avoided} 门")
                text = " · ".join(values) or "未指定"
            elif kind == "prefer_free_slots":
                text = f"占用 {-score} 门"
            elif kind == "avoid_selected":
                text = f"冲突 {-score} 门"
            else:
                text = f"{-score} 门"
            rows.append({"id": rule["id"], "score": score, "text": text})
        return rows

    # ---------- 结果 ----------

    def _rank_key(self, solution):
        return (
            tuple(-value for value in solution["score"]),
            -solution["metrics"]["credits"],
            -solution["metrics"]["courseCount"],
            solution["signature"],
        )

    def _variant_key(self, solution):
        """族内代表：优先保留当前班，其次余量大，最后按班级号稳定排序。"""
        classes = tuple(
            (
                cls["classNo"],
                cls["jxbId"],
                -1 if cls.get("current") else 0,
                -cls["margin_norm"],
            )
            for _, cls in solution["picks"]
        )
        return (
            tuple(-value for value in solution["score"]),
            -solution["metrics"].get("currentHits", 0),
            -solution["metrics"]["marginNorm"],
            classes,
        )

    def families(self, limit=30):
        buckets = {}
        for solution in self.solutions:
            signature = solution["signature"]
            entry = buckets.get(signature)
            if entry is None:
                buckets[signature] = {"solution": solution, "count": 1}
                continue
            entry["count"] += 1
            if self._variant_key(solution) < self._variant_key(entry["solution"]):
                entry["solution"] = solution
        items = sorted(buckets.values(), key=lambda entry: self._rank_key(entry["solution"]))
        return items[:limit], len(buckets)

    def _result(self, family_limit):
        families, total_families = self.families(limit=family_limit)
        return {
            "families": families,
            "totalFamilies": total_families,
            "totalSolutions": len(self.solutions),
            "truncated": self.truncated,
            "nodes": self.nodes,
            "courses": self.courses,
            "excluded": self.excluded,
            "infeasibleReason": getattr(self, "infeasible_reason", ""),
            "totalCredits": self.total_credits,
            "avoidMask": self.avoid_mask,
            "occupiedFloor": self.occupied_floor,
        }

    # ---------- 解释 ----------

    def plan_items(self, solution):
        """把方案转成「每门课选哪个班 + 备选班」，备选班保证不与方案冲突。"""
        chosen_map = {course["key"]: cls for course, cls in solution["picks"]}
        all_mask = self.occupied_floor
        for cls in chosen_map.values():
            all_mask |= cls["mask"]
        items = []
        for course, cls in solution["picks"]:
            other_mask = all_mask & ~cls["mask"]
            alternates = []
            for candidate in course["classes"]:
                if candidate["classNo"] == cls["classNo"]:
                    continue
                if candidate["mask"] & other_mask:
                    continue
                alternates.append(candidate)
            alternates.sort(key=lambda item: item["margin_norm"], reverse=True)
            items.append(
                {
                    "courseKey": course["key"],
                    "categoryId": course["categoryId"],
                    "kchId": course["kchId"],
                    "courseName": course["courseName"],
                    "credits": course["credits"],
                    "required": course["required"],
                    "chosen": cls,
                    "alternates": alternates,
                }
            )
        skipped = [
            {"courseKey": course["key"], "courseName": course["courseName"], "credits": course["credits"]}
            for course in self.courses
            if course["key"] not in chosen_map
        ]
        return items, skipped

    def explain(self, solution):
        """为方案中的每门课说明：为什么是这个班，其他班被哪条规则排除。"""
        chosen_map = {course["key"]: cls for course, cls in solution["picks"]}
        all_mask = self.occupied_floor
        for cls in chosen_map.values():
            all_mask |= cls["mask"]
        reasons = {}
        for course in self.courses:
            chosen = chosen_map.get(course["key"])
            other_mask = (all_mask & ~chosen["mask"]) if chosen else all_mask
            rows = []
            for cls in course["classes"]:
                if chosen and cls["classNo"] == chosen["classNo"]:
                    rows.append({"classNo": cls["classNo"], "reason": "已选入方案", "selected": True})
                    continue
                if cls["mask"] & self.occupied_floor:
                    rows.append(
                        {
                            "classNo": cls["classNo"],
                            "reason": f"与当前课表冲突：{_format_mask_cells(cls['mask'] & self.occupied_floor)}",
                        }
                    )
                    continue
                if self.check_conflicts and cls["mask"] & other_mask:
                    clash = next(
                        (
                            other["courseName"]
                            for other, picked in solution["picks"]
                            if other["key"] != course["key"] and picked["mask"] & cls["mask"]
                        ),
                        "",
                    )
                    rows.append(
                        {
                            "classNo": cls["classNo"],
                            "reason": f"与方案内《{clash or '其他课程'}》冲突",
                        }
                    )
                    continue
                rows.append({"classNo": cls["classNo"], "reason": "未被选中（其他班级更优）"})
            for row, cls in zip(rows, course["classes"]):
                row["classLabel"] = cls["classLabel"]
            rows.extend(course["excluded"])
            reasons[course["key"]] = rows
        return reasons


class ScheduleMixin:
    SCHEDULE_MAX_CANDIDATES = 30
    SCHEDULE_MAX_PLANS = 20
    SCHEDULE_STALE_SECONDS = 600

    # ---------- 状态 ----------

    def _ensure_schedule_state(self):
        if not hasattr(self, "schedule_candidates"):
            self.schedule_candidates = {}
            self.schedule_rules = copy.deepcopy(DEFAULT_RULES)
            self.schedule_plans = {}
            self.schedule_next_plan_id = 1
            self.schedule_latest_plan_id = None

    def _sync_current_classes(self, timetable):
        # 课程树和课表导入的候选都以最新课表为准，退选后也要清除原班标记。
        by_course = {}
        for entry in timetable.get("entries") or []:
            by_course.setdefault(str(entry.get("kchId")), []).append(entry)
        for candidate in self.schedule_candidates.values():
            entries = by_course.get(candidate["kchId"], [])
            candidate["currentClasses"] = [
                {
                    "classNo": str(entry.get("classNo") or ""),
                    "ids": [str(entry[key]) for key in ("jxbId", "doJxbId") if entry.get(key)],
                    "status": timetable_status(entry),
                }
                for entry in entries
            ]
            candidate["currentClassNo"] = next(
                (str(entry["classNo"]) for entry in entries if entry.get("classNo")), ""
            )
            candidate["currentJxbIds"] = [
                str(entry[key]) for entry in entries for key in ("jxbId", "doJxbId") if entry.get(key)
            ]

    def _public_candidate(self, candidate: dict):
        classes = candidate.get("classes") or []
        labels = _class_labels(candidate)
        loaded_at = candidate.get("classesLoadedAt")
        return {
            "key": candidate["key"],
            "categoryId": candidate["categoryId"],
            "kchId": candidate["kchId"],
            "courseName": candidate.get("courseName") or candidate["kchId"],
            "credits": candidate.get("credits") or 0.0,
            "required": bool(candidate.get("required", True)),
            "pinnedClassNos": list(candidate.get("pinnedClassNos") or []),
            "source": candidate.get("source") or "manual",
            "currentClassNo": candidate.get("currentClassNo") or "",
            "currentJxbIds": list(candidate.get("currentJxbIds") or []),
            "classesLoaded": bool(classes),
            "classesLoadedAt": loaded_at,
            "stale": bool(loaded_at) and (time.time() - loaded_at) > self.SCHEDULE_STALE_SECONDS,
            "classCount": len(classes),
            "classes": [
                {
                    "classNo": cls.get("classNo"),
                    "classLabel": labels[str(cls.get("classNo") or "")][0],
                    "currentStatus": labels[str(cls.get("classNo") or "")][1],
                    "jxbId": cls.get("jxbId"),
                    "doJxbId": cls.get("doJxbId"),
                    "teacherName": cls.get("teacherName") or "",
                    "sksj": cls.get("sksj") or "",
                    "location": cls.get("location") or "",
                    "capacity": cls.get("capacity"),
                    "selectedCount": cls.get("selectedCount"),
                    "slots": cls.get("slots") or [],
                }
                for cls in classes
            ],
        }

    def schedule_state(self):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            timetable = self.fetch_timetable(refresh=False)
            self._sync_current_classes(timetable)
            candidates = [
                self._public_candidate(candidate)
                for candidate in self.schedule_candidates.values()
            ]
            max_credit = timetable.get("maxCredit") or 0.0
            current_credit = timetable.get("currentCredit") or 0.0
            cap = None
            for rule in rule_list(self.schedule_rules):
                if rule.get("type") == "credit_cap" and rule.get("enabled", True):
                    value = (rule.get("params") or {}).get("max")
                    if value not in (None, ""):
                        cap = _to_float(value)
            latest = self.schedule_plans.get(self.schedule_latest_plan_id or "")
            return {
                "candidates": candidates,
                "rules": copy.deepcopy(self.schedule_rules),
                "catalogs": {
                    "rules": copy.deepcopy(RULE_CATALOG),
                    "weekdays": [
                        {"value": day, "label": label}
                        for day, label in sorted(WEEKDAY_LABELS.items())
                    ],
                    "periods": MAX_JIECI,
                    "maxWeek": MAX_WEEK,
                    "weeks": [
                        {"value": "all", "label": "全部周"},
                        {"value": "odd", "label": "单周"},
                        {"value": "even", "label": "双周"},
                        {"value": "1-8", "label": "1-8 周"},
                        {"value": "9-16", "label": "9-16 周"},
                    ],
                },
                "credit": {
                    "max": max_credit,
                    "current": current_credit,
                    "remaining": round(max(0.0, max_credit - current_credit), 2),
                    "cap": cap,
                },
                "limits": {
                    "maxCandidates": self.SCHEDULE_MAX_CANDIDATES,
                    "maxPlans": self.SCHEDULE_MAX_PLANS,
                },
                "latestPlan": {
                    "planId": latest["planId"],
                    "totalSolutions": latest["totalSolutions"],
                    "totalFamilies": latest["totalFamilies"],
                    "truncated": latest["truncated"],
                    "solveMs": latest["solveMs"],
                }
                if latest
                else None,
            }

    # ---------- 候选池 ----------

    def _resolve_category_for_course(self, kch_id: str):
        for category_id, course_id in (self.class_cache or {}):
            if str(course_id) == str(kch_id):
                return category_id
        for category_id, bucket in (self.course_info_cache or {}).items():
            if str(kch_id) in {str(key) for key in bucket}:
                return category_id
        for candidate in getattr(self, "schedule_candidates", {}).values():
            if str(candidate["kchId"]) == str(kch_id):
                return candidate["categoryId"]
        return None

    def _schedule_category_index(self, force: bool = False):
        """建立 kchId -> (categoryId, courseName, credits) 索引，用于「导入当前课表」时回填大类。"""
        cached = getattr(self, "_schedule_category_index_cache", None)
        if cached and not force and time.time() - cached["builtAt"] < 900:
            return cached["index"]
        index = {}
        categories = list(self.big_list_cache or [])
        self._log_info(f"构建课程大类索引: {len(categories)} 个大类")
        for category_id, target in enumerate(categories):
            page = 1
            while page <= 6:
                filters = {"majorIds": [target[4]]} if len(target) > 4 and target[4] else {}
                result = self.mod.fetch_small_list(
                    target, self._log_renderable, self._log_debug, page, remote_filters=filters
                )
                bucket = result.get("courses") or {}
                if not bucket:
                    break
                for kch_id, class_list in bucket.items():
                    first = class_list[0] if class_list else {}
                    index.setdefault(
                        str(kch_id),
                        {
                            "categoryId": category_id,
                            "courseName": first.get("kcmc") or "",
                            "credits": self._to_float_or_none(
                                self.mod.get_course_credit_text(class_list)
                            )
                            or 0.0,
                        },
                    )
                if not result.get("has_more"):
                    break
                page += 1
        self._schedule_category_index_cache = {"index": index, "builtAt": time.time()}
        return index

    def _schedule_items_from_timetable(self, statuses):
        timetable = self.fetch_timetable(refresh=False)
        entries = [entry for entry in timetable.get("entries") or [] if timetable_status(entry) in statuses]
        index = None
        items = []
        unresolved = []
        for entry in entries:
            kch_id = str(entry.get("kchId") or "")
            if not kch_id:
                continue
            category_id = entry.get("categoryId")
            course_name = entry.get("name") or ""
            credits = entry.get("creditValue") or 0.0
            if category_id in (None, ""):
                category_id = self._resolve_category_for_course(kch_id)
            if category_id in (None, ""):
                if index is None:
                    index = self._schedule_category_index()
                category_id = (index.get(kch_id) or {}).get("categoryId")
            if category_id in (None, ""):
                unresolved.append(
                    {
                        "kchId": kch_id,
                        "courseName": course_name,
                        "reason": "无法确定所属大类，请在课程树里展开该课后手动加入",
                    }
                )
                continue
            if index is not None and kch_id in index:
                course_name = course_name or index[kch_id]["courseName"]
                credits = credits or index[kch_id]["credits"]
            items.append(
                {
                    "categoryId": int(category_id),
                    "kchId": kch_id,
                    "courseName": course_name,
                    "credits": credits,
                    "source": "timetable",
                }
            )
        return items, unresolved

    def _schedule_items_from_selection(self, selection: dict):
        courses = {}
        for entry in selection.get("includes") or []:
            category_id = entry.get("categoryId")
            kch_id = entry.get("kchId")
            if category_id in (None, "") or not kch_id:
                continue
            category_id = int(category_id)
            kch_id = str(kch_id)
            key = (category_id, kch_id)
            if key not in courses:
                cached = self.course_info_cache.get(category_id, {}).get(kch_id)
                course = self._course_result_item(category_id, kch_id, cached) if cached else {}
                courses[key] = {
                    "categoryId": category_id,
                    "kchId": kch_id,
                    "courseName": course.get("courseName"),
                    "credits": course.get("creditValue"),
                    "pinnedClassNos": [],
                    "source": "tree",
                }
            if entry.get("type") == "class" and entry.get("classNo"):
                courses[key]["pinnedClassNos"].append(str(entry["classNo"]))
        return list(courses.values())

    def add_schedule_candidates(self, payload: dict):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            items = list(payload.get("items") or [])
            unresolved = []
            if payload.get("fromTimetable"):
                statuses = selected_statuses(payload.get("statuses"))
                timetable_items, unresolved = self._schedule_items_from_timetable(statuses)
                items.extend(timetable_items)
            if payload.get("selection"):
                items.extend(self._schedule_items_from_selection(payload["selection"]))
            if not items and not unresolved:
                raise ValueError("没有可加入的课程")
            added = 0
            updated = 0
            skipped = []
            pending = {}
            for item in items:
                try:
                    category_id = int(item.get("categoryId"))
                except (TypeError, ValueError):
                    skipped.append({"item": item, "reason": "缺少大类"})
                    continue
                kch_id = str(item.get("kchId") or "").strip()
                if not kch_id:
                    skipped.append({"item": item, "reason": "缺少课程号"})
                    continue
                key = f"{category_id}:{kch_id}"
                candidate = pending.get(key)
                if candidate is None and key in self.schedule_candidates:
                    candidate = dict(self.schedule_candidates[key])
                    candidate["pinnedClassNos"] = list(candidate["pinnedClassNos"])
                if candidate is None:
                    candidate = {
                        "key": key,
                        "categoryId": category_id,
                        "kchId": kch_id,
                        "courseName": item.get("courseName") or "",
                        "credits": _to_float(item.get("credits")),
                        "required": True,
                        "pinnedClassNos": [],
                        "classes": [],
                        "classesLoadedAt": None,
                        "source": item.get("source") or "manual",
                    }
                    added += 1
                else:
                    updated += 1
                    if not candidate.get("courseName") and item.get("courseName"):
                        candidate["courseName"] = item["courseName"]
                    if not candidate.get("credits") and item.get("credits"):
                        candidate["credits"] = _to_float(item.get("credits"))
                if "pinnedClassNos" in item:
                    candidate["pinnedClassNos"] = list(dict.fromkeys(item["pinnedClassNos"]))
                class_no = item.get("classNo")
                if class_no not in (None, "") and str(class_no) not in candidate["pinnedClassNos"]:
                    candidate["pinnedClassNos"].append(str(class_no))
                pending[key] = candidate
            if len(self.schedule_candidates) + added > self.SCHEDULE_MAX_CANDIDATES:
                raise ValueError(f"排课候选最多 {self.SCHEDULE_MAX_CANDIDATES} 门，请先移除部分课程")
            self.schedule_candidates.update(pending)
            self._log_info(
                f"排课候选: 新增 {added} 门，已有 {updated} 门，当前 {len(self.schedule_candidates)} 门"
            )
            return {
                "added": added,
                "updated": updated,
                "skipped": skipped,
                "unresolved": unresolved,
                "state": self.schedule_state(),
            }

    def remove_schedule_candidates(self, payload: dict):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            keys = payload.get("keys") or []
            if payload.get("key"):
                keys = list(keys) + [payload["key"]]
            removed = []
            for key in keys:
                if key in self.schedule_candidates:
                    self.schedule_candidates.pop(key, None)
                    removed.append(key)
            return {"removed": removed, "state": self.schedule_state()}

    def clear_schedule_candidates(self):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            self.schedule_candidates = {}
            self.schedule_plans = {}
            self.schedule_latest_plan_id = None
            return {"ok": True, "state": self.schedule_state()}

    def update_schedule_candidate(self, payload: dict):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            key = payload.get("key")
            candidate = self.schedule_candidates.get(key)
            if candidate is None:
                raise ValueError("候选课程不存在")
            if "required" in payload:
                candidate["required"] = bool(payload["required"])
            if "pinnedClassNos" in payload:
                candidate["pinnedClassNos"] = [
                    str(item) for item in (payload.get("pinnedClassNos") or []) if item not in (None, "")
                ]
            if "credits" in payload:
                candidate["credits"] = _to_float(payload["credits"])
            return {"ok": True, "state": self.schedule_state()}

    def load_schedule_classes(self, payload: dict | None = None):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            payload = payload or {}
            refresh = bool(payload.get("refresh"))
            limit = max(1, int(payload.get("limit") or 30))
            pending = [
                candidate
                for candidate in self.schedule_candidates.values()
                if refresh or not candidate.get("classes")
            ]
            loaded = 0
            failed = []
            for candidate in pending[:limit]:
                try:
                    data = self.fetch_classes(
                        candidate["categoryId"], candidate["kchId"], refresh=refresh
                    )
                except SessionExpiredError:
                    raise
                except (RuntimeError, OSError, ValueError, LookupError) as exc:
                    failed.append({"key": candidate["key"], "error": str(exc)})
                    continue
                candidate["classes"] = data.get("classes") or []
                candidate["classesLoadedAt"] = time.time()
                if data.get("courseName") and not candidate.get("courseName"):
                    candidate["courseName"] = data["courseName"]
                if data.get("creditValue") and not candidate.get("credits"):
                    candidate["credits"] = _to_float(data["creditValue"])
                loaded += 1
            remaining = len(pending) - loaded - len(failed)
            self._log_info(
                f"排课教学班: 加载 {loaded} 门"
                + (f"，失败 {len(failed)} 门" if failed else "")
                + (f"，剩余 {remaining} 门" if remaining > 0 else "")
            )
            return {
                "loaded": loaded,
                "failed": failed,
                "pending": max(0, remaining),
                "state": self.schedule_state(),
            }

    # ---------- 规则 ----------

    def _migrate_legacy_rules(self, payload: dict):
        """旧格式（hardRules/softRules/creditCap/includeSelected）迁移成统一列表。"""
        incoming = [make_rule("no_conflict"), make_rule("one_class_per_course")]
        incoming.append(
            make_rule(
                "include_selected",
                enabled=bool(payload.get("includeSelected", True)),
                params={"statuses": list(STATUS_TYPES)},
            )
        )
        if "creditCap" in payload:
            cap = payload.get("creditCap")
            incoming.append(
                make_rule(
                    "credit_cap",
                    enabled=cap not in (None, ""),
                    params={"max": cap},
                )
            )
        else:
            incoming.append(make_rule("credit_cap"))
        hard_in = payload.get("hardRules")
        if hard_in is None:
            hard_in = [
                {"type": "avoid_slots", "params": entry}
                for entry in (payload.get("avoidSlots") or [])
            ]
        incoming.extend(dict(rule) for rule in hard_in or [] if isinstance(rule, dict))
        soft_in = payload.get("softRules")
        if soft_in is None:
            soft_in = [rule for rule in DEFAULT_RULES["rules"] if rule_kind(rule["type"]) == "soft"]
        incoming.extend(dict(rule) for rule in soft_in or [] if isinstance(rule, dict))
        return incoming

    def _normalize_schedule_rules(self, rules: dict):
        payload = rules if isinstance(rules, dict) else {}
        incoming = payload.get("rules")
        if not isinstance(incoming, list):
            incoming = self._migrate_legacy_rules(payload)

        def text_list(value):
            parts = value.replace("，", ",").split(",") if isinstance(value, str) else list(value or [])
            out = []
            for item in parts:
                text = str(item).strip()
                if text and text not in out:
                    out.append(text)
            return out

        def day_list(value):
            out = []
            for item in value or []:
                try:
                    day = int(item)
                except (TypeError, ValueError):
                    continue
                if 1 <= day <= MAX_DAY and day not in out:
                    out.append(day)
            return sorted(out)

        def normalize_params(rule_type, params_in):
            params = copy.deepcopy(RULE_TYPES[rule_type]["defaults"])
            raw = params_in if isinstance(params_in, dict) else {}
            for key, default in params.items():
                value = raw.get(key, default)
                if key == "days":
                    params[key] = day_list(value)
                elif key == "cells":
                    params[key] = valid_time_cells(value)
                elif key == "weeks":
                    params[key] = str(value or "all")
                elif key == "statuses":
                    params[key] = selected_statuses(value)
                    if not params[key]:
                        raise ValueError("请至少选择一种课程状态")
                elif key in ("prefer", "avoid"):
                    params[key] = text_list(value)
                elif key in ("target", "min", "max", "minimum"):
                    if value in (None, ""):
                        params[key] = None
                        continue
                    number = float(value)
                    if not 0 <= number < float("inf"):
                        raise ValueError("请输入有效的非负数")
                    if key == "minimum" and not number.is_integer():
                        raise ValueError("最低余量应为整数")
                    params[key] = round(number, 2)
            if rule_type == "capacity_min" and params["minimum"] is None:
                raise ValueError("请填写最低余量")
            if rule_type in ("credits", "credit_cap"):
                lower, upper, target = params["min"], params["max"], params["target"]
                if lower is not None and upper is not None and lower > upper:
                    raise ValueError("最低学分不能超过学分上限")
                if target is not None and ((lower is not None and target < lower) or (upper is not None and target > upper)):
                    raise ValueError("目标学分应在指定范围内")
            return params

        normalized = []
        seen_builtin = set()
        used_ids = set()
        for index, raw in enumerate(incoming):
            if not isinstance(raw, dict):
                continue
            raw = migrate_rule(raw)
            rule_type = raw.get("type")
            spec = RULE_TYPES.get(rule_type)
            if spec is None:
                continue
            if spec.get("builtin"):
                if rule_type in seen_builtin:
                    continue
                seen_builtin.add(rule_type)
            default_id = f"rule-{rule_type}" if spec.get("builtin") else f"{spec['kind']}-{rule_type}-{index}"
            rule_id = str(raw.get("id") or default_id)
            while rule_id in used_ids:
                rule_id += "-x"
            used_ids.add(rule_id)
            normalized.append({
                "id": rule_id,
                "type": rule_type,
                "enabled": bool(raw.get("enabled", True)),
                "params": normalize_params(rule_type, raw.get("params")),
            })
        for spec in reversed(RULE_CATALOG):
            if spec.get("builtin") and spec["type"] not in seen_builtin:
                normalized.insert(0, make_rule(spec["type"]))
        # 稳定分组，软规则在数组中的位置就是比较顺序。
        normalized.sort(key=lambda rule: rule_kind(rule["type"]) == "soft")
        return {"rules": normalized}

    def update_schedule_rules(self, payload: dict):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            doc = payload.get("rules")
            rules = self._normalize_schedule_rules(doc if isinstance(doc, dict) else payload)
            response = {"ok": True, "rules": rules}
            plan_id = payload.get("planId")
            previous = self.schedule_plans.get(plan_id)
            if previous and plan_id == self.schedule_latest_plan_id:
                timetable = self.fetch_timetable(refresh=False)
                if previous["inputs"] == self._search_inputs(rules, timetable):
                    started = time.perf_counter()
                    solver = previous["solver"].rerank(rules)
                    result = solver._result(family_limit=None)
                    response["ranking"] = self._store_schedule_plan(
                        solver, result, previous["inputs"], previous["loadedAt"],
                        previous["analysis"], started, self.SCHEDULE_MAX_PLANS,
                    )
            self.schedule_rules = rules
            if "ranking" not in response:
                self.schedule_latest_plan_id = None
            return response

    def _search_inputs(self, rules, timetable):
        hard = {rule["id"]: rule for rule in rule_list(rules) if rule_kind(rule["type"]) == "hard"}
        candidates = [
            (course["key"], course["required"], course["credits"], tuple(course["pinnedClassNos"]), course["classesLoadedAt"])
            for course in self.schedule_candidates.values()
        ]
        entries = [
            (entry.get("kchId"), entry.get("classNo"), entry.get("jxbId"), entry.get("doJxbId"),
             timetable_status(entry), schedule_cell_mask(entry.get("slots") or []))
            for entry in timetable.get("entries") or []
        ]
        return hard, candidates, entries

    def _existing_courses(self, timetable):
        candidate_ids = {str(item["kchId"]) for item in self.schedule_candidates.values()}
        return [
            {
                "key": str(entry.get("kchId") or entry.get("jxbId") or index),
                "status": timetable_status(entry),
                "name": entry.get("name") or entry.get("kchId") or "未命名课程",
                "mask": schedule_cell_mask(entry.get("slots") or []),
            }
            for index, entry in enumerate(timetable.get("entries") or [])
            if str(entry.get("kchId") or "") not in candidate_ids
        ]

    @staticmethod
    def _schedule_occupied(existing, rules):
        statuses = set()
        for rule in rule_list(rules):
            if rule["type"] == "include_selected" and rule["enabled"]:
                statuses.update(rule["params"]["statuses"])
        mask = 0
        for entry in existing:
            if entry["status"] in statuses:
                mask |= entry["mask"]
        return mask

    def _solver_courses(self):
        courses = []
        for candidate in self.schedule_candidates.values():
            if not candidate.get("classes"):
                continue
            courses.append(
                {
                    "key": candidate["key"],
                    "categoryId": candidate["categoryId"],
                    "kchId": candidate["kchId"],
                    "courseName": candidate.get("courseName") or candidate["kchId"],
                    "credits": _to_float(candidate.get("credits")),
                    "required": bool(candidate.get("required", True)),
                    "currentClassNo": candidate.get("currentClassNo") or "",
                    "currentClasses": candidate["currentClasses"],
                    "pinnedClassNos": candidate.get("pinnedClassNos") or [],
                    "classes": candidate["classes"],
                }
            )
        return courses

    def _public_plan_item(self, item: dict):
        chosen = item["chosen"]
        return {
            "courseKey": item["courseKey"],
            "categoryId": item["categoryId"],
            "kchId": item["kchId"],
            "courseName": item["courseName"],
            "credits": item["credits"],
            "required": item["required"],
            "classNo": chosen["classNo"],
            "jxbId": chosen["jxbId"],
            "doJxbId": chosen["doJxbId"],
            "classLabel": chosen["classLabel"],
            "isCurrent": bool(chosen.get("current")),
            "currentStatus": chosen["currentStatus"],
            "teacherName": chosen["teacherName"],
            "location": chosen["location"],
            "sksj": chosen["sksj"],
            "slots": chosen["slots"],
            "capacity": chosen["capacity"],
            "selectedCount": chosen["selectedCount"],
            "margin": chosen["margin"],
            "alternateCount": len(item["alternates"]),
            "alternates": [
                {
                    "classNo": alt["classNo"],
                    "classLabel": alt["classLabel"],
                    "teacherName": alt["teacherName"],
                    "sksj": alt["sksj"],
                }
                for alt in item["alternates"]
            ],
        }

    def _plan_rows(self, solver, families, loaded_at, offset, limit):
        base_signature = families[0]["solution"]["signature"] if families else ()
        base_slots = dict(base_signature)
        stale_count = sum(
            1 for timestamp in loaded_at if timestamp and time.time() - timestamp > self.SCHEDULE_STALE_SECONDS
        )
        plans = []
        for index in range(offset, min(len(families), offset + limit)):
            entry = families[index]
            solution = entry["solution"]
            items, skipped = solver.plan_items(solution)
            metrics = solution["metrics"]
            slots_by_course = dict(solution["signature"])
            diff_count = sum(
                base_slots.get(key) != slots_by_course.get(key)
                for key in base_slots.keys() | slots_by_course.keys()
            )
            warnings = []
            if not solver.check_conflicts:
                warnings.append("「上课时间不冲突」已关闭，方案里可能存在时间重叠")
            if not solver.enforce_one_class:
                warnings.append("「每门课恰好一个教学班」已关闭，部分课程可能被放弃")
            for status, label in (("selected", "已选"), ("pending", "初选")):
                overlaps = [
                    row["name"] for row in solver.existing if row["status"] == status
                    and any(row["mask"] & item["chosen"]["mask"] for item in items)
                ]
                if overlaps:
                    warnings.append(f"与{label}课程冲突：" + "、".join(dict.fromkeys(overlaps)))
            zero_margin = [
                item for item in items
                if not item["chosen"]["current"]
                and item["chosen"]["margin"] is not None and item["chosen"]["margin"] <= 0
            ]
            if zero_margin:
                warnings.append(
                    "、".join(
                        f"{item['courseName']}({item['chosen']['classLabel']})"
                        for item in zero_margin[:4]
                    )
                    + " 余量为 0，抢到的概率较低"
                )
            if stale_count:
                warnings.append(f"{stale_count} 门课的教学班信息已超过 10 分钟，余量可能已变化")
            plans.append(
                {
                    "index": index,
                    "score": list(solution["score"]),
                    "preferences": solver.preference_results(solution),
                    "metrics": metrics,
                    "variantCount": entry["count"],
                    "diffFromBest": diff_count,
                    "credits": metrics["credits"],
                    "courseCount": metrics["courseCount"],
                    "items": [self._public_plan_item(item) for item in items],
                    "skipped": skipped,
                    "warnings": warnings,
                    "explanations": solver.explain(solution),
                }
            )
        return plans

    def schedule_plan_page(self, plan_id, offset):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            plan = self.schedule_plans.get(plan_id)
            if plan is None:
                raise ValueError("排课方案已过期，请重新生成")
            if not 0 <= offset <= len(plan["families"]):
                raise ValueError("方案起始位置无效")
            return {
                "planId": plan_id,
                "plans": self._plan_rows(
                    plan["solver"], plan["families"], plan["loadedAt"], offset, self.SCHEDULE_MAX_PLANS
                ),
            }

    def solve_schedule(self, payload: dict | None = None):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            payload = payload or {}
            candidates = list(self.schedule_candidates.values())
            if not candidates:
                raise ValueError("请先添加排课候选课程")
            missing = [
                candidate["key"] for candidate in candidates if not candidate.get("classes")
            ]
            if missing:
                raise ValueError(f"还有 {len(missing)} 门课程未加载教学班，请先拉取教学班")
            if payload.get("rules"):
                self.schedule_rules = self._normalize_schedule_rules(payload["rules"])
            rules = copy.deepcopy(self.schedule_rules)
            timetable = self.fetch_timetable(refresh=bool(payload.get("refreshTimetable")))
            self._sync_current_classes(timetable)
            existing = self._existing_courses(timetable)
            occupied = self._schedule_occupied(existing, rules)
            started = time.perf_counter()
            solver = ScheduleSolver(
                self._solver_courses(),
                rules,
                occupied_mask=occupied,
                existing=existing,
                max_solutions=int(payload.get("maxSolutions") or 8000),
                time_budget_ms=int(payload.get("timeBudgetMs") or 700),
            )
            result = solver.solve(family_limit=None)
            max_plans = max(1, int(payload.get("maxPlans") or self.SCHEDULE_MAX_PLANS))
            loaded_at = [item.get("classesLoadedAt") for item in candidates]
            analysis = {}
            if not result["totalFamilies"]:
                analysis = self._schedule_infeasible_analysis(solver, rules, occupied)
            return self._store_schedule_plan(
                solver, result, self._search_inputs(rules, timetable), loaded_at, analysis, started, max_plans
            )

    def _store_schedule_plan(self, solver, result, inputs, loaded_at, analysis, started, limit):
        families = result["families"]
        plans = self._plan_rows(solver, families, loaded_at, 0, limit)
        plan_id = f"plan-{self.schedule_next_plan_id}"
        self.schedule_next_plan_id += 1
        summary = {
            "planId": plan_id,
            "rules": solver.rules,
            "solveMs": int((time.perf_counter() - started) * 1000),
            "nodes": result["nodes"],
            "totalSolutions": result["totalSolutions"],
            "totalFamilies": len(families),
            "truncated": result["truncated"],
            "infeasibleReason": result["infeasibleReason"],
            "analysis": analysis,
        }
        self.schedule_plans[plan_id] = {
            **summary,
            "createdAt": time.time(),
            "loadedAt": loaded_at,
            "solver": solver,
            "inputs": inputs,
            "families": families,
        }
        self.schedule_latest_plan_id = plan_id
        for stale_id in list(self.schedule_plans)[:-3]:
            self.schedule_plans.pop(stale_id, None)
        self._log_info(
            f"排课结果: {len(families)} 种课表 / {len(solver.solutions)} 个可行解 · {summary['solveMs']}ms"
            + ("（已达搜索上限）" if result["truncated"] else "")
        )
        if not families:
            self._log_warn("排课求解: 没有可行方案，请放宽规则或减少候选课程")
        return {**summary, "plans": plans}

    def _schedule_infeasible_analysis(self, solver, rules, occupied):
        """无解时：找出「哪门课导致的」，并检查去掉它是否能解。"""
        blocked = []
        for course in solver.courses:
            if not course["required"]:
                continue
            usable = [cls for cls in course["classes"] if not cls["mask"] & occupied]
            if not usable:
                detail = "所有教学班都与当前课表冲突"
                if course["excluded"]:
                    detail = "所有教学班都被规则排除：" + "、".join(
                        f"{row['classLabel']}({row['reason']})" for row in course["excluded"][:3]
                    )
                blocked.append(
                    {
                        "courseKey": course["key"],
                        "courseName": course["courseName"],
                        "detail": detail,
                    }
                )
        removable = []
        if len(solver.courses) > 1:
            courses = self._solver_courses()
            for course in solver.courses:
                if not course["required"]:
                    continue
                trial = ScheduleSolver(
                    [item for item in courses if item["key"] != course["key"]],
                    rules,
                    occupied_mask=occupied,
                    max_solutions=1,
                    time_budget_ms=300,
                )
                if trial.solve()["totalFamilies"]:
                    removable.append(
                        {
                            "courseKey": course["key"],
                            "courseName": course["courseName"],
                            "detail": "去掉这门课后有可行方案",
                        }
                    )
                if len(removable) >= 5:
                    break
        return {"blockedCourses": blocked, "removableCourses": removable}

    # ---------- 执行 ----------

    def _get_plan(self, payload: dict):
        plan_id = payload.get("planId")
        if not isinstance(plan_id, str) or not plan_id.strip():
            raise ValueError("请明确指定要执行的排课方案")
        plan = self.schedule_plans.get(plan_id)
        if plan is None:
            raise ValueError("排课方案不存在或已过期，请重新求解")
        index = payload.get("index")
        families = plan.get("families") or []
        if type(index) is not int or index < 0 or index >= len(families):
            raise ValueError("方案序号无效")
        if "inputs" in plan and (
            self.schedule_latest_plan_id != plan_id
            or self.timetable_cache is None
            or plan["inputs"] != self._search_inputs(self.schedule_rules, self.timetable_cache)
        ):
            raise ValueError("候选、规则或课表已变化，请重新求解")
        return plan, index, families[index]

    def execute_schedule(self, payload: dict | None = None):
        with self.lock:
            self._require_auth()
            self._ensure_schedule_state()
            if (self.timetable_cache or {}).get("readonly"):
                raise ValueError("当前课表为只读的已发布学期课表，无法自动选课。请在选课开放时登录并刷新本轮已选后再试。")
            payload = payload or {}
            mode = payload.get("mode")
            if mode not in ("select", "grab"):
                raise ValueError("请明确指定执行方式 select 或 grab")
            plan, index, family = self._get_plan(payload)
            items, _ = plan["solver"].plan_items(family["solution"])
            # 已在课表的班级无需再次提交，尤其不能失败后转选它的备选班。
            items = [item for item in items if not item["chosen"].get("current")]
            if not items:
                raise ValueError("方案中没有需要提交的课程")
            course_ids = {item["kchId"] for item in items}
            current = set((self.timetable_cache or {}).get("selectedCourseIds", []))
            if len(course_ids) != len(items) or current.intersection(course_ids):
                raise ValueError("方案包含重复或已在课表中的课程，请先核对课表")
            if mode == "grab":
                return self._schedule_execute_grab(plan, index, items, payload)
            return self._schedule_execute_select(plan, index, items, payload)

    def _schedule_execute_select(self, plan, index, items, payload):
        limit = payload.get("maxCourses", len(items))
        if type(limit) is not int or limit <= 0:
            raise ValueError("提交课程数必须是正整数")
        order = sorted(
            items,
            key=lambda item: (
                0 if item["required"] else 1,
                len(item["alternates"]),
                item["chosen"]["margin"] if item["chosen"]["margin"] is not None else 999,
            ),
        )
        for item in order[:limit]:
            self._operation_ids({"kchId": item["kchId"], "doJxbId": item["chosen"].get("doJxbId")})
        self._log_info(
            f"开始执行排课方案 {plan['planId']}#{index}: {min(limit, len(order))} 门课程"
        )
        results = []
        uncertain = False
        timetable = None
        for item in order[:limit]:
            attempts = [item["chosen"], *item["alternates"]]
            success = None
            last_message = ""
            for cls in attempts:
                if not cls.get("doJxbId"):
                    continue
                res = self.choose_class(
                    {
                        "categoryId": item["categoryId"],
                        "kchId": item["kchId"],
                        "doJxbId": cls.get("doJxbId"),
                        "courseName": item["courseName"],
                    }
                )
                timetable = res.get("timetable")
                if res.get("uncertain"):
                    uncertain = True
                    last_message = res["message"]
                    break
                if res.get("ok"):
                    success = cls
                    break
                last_message = str(res.get("message") or "选课失败")
            if success is None:
                results.append(
                    {
                        "courseKey": item["courseKey"],
                        "courseName": item["courseName"],
                        "ok": False,
                        "uncertain": uncertain,
                        "message": last_message or "所有备选教学班都失败",
                    }
                )
                if uncertain:
                    self.schedule_latest_plan_id = None
                    self._log_warn(f"排课执行已暂停: {item['courseName']} / {last_message}")
                    break
                self._log_warn(
                    f"排课执行失败: {item['courseName']} / {last_message or '所有备选教学班都失败'}"
                )
                continue
            results.append(
                {
                    "courseKey": item["courseKey"],
                    "courseName": item["courseName"],
                    "ok": True,
                    "classNo": success["classNo"],
                    "teacherName": success["teacherName"],
                    "sksj": success["sksj"],
                    "message": "选课成功",
                }
            )
        ok_count = sum(1 for item in results if item["ok"])
        self._log_info(f"排课执行完成: {ok_count}/{len(results)} 门成功")
        return {
            "ok": ok_count == len(results),
            "uncertain": uncertain,
            "planId": plan["planId"],
            "index": index,
            "mode": "select",
            "results": results,
            "timetable": timetable,
        }

    def _schedule_execute_grab(self, plan, index, items, payload):
        candidates = []
        class_count = 0
        for item in items:
            class_ids = set()
            for cls in [item["chosen"], *item["alternates"]]:
                # Grab tasks match the stable class number within the course.
                numbers = self._class_identity_set(cls)
                if not numbers:
                    raise ValueError("方案缺少教学班号，请先核对教学班。")
                class_ids.update(numbers)
            class_ids = sorted(class_ids)
            class_count += len(class_ids)
            candidates.append(
                {
                    "categoryId": item["categoryId"],
                    "kchId": item["kchId"],
                    "courseName": item["courseName"],
                    "classIds": class_ids,
                }
            )
        task_id = f"grab-{self.next_grab_task_id}"
        self.next_grab_task_id += 1
        now = time.time()
        task = {
            "id": task_id,
            "name": payload.get("name") or f"排课方案 {plan['planId']}#{index}",
            "expression": "True",
            "context": {"type": "schedule", "planId": plan["planId"], "index": index},
            "status": "running",
            "progress": "等待首次扫描",
            "tickInterval": float(payload.get("tickInterval") or 3),
            "timeoutSeconds": float(payload.get("timeoutSeconds") or 1800),
            "stopOnFirstSuccess": False,
            "errorPolicy": str(payload.get("errorPolicy") or "retry_once"),
            "startMode": "now",
            "startAt": now,
            "createdAt": now,
            "startedAt": now,
            "lastTickAt": 0,
            "tickCount": 0,
            "successCount": 0,
            "lastError": "",
            "lastResult": "",
            "lastTickDebug": {},
            "events": [],
            "candidateCourses": candidates,
            "candidateCourseCount": len(candidates),
            "candidateClassCount": class_count,
        }
        self.grab_tasks[task_id] = task
        self._log_info(
            f"排课生成抢课任务 {task_id}: {task['candidateCourseCount']}门{task['candidateClassCount']}班候选"
        )
        self._publish_grab_state()
        return {"ok": True, "task": self._public_grab_task(task)}
