"""评优评先 / 奖学金条件对照（纯公开资料，无登录，不读任何个人成绩）。

数据来源：浙江师范大学学生处 xsc.zjnu.edu.cn 公开通知（已逐字核对，见 research 记录）。
本模块只做「按用户自报情况对照公开条件」，不做个人资格认定，不访问教务/学工会话。
状态口径严格五态：verified(已核实)/not_open(未开放)/missing(缺失)/pending(待核实)/unmet(不满足)。
"""

_AS_OF = "2026-12-24"

# 每条规则都带来源与年份，避免把 2026 年通知当成长期通用条件。
AWARDS = [
    {
        "id": "top10", "name": "校十佳学子 · 本科生", "year": "2026",
        "source": "学工部、研工部、校团委 · 第二十届十佳学子评选通知",
        "url": "https://xsc.zjnu.edu.cn/2026/0401/c3508a550447/page.htm",
        "published": "2026-04-01", "quota": "本届评出 10 人，另设提名奖 5 人。需经学院推荐。",
        "requirements": [
            {"key": "fullTime", "label": "全日制在校本科生，遵纪守法、全面发展", "type": "eligibility"},
            {"key": "moral", "label": "上一学年德育基本分达标", "type": "eligibility"},
            {"key": "clear", "label": "通知下发时没有尚未解除的处分", "type": "eligibility"},
            {"key": "repeat", "label": "近三年未获十佳学子提名奖及以上荣誉", "type": "eligibility"},
            {"key": "strength", "label": "校一等奖学金至少 2 次，或其他任一突出表现", "type": "hard"},
        ],
        "prefer": [],
    },
    {
        "id": "postgrad", "name": "毕业生考研奖学金", "year": "2026",
        "source": "学生处 · 2026 届毕业生考研奖学金评选通知",
        "url": "https://xsc.zjnu.edu.cn/2026/0428/c3508a552850/page.htm",
        "published": "2026-04-28", "quota": "按录取学校或学科分 500、1000、2000 元三档，最高档另授校长特别奖。",
        "requirements": [
            {"key": "gradYear", "label": "本批面向 2026 届全日制中国籍本科毕业班学生", "type": "eligibility"},
            {"key": "admission", "label": "应届考取研究生，有录取证明材料", "type": "hard"},
        ],
        "prefer": [],
    },
    {
        "id": "guli",
        "name": "古丽优秀师范生奖学金",
        "year": "2026",
        "source": "浙江师范大学学生处《做好古丽优秀师范生奖学金评定工作的通知》",
        "url": "https://xsc.zjnu.edu.cn/2026/0601/c3508a555546/page.htm",
        "published": "2026-06-01",
        "quota": "每年 40 人，0.5 万元/人（总额 20 万）",
        "requirements": [
            {"key": "edu_level", "label": "师范专业二、三年级本科生（或自古丽中学考入的师范专业一年级）",
             "type": "eligibility"},
            {"key": "no_discipline", "label": "在校期间未受任何违纪处分", "type": "eligibility"},
            {"key": "rank_top30", "label": "上一学年综合素质排名在本专业前 30%（二、三年级）", "type": "rank"},
            {"key": "service", "label": "积极参与社会服务和教学技能竞赛，教学技能优秀", "type": "soft"},
        ],
        "prefer": ["教学技能竞赛获奖", "发表教学类论文", "古丽中学毕业生（同等条件优先）"],
    },
    {
        "id": "tianjiabing",
        "name": "田家炳优秀师范生奖学金",
        "year": "2026",
        "source": "浙江师范大学学生处《做好田家炳优秀师范生奖学金评定工作的通知》",
        "url": "https://xsc.zjnu.edu.cn/2026/0513/c3508a554088/page.htm",
        "published": "2026-05-13",
        "quota": "48 人：一等 5 人×9000 元、二等 13 人×5000 元、三等 30 人×3000 元",
        "requirements": [
            {"key": "graduate", "label": "师范专业应届本（专）科毕业生", "type": "eligibility"},
            {"key": "rank_top30", "label": "前三学年综合素质评价排名在本专业前 30%", "type": "rank"},
            {"key": "signed", "label": "参评前已获中初教育学校录取并完成就业协议签订", "type": "hard"},
        ],
        "prefer": ["签约到艰苦边远地区", "教学技能竞赛获奖", "发表教学类论文", "优秀实习生"],
    },
]

