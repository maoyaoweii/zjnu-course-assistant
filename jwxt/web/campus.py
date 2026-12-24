"""A public, bounded, stale-while-revalidate index, independent from every JWXT session."""
import copy
import hashlib
import json
import os
import re
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from jwxt.web import campus_data as data
from jwxt.web import campus_growth as growth
from jwxt.web import campus_source as source

_CST = timezone(timedelta(hours=8))
_PERIOD = {"xkgl": 900, "jwc": 3600, "wdxy": 3600, "info": 86400, "student": 3600,
           "research": 10800, "matches": 86400, "innovation": 10800, "talks": 3600}
_CATEGORIES = (
    ("学术活动", r"学术报告|学术讲座|学术论坛", "讲座 学术活动"),
    ("学分与加分", r"成果奖励|学分认定|学分认证|加分|专利|著作权", "奖励 学分 成绩"),
    ("综测与评优", r"综合测评|综合素质评价|标兵|评优", "综测 评优"),
    ("毕业与论文", r"开题|论文|毕业设计|毕设|学位|毕业答辩", "毕业论文 毕设"),
    ("选课与学分", r"选课|补选|退课|学分|课程替代|转专业|培养方案|重修", "选课 教务"),
    ("考试与竞赛", r"竞赛|大赛|考试|四六级|补考|缓考|考核", "考试 竞赛"),
    ("奖助与评优", r"奖学金|助学|资助|评优|助困|评奖", "奖助学金 评奖"),
    ("实践与招募", r"实习|实践|招募|招新|创业|志愿|创新训练|支教|创新项目", "招募 实践"),
    ("校园服务", r"一卡通|校园卡|易校园|校园网|邮箱|身份认证|电子证明", "校园服务"),
)
_MANUAL = re.compile(r"(20\d\d)[-—–~至](20\d\d)学年第?([一二12])学期选课手册")


def stamp(seconds):
    return datetime.fromtimestamp(seconds, _CST).isoformat(timespec="seconds") if seconds else ""


def term(title):
    match = _MANUAL.search("".join(title.split()))
    if match and int(match[1]) + 1 == int(match[2]):
        return int(match[1]) * 10 + (1 if match[3] in "一1" else 2)
    return 0


def _guides():
    for guide in data.GUIDES:
        publisher, title, url, published = data.SOURCES[guide["src"]]
        files = [dict(name=name, type=ext, note=note, url=link)
                 for name, ext, note, link in guide["files"]]
        events = [dict(start=start, end=end, label=label, note=note, title=action)
                  for key, start, end, label, note, action in data.DATES if key == guide["id"]]
        yield dict(guide, files=files, events=events, source=publisher, titleOfSource=title, url=url,
                   date=published, curated=True, restricted=guide["tag"] == "限校内访问",
                   revision=1, updated=data.AS_OF, changed=[])


_GUIDES = tuple(_guides())
_GUIDE_LINKS = {g["url"] for g in _GUIDES}


