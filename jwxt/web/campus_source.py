"""Read only public ZJNU notice indexes and articles. Never use a JWXT session."""

import re
import threading
import time
from datetime import date
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import requests


SOURCES = {
    "jwc": {"name": "教务处 · 文件通知", "url": "https://jwc.zjnu.edu.cn/"},
    "xkgl": {"name": "教务处 · 选课管理", "url": "https://jwc.zjnu.edu.cn/xkgl/list.htm"},
    "wdxy": {"name": "物电学院 · 本科教学", "url": "https://wdxy.zjnu.edu.cn/tzgg_11607/list.htm"},
    "info": {"name": "信息技术中心 · 一卡通", "url": "https://info.zjnu.edu.cn/12066/list.htm"},
    "student": {"name": "物电学院 · 学工在线", "url": "https://wdxy.zjnu.edu.cn/xgzx/list.htm"},
    "talks": {"name": "物电学院 · 学术报告", "url": "https://wdxy.zjnu.edu.cn/xsbg/list.htm"},
    "research": {"name": "教务处 · 科研训练", "url": "https://jwc.zjnu.edu.cn/kyxl/list.htm"},
    "matches": {"name": "教务处 · A 类竞赛", "url": "https://jwc.zjnu.edu.cn/xkjs/list.htm"},
    "innovation": {"name": "教务处 · 双创教育", "url": "https://jwc.zjnu.edu.cn/cxhd/list.htm"},
}
# These are WebPlus column IDs. Only follow article paths on the original host.
_COLUMNS = {"jwc": "4331", "xkgl": "4294", "wdxy": "11607", "info": "12066",
            "student":"15486", "research":"4302", "matches":"4304", "innovation":"4306", "talks":"11681"}
_ARTICLE = re.compile(r"/(20[0-9]{2})/([0-9]{2})([0-9]{2})/c([0-9]{1,8})a[0-9]{1,12}/page\.htm")
_FILE = re.compile(r"/_upload/article/files/(?:[A-Za-z0-9_-]{1,64}/){1,6}"
                   r"[A-Za-z0-9_-]{1,128}\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|wps|et)", re.I)
_DATE = re.compile(r"(20[0-9]{2})[-/.年]([0-9]{1,2})[-/.月]([0-9]{1,2})")
_RESTRICTED = re.compile(r"仅(?:允许|限|供)?校内|校内(?:地址|网络|用户|IP)访问|并非校内地址|"
                         r"请先登录|统一身份认证登录|没有访问权限|无权访问", re.I)
_PRIVATE = re.compile(r"名单|名册|花名|成绩单|成绩表|汇总表|分组表|通讯录|导师分配表|"
                      r"学号.{0,8}姓名|姓名.{0,8}学号|个人信息|公示|[0-9０-９]{7}|@")
_FACULTY = re.compile(r"教改项目|教学改革项目|教研活动|教师教学|院长本科|教师专用|（教师）|教学大纲")
_CONTACT = re.compile(
    r"(?:身份证(?:号(?:码)?)?|学号|手机号?|电话|联系人|邮箱|微信|QQ号?|群号)\s*[:：]\s*[^。，,；;\n]+"
    r"|(?:\+?86[- ]?)?(?:[0-9０-９]{7,}[xX]?|1[3-9][0-9][ -]?[0-9]{4}[ -]?[0-9]{4}|0[0-9]{2,3}[ -][0-9]{7,8})"
    r"|[a-zA-Z0-9_.+-]{1,64}@[a-zA-Z0-9.-]+", re.I
)
_AGENT = "ZJNUCampusGuide"
_MAX_BYTES = 2 * 1024 * 1024
_POLICY_LOCK = threading.Lock()
_POLICIES = {}
_NEXT = {}


