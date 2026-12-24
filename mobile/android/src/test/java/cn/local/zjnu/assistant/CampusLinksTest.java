package cn.local.zjnu.assistant;

public final class CampusLinksTest {
    public static void main(String[] args) {
        if (!CampusLinksTest.class.desiredAssertionStatus()) throw new IllegalStateException("Enable assertions");
        String link = "https://jwc.zjnu.edu.cn/2026/1211/c4294a595981/page.htm";
        String hall = "https://ehall.zjnu.edu.cn/appShow?appId=7394603407121063";
        assert CampusLinks.canOpen(hall, true, false, "GET");
        assert !CampusLinks.canOpen(hall + "&next=elsewhere", true, false, "GET");
        assert !CampusLinks.canOpen(hall, false, false, "GET");
        assert !CampusLinks.canOpen(hall, true, true, "GET");
        assert !CampusLinks.canOpen(hall.replace("ehall.", "other."), true, false, "GET");
        for (String seed : args) assert CampusLinks.canOpen(seed, true, false, "GET") : seed;
        assert CampusLinks.canOpen(link, true, false, "GET");
        assert CampusLinks.canOpen("https://jwc.zjnu.edu.cn/", true, false, "GET");
        assert CampusLinks.canOpen("https://info.zjnu.edu.cn/kxdzzmptfw/list.htm", true, false, "GET");
        assert CampusLinks.canOpen("https://wdxy.zjnu.edu.cn/_upload/article/files/bc/a.docx", true, false, "GET");
        assert CampusLinks.canOpen("https://jwc.zjnu.edu.cn/_upload/article/files/a2/a.pdf#page=5", true, false, "GET");
        for (String name : new String[] {"my", "hcxy", "sxxy", "tiwei"}) {
            String site = "https://" + name + ".zjnu.edu.cn";
            assert CampusLinks.canOpen(site + "/tzgg/list.htm", true, false, "GET");
            assert CampusLinks.canOpen(site + "/tzgg/list2.htm", true, false, "GET");
            assert CampusLinks.canOpen(site + "/tzgg_1024/list10.htm", true, false, "GET");
            assert CampusLinks.canOpen(site + "/2026/1223/c123a456/page.htm", true, false, "GET");
            assert !CampusLinks.canOpen(site + ".invalid/tzgg/list2.htm", true, false, "GET");
            assert !CampusLinks.canOpen(site + "/tzgg/list0.htm", true, false, "GET");
            assert !CampusLinks.canOpen(site + "/tzgg/list2.htm?next=other", true, false, "GET");
        }
        for (String policy : new String[] {
            "https://www.gqt.org.cn/xxgk/tngz_gfxwj/other_tngz/202308/t20230818_792869.htm",
            "https://www.12371.cn/2026/05/18/ARTI1779102179030620.shtml"
        }) {
            assert CampusLinks.canOpen(policy, true, false, "GET");
            assert !CampusLinks.canOpen(policy, false, false, "GET");
            assert !CampusLinks.canOpen(policy, true, true, "GET");
            assert !CampusLinks.canOpen(policy, true, false, "POST");
            assert !CampusLinks.canOpen(policy + "?target=other", true, false, "GET");
            assert !CampusLinks.canOpen(policy + "#fragment", true, false, "GET");
            assert !CampusLinks.canOpen(policy.replace("https:", "http:"), true, false, "GET");
            assert !CampusLinks.canOpen(policy.replace("202", "201"), true, false, "GET");
        }
        assert !CampusLinks.canOpen(link, false, false, "GET");
        assert !CampusLinks.canOpen(link, true, true, "GET");
        assert !CampusLinks.canOpen(link, true, false, "POST");
        for (String url : new String[] {
            null, "", "//jwc.zjnu.edu.cn/", "http://jwc.zjnu.edu.cn/", "https://zjnu.edu.cn/",
            "https://www.gqt.org.cn/", "https://www.12371.cn/tzgg/list2.htm",
            "https://jwc.zjnu.edu.cn.evil.invalid/", "https://jwc.zjnu.edu.cn@evil.invalid/",
            "https://evil.invalid@wdxy.zjnu.edu.cn/", "https://wdxy.zjnu.edu.cn:443/",
            "https://jwc.zjnu.edu.cn%2Fevil.invalid/", "https://jwc.zjnu.edu.cn\\@evil.invalid/",
            "https://jwc.zjnu.edu.cn/go?url=https://evil.invalid/", link + "?next=other", link + "#foo",
            "https://jwc.zjnu.edu.cn/_upload/article/files/../a.pdf",
            "https://wdxy.zjnu.edu.cn/_upload/article/files/bc/a.exe",
            "https://127.0.0.1/", "file:///tmp/file", "javascript:alert(1)", "intent://jwc.zjnu.edu.cn/"
        }) {
            assert !CampusLinks.canOpen(url, true, false, "GET") : url;
        }
        System.out.println("Campus links: explicit taps, HTTPS authority and redirect checks verified.");
    }
}
