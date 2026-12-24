"""Offline checks for the public awards/affairs query modules (no network, no personal data)."""
import unittest
from jwxt.web import awards
from jwxt.web import affairs


class AwardsRules(unittest.TestCase):
    def test_snapshot_has_two_public_notices_with_sources(self):
        snap = awards.snapshot()
        ids = {a["id"] for a in snap["awards"]}
        self.assertIn("guli", ids)
        self.assertIn("tianjiabing", ids)
        for a in snap["awards"]:
            self.assertTrue(a["url"].startswith("https://xsc.zjnu.edu.cn/"))
            self.assertEqual(a["year"], "2026")

    def test_graduate_signed_rank_top30_is_maybe_for_tianjiabing(self):
        r = awards.evaluate({"isNormal": True, "grade": "graduate",
                             "rankTop30": "yes", "discipline": "no", "signed": "yes"})
        by = {a["id"]: a for a in r["awards"]}
        self.assertEqual(by["tianjiabing"]["verdict"], "maybe")
        self.assertEqual(by["tianjiabing"]["unmetCount"], 0)

    def test_undergrad_grade2_does_not_meet_tianjiabing(self):
        r = awards.evaluate({"isNormal": True, "grade": "2", "rankTop30": "yes",
                             "discipline": "no", "signed": "unknown"})
        by = {a["id"]: a for a in r["awards"]}
        self.assertEqual(by["tianjiabing"]["verdict"], "unmet")

    def test_non_normal_student_not_eligible_for_guli(self):
        r = awards.evaluate({"isNormal": False, "grade": "2", "rankTop30": "yes",
                             "discipline": "no"})
        by = {a["id"]: a for a in r["awards"]}
        self.assertEqual(by["guli"]["verdict"], "unmet")

    def test_missing_rank_is_pending_not_unmet(self):
        r = awards.evaluate({"isNormal": True, "grade": "3", "discipline": "no"})
        by = {a["id"]: a for a in r["awards"]}
        self.assertEqual(by["guli"]["verdict"], "pending")


    def test_top10_alternative_and_shortfall(self):
        p = {"fullTime": True, "moral": True, "clear": True, "repeat": True, "firstPrizes": "1"}

        def result(**extra):
            return next(a for a in awards.evaluate({**p, **extra})["awards"] if a["id"] == "top10")

        self.assertEqual(result()["verdict"], "pending")
        self.assertEqual(result(exceptional=True)["verdict"], "maybe")
        self.assertEqual(result(exceptional=False)["verdict"], "unmet")
        self.assertIn("还差 1 次", result(exceptional=False)["checks"][-1]["note"])
        self.assertEqual(result(firstPrizes="2", clear=False)["verdict"], "unmet")

    def test_graduate_must_be_normal_major(self):
        r = awards.evaluate({"grade":"graduate","signed":"yes","rankTop30":"yes","isNormal":False})
        self.assertEqual(next(a for a in r["awards"] if a["id"] == "tianjiabing")["verdict"], "unmet")

    def test_guli_first_year_exception_not_subject_to_rank(self):
        r = awards.evaluate({"grade":"1","isNormal":True,"fromGuli":True,"service":True,"discipline":"no"})
        self.assertEqual(next(a for a in r["awards"] if a["id"] == "guli")["verdict"], "maybe")


class AffairsStore(unittest.TestCase):
    def test_parse_extracts_article_links(self):
        page = ('<a href="/2026/1110/c3506a593603/page.htm" title="x">关于2026-2027学年学院心理辅导站优秀心理活动立项的公示</a>'
                '<a href="/main.htm">首页</a>')
        rows = affairs._parse(page)
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]["url"].startswith("https://xsc.zjnu.edu.cn/2026/1110/"))

    def test_public_response_contains_no_personal_history_even_on_cache_hit(self):
        from unittest.mock import patch
        store = affairs.AffairsStore()
        with patch.object(affairs, "_get", return_value=""):
            first = store.list()
            cached = store.list()
        self.assertTrue(cached["fromCache"])
        self.assertEqual(first["personalHours"], cached["personalHours"])
        self.assertNotIn("reported", first["personalHours"])
        self.assertIn("mental", cached)

    def test_allowed_host_only(self):
        with self.assertRaises(affairs.AffairsError):
            affairs._get("https://evil.example.com/x", 1e18)



class PersonalConnector(unittest.TestCase):
    def test_catalog_lists_known_student_affairs_apps(self):
        from jwxt.web import affairs_personal
        s = affairs_personal.PersonalStore()
        from unittest.mock import patch
        with patch.object(affairs_personal.requests, "Session") as session:
            session.return_value.get.return_value.json.return_value = {"searchResult": []}
            c = s.catalog()
        self.assertEqual(c["state"], "ok")
        keys = {a["key"] for a in c["apps"]}
        for k in ("psych_activity", "award", "honor", "evaluation"):
            self.assertIn(k, keys)

    def test_read_all_without_session_is_need_login(self):
        from jwxt.web import affairs_personal
        s = affairs_personal.PersonalStore()
        r = s.read_all()
        self.assertEqual(r["state"], "need_login")
        self.assertEqual(r["items"]["psychHours"]["state"], "need_login")
        # 不得在未登录时编造任何数值
        self.assertEqual(r["items"]["psychHours"]["data"], [])

if __name__ == "__main__":
    unittest.main()