def _read(url, *, robots=False):
    """Fetch bounded UTF-8 text without following a redirect or downloading files."""
    deadline = time.monotonic() + 9
    try:
        with requests.Session() as session:
            session.trust_env = False  # No .netrc credentials or ambient proxies.
            headers = {"User-Agent": _AGENT + "/1.0", "Accept-Encoding": "identity"}
            with session.get(url, headers=headers, timeout=(3, 5), allow_redirects=False,
                             stream=True, verify=True) as reply:
                status = reply.status_code
                if robots and status in (404, 410):
                    return ""
                if not robots and (status in (401, 403) or 300 <= status < 400):
                    return None  # A campus-only article often redirects to page.psp.
                if reply.url != url or status != 200:
                    raise RuntimeError(f"官网返回 HTTP {status}，暂无法核对。")
                mime = reply.headers.get("Content-Type", "").partition(";")[0].strip().lower()
                if mime not in (("text/plain",) if robots else ("text/html", "application/xhtml+xml")):
                    raise RuntimeError("官网未返回预期的文本页面。")
                if reply.headers.get("Content-Encoding", "identity").lower() != "identity":
                    raise RuntimeError("官网页面编码暂不支持。")
                length = reply.headers.get("Content-Length")
                if length is not None and (not re.fullmatch(r"[0-9]{1,10}", length) or int(length) > _MAX_BYTES):
                    raise RuntimeError("官网页面大小异常。")
                data = bytearray()
                for chunk in reply.iter_content(16384):
                    if time.monotonic() > deadline or len(data) + len(chunk) > _MAX_BYTES:
                        raise RuntimeError("官网页面过大或读取超时。")
                    data.extend(chunk)
                if length is not None and len(data) != int(length):
                    raise RuntimeError("官网页面读取不完整。")
                return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise RuntimeError("官网页面文字编码异常。") from None
    except (requests.RequestException, OSError):
        raise RuntimeError("暂时无法连接学校官网，请检查网络后重试。") from None


def _fetch(url):
    # Called only after a listing URL or canonical article URL has been validated.
    host = urlsplit(url).netloc
    with _POLICY_LOCK:
        now = time.monotonic()
        expires, policy = _POLICIES.get(host, (0, None))
        if expires <= now:
            rules = _read(f"https://{host}/robots.txt", robots=True)
            if "<html" in rules.lower():
                raise RuntimeError("官网访问规则暂无法读取。")
            policy = RobotFileParser()
            try:
                policy.parse(rules.splitlines())
            except (ValueError, OverflowError):
                raise RuntimeError("官网访问规则暂无法解析。") from None
            _POLICIES[host] = time.monotonic() + 3600, policy
            _NEXT[host] = time.monotonic()
        if not policy.can_fetch(_AGENT, url):
            raise RuntimeError("官网访问规则不允许自动读取此栏目。")
        rate = policy.request_rate(_AGENT)
        delay = max(0.5, policy.crawl_delay(_AGENT) or 0,
                    rate.seconds / rate.requests if rate and rate.requests else 0)
        now = time.monotonic()
        wait = max(0, _NEXT.get(host, 0) - now)
        if wait > 5:
            raise RuntimeError("官网要求降低访问频率，请稍后再试。")
        _NEXT[host] = now + wait + delay
    if wait:
        time.sleep(wait)
    return _read(url)


def _link(key, raw, *, file=False):
    if key not in SOURCES or not isinstance(raw, str) or len(raw) > 512:
        return ""
    site = SOURCES[key]["url"]
    try:
        url = urlsplit(urljoin(site, raw.strip()))
    except ValueError:
        return ""
    if url.scheme != "https" or url.netloc != urlsplit(site).netloc or url.query or url.fragment:
        return ""
    match = (_FILE if file else _ARTICLE).fullmatch(url.path)
    if not match or (not file and match[4] != _COLUMNS[key]):
        return ""
    return url.geturl()


def _clean(value):
    return " ".join(value.replace("\u200b", "").split())


def _date(value):
    match = _DATE.search(value)
    if match:
        try:
            return date(*map(int, match.groups())).isoformat()
        except ValueError:
            pass
    return ""


def _has_roster(body):
    # Dropping just a table header would leave its data rows in the search index.
    return bool(re.search(r"(?:学号\s*姓名|姓名\s*学号|姓名\s*性别|姓名\s*联系方式|身份证号\s*姓名)", body))