def _notice(key, entry, prior, now, listing):
    """Compare public content only. Check times and incidental markup are not revisions."""
    url = entry["url"]
    title = entry["title"]
    restricted = bool(entry["restricted"])
    files = [] if restricted else [
        dict(name=f["name"], url=f["url"], type=f["url"].rsplit(".", 1)[-1].upper(), note="原文附件")
        for f in entry["files"]
    ]
    text = "" if restricted else entry["text"].strip()
    # Retain a short source excerpt and an inventory, not a copy of the article.
    digest = hashlib.sha256(text.encode()).hexdigest()
    cat, alias = next(((c, a) for c, pattern, a in _CATEGORIES if re.search(pattern, title)),
                      ("校园服务", "校园卡 饭卡") if key == "info" else ("教学通知", "教务"))
    publisher = source.SOURCES[key]["name"].split(" · ")[0]
    audience = re.findall(r"20\d{2}\s*[级届]|本科生|研究生|校本部|金华校区|萧山校区", title)
    summary = "访问受限或页面跳转，请在学校允许的环境中打开原文。" if restricted else (
        " ".join(text.split())[:160] + ("…" if len(text) > 160 else "")
        if text else "请打开原通知核对附件和办理要求。")
    record = dict(id="notice-" + hashlib.sha256(url.encode()).hexdigest()[:18], url=url,
                  source=publisher, titleOfSource=title, title=title, date=entry["date"], cat=cat,
                  who=" · ".join(dict.fromkeys(audience)) or "适用对象见原文",
                  kw=alias, summary=summary, steps=[], where=source.SOURCES[key]["name"],
                  files=files, events=[], restricted=restricted, curated=False,
                  tag="访问受限" if restricted else "官网通知", _digest=digest,
                  _checked=now, _listing=listing)
    changes = []
    if prior:
        for field, label in (("title", "标题"), ("date", "发布日期"), ("restricted", "访问权限"),
                             ("files", "附件目录"), ("_digest", "正文")):
            if prior[field] != record[field]:
                changes.append(label)
    record["revision"] = (prior["revision"] + bool(changes)) if prior else 1
    record["changed"] = changes or (prior["changed"] if prior else [])
    record["updated"] = prior["updated"] if prior and not changes else stamp(now)
    return record


def _public(item):
    return {k: v for k, v in item.items() if not k.startswith("_")}


def _combine(rows):
    by_url = {row["url"]: row for row in rows}
    latest = max((term(row["title"]) for row in rows), default=0)
    result = []
    for guide in _GUIDES:
        g = dict(guide)
        live = by_url.get(g["url"])
        if live:
            g.update(revision=live["revision"], changed=live["changed"], updated=live["updated"])
            if live["restricted"] or live["revision"] > 1:
                # Never attach an earlier deadline/form to an amended or private notice.
                g.update(curated=False, restricted=live["restricted"], titleOfSource=live["title"],
                         summary=live["summary"], files=live["files"], events=[], steps=[],
                         where=live["where"], tag="访问受限" if live["restricted"] else "原文有更新，待核对")
            elif g["files"] and live["files"]:
                known = {f["url"] for f in live["files"]}
                # A replacement attachment must never be offered via its old direct link.
                g["files"] = [f if not f["url"] or f["url"].split("#")[0] in known
                              else dict(f, url="", note="直链待核对，请在原文确认") for f in g["files"]]
        if latest > term(g["titleOfSource"]) > 0 and not g["restricted"]:
            # Next term may be open for selection while this term's exams are still pending.
            g.update(tag="往期手册")
        result.append(g)
    # Prefer curated steps for the exact source, until a revised official article supersedes them.
    seen = set(_GUIDE_LINKS)
    for item in growth.merged(rows):
        live = by_url.get(item["url"])
        if live:
            if live["restricted"] or live["revision"] > 1:
                item.update(files=[], steps=[], events=[], restricted=live["restricted"],
                            tag="访问受限" if live["restricted"] else "原文更新，待核对",
                            summary=live["summary"], changed=live["changed"], updated=live["updated"],
                            revision=live["revision"], curated=False, titleOfSource=live["title"])
                if not live["restricted"]:
                    item["files"] = live["files"]
            seen.add(live["url"])
        result.append(item)
    for row in sorted(rows, key=lambda r: (r["date"], r["url"]), reverse=True):
        if row["url"] not in seen:
            item = _public(row)
            if item["cat"] in {"考试与竞赛", "学术活动", "实践与招募"}:
                item["group"] = "activity"
            elif item["cat"] in {"综测与评优", "奖助与评优"}:
                item["group"] = "review"
            elif item["cat"] == "学分与加分":
                item["group"] = "credit"
            edition = term(item["title"])
            if edition and not item["restricted"]:
                item["tag"] = "新学期手册" if edition == latest and latest >= term(data.SOURCES["h"][1]) else "往期手册"
            result.append(item)
    return result