# 用户自报字段：是否师范、年级、综测排名档、是否已签约、是否有违纪
_FIELDS = [
    {"key": "isNormal", "label": "是否师范专业", "type": "bool"},
    {"key": "grade", "label": "年级", "type": "enum", "options": [
        {"value": "1", "label": "一年级"}, {"value": "2", "label": "二年级"},
        {"value": "3", "label": "三年级"}, {"value": "4", "label": "四年级"},
        {"value": "graduate", "label": "应届毕业生"}]},
    {"key": "rankTop30", "label": "综测专业前 30%（非毕业生看上学年，毕业生看前三学年）", "type": "enum", "options": [
        {"value": "yes", "label": "是（前 30%）"}, {"value": "no", "label": "否"},
        {"value": "unknown", "label": "不确定 / 暂无综测成绩"}]},
    {"key": "signed", "label": "是否已获中初教育学校录取并签就业协议", "type": "enum", "options": [
        {"value": "yes", "label": "是"}, {"value": "no", "label": "否"},
        {"value": "unknown", "label": "不确定"}]},
    {"key": "discipline", "label": "在校期间是否有违纪处分", "type": "enum", "options": [
        {"value": "no", "label": "无"}, {"value": "yes", "label": "有"},
        {"value": "unknown", "label": "不确定"}]},
    {"key":"fullTime", "label":"全日制在读本科生，遵纪守法、全面发展", "type":"bool"},
    {"key":"moral", "label":"上一学年德育基本分达标", "type":"bool"},
    {"key":"clear", "label":"通知发布时处分已解除或从未受处分", "type":"bool"},
    {"key":"repeat", "label":"近三年未获十佳学子提名奖及以上", "type":"bool"},
    {"key":"firstPrizes", "label":"获得校一等奖学金次数", "type":"enum", "options":[
        {"value":"0","label":"0 次"}, {"value":"1","label":"1 次"}, {"value":"2","label":"至少 2 次"}]},
    {"key":"exceptional", "label":"有符合十佳学子通知的其他突出表现", "type":"bool"},
    {"key":"gradYear", "label":"属于 2026 届全日制中国籍本科毕业班", "type":"bool"},
    {"key":"admission", "label":"本届考取研究生并有录取证明", "type":"bool"},
    {"key":"fromGuli", "label":"若为大一，是否从古丽中学考入", "type":"bool"},
    {"key":"service", "label":"参加支教助学等服务实践及教学技能竞赛，教学技能优秀", "type":"bool"},
]


def _status(s, note="", source=""):
    return {"status": s, "note": note, "source": source}


