import unittest

from jwxt.web.cas_client import CasClient, _extract_reauth_params, _parse_reauth_tabs


class ReauthParsingTests(unittest.TestCase):
    def test_extract_params_picks_block_with_target_keys(self):
        html = (
            '<script>var reAuthParams = {color:"#FF7D00", _jar:{map:{},file:null}};</script>'
            '<script>var reAuthParams = {"reAuthType":"3","isMultifactor":"true",'
            '"service":"https://ehall.zjnu.edu.cn/new/indexzjnu.html",'
            '"reAuthUserId":"2024xxxx","pwdEncryptSalt":"abc"};</script>'
        )
        p = _extract_reauth_params(html)
        self.assertEqual(p.get("reAuthType"), "3")
        self.assertEqual(p.get("reAuthUserId"), "2024xxxx")
        self.assertEqual(p.get("service"), "https://ehall.zjnu.edu.cn/new/indexzjnu.html")

    def test_parse_reauth_tabs(self):
        html = ('<div class="reauth-tab-item" data-type="3" data-name="短信验证码"></div>'
                '<div class="reauth-tab-item" data-type="11" data-name="邮箱验证码"></div>')
        tabs = _parse_reauth_tabs(html)
        self.assertEqual([t["id"] for t in tabs], [3, 11])
        self.assertEqual(tabs[0]["name"], "短信验证码")

    def test_verify_without_reauth_context(self):
        c = CasClient()
        r = c.verify_code("123456")
        self.assertEqual(r["state"], "error")


if __name__ == "__main__":
    unittest.main()