class _Page(HTMLParser):
    """Read WebPlus anchor text, neighbouring publication dates and article paragraphs."""

    def __init__(self, html):
        super().__init__()
        self.links = []
        self.lines = []
        self.heading = []
        self.label = None
        self.body = []
        self.stack = []
        self.password = False
        self.meta = []
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag == "input" and (attr.get("type") or "").lower() == "password":
            self.password = True
        if tag in {"br", "p", "div", "li", "tr", "h1", "h2"}:
            self.lines.append("\n")
            self.body.append("\n")
        if tag in {"img", "input", "br", "meta", "link", "hr", "source", "wbr", "area",
                   "base", "col", "embed", "param", "track"}:
            return
        if len(self.stack) >= 128:
            raise RuntimeError("官网页面层级异常。")
        classes = (attr.get("class") or "").lower().split()
        if tag == "article" or any(c in classes for c in ("wp_articlecontent", "article-content", "articlecontent")):
            state = "article"
        elif tag in ("script", "style", "noscript", "template", "footer", "nav", "iframe", "form"):
            state = "skip"
        elif tag == "h1":
            state = "title"
        else:
            state = ""
        self.stack.append((tag, state))
        if tag == "a" and not self._inside("skip"):
            self.label = [attr.get("href"), attr.get("title") or "", [], len(self.lines)]
            self.links.append(self.label)

    def _inside(self, state):
        return any(value == state for _, value in self.stack)

    def handle_data(self, data):
        if self._inside("skip"):
            return
        self.lines.append(data)
        if self._inside("article"):
            # Attachment labels are indexed separately, after privacy and cohort checks.
            if not self.label or "/_upload/" not in (self.label[0] or ""):
                self.body.append(data)
        else:
            self.meta.append(data)
        if self._inside("title"):
            self.heading.append(data)
        if self.label is not None:
            self.label[2].append(data)
            self.label[3] = len(self.lines)

    def handle_endtag(self, tag):
        if tag == "a":
            self.label = None
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break


def discover(key):
    """Get recent student-facing links, sorted by publication date, excluding pinned noise."""
    if key not in SOURCES:
        raise ValueError("不支持的官网栏目。")
    html = _fetch(SOURCES[key]["url"])
    if not html:
        raise RuntimeError("该栏目暂时无法公开访问。")
    page = _Page(html)
    if page.password:
        raise RuntimeError("该栏目需要登录，请在学校官网查看。")
    by_url = {}
    for href, title, label, end in page.links:
        url = _link(key, href)
        title = _clean(title or "".join(label))
        if (not url or not 2 <= len(title) <= 220 or _PRIVATE.search(title)
                or _CONTACT.search(title) or _FACULTY.search(title)):
            continue
        # A pinned article may have been published one day after the URL was created.
        after = _clean("".join(page.lines[end:end+6]))[:32]
        published = _date(after) if _DATE.match(after) else ""
        by_url[url] = {"title": title, "url": url, "date": published}
    if not by_url:
        raise RuntimeError("未识别到公开的学生通知，栏目结构可能已变化。")
    return sorted(by_url.values(), key=lambda row: (row["date"], row["url"]), reverse=True)[:40]


def _attachments(key, page, title):
    rows = {}
    cohort = re.search(r"(20[0-9]{2})\s*届", title)
    for href, tip, label, _ in page.links:
        url = _link(key, href, file=True)
        name = _clean("".join(label)) or _clean(tip)
        if not name and key == "xkgl" and "选课手册" in title and url.lower().endswith(".pdf"):
            name = title + "（PDF）"
        if (not url or not 2 <= len(name) <= 200 or _PRIVATE.search(name)
                or _CONTACT.search(name) or _PRIVATE.search(tip) or _CONTACT.search(tip)):
            continue
        years = re.findall(r"(20[0-9]{2})\s*届", name + " " + tip)
        if cohort and any(year != cohort[1] for year in years):
            continue
        rows[url] = {"name": name, "url": url}
    return list(rows.values())[:24]


def detail(key, entry):
    """Resolve one discovered article. Restricted content is never indexed."""
    url = _link(key, entry.get("url"))
    title = _clean(entry.get("title", ""))
    if not url or not title or _PRIVATE.search(title) or _CONTACT.search(title):
        raise ValueError("仅支持当前栏目公开的通知。")
    result = {"url": url, "title": title, "date": _date(entry.get("date", "")),
              "text": "", "files": [], "restricted": True}
    html = _fetch(url)
    if html is None:
        return result
    page = _Page(html)
    visible = _clean("".join(page.lines))
    if page.password or _RESTRICTED.search(visible) or _has_roster(visible):
        return result
    heading = _clean("".join(page.heading))
    if heading:
        if _PRIVATE.search(heading) or _CONTACT.search(heading):
            return result
        result["title"] = heading[:220]
    stamp = re.search(r"(?:发布时间|发布日期|时间)\s*[:：]\s*(" + _DATE.pattern + ")", _clean("".join(page.meta))[:700])
    if stamp:
        result["date"] = _date(stamp[1]) or result["date"]
    result["files"] = _attachments(key, page, result["title"])
    lines = (_CONTACT.sub("［联系方式或证件号码已隐藏］", _clean(p)) for p in "".join(page.body).splitlines())
    result["text"] = "\n".join(p for p in lines if p and not _PRIVATE.search(p))[:6000]
    if not result["text"] and not result["files"]:
        raise RuntimeError("未识别到公开正文或附件，请查看学校原文。")
    result["restricted"] = False
    return result
