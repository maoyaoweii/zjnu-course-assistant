"""Self-contained handbook fixtures. Never contacts the university."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import requests

from jwxt.web import handbook as hb


BASE = "https://jwc.zjnu.edu.cn"
LATEST = BASE + "/2026/1211/c4294a595981/page.htm"
OLDER = BASE + "/2026/0529/c4294a555443/page.htm"
PDF_A = BASE + "/_upload/article/files/ab/12/abc123/current.pdf"
PDF_B = BASE + "/_upload/article/files/de/12/abc123/older.pdf"
BLOB = b"%PDF-1.7\ncurrent\n%%EOF\n"
HISTORY = b"%PDF-1.4\nolder\n%%EOF"
INDEX = """
<ul>
<li><a href="/2026/0915/c4294a581463/page.htm">2026-2027学年第一学期新生选课指导手册</a></li>
<li><a href="/2026/0529/c4294a555443/page.htm"><b>2026－2027学年第一学期选课手册</b></a></li>
<li><a href="/2026/1111/c4294a588000/page.htm">2026-2027学年第二学期选课手册</a></li>
<li><a href="https://jwc.zjnu.edu.cn/2026/1211/c4294a595981/page.htm"
 title="2026-2027 学年第二学期选课手册">手册</a></li>
<li><a href="/2026/1209/c4294a595785/page.htm">2026-2027学年第2学期考核通知</a></li>
</ul>""".encode()
ARTICLE = (
    f'<a href="{PDF_B}">2026-2027学年第1学期选课手册.pdf</a>'
    f'<a href="{PDF_A}">2026-2027 学年第2学期选课手册.pdf&nbsp;</a>'
).encode()


class Reply:
    def __init__(self, url, data, status=200, headers=None):
        self.url = url
        self.data = data
        self.status_code = status
        self.headers = headers or {}

    def iter_content(self, chunk_size):
        for offset in range(0, len(self.data), chunk_size):
            yield self.data[offset:offset+chunk_size]

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


class HandbookTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = hb.HandbookStore(self.root)
        self.pages = {
            hb._LIST: INDEX,
            LATEST: ARTICLE,
            OLDER: f'<a href="{PDF_B}"></a>'.encode(),
            PDF_A: BLOB,
            PDF_B: HISTORY,
        }
        self.calls = []

        def request(session, url, **kwargs):
            self.assertFalse(session.trust_env)
            self.assertFalse(session.cookies)
            self.assertFalse(session.auth)
            self.assertNotIn("Cookie", kwargs.get("headers", {}))
            self.assertNotIn("Authorization", kwargs.get("headers", {}))
            self.assertTrue(kwargs["verify"])
            self.assertTrue(kwargs["stream"])
            self.assertFalse(kwargs["allow_redirects"])
            self.assertLessEqual(max(kwargs["timeout"]), 6)
            self.calls.append(url)
            page = self.pages[url]
            if isinstance(page, Exception):
                raise page
            if isinstance(page, Reply):
                return page
            return Reply(url, page)
        self.enterContext(patch.object(requests.Session, "get", autospec=True, side_effect=request))

    def test_current_term_and_latest_revision_are_cached_without_login(self):
        result = self.store.list()
        self.assertFalse(result["stale"])
        self.assertEqual(result["latestId"], "595981")
        self.assertEqual([row["id"] for row in result["items"]], ["595981", "555443"])
        new, old = result["items"]
        self.assertEqual(new, dict(id="595981", title="2026-2027学年第二学期选课手册",
                                   year="2026", term="2", published="2026-12-11",
                                   url=LATEST, pdfUrl=PDF_A, cached=True, size=len(BLOB)))
        self.assertEqual((old["cached"], old["size"], old["pdfUrl"]), (False, 0, PDF_B))
        self.assertEqual(self.calls, [hb._LIST, LATEST, PDF_A, OLDER])
        self.calls.clear()
        self.assertEqual(self.store.get_pdf("595981"), BLOB)
        self.assertEqual(hb.HandbookStore(self.root).list(), result)
        self.assertEqual(self.calls, [])

    def test_history_downloads_only_when_requested(self):
        self.store.list()
        self.calls.clear()
        self.assertEqual(self.store.get_pdf("555443"), HISTORY)
        self.assertTrue(self.store.list()["items"][1]["cached"])
        self.assertEqual(hb.HandbookStore(self.root).get_pdf("555443"), HISTORY)
        self.assertEqual(self.calls, [PDF_B])

    def test_expired_cache_refresh_and_offline_fallback(self):
        before = self.store.list()
        self.pages[hb._LIST] = requests.ConnectionError("offline")
        self.calls.clear()
        with patch.object(hb.time, "time", return_value=before["updatedAt"] + hb._TTL + 1):
            result = hb.HandbookStore(self.root).list()
        self.assertTrue(result["stale"])
        self.assertTrue(result["notice"])
        self.assertEqual(result["items"], before["items"])
        self.assertEqual(result["updatedAt"], before["updatedAt"])
        self.assertEqual(self.calls, [hb._LIST, hb._LIST])
        self.assertEqual(self.store.get_pdf("595981"), BLOB)
        with self.assertRaises(hb.HandbookError):
            hb.HandbookStore(self.root / "new").list()

    def test_bad_pdf_on_refresh_does_not_destroy_the_good_copy(self):
        self.store.list()
        self.pages[PDF_A] = b"<html>not a PDF</html>"
        self.assertTrue(self.store.list(refresh=True)["stale"])
        self.assertEqual(self.store.get_pdf("595981"), BLOB)
        self.pages[PDF_A] = b"%PDF-1.7\nrevision\n%%EOF"
        self.assertFalse(self.store.list(refresh=True)["stale"])
        self.assertEqual(self.store.get_pdf("595981"), self.pages[PDF_A])

    def test_missing_attachment_retry_and_cache_deletion(self):
        self.pages[LATEST] = b"<html>try again</html>"
        failed = self.store.list()
        self.assertTrue(failed["stale"])
        self.assertFalse(failed["items"][0]["cached"])
        self.assertEqual(failed["items"][0]["pdfUrl"], "")
        self.pages[LATEST] = ARTICLE
        self.assertEqual(self.store.get_pdf("595981"), BLOB)
        self.store._index.unlink()
        self.assertEqual(self.store.list()["latestId"], "595981")

    def test_unknown_ids_and_path_injection_never_download(self):
        self.store.list()
        self.calls.clear()
        for value in (None, 595981, "", "999", "../595981", "595981.pdf", "５９５９８１",
                      "595981/../1", "0" * 13, "https://example.invalid/"):
            with self.subTest(value=value), self.assertRaises(hb.HandbookError):
                self.store.get_pdf(value)
        self.assertEqual(self.calls, [])

    def test_reject_untrusted_announcements_and_malformed_terms(self):
        for link in (LATEST.replace(BASE, "http://jwc.zjnu.edu.cn"),
                     LATEST.replace(BASE, BASE + ".example.invalid"),
                     LATEST.replace("c4294", "c1234"), LATEST + "?auth=x",
                     "//example.invalid/2026/1211/c4294a595981/page.htm"):
            with self.subTest(link=link), self.assertRaises(hb.HandbookError):
                hb._directory(f'<a href="{link}">2026-2027学年第2学期选课手册</a>'.encode())
        with self.assertRaises(hb.HandbookError):
            hb._directory(INDEX.replace(b"2027", b"2028"))

    def test_no_redirects_or_arbitrary_documents(self):
        self.pages[hb._LIST] = Reply(hb._LIST, INDEX, 302, {"Location": LATEST})
        with self.assertRaises(hb.HandbookError):
            self.store.list()
        self.assertEqual(self.calls, [hb._LIST])
        for target in ("file:///private.pdf", BASE + "/other.pdf", BASE + "/_upload/article/files/../secret.pdf",
                       PDF_A + "?id=1", PDF_A.replace(BASE, BASE + "@other.example")):
            with self.subTest(target=target), self.assertRaises(hb.HandbookError):
                hb._attachment({"url": LATEST, "year": "2026", "term": "2"},
                               f'<a href="{target}"></a>'.encode())

    def test_stream_limits_and_corrupt_pdf_are_rejected(self):
        with patch.object(hb, "_MAX_PDF", 36):
            for reply in (Reply(PDF_A, BLOB, headers={"Content-Length": "9999999"}),
                          Reply(PDF_A, BLOB, headers={"Content-Length": "30"}),
                          Reply(PDF_A, BLOB, headers={"Content-Encoding": "gzip"}),
                          Reply(PDF_A, b"%PDF-" + b"x" * 37 + b"%%EOF"),
                          Reply(PDF_A, b"%PDF-1.7\ntruncated"), Reply(PDF_A, b"error\n%%EOF")):
                self.pages[PDF_A] = reply
                with self.assertRaises(hb.HandbookError):
                    hb._fetch(PDF_A, hb.time.monotonic() + 5)
        self.calls.clear()
        with self.assertRaises(hb.HandbookError):
            hb._fetch(PDF_A, hb.time.monotonic() - 1)
        self.assertFalse(self.calls)

    def test_revalidate_cached_paths_and_repair_corruption(self):
        self.store.list()
        self.calls.clear()
        listing = json.loads(self.store._index.read_text())
        listing["items"][0]["pdfUrl"] = "http://untrusted.invalid/file.pdf"
        self.store._index.write_text(json.dumps(listing))
        self.assertEqual(self.store.get_pdf("595981"), BLOB)
        self.assertEqual(self.calls, [LATEST, PDF_A])
        self.calls.clear()
        (self.root / "handbook-595981.pdf").write_bytes(b"%PDF-1.7\nwrong\n%%EOF")
        self.assertEqual(self.store.get_pdf("595981"), BLOB)
        self.assertEqual(self.calls, [PDF_A])
        self.store._index.write_bytes(b"{")
        self.assertEqual(self.store.list()["latestId"], "595981")

