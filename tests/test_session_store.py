import tempfile
import unittest
from pathlib import Path

from requests.cookies import RequestsCookieJar

from jwxt.web.session_store import SessionStore


class SessionStoreTests(unittest.TestCase):
    def test_set_get_clear(self):
        with tempfile.TemporaryDirectory() as d:
            st = SessionStore(Path(d) / "sessions.json")
            st.set("jwxt", {"cookies": [{"name": "a", "value": "1"}]})
            self.assertEqual(st.get("jwxt")["cookies"][0]["name"], "a")
            st.clear("jwxt")
            self.assertIsNone(st.get("jwxt"))

    def test_cookie_roundtrip(self):
        jar = RequestsCookieJar()
        jar.set("JSESSIONID", "abc", domain="jwxt.zjnu.edu.cn", path="/")
        dumped = SessionStore.dump_cookies(jar)
        self.assertEqual(dumped[0]["name"], "JSESSIONID")
        jar2 = RequestsCookieJar()
        SessionStore.restore_cookies(jar2, dumped)
        self.assertEqual(jar2.get("JSESSIONID"), "abc")


if __name__ == "__main__":
    unittest.main()
