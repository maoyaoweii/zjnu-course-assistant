"""Compare public XSC award lists with the current account locally. Never return roster rows."""
from html.parser import HTMLParser
from io import BytesIO
import re
import time
import zipfile
import xml.etree.ElementTree as ET
from urllib.parse import urljoin

import requests

SITE = "https://xsc.zjnu.edu.cn"
ARTICLE = re.compile(r"https://xsc\.zjnu\.edu\.cn/20\d{2}/\d{4}/c350[89]a\d+/page\.htm")
SHEET = re.compile(r"https://xsc\.zjnu\.edu\.cn/_upload/article/files/(?:[\w-]+/){1,6}[\w.-]+\.xlsx", re.I | re.ASCII)
MAX_FILE = 4 * 1024 * 1024


def download(url, deadline):
    if not (ARTICLE.fullmatch(url) or SHEET.fullmatch(url)):
        raise ValueError("Unsupported public source")
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError()
    with requests.Session() as session:
        session.trust_env = False
        with session.get(url, stream=True, allow_redirects=False,
                         timeout=(min(3, remaining), min(5, remaining))) as r:
            if r.status_code != 200:
                raise ValueError("Source unavailable")
            content = bytearray()
            for block in r.iter_content(64 * 1024):
                if len(content) + len(block) > MAX_FILE or time.monotonic() > deadline:
                    raise ValueError("Attachment size or time limit")
                content.extend(block)
            return bytes(content)


class Notice(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.rows = []
        self.row = self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            url = urljoin(SITE, dict(attrs).get("href") or "")
            if SHEET.fullmatch(url) and url not in self.links:
                self.links.append(url)
        if tag == "tr":
            self.row = []
        if tag in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append("".join(self.cell).strip())
            self.cell = None
        if tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = self.cell = None


def read_xml(z, path):
    raw = z.read(path)
    if len(raw) > 12 * 1024 * 1024 or b"<!DOCTYPE" in raw.upper() or b"\x00" in raw:
        raise ValueError("Unsupported XML")
    return ET.fromstring(raw)


def sheet_rows(content):
    """Only inspect cells, with no formulas, external resources or disk extraction."""
    with zipfile.ZipFile(BytesIO(content)) as z:
        entries = z.infolist()
        if len(entries) > 400 or sum(i.file_size for i in entries) > 24 * 1024 * 1024:
            raise ValueError("Workbook too large")
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = read_xml(z, "xl/sharedStrings.xml")
            shared = ["".join(t.text or "" for t in si.findall(".//{*}t")) for si in root.findall("{*}si")]
        for path in z.namelist():
            if not re.fullmatch(r"xl/worksheets/sheet[0-9]+\.xml", path):
                continue
            for row in read_xml(z, path).findall(".//{*}row"):
                cells = []
                for cell in row.findall("{*}c"):
                    value = cell.findtext("{*}v", "")
                    if cell.find("{*}f") is not None:
                        value = ""
                    elif cell.get("t") == "s" and value.isdigit() and int(value) < len(shared):
                        value = shared[int(value)]
                    elif cell.get("t") == "inlineStr":
                        value = "".join(t.text or "" for t in cell.findall(".//{*}t"))
                    cells.append(value.strip())
                yield cells


def compare(rows, account):
    comparable = False
    for row in rows:
        for text in row:
            if not re.fullmatch(r"[0-9]{%d}(?:\.0+)?" % len(account), text):
                continue
            comparable = True
            if text.split(".", 1)[0] == account:
                return "match"
    return "unmatched" if comparable else "manual"


def lookup(account, groups, fetch=download):
    if not re.fullmatch(r"[0-9]{8,16}", str(account)):
        raise ValueError("当前教务账号没有可用于精确核对的学号。")
    account = str(account)
    candidates = {}
    for key in ("honors", "awards"):
        for item in groups.get(key, {}).get("items", []):
            url, name = item.get("url", ""), item.get("title", "")
            if (ARTICLE.fullmatch(url) and re.search("奖学金|荣誉称号|优秀学生|三好学生|十佳学子|先进个人|优秀毕业生|优秀学生干部", name)
                    and re.search("公示|结果|名单", name)):
                candidates[url] = name
    results = []
    deadline = time.monotonic() + 18
    for url in sorted(candidates, reverse=True)[:10]:
        status = "manual"
        try:
            page = Notice()
            page.feed(fetch(url, deadline).decode("utf-8", "replace"))
            outcomes = [compare(page.rows, account)]
            for link in page.links[:3]:
                if "match" in outcomes:
                    break
                outcomes.append(compare(sheet_rows(fetch(link, deadline)), account))
            if "match" in outcomes:
                status = "match"
            elif "unmatched" in outcomes:
                status = "unmatched"
        except (ValueError, OSError, requests.RequestException, zipfile.BadZipFile, ET.ParseError,
                RuntimeError, KeyError, NotImplementedError):
            status = "unavailable"
        results.append({"title": candidates[url], "url": url, "state": status})
    return {"items": results, "checkedAt": int(time.time())}