def _blank():
    return {"checked": 0, "attempt": 0, "error": "", "items": []}


def _validated_cache(payload):
    # Reject malformed or untrusted links on disk just as on the network.
    if payload.get("version") != 1:
        raise ValueError()
    result = {}
    for key in source.SOURCES:
        row = payload["sources"].get(key, _blank())
        if not isinstance(row["error"], str) or not isinstance(row["items"], list) or len(row["items"]) > 60:
            raise ValueError()
        for ts in [row["attempt"], row["checked"]]:
            if not isinstance(ts, (int, float)) or not 0 <= ts <= 4102444800:
                raise ValueError()
        for item in row["items"]:
            if not item["url"] or source._link(key, item["url"]) != item["url"]:
                raise ValueError()
            for f in item["files"]:
                if not f["url"] or source._link(key, f["url"], file=True) != f["url"]:
                    raise ValueError()
            if not (isinstance(item["revision"], int) and item["revision"] > 0
                    and isinstance(item["_checked"], (int, float)) and isinstance(item["changed"], list)
                    and isinstance(item["restricted"], bool) and isinstance(item["files"], list)
                    and item["events"] == [] and item["steps"] == []
                    and all(isinstance(item[k], str) for k in (
                        "_digest", "_listing", "title", "titleOfSource", "updated", "date", "source",
                        "kw", "who", "id", "summary", "cat", "where", "tag"))
                    and all(isinstance(t, str) for t in item["changed"])
                    and all(isinstance(f[k], str) for f in item["files"] for k in ("type", "name", "note"))):
                raise ValueError()
        result[key] = row
    return result


