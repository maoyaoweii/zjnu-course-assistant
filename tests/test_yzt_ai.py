import unittest

from jwxt.web.yzt_ai import YztAiCatalog


class YztAiCatalogTests(unittest.TestCase):
    def test_catalog_flattens_and_dedupes(self):
        def fake():
            return {
                "1834229868573769730": {"result": {"records": [
                    {"applicationName": "浙师AI辅导员", "applicationUrl": "https://ailion.zjnu.edu.cn/chatdeepseek/x"},
                    {"applicationName": "浙师AI助手", "applicationUrl": "https://chatbot.zjnu.edu.cn/chat/y"},
                ]}},
                "1701167225341341698": {"result": {"records": [
                    {"applicationName": "浙师AI辅导员", "applicationUrl": "https://ailion.zjnu.edu.cn/chatdeepseek/x"},
                    {"applicationName": "学工系统", "applicationUrl": "https://xsfw.zjnu.edu.cn"},
                ]}},
                "1657922938726289410": {"result": {"records": []}},
            }

        out = YztAiCatalog(ttl=0, fetch=fake).catalog()
        self.assertEqual(out["state"], "ok")
        names = [a["name"] for a in out["apps"]]
        self.assertEqual(names.count("浙师AI辅导员"), 1)
        self.assertEqual(out["total"], 3)
        self.assertEqual(out["apps"][0]["url"], "https://ailion.zjnu.edu.cn/chatdeepseek/x")

    def test_error_state(self):
        def bad():
            raise RuntimeError("down")

        out = YztAiCatalog(fetch=bad).catalog()
        self.assertEqual(out["state"], "error")


if __name__ == "__main__":
    unittest.main()