def evaluate(profile):
    """按自报情况对照每项公开条件，返回逐条状态。
    只对照公开条件，不读个人成绩，不构成资格认定。"""
    p = profile if isinstance(profile, dict) else {}
    out = []
    for award in AWARDS:
        checks = []
        unmet = 0
        pending = 0
        for req in award["requirements"]:
            key = req["key"]
            src = award["url"]
            st = None
            if key in {"fullTime", "moral", "clear", "repeat", "gradYear", "admission", "service"}:
                value = p.get(key)
                if key == "clear" and p.get("discipline") == "no" and value is None:
                    value = True
                if key == "gradYear" and p.get("grade") in ("1", "2", "3") and value is not True:
                    value = False
                st = _status("verified" if value is True else "unmet" if value is False else "pending",
                             "根据自填信息对照" if type(value) is bool else "请核对该项", src)
            elif key == "strength":
                n = p.get("firstPrizes")
                alt = p.get("exceptional")
                if n == "2" or alt is True:
                    st = _status("verified", "已自报至少一个方向，请备好证明", src)
                else:
                    gap = f"学习方向还差 {2 - int(n)} 次校一等。" if n in ("0","1") else "请核实校一等次数。"
                    st = _status("unmet" if alt is False and n in ("0","1") else "pending",
                                 gap + "也可核对科研竞赛、公益实践、升学创业、见义勇为、文体、自强、学生工作或其他突出贡献。", src)
            elif key == "edu_level":
                if p.get("isNormal") is not True:
                    st = _status("unmet" if p.get("isNormal") is False else "pending",
                                 "需为师范专业；未填则待核实", src)
                elif p.get("grade") == "1" and type(p.get("fromGuli")) is bool:
                    st = _status("verified" if p["fromGuli"] else "unmet", "一年级仅限自古丽中学考入", src)
                elif p.get("grade") in ("4", "graduate"):
                    st = _status("unmet", "本批次未列该年级", src)
                elif p.get("grade") not in ("2", "3"):
                    st = _status("pending", "本项奖学金原则上面向二、三年级（古丽中学考入的一年级另计），请核对年级", src)
                else:
                    st = _status("verified", "年级符合二/三年级", src)
            elif key == "graduate":
                if p.get("isNormal") is False:
                    st = _status("unmet", "限师范专业毕业生", src)
                elif p.get("grade") == "graduate" and p.get("isNormal") is True:
                    st = _status("verified", "应届毕业生符合", src)
                elif p.get("grade") in ("1", "2", "3", "4"):
                    st = _status("unmet", "该奖学金面向应届毕业生", src)
                else:
                    st = _status("pending", "请核对师范专业和毕业年级", src)
            elif key == "no_discipline":
                d = p.get("discipline")
                if d == "no":
                    st = _status("verified", "无违纪处分", src)
                elif d == "yes":
                    st = _status("unmet", "有违纪处分则不符合", src)
                else:
                    st = _status("pending", "需核实是否有违纪处分", src)
            elif key == "rank_top30":
                r = p.get("rankTop30")
                if award["id"] == "guli" and p.get("grade") == "1":
                    st = _status("verified", "通知未对一年级提出此排名要求", src)
                elif r == "yes":
                    st = _status("verified", "综测排名前 30%", src)
                elif r == "no":
                    st = _status("pending", "未达到原则性排名要求，需向学院核对", src)
                else:
                    st = _status("pending", "暂无综测成绩 / 不确定，需向学院核实", src)
            elif key == "signed":
                s = p.get("signed")
                if s == "yes":
                    st = _status("verified", "已签到中初教育学校", src)
                elif s == "no":
                    st = _status("unmet", "尚未完成录取签约", src)
                else:
                    st = _status("pending", "需核实录取与就业协议签订情况", src)
            else:
                st = _status("pending", "需自行核对", src)
            if st["status"] == "unmet":
                unmet += 1
            if st["status"] == "pending":
                pending += 1
            checks.append({"label": req["label"], "kind": req["type"], **st})
        if unmet:
            verdict = "unmet"
        elif pending:
            verdict = "pending"
        else:
            verdict = "maybe"
        out.append({
            "id": award["id"], "name": award["name"], "year": award["year"],
            "source": award["source"], "url": award["url"], "published": award["published"],
            "quota": award["quota"], "prefer": award["prefer"],
            "checks": checks, "verdict": verdict,
            "unmetCount": unmet, "pendingCount": pending,
        })
    return {
        "asOf": _AS_OF,
        "disclaimer": "按 2026 年已结束批次预查，获奖、推荐和申报时间以当期通知为准。师范生奖项还需核对教学技能、社会实践和实习表现。",
        "fields": _FIELDS,
        "awards": out,
    }


def snapshot():
    return {"asOf": _AS_OF, "awards": [
        {k: v for k, v in a.items() if k in ("id", "name", "year", "source", "url", "published", "quota", "prefer", "requirements")}
        for a in AWARDS], "fields": _FIELDS}


def derive_profile(student_number="", academic_summary=None, planning_tree=None):
    """从教务系统已有数据自动推断可填充项，减少手填。

    可自动：年级数字（学号第 3-4 位为入学年，推年级）、GPA（供参考，不等于综测排名）。
    不可自动：综测排名（学校只给综测名次，不在教务接口内）、是否师范（按专业名判断，标注待核实）、
    就业签约（不在教务系统内）。这些保持 pending，绝不猜。
    """
    der = {}
    notes = {}
    if isinstance(student_number, str) and len(student_number) >= 4 and student_number[:4].isdigit():
        enrol = int(student_number[2:4])
        year = 2000 + enrol
        from datetime import date
        # 学年制估算：9 月后按新学年
        t = date.today()
        academic_year = t.year if t.month >= 9 else t.year - 1
        grade = academic_year - year + 1
        if 1 <= grade <= 4:
            der["grade"] = str(grade)
            notes["grade"] = f"按学号入学年 {year} 推算为 {grade} 年级，请核对"
        elif grade >= 5:
            der["grade"] = "graduate"
            notes["grade"] = f"按学号推算已 {grade} 年，可能为应届毕业生，请核对"
    if isinstance(academic_summary, dict) and academic_summary.get("serverGpa"):
        der["gpa"] = academic_summary["serverGpa"]
        notes["gpa"] = "教务系统平均学分绩点（不等于综合测评排名，评优要求的是综测前 30%）"
    return {"derived": der, "notes": notes,
            "unknown": ["综测排名（学校综测名次，不在教务接口内）",
                        "是否师范专业（请核对）",
                        "就业签约状态（请核对）",
                        "违纪处分（请核对）"]}