class CampusStore:
    """Single-flight refresh. Polling returns immediately, including on a slow or offline campus network."""
    def __init__(self, directory, *, offline=False, clock=time.time):
        self.path = Path(directory) / "campus-v1.json"
        self.clock = clock
        self.offline = offline
        self._lock = threading.Lock()
        self._worker = None
        self._warning = ""
        self._rows = {key: _blank() for key in source.SOURCES}
        if offline:
            return
        try:
            if self.path.stat().st_size > 12 * 1024 * 1024:
                raise ValueError()
            self._rows = _validated_cache(json.loads(self.path.read_text(encoding="utf8")))
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError, TypeError, KeyError, RecursionError):
            self._warning = "本机缓存不可用，已退回内置指南。"

    def saved(self):
        path = self.path.with_name("saved-v1.json")
        try:
            if path.stat().st_size <= 65536:
                items = json.loads(path.read_text(encoding="utf8"))
                if isinstance(items, dict):
                    return {key: n for key, n in items.items()
                            if re.fullmatch("[a-z0-9-]{1,64}", key) and type(n) is int and 0 < n <= 10**8}
        except (OSError, ValueError, RecursionError):
            pass
        return {}

    def save_item(self, item_id, revision):
        if type(revision) is not int or revision < 0 or not isinstance(item_id, str):
            raise ValueError()
        with self._lock:
            items = self.saved()
            if revision == 0:
                items.pop(item_id, None)
            else:
                records = [item for row in self._rows.values() for item in row["items"]]
                if not any(r["id"] == item_id and r["revision"] >= revision for r in _combine(records)):
                    raise ValueError()
                items[item_id] = revision
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, delete=False, encoding="utf8") as out:
                temp = Path(out.name)
            try:
                temp.write_text(json.dumps(items), encoding="utf8")
                os.replace(temp, self.path.with_name("saved-v1.json"))
            finally:
                temp.unlink(missing_ok=True)
            return items

    def _save(self):
        temp = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, delete=False, encoding="utf8") as f:
                temp = Path(f.name)
                json.dump({"version": 1, "sources": self._rows}, f, ensure_ascii=False, allow_nan=False)
            os.replace(temp, self.path)
            self._warning = ""
        except (OSError, ValueError):
            self._warning = "无法写入本机缓存，本次结果仅在当前进程有效。"
        finally:
            if temp:
                try:
                    temp.unlink(missing_ok=True)
                except OSError:
                    pass

    def _collect(self, key, previous, force):
        now = self.clock()
        indexed = {r["url"]: r for r in previous["items"]}
        entries = source.discover(key)
        if not entries:
            raise RuntimeError("未能读取通知目录，已保留上次结果。")
        # Populate unfamiliar notices first. Revisit the oldest successful reads in later runs.
        failed = set(previous.get("failed", ()))

        def priority(e):
            prev = indexed.get(e["url"])
            return (e["url"] in failed, prev is not None and prev["_listing"] == e["title"],
                    prev["_checked"] if prev else 0)

        errors = 0
        successes = 0
        error = ""
        retry = []
        for entry in sorted(entries[:24], key=priority):
            prev = indexed.get(entry["url"])
            if prev and not force and prev["_listing"] == entry["title"] and (
                    0 <= now - prev["_checked"] < max(_PERIOD[key], 3600)):
                continue
            if successes + errors >= 5 or errors >= 2:
                break
            try:
                record = source.detail(key, entry)
                indexed[entry["url"]] = _notice(key, record, prev, now, entry["title"])
                successes += 1
            except (ValueError, RuntimeError) as exc:
                retry.append(entry["url"])
                error = str(exc) if isinstance(exc, RuntimeError) else "有通知详情未能核对。"
                errors += 1
        items = sorted(indexed.values(), key=lambda i: (i["date"], i["url"]), reverse=True)[:60]
        return {"checked": now if not errors or successes else previous["checked"], "attempt": now, "failed": retry,
                "error": f"{errors} 条详情未同步。{error}" if errors else "", "items": items}

    def _sync(self, keys, force):
        try:
            for key in keys:
                prev = self._rows[key]
                try:
                    row = self._collect(key, prev, force)
                except Exception as exc:
                    # Only the source adapter creates human-facing RuntimeError text.
                    message = str(exc) if type(exc) is RuntimeError else "读取官网时发生异常，请稍后重试。"
                    row = dict(prev, attempt=self.clock(), error=message[:130])
                with self._lock:
                    self._rows[key] = row
            self._save()
        finally:
            with self._lock:
                self._worker = None

    def snapshot(self, *, force=False, brief=False):
        now = self.clock()
        with self._lock:
            def due(key):
                row = self._rows[key]
                period = 60 if force else (900 if row["error"] else _PERIOD[key])
                return not row["attempt"] or not 0 <= now - row["attempt"] < period

            keys = [k for k in self._rows if due(k)]
            if keys and self._worker is None and not self.offline:
                self._worker = threading.Thread(target=self._sync, args=(keys, force), daemon=True, name="public-campus")
                self._worker.start()
            refreshing = self._worker is not None
            current = self._rows.copy()
            warning = self._warning
        if brief:
            return {"refreshing": refreshing}
        sources = [dict(key=k, **source.SOURCES[k], checked=stamp(s["checked"]), attempt=stamp(s["attempt"]),
                        count=len(s["items"]), error=s["error"]) for k, s in current.items()]
        if self.offline:
            warning = "已启用离线模式，只显示内置指南。"
        elif not warning and all(s["error"] and not s["checked"] for s in sources):
            warning = "暂时无法同步学校官网。当前显示内置资料，请核对适用时间。"
        elif force and not keys and not refreshing and not warning:
            warning = "刚刚已检查，请在一分钟后再试。"
        records = [item for row in current.values() for item in row["items"]]
        return dict(items=copy.deepcopy(_combine(records)), sources=sources, refreshing=refreshing,
                    today=stamp(now)[:10], asOf=data.AS_OF, warning=warning)
