import unittest

from jwxt.web.ehall_catalog import EhallCatalog


class EhallCatalogTests(unittest.TestCase):
    def test_catalog_normalizes_and_marks_native(self):
        def fake():
            return {"searchResult": [
                {"appId": "5178013568502682", "appName": "成绩查询", "description": "x",
                 "categoryList": [{"categoryName": "教务处"}], "middleIcon": "http://x/icon.png"},
                {"appId": "1", "appName": "无关应用", "description": "",
                 "categoryList": [{"categoryName": "学工系统"}]},
            ]}

        c = EhallCatalog(ttl=0, fetch=fake)
        out = c.catalog()
        self.assertEqual(out["state"], "ok")
        self.assertEqual(out["total"], 2)
        first = out["apps"][0]
        self.assertEqual(first["native"]["tab"], "grades")
        self.assertEqual(first["url"], "https://ehall.zjnu.edu.cn/appShow?appId=5178013568502682")
        self.assertIsNone(out["apps"][1]["native"])
        cats = {x["name"]: x["count"] for x in out["categories"]}
        self.assertEqual(cats["教务处"], 1)

    def test_error_state_when_fetch_fails(self):
        def bad():
            raise RuntimeError("down")

        out = EhallCatalog(fetch=bad).catalog()
        self.assertEqual(out["state"], "error")
        self.assertEqual(out["total"], 0)

    def test_cache_serves_stale_on_error(self):
        calls = {"n": 0}

        def flaky():
            calls["n"] += 1
            if calls["n"] == 1:
                return {"searchResult": [{"appId": "1", "appName": "a"}]}
            raise RuntimeError("down")

        c = EhallCatalog(ttl=0, fetch=flaky)
        first = c.catalog()
        self.assertEqual(first["total"], 1)
        second = c.catalog()
        self.assertTrue(second.get("stale"))
        self.assertEqual(second["total"], 1)


if __name__ == "__main__":
    unittest.main()
