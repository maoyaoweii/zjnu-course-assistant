"""Offline public-list and catalog tests. All identifiers are synthetic."""
from io import BytesIO
from unittest import TestCase, mock
import zipfile

from jwxt.web import affairs, award_lookup as lookup
from jwxt.web.ehall_catalog import EhallCatalog

URL = lookup.SITE + "/2026/1026/c3508a592349/page.htm"
SHEET = lookup.SITE + "/_upload/article/files/ab/03/123/test.xlsx"
NUMBER = "100000000123"


def feed(title="奖学金拟获奖名单公示"):
    return {"honors": {"items": [{"url": URL, "title": title}]}}


def workbook(sheet):
    data = BytesIO()
    with zipfile.ZipFile(data, "w") as z:
        z.writestr("xl/sharedStrings.xml", "<sst><si><t>" + NUMBER + "</t></si></sst>")
        z.writestr("xl/worksheets/sheet1.xml",
                   '<worksheet xmlns="urn:sample"><sheetData><row>' + sheet + "</row></sheetData></worksheet>")
    return data.getvalue()


class AwardLookupTests(TestCase):
    def test_html_exact_match_drops_roster(self):
        fetch = mock.Mock(return_value=("<table><tr><td>Private name</td><td><b>" + NUMBER +
                                        "</b></td></tr></table>").encode())
        result = lookup.lookup(NUMBER, feed("先进个人名单公示"), fetch)
        self.assertEqual(result["items"][0]["state"], "match")
        self.assertNotIn("Private", str(result))
        self.assertNotIn(NUMBER, str(result))
        self.assertEqual(fetch.call_args.args[0], URL)

    def test_no_substrings_or_mask_guesses(self):
        self.assertEqual(lookup.compare([["0000" + NUMBER, "1000***23"]], NUMBER), "manual")
        self.assertEqual(lookup.compare([["100000000124"]], NUMBER), "unmatched")
        self.assertEqual(lookup.compare([[NUMBER + ".0"]], NUMBER), "match")
        self.assertRaises(ValueError, lookup.lookup, "fixture", feed())

    def test_reads_student_number_in_three_spreadsheet_encodings(self):
        for cell in ('<c t="s"><v>0</v></c>', '<c t="inlineStr"><is><t>' + NUMBER + '</t></is></c>',
                     '<c><v>' + NUMBER + '</v></c>'):
            fetch = mock.Mock(side_effect=[('<a href="' + SHEET + '">附件</a>').encode(), workbook(cell)])
            self.assertEqual(lookup.lookup(NUMBER, feed(), fetch)["items"][0]["state"], "match")
            self.assertEqual(fetch.call_args.args[0], SHEET)
        formula = workbook("<c><f>1+2</f><v>" + NUMBER + "</v></c>")
        self.assertEqual(lookup.compare(lookup.sheet_rows(formula), NUMBER), "manual")

    def test_only_trusted_public_links_and_award_announcements(self):
        fetch = mock.Mock(return_value=b'<a href="https://elsewhere.example/1.xlsx">X</a>')
        self.assertEqual(lookup.lookup(NUMBER, feed(), fetch)["items"][0]["state"], "manual")
        self.assertEqual(lookup.lookup(NUMBER, feed("奖学金申报通知"), fetch)["items"], [])
        self.assertEqual(fetch.call_count, 1)
        with self.assertRaises(ValueError):
            lookup.download("https://example.org/2026/1111/c3508a9/page.htm", 1e18)

    def test_corrupt_attachment_not_reported_as_a_miss(self):
        fetch = mock.Mock(side_effect=[('<a href="' + SHEET + '">附件</a>').encode(), b"invalid"])
        self.assertEqual(lookup.lookup(NUMBER, feed(), fetch)["items"][0]["state"], "unavailable")

    def test_same_url_deduplicated_and_cap_at_ten(self):
        group = feed()
        for i in range(15):
            group["honors"]["items"].append({"url": URL.replace("592349", str(i)), "title": "奖学金名单公示"})
        group["awards"] = group["honors"]
        fetch = mock.Mock(return_value=b"")
        self.assertEqual(len(lookup.lookup(NUMBER, group, fetch)["items"]), 10)
        self.assertEqual(fetch.call_count, 10)


