"""Offline store, update, and publication-boundary tests. No student session involved."""
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from jwxt.web import campus as c

TEST = {"url": "https://wdxy.zjnu.edu.cn/2026/1223/c11607a700001/page.htm",
        "title": "2027届本科毕业设计开题公告", "date": "2026-12-23"}
FORM = "https://wdxy.zjnu.edu.cn/_upload/article/files/ab/12/open.docx"


class CampusTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.now = 1798000000
        self.store = c.CampusStore(self.root, clock=lambda: self.now)
        self.entry = dict(TEST, text="请交开题材料。", files=[dict(name="开题报告", url=FORM)], restricted=False)
        self.calls = self.enterContext(patch.object(c.source, "discover", side_effect=self.discover))
        self.fetch = self.enterContext(patch.object(c.source, "detail", side_effect=lambda k, e: dict(self.entry)))

    def discover(self, key):
        if key == "wdxy":
            return [TEST]
        raise RuntimeError("暂时无法读取栏目。")

    def idle(self):
        worker = self.store._worker
        if worker is not None:
            worker.join(5)
            self.assertFalse(worker.is_alive())

    def live(self):
        self.store.snapshot()
        self.idle()
        snap = self.store.snapshot()
        return next(i for i in snap["items"] if i["url"] == TEST["url"])

    def test_read_while_busy_single_flight(self):
        barrier = threading.Event()
        def slow(key):
            barrier.wait(4)
            return self.discover(key)
        self.calls.side_effect = slow
        try:
            for force in (False, True, False):
                snapshot = self.store.snapshot(force=force)
                self.assertTrue(snapshot["refreshing"])
                self.assertEqual(len(snapshot["items"]), 20 + len(c.growth.GUIDES))
        finally:
            barrier.set()
            self.idle()
        self.assertEqual(self.calls.call_count, len(c.source.SOURCES))
        self.assertEqual(self.store.snapshot(brief=True), {"refreshing": False})
        self.assertEqual(self.live()["cat"], "毕业与论文")
        self.store.snapshot(force=True)
        self.assertEqual(self.calls.call_count, len(c.source.SOURCES))

    def test_changed_files_new_revision_and_offline_read(self):
        old = self.live()
        self.assertEqual(old["revision"], 1)
        self.assertEqual(old["files"][0]["type"], "DOCX")
        self.assertNotIn("_digest", old)
        self.store.save_item(old["id"], 1)
        self.now += 3602
        self.assertEqual(self.live()["revision"], 1)
        self.entry.update(text="已顺延。", files=[])
        self.now += 3602
        new = self.live()
        self.assertEqual(new["id"], old["id"])
        self.assertEqual(new["revision"], 2)
        self.assertEqual(set(new["changed"]), {"正文", "附件目录"})
        self.store = c.CampusStore(self.root, clock=lambda: self.now)
        self.calls.side_effect = RuntimeError("无法同步。")
        self.now += 3602
        self.assertEqual(self.live(), new)
        self.assertEqual(self.store.saved(), {old["id"]: 1})
        self.assertTrue(any(s["error"] for s in self.store.snapshot()["sources"]))

    def test_restricted_clears_old_form_and_summary(self):
        self.live()
        self.entry.update(restricted=True)
        self.now += 3602
        updated = self.live()
        self.assertFalse(updated["files"])
        self.assertNotIn("请交开题", updated["summary"])
        self.assertNotIn("open.docx", self.store.path.read_text(encoding="utf8"))

    def test_private_replaces_curated_and_next_semester_retains_dates(self):
        hidden = c._notice("wdxy", dict(self.entry, url=c.data.SOURCES["w"][2], restricted=True),
                           None, self.now, "导师安排")
        manual = c._notice("xkgl", dict(self.entry, title="2027—2028学年第一学期选课手册",
                           url="https://jwc.zjnu.edu.cn/2027/0511/c4294a2/page.htm"), None, self.now, "手册")
        items = {r["id"]: r for r in c._combine([hidden, manual])}
        self.assertEqual(items["template"]["files"], [])
        self.assertEqual(items["template"]["steps"], [])
        self.assertEqual(items["choose"]["tag"], "往期手册")
        self.assertTrue(items["mooc"]["events"])
        self.assertEqual(items[manual["id"]]["tag"], "新学期手册")
        self.assertEqual(items[manual["id"]]["events"], [])

    def test_forged_cache_falls_back(self):
        self.live()
        raw = self.store.path.read_text(encoding="utf8").replace(FORM, "https://invalid.local/test.pdf")
        self.store.path.write_text(raw, encoding="utf8")
        self.store = c.CampusStore(self.root, clock=lambda: self.now)
        self.assertIn("缓存", self.store._warning)
        self.assertFalse(self.store._rows["wdxy"]["items"])
        self.store.path.write_text("{", encoding="utf8")
        self.assertIn("缓存", c.CampusStore(self.root)._warning)

    def test_bookmark_persists_without_session(self):
        self.store = c.CampusStore(self.root, offline=True)
        items = self.store.snapshot(force=True)["items"]
        self.assertFalse(self.calls.called)
        self.assertEqual(sum(len(g["events"]) for g in items), 14)
        self.assertEqual(sum(len(g["files"]) for g in items), 15)
        for key, revision in [("a/b", 1), ("choose", True), ("drop", -1), ("choose", 200), (None, 1)]:
            with self.assertRaises(ValueError):
                self.store.save_item(key, revision)
        self.store.save_item("choose", 1)
        self.assertEqual(c.CampusStore(self.root).saved(), {"choose": 1})
        self.assertEqual(self.store.save_item("choose", 0), {})
        self.assertNotIn("studentNumber", json.dumps(items))

    def test_errors_do_not_block_other_rows(self):
        entries = [dict(TEST, url=TEST["url"].replace("700001", str(702111+n))) for n in range(3)]
        self.calls.side_effect = lambda k: entries if k == "wdxy" else self.discover(k)
        def detail(key, entry):
            if entry["url"] != entries[-1]["url"]:
                raise RuntimeError("暂时不可用。")
            return dict(self.entry, url=entry["url"])
        self.fetch.side_effect = detail
        self.store.snapshot()
        self.idle()
        self.now += 1000
        self.store.snapshot()
        self.idle()
        self.assertTrue(any(i["url"] == entries[-1]["url"] for i in self.store.snapshot()["items"]))

    def test_growth_history_is_separate_from_upcoming_dates(self):
        items = {r["id"]: r for r in c._combine([])}
        self.assertEqual(len(items), 50)
        self.assertEqual(sum(len(r.get("history", [])) for r in items.values()), 37)
        for key in ("league", "party", "match-463915", "innovation"):
            self.assertTrue(items[key]["history"])
            self.assertTrue(items[key]["watch"])
            self.assertFalse(items[key]["events"])
        self.assertEqual(items["math-open"]["events"][0]["end"], "2027-01-15")

    def test_new_official_notice_supersedes_forecast_but_results_do_not(self):
        notice = dict(TEST, date="2027-03-23", title="关于举办大学生光电设计竞赛的通知", updated=self.now)
        def guide(title):
            return next(i for i in c.growth.merged([dict(notice, title=title)])
                        if i["id"] == "match-463915")
        result = guide("大学生光电设计竞赛报名结果公示")
        self.assertTrue(result["watch"])
        newer = guide(notice["title"])
        self.assertFalse(newer["watch"])
        self.assertEqual(newer["links"][0]["url"], TEST["url"])
        self.assertEqual(newer["history"], result["history"])
        self.assertFalse(newer["events"])
