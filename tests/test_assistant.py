import unittest

from jwxt.web import assistant


class AssistantTests(unittest.TestCase):
    def test_awards_question(self):
        r = assistant.answer("评奖学金要什么条件")
        self.assertIn("古丽", r["reply"])
        self.assertTrue(any(a["tab"] == "awards" for a in r["actions"]))

    def test_academic_without_login(self):
        r = assistant.answer("我的绩点", authed=False)
        self.assertIn("登录", r["reply"])

    def test_catalog_search(self):
        cat = {"apps": [{"id": "1", "name": "学生请假", "description": "请假申请", "categories": ["学工系统"]}]}
        r = assistant.answer("请假在哪办", catalog=cat)
        self.assertIn("学生请假", r["reply"])

    def test_fallback(self):
        r = assistant.answer("你好", catalog={"apps": [{"id": "1", "name": "无关应用", "description": ""}]})
        self.assertIn("能回答", r["reply"])


if __name__ == "__main__":
    unittest.main()
