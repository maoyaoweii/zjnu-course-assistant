"""Network-free tests for the public campus notices adapter."""

import unittest
from unittest.mock import MagicMock, patch

import requests

from jwxt.web import campus_source as src


SITE = "https://wdxy.zjnu.edu.cn"
URL = SITE + "/2026/1008/c11607a590933/page.htm"
BASE = "/_upload/article/files/ab/12/"
ENTRY = {"title": "2027届本科生毕业设计导师安排", "date": "2026-10-09", "url": URL}


class CampusSourceTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(src._POLICIES, clear=True))
        self.enterContext(patch.dict(src._NEXT, clear=True))

    def test_real_formats_sort_depin_prefer_full_title(self):
        listing = f"""
        <li><a href="/2020/0528/c11607a222/page.htm">往期通知</a><span>2020-05-28</span></li>
        <li><a href="{URL}" title="{ENTRY['title']}">本科生...</a> 2026-10-09</li>
        <li><a href="/2026/1125/c11607a24/page.htm">学生录取名单</a></li>
        <li><a href="/2026/1125/c123a24/page.htm">其他学院</a></li>
        <li><a href="/2026/1125/c11607a45/page.htm">教师教学创新大赛</a></li>
        <a href="https://example.net/2026/1125/c11607a45/page.htm">校外</a>"""
        with patch.object(src, "_fetch", return_value=listing):
            rows = src.discover("wdxy")
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0], ENTRY)

    def test_four_columns(self):
        paths = {"jwc": "/2026/1223/c4331a596759/page.htm", "xkgl": "/2026/1211/c4294a595981/page.htm",
                 "info": "/2025/0922/c12066a527916/page.htm", "wdxy": "/2026/1008/c11607a590933/page.htm"}
        for key, path in paths.items():
            with self.subTest(key=key), patch.object(src, "_fetch", return_value=f'<a href="{path}">公开通知</a>'):
                self.assertTrue(src.discover(key)[0]["url"].endswith(path))

    def test_extract_nested_names_and_safe_links(self):
        html = f"""
        <h1>2027届本科生开题通知</h1><div>发布时间：2026-11-25&nbsp;浏览次数：1234</div>
        <div class="wp_articlecontent">
        <p>下周交<span>开题报告</span>。</p><p>面试时间：2026年12月2日</p>
        <a href="{BASE}template.docx"><img src="/image.gif">附件4：<b>开题报告</b>.docx</a>
        <a href="{BASE}old.zip">附件3：2026 届模板.zip</a>
        <a href="{BASE}people.xls">导师安排汇总表.xls</a>
        <a href="{BASE}payload.exe">不安全文件.pdf</a>
        <a href="https://example.org{BASE}external.doc">校外.doc</a>
        <script>alert("do not index");</script></div>
        <footer>页脚</footer>"""
        with patch.object(src, "_fetch", return_value=html):
            row = src.detail("wdxy", ENTRY)
        self.assertFalse(row["restricted"])
        self.assertEqual(row["date"], "2026-11-25")
        self.assertEqual(row["title"], "2027届本科生开题通知")
        self.assertIn("下周交开题报告。", row["text"])
        self.assertNotIn("页脚", row["text"])
        self.assertNotIn("alert", row["text"])
        self.assertNotIn("2026 届模板", row["text"])
        self.assertEqual(row["files"], [{"name": "附件4：开题报告.docx", "url": SITE + BASE + "template.docx"}])

    def test_redacts_contacts_and_sensitive_data(self):
        html = """<article><p>2026-2027 学年报名</p><p>学号：999999999999</p>
        <p>电话 0579-88889999、手机 136 1234 5555 邮箱 student@example.org</p>
        <p>其他 88888888888888888X</p><p>报名名单 张某</p></article>"""
        with patch.object(src, "_fetch", return_value=html):
            row = src.detail("wdxy", ENTRY)
        self.assertIn("2026-2027", row["text"])
        self.assertNotRegex(row["text"], "0579|136 |@|8888|9999|张某")

    def test_login_redirect_or_campus_only(self):
        for html in [None, '<input type="password">', '<b>该信息仅允许校内地址访问</b>',
                     '<article><table><tr><td>姓名</td><td>学号</td></tr><tr><td>某某</td></tr></table></article>']:
            with self.subTest(html=html), patch.object(src, "_fetch", return_value=html):
                row = src.detail("wdxy", ENTRY)
                self.assertTrue(row["restricted"])
                self.assertEqual((row["files"], row["text"]), ([], ""))

    def test_rejects_unrelated_urls_before_any_request(self):
        with patch.object(src, "_fetch") as fetch:
            for url in [URL + "?ticket=private", URL.replace("https:", "http:"), SITE + BASE + "bad.zip",
                        URL.replace(".cn/", ".cn.other/"), URL.replace(".cn/", ".cn:8080/"), "/login"]:
                with self.subTest(url=url), self.assertRaises(ValueError):
                    src.detail("wdxy", {**ENTRY, "url": url})
            with self.assertRaises(ValueError):
                src.discover("not-a-source")
            fetch.assert_not_called()

    def test_failed_markup_is_not_an_empty_success(self):
        with patch.object(src, "_fetch", return_value="<h1>维护中</h1>"):
            with self.assertRaises(RuntimeError):
                src.discover("jwc")
            with self.assertRaises(RuntimeError):
                src.detail("wdxy", ENTRY)

    def test_robots_denial_is_cached(self):
        with patch.object(src, "_read", return_value="User-agent: *\nDisallow: /2026/*") as get:
            for _ in range(2):
                with self.assertRaisesRegex(RuntimeError, "不允许"):
                    src.detail("wdxy", ENTRY)
            get.assert_called_once_with(SITE + "/robots.txt", robots=True)

    def test_isolated_http_no_redirects_or_attachments(self):
        with patch.object(src.requests, "Session") as constructor:
            session = constructor.return_value.__enter__.return_value
            reply = MagicMock(url=URL, status_code=302, headers={"Location": "https://example.org/"})
            session.get.return_value.__enter__.return_value = reply
            self.assertIsNone(src._read(URL))
            self.assertFalse(session.trust_env)
            self.assertFalse(session.get.call_args.kwargs["allow_redirects"])
            self.assertTrue(session.get.call_args.kwargs["verify"])
            self.assertEqual(session.get.call_count, 1)
            reply.status_code = 200
            for headers in ({"Content-Type": "application/pdf"},
                            {"Content-Type": "text/html", "Content-Length": str(src._MAX_BYTES + 1)}):
                reply.headers = headers
                with self.assertRaises(RuntimeError):
                    src._read(URL)
            reply.iter_content.assert_not_called()
            reply.headers = {"Content-Type": "text/html; charset=UTF-8"}
            reply.iter_content.return_value = ["中文".encode()]
            self.assertEqual(src._read(URL), "中文")
            session.get.side_effect = requests.Timeout("hidden network data")
            with self.assertRaisesRegex(RuntimeError, "暂时无法连接"):
                src._read(URL)


if __name__ == "__main__":
    unittest.main()
