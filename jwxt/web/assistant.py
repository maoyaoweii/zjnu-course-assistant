"""AI 导员助手（本地数据版）。

不调用外部大模型：基于本软件已有的本地数据（评优规则、学业概况、校历、一站式应用目录）回答常见问题。
每条回答附来源提示；拿不到的数据如实说「需要登录/暂无」。
"""
from datetime import date
import re

from jwxt.web import awards as awards_rules


def _has(q, *words):
    return any(w in q for w in words)


_STOP_WORDS = ("在哪里", "在哪办", "在哪", "怎么", "如何", "怎样", "需要", "什么", "申请", "办理", "流程", "条件", "吗", "呢", "的")


def _keywords(q):
    """把问句拆成可检索的关键词：去停用词 + 中文 2-gram 兜底。"""
    cleaned = str(q or "")
    for w in _STOP_WORDS:
        cleaned = cleaned.replace(w, " ")
    parts = [x for x in re.split(r"[\s,，。？?！!、；;：:]+", cleaned) if len(x) >= 2]
    grams = []
    for i in range(len(cleaned) - 1):
        g = cleaned[i:i + 2]
        if all("\u4e00" <= ch <= "\u9fff" for ch in g) and g not in parts and g not in grams:
            grams.append(g)
    return parts + grams


def _awards_reply():
    snap = awards_rules.snapshot()
    lines = []
    sources = []
    for a in snap.get("awards", []):
        lines.append("【%s（%s 年通知）】" % (a.get("name", ""), a.get("year", "")))
        if a.get("quota"):
            lines.append("  " + a["quota"])
        for r in a.get("requirements", []):
            lines.append("  · " + r.get("label", ""))
        if a.get("url"):
            sources.append(a["url"])
        lines.append("")
    lines.append("提醒：以上是 2026 年公开通知的条件，是否够格要按你的实际情况逐条核对（可在「评优评先」页用条件对照/自动填充）。")
    return "\n".join(lines), sources


def _academic_reply(summary):
    if not summary:
        return "还没有读到你的学业数据，请先登录教务，然后到「学业情况」页查看。", []
    lines = [
        "你的教务学业概况：",
        "· 绩点：%s" % (summary.get("serverGpa") or "—"),
        "· 计划课程：%s 门，已通过 %s 门，在修 %s 门，未修 %s 门" % (
            summary.get("planTotalCourses", "—"), summary.get("planPassedCourses", "—"),
            summary.get("planStudyingCourses", "—"), summary.get("planUnstartedCourses", "—")),
        "· 计划外已通过 %s 门" % (summary.get("outsidePassedCourses", "—"),),
    ]
    return "\n".join(lines), []


def _dates_reply(dates, limit=6):
    today = date.today().isoformat()
    rows = []
    for row in dates or []:
        try:
            kind, start, end, short, when, what = row[0], row[1], row[2], row[3], row[4], row[5]
        except (IndexError, TypeError):
            continue
        if str(end or start) < today:
            continue
        rows.append("· %s %s %s %s" % (start, short, when, what))
    rows = sorted(set(rows))[:limit]
    if not rows:
        return "校历里近期没有待办日程。", []
    return "近期校历日程：\n" + "\n".join(rows), []


def _catalog_reply(q, catalog):
    apps = (catalog or {}).get("apps") or []
    if not apps:
        return "一站式应用目录暂时读不到，请稍后再试。", []
    words = _keywords(q)
    hits = []
    for w in words:
        for a in apps:
            if w in (a.get("name", "") + a.get("description", "")) and a not in hits:
                hits.append(a)
    if not hits:
        return "在一站式目录里没搜到匹配的应用。可以到「一站式」页签按名称/分类找，或换个说法再问。", []
    lines = ["一站式里匹配到的应用（共 %d 个）：" % len(hits)]
    for a in hits[:6]:
        desc = (" — " + a["description"]) if a.get("description") else ""
        lines.append("· %s%s" % (a.get("name", ""), desc))
    lines.append("到「一站式」页签可以看详情、复制自动填写的个人信息。")
    return "\n".join(lines), []


def answer(message, *, authed=False, summary=None, catalog=None, dates=None):
    q = str(message or "").strip()
    if not q:
        return {"reply": "想问我什么？比如：奖学金条件、我的绩点、近期校历、请假在哪办。", "actions": [], "sources": []}
    actions = []
    sources = []

    if _has(q, "奖学金", "评优", "评先", "古丽", "田家炳", "荣誉称号", "综测", "综合测评"):
        reply, src = _awards_reply()
        sources.extend(src)
        actions.append({"label": "打开评优评先条件对照", "tab": "awards"})
        return {"reply": reply, "actions": actions, "sources": sources}
    if _has(q, "学分", "绩点", "gpa", "GPA", "成绩", "学业", "培养方案", "挂科"):
        reply, src = _academic_reply(summary if authed else None)
        actions.append({"label": "打开学业情况", "tab": "academic"})
        return {"reply": reply, "actions": actions, "sources": sources}
    if _has(q, "课表", "上课", "教室", "本周", "课"):
        return {"reply": "看课表：点「课表与考试」可看学期课表；点「本轮已选」看选课结果。",
                "actions": [{"label": "打开课表与考试", "tab": "term"}, {"label": "打开本轮已选", "tab": "timetable"}], "sources": []}
    if _has(q, "考试", "考场"):
        return {"reply": "考试安排：在「课表与考试」页里切换到「考试安排」标签。",
                "actions": [{"label": "打开课表与考试", "tab": "term"}], "sources": []}
    if _has(q, "心理", "学时"):
        return {"reply": "进入信息中心的心理活动，打开申请历史，把表格粘贴回信息中心即可汇总认定学时。讲座章按学院认定单独记录。",
                "actions": [{"label": "打开信息中心", "tab": "affairs"}], "sources": []}
    if _has(q, "校历", "开学", "放假", "日程", "考试周", "报到"):
        reply, src = _dates_reply(dates or [])
        return {"reply": reply, "actions": [{"label": "打开总览", "tab": "home"}], "sources": src}
    if _has(q, "请假", "证明", "场地", "志愿", "报销", "勤工", "助学", "一站式", "大厅", "办理", "申请", "补办", "教室借用"):
        reply, src = _catalog_reply(q, catalog)
        actions.append({"label": "打开一站式目录", "tab": "ehall"})
        return {"reply": reply, "actions": actions, "sources": sources}
    # 兜底：在目录里搜一下 + 给可用示例
    reply, src = _catalog_reply(q, catalog)
    if not reply.startswith("在一站式目录里没搜到"):
        actions.append({"label": "打开一站式目录", "tab": "ehall"})
        return {"reply": reply, "actions": actions, "sources": sources}
    return {"reply": "我目前能回答：奖学金/评优条件、学业概况（需登录）、课表/考试入口、近期校历、一站式应用在哪办。换个关键词再问我吧。",
            "actions": [], "sources": []}
