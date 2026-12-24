package cn.local.zjnu.assistant;

import java.net.URI;
import java.net.URISyntaxException;

/** External navigation policy for deliberate taps on reviewed public notices, files and policies. */
final class CampusLinks {
    private CampusLinks() {}

    static boolean canOpen(String address, boolean gesture, boolean redirect, String method) {
        if (!gesture || redirect || !"GET".equals(method) || address == null || address.length() > 4096)
            return false;
        // These two references are individual documents, not trusted domains.
        if (address.equals("https://www.gqt.org.cn/xxgk/tngz_gfxwj/other_tngz/202308/t20230818_792869.htm")
                || address.equals("https://www.12371.cn/2026/05/18/ARTI1779102179030620.shtml")) return true;
        if (address.matches("https://ehall\\.zjnu\\.edu\\.cn/appShow\\?appId=[0-9]{16}")) return true;
        if (address.equals("https://yzt.zjnu.edu.cn/application")
                || address.equals("https://ehall.zjnu.edu.cn/new/indexzjnu.html")
                || address.matches("https://xsfw\\.zjnu\\.edu\\.cn/xsfw/sys/(xshdapp|rychapp|zhcptybbapp|jxjapp|xszhcxapp)/\\*default/index\\.do")) return true;
        try {
            URI link = new URI(address);
            // Match the entire raw authority, including any user-info, port or encoded delimiters.
            String host = link.getRawAuthority();
            if (!"https".equals(link.getScheme()) || host == null || !host.equals(link.getHost())
                    || link.getRawQuery() != null || !("jwc.zjnu.edu.cn".equals(host)
                    || "xsc.zjnu.edu.cn".equals(host) || "wdxy.zjnu.edu.cn".equals(host) || "info.zjnu.edu.cn".equals(host)
                    || "my.zjnu.edu.cn".equals(host) || "hcxy.zjnu.edu.cn".equals(host)
                    || "sxxy.zjnu.edu.cn".equals(host) || "tiwei.zjnu.edu.cn".equals(host))) return false;
            String path = link.getRawPath();
            String fragment = link.getRawFragment();
            if (fragment != null && !(path.endsWith(".pdf") && fragment.matches("page=[0-9]{1,6}")))
                return false;
            return "/".equals(path) || path.matches("/[A-Za-z0-9_-]{1,64}/list(?:[1-9][0-9]{0,5})?\\.htm")
                || path.matches("/20[0-9]{2}/[0-9]{4}/c[0-9]{1,8}a[0-9]{1,12}/page\\.htm")
                || path.matches("/_upload/article/files/(?:[A-Za-z0-9_-]{1,64}/){1,6}"
                    + "[A-Za-z0-9_-]{1,128}\\.(?i:pdf|docx?|xlsx?|pptx?|zip|rar|7z|wps|et)");
        } catch (URISyntaxException ex) {
            return false;
        }
    }
}