class DirectoryTests(TestCase):
    def test_catalog_deduplicates_and_keeps_last_good_on_failure(self):
        row = {"appId": "7394603407121063", "appName": "奖学金", "opening": False,
               "categoryList": [None, {"categoryName": "学工"}]}
        catalog = EhallCatalog(fetch=mock.Mock(side_effect=[{"searchResult": [None, row, row]}, {}, RuntimeError()]))
        first = catalog.catalog()
        self.assertEqual(first["total"], 1)
        self.assertTrue(first["apps"][0]["closed"])
        self.assertTrue(catalog.catalog(True)["stale"])
        self.assertEqual(catalog.catalog(True)["apps"], first["apps"])

    def test_public_notices_keep_other_columns_and_full_titles(self):
        store = affairs.AffairsStore()
        good = '<a title="完整的评优公告" href="' + URL + '"><span>完整…</span></a>'
        with mock.patch.object(affairs, "_get", side_effect=[good, good, good, good, good, affairs.AffairsError()]):
            before = store.list()
            after = store.list(True)
        self.assertEqual(before["groups"]["honors"]["items"][0]["title"], "完整的评优公告")
        self.assertTrue(after["groups"]["honors"]["stale"])
        self.assertFalse(after["groups"]["awards"]["stale"])
        self.assertEqual(after["groups"]["honors"]["items"], before["groups"]["honors"]["items"])


class CurrentAccountTests(TestCase):
    def test_cached_student_data_not_shared_when_switching_accounts(self):
        import threading
        from jwxt.web.term import TermMixin
        service = TermMixin()
        service.lock = threading.RLock()
        service._require_auth = mock.Mock()
        service.mod = mock.Mock(STUDENT_NUMBER=NUMBER)
        service.mod.published_term_label.return_value = ("2026", "1")
        service._term_request = mock.Mock(side_effect=[
            {"xsxx": {"XH": NUMBER, "JGMC": "测试学院", "ZYMC": "甲专业"}},
            {"xsxx": {"XH": "100000000124", "XYMC": "第二学院", "ZYMC": "乙专业"}}])
        self.assertEqual(service.fetch_student_info()["college"], "测试学院")
        self.assertEqual(service.fetch_student_info()["major"], "甲专业")
        service.mod.STUDENT_NUMBER = "100000000124"
        self.assertEqual(service.fetch_student_info()["major"], "乙专业")
        self.assertEqual(service._term_request.call_count, 2)

    def test_guest_and_user_supplied_ids_cannot_lookup(self):
        from urllib.parse import urlparse
        from jwxt.web import server
        handler = mock.Mock()
        with mock.patch.object(server.core, "is_authenticated", False), mock.patch.object(server.AFFAIRS, "list") as listing:
            for payload, code in (({}, 401), ({"number": NUMBER}, 400)):
                handler._read_json.return_value = payload
                server.RequestHandler._handle_api_post(handler, urlparse("/api/awards/mine"))
                self.assertEqual(handler._write_json.call_args.args[-1], code)
            listing.assert_not_called()

    def test_account_change_discards_lookup(self):
        from urllib.parse import urlparse
        from jwxt.web import server
        handler = mock.Mock()
        handler._read_json.return_value = {}
        def changed(*args):
            server.core.STUDENT_NUMBER = "100000000124"
            return {"items": [{"state": "match"}]}
        with mock.patch.object(server.core, "is_authenticated", True), \
                mock.patch.object(server.core, "STUDENT_NUMBER", NUMBER), \
                mock.patch.object(server.AFFAIRS, "list", return_value={"groups": feed(), "warning": ""}), \
                mock.patch.object(server.award_lookup, "lookup", side_effect=changed):
            server.RequestHandler._handle_api_post(handler, urlparse("/api/awards/mine"))
            self.assertEqual(handler._write_json.call_args.args[-1], 409)
            self.assertNotIn("items", handler._write_json.call_args.args[0])
