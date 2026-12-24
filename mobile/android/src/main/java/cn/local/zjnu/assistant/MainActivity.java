package cn.local.zjnu.assistant;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.widget.Toast;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** A private WebView and a process-local Python session. No data is passed in the launch intent. */
public final class MainActivity extends Activity {
    private static final int CREATE_FILE = 22;
    private static final int WATCH_NOTIFICATIONS = 23;
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private WebView web;
    private WebMessagePort pagePort;
    private final WatchLease watch = new WatchLease();
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable checkDeadline = this::checkWatch;
    private boolean resumed, askedNotifications, awaitingPermission, serviceRequested, warned;
    private interface Export { void save(Uri uri) throws IOException; }
    private Export pending;
    private boolean failed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView loading = new TextView(this);
        loading.setGravity(Gravity.CENTER);
        loading.setTextSize(18);
        loading.setTextColor(Color.WHITE);
        loading.setText("浙师大综合教务助手\n\n正在启动本地服务…");
        setContentView(loading);
        WORKER.execute(() -> {
            try {
                if (!Python.isStarted()) Python.start(new AndroidPlatform(getApplicationContext()));
                Python.getInstance().getModule("os").get("environ").callAttr("__setitem__",
                    "ZJNU_HANDBOOK_DIR", getFilesDir().getAbsolutePath() + "/handbooks");
                Python.getInstance().getModule("os").get("environ").callAttr("__setitem__",
                    "ZJNU_CAMPUS_DIR", getFilesDir().getAbsolutePath() + "/campus");
                int preferred = getPreferences(MODE_PRIVATE).getInt("loopbackPort", 0);
                String address = Python.getInstance().getModule("android_server").callAttr("start", preferred).toString();
                String[] pair = address.split(":", 2);
                int port = Integer.parseInt(pair[0]);
                if (port < 1 || port > 65535 || !pair[1].matches("[0-9a-f]{64}"))
                    throw new IllegalStateException();
                getPreferences(MODE_PRIVATE).edit().putInt("loopbackPort", port).apply();
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    try {
                        open("http://127.0.0.1:" + port, pair[1]);
                    } catch (RuntimeException ex) {
                        error("请检查系统 WebView 是否可用并更新到较新版本。");
                    }
                });
            } catch (RuntimeException ex) {
                runOnUiThread(() -> error("本地服务未能启动。请检查存储空间并重新打开应用。"));
            }
        });
    }

    private void error(String msg) {
        if (isDestroyed() || isFinishing() || failed) return;
        failed = true;
        closePage();
        new AlertDialog.Builder(this).setTitle("启动遇到问题").setMessage(msg)
            .setPositiveButton("重试", (dialog, which) -> recreate())
            .setNegativeButton("关闭", (dialog, which) -> finish()).setCancelable(false).show();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void open(final String origin, String token) {
        web = new WebView(this);
        web.setBackgroundColor(0xff161616);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            // Compare the canonical scheme + authority + slash. A prefix host or another port cannot match.
            private boolean trusted(Uri uri) {
                return uri != null && uri.toString().startsWith(origin + "/");
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                closePage();
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (!req.isForMainFrame()) return true;
                if (trusted(req.getUrl())) return false;
                // Keep external pages out of the authenticated WebView and its message port.
                String current = view.getUrl();
                if (web == view && !failed && resumed && current != null && trusted(Uri.parse(current))
                        && CampusLinks.canOpen(req.getUrl().toString(), req.hasGesture(),
                            req.isRedirect(), req.getMethod())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl())
                            .addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (ActivityNotFoundException | SecurityException ex) {
                        toast("无法在外部打开学校网站，请检查浏览器是否可用。");
                    }
                }
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                if (trusted(req.getUrl())) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) error("无法连接到应用内的教务服务。");
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame()) error("应用内的教务服务未正常响应。");
            }

            @Override public void onPageFinished(WebView view, String url) {
                String current = view.getUrl();
                if (web != view || failed || current == null || !trusted(Uri.parse(url))
                        || !trusted(Uri.parse(current))) return;
                // A same-document hash change can fire onPageFinished again.
                if (pagePort == null) enablePagePort(origin, token);
                view.postDelayed(() -> {
                    if (web != view || failed || view.getProgress() != 100) return;
                    view.evaluateJavascript("(function(){var a=document.getElementById('app'); return !!(window.MonacoEnvironment || (a && a.firstElementChild));})()",
                        result -> {
                            if (web == view && "false".equals(result))
                                error("页面未能加载，请更新 Android 系统 WebView 后重试。");
                        });
                }, 12000);
            }
        });

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);
        cookies.setCookie(origin + "/", "ZJNU_APP=" + token + "; Path=/; HttpOnly; SameSite=Strict", ok -> {
            if (isFinishing() || isDestroyed()) return;
            if (!ok) {
                error("无法建立本地会话，请检查系统 WebView。");
                return;
            }
            setContentView(web);
            web.loadUrl(origin + "/");
        });
    }

    // Only the local main frame receives this port. Never expose a JavaScript interface to all frames.
    private void enablePagePort(String origin, String token) {
        if (pagePort != null) pagePort.close();
        WebMessagePort[] channel = web.createWebMessageChannel();
        pagePort = channel[0];
        pagePort.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort port, WebMessage message) {
                if (port != pagePort || isDestroyed() || isFinishing() || failed) return;
                String command = message.getData();
                if ("watch:on".equals(command) || "watch:off".equals(command)) {
                    setWatchActive("watch:on".equals(command));
                    return;
                }
                if (pending != null) return;
                try {
                    JSONObject file = new JSONObject(command);
                    String name = file.getString("name");
                    if (!name.matches("[^/\\\\\\p{Cntrl}]{1,110}\\.(json|csv|pdf)")) throw new IllegalArgumentException();
                    String type;
                    if (name.endsWith(".pdf")) {
                        String id = file.getString("handbookId");
                        if (!id.matches("[0-9]{1,18}")) throw new IllegalArgumentException();
                        pending = uri -> saveHandbook(uri, origin, token, id);
                        type = "application/pdf";
                    } else {
                        byte[] content = file.getString("data").getBytes(StandardCharsets.UTF_8);
                        if (content.length > 16 * 1024 * 1024) throw new IllegalArgumentException();
                        pending = uri -> {
                            try (OutputStream stream = destination(uri)) {
                                stream.write(content);
                            }
                        };
                        type = name.endsWith(".csv") ? "text/csv" : "application/json";
                    }
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(type)
                        .putExtra(Intent.EXTRA_TITLE, name);
                    startActivityForResult(intent, CREATE_FILE);
                } catch (Exception ex) {
                    pending = null;
                    toast("文件无法导出，请检查文件名、大小和文件管理器。");
                }
            }
        });
        web.evaluateJavascript("(() => {"
            + " if (window !== window.top || location.origin !== '" + origin + "') return;"
            + " window.addEventListener('message', function bind(event) {"
            + " if (event.data !== 'zjnu-export' || !event.ports.length) return;"
            + " window.removeEventListener('message', bind);"
            + " const port = event.ports[0];"
            + " port.onmessage = e => { if (e.data === 'watch:expired')"
            + " window.dispatchEvent(new Event('zjnu-watch-timeout')); };"
            + " window.ZjnuWatch = Object.freeze({setActive(active) {"
            + " if (typeof active === 'boolean') port.postMessage(active ? 'watch:on' : 'watch:off');"
            + " }});"
            + " window.dispatchEvent(new Event('zjnu-watch-ready'));"
            + " if (window.__exportClick) document.removeEventListener('click',window.__exportClick,true);"
            + " window.__exportClick = e => {"
            + " const a=e.target.closest('a[download]');"
            + " if (!a || !a.href.startsWith('blob:'+location.origin+'/')) return;"
            + " e.preventDefault(); const name=a.download;"
            + " if (name.endsWith('.pdf')) {"
            + " port.postMessage(JSON.stringify({name,handbookId:a.dataset.handbookId})); return; }"
            + " fetch(a.href).then(r=>r.arrayBuffer()).then(bytes=>{"
            + " const data=new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes);"
            + " port.postMessage(JSON.stringify({name,data}));"
            + " }).catch(()=>alert('导出失败，请稍后重试。')); };"
            + " document.addEventListener('click',window.__exportClick,true); }); })()",
            result -> {
                if (web != null && channel[0] == pagePort)
                    web.postWebMessage(new WebMessage("zjnu-export", new WebMessagePort[]{channel[1]}), Uri.parse(origin));
            });
    }

    private void setWatchActive(boolean active) {
        if (!active) {
            watch.reset();
            releaseWatch();
            return;
        }
        boolean starting = !watch.active();
        if (!watch.heartbeat(SystemClock.elapsedRealtime())) {
            checkWatch();
            return;
        }
        checkWatch();
        if (starting) {
            web.setKeepScreenOn(true);
            updateService();
        }
    }

    private void checkWatch() {
        timer.removeCallbacks(checkDeadline);
        if (!watch.active()) return;
        long now = SystemClock.elapsedRealtime();
        if (watch.expire(now)) {
            releaseWatch();
            if (pagePort != null) pagePort.postMessage(new WebMessage("watch:expired"));
            toast("智能补选监控已中断，请返回应用核对结果后重新启动。");
        } else {
            timer.postDelayed(checkDeadline, watch.remaining(now));
        }
    }

    private void updateService() {
        if (!resumed || !watch.active() || awaitingPermission) return;
        if (Build.VERSION.SDK_INT >= 33 && !askedNotifications &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askedNotifications = awaitingPermission = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, WATCH_NOTIFICATIONS);
            return;
        }
        try {
            if (WatchService.notificationsEnabled(this)) {
                if (!serviceRequested) {
                    Intent intent = new Intent(this, WatchService.class);
                    if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
                    else startService(intent);
                    serviceRequested = true;
                }
                return;
            }
        } catch (IllegalStateException | SecurityException e) {
            // The platform may reject a start while the activity is leaving the foreground.
        }
        stopWatchService();
        if (!warned) toast(WatchService.FOREGROUND_ONLY);
        warned = true;
    }

    private void stopWatchService() {
        if (serviceRequested) stopService(new Intent(this, WatchService.class));
        serviceRequested = false;
    }

    private void releaseWatch() {
        timer.removeCallbacks(checkDeadline);
        if (web != null) web.setKeepScreenOn(false);
        stopWatchService();
        warned = false;
    }

    private void closePage() {
        if (pagePort != null) { pagePort.close(); pagePort = null; }
        setWatchActive(false);
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == WATCH_NOTIFICATIONS) {
            awaitingPermission = false;
            checkWatch();
            updateService();
        }
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        // Handler delays exclude deep sleep. Re-check before accepting a resumed watch.
        checkWatch();
        updateService();
    }

    @Override protected void onPause() {
        resumed = false;
        super.onPause();
    }

    private OutputStream destination(Uri uri) throws IOException {
        OutputStream stream = getContentResolver().openOutputStream(uri, "wt");
        if (stream == null) throw new IOException("Document provider is unavailable");
        return stream;
    }

    // Transfer PDF bytes straight from the private loopback service. The page supplies only a
    // numeric catalogue ID, never a remote URL, cookie, arbitrary local path or base64 payload.
    private void saveHandbook(Uri uri, String origin, String token, String id) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) URI.create(
            origin + "/api/handbooks/pdf?id=" + id).toURL().openConnection(Proxy.NO_PROXY);
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(60000);
            connection.setRequestProperty("Cookie", "ZJNU_APP=" + token);
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (connection.getResponseCode() != 200 ||
                !"application/pdf".equalsIgnoreCase(connection.getContentType()))
                throw new IOException("Invalid handbook response");
            int size = connection.getContentLength();
            if (size < 5 || size > 32 * 1024 * 1024) throw new IOException("Invalid handbook size");
            try (InputStream in = connection.getInputStream()) {
                byte[] magic = { '%', 'P', 'D', 'F', '-' };
                for (byte expected : magic) {
                    if (in.read() != expected) throw new IOException("Invalid handbook file");
                }
                try (OutputStream stream = destination(uri)) {
                    stream.write(magic);
                    byte[] buffer = new byte[64 * 1024];
                    int remaining = size - magic.length;
                    while (remaining > 0) {
                        int count = in.read(buffer, 0, Math.min(buffer.length, remaining));
                        if (count <= 0) throw new IOException("Truncated handbook");
                        stream.write(buffer, 0, count);
                        remaining -= count;
                    }
                }
            }
        } finally {
            connection.disconnect();
        }
    }

    private void toast(String message) {
        if (!isDestroyed()) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    @Override protected void onActivityResult(int request, int result, Intent intent) {
        super.onActivityResult(request, result, intent);
        if (request != CREATE_FILE) return;
        Export content = pending;
        pending = null;
        Uri uri = intent == null ? null : intent.getData();
        if (result != RESULT_OK || uri == null || !"content".equals(uri.getScheme())) return;
        if (content == null) {
            toast("应用已重新启动，请重新导出。");
            return;
        }
        WORKER.execute(() -> {
            try {
                content.save(uri);
            } catch (Exception ex) {
                runOnUiThread(() -> toast("文件保存失败，请选择其他位置。"));
                return;
            }
            runOnUiThread(() -> toast("文件已保存"));
        });
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override protected void onDestroy() {
        closePage();
        if (web != null) {
            web.stopLoading();
            web.setWebChromeClient(null);
            web.setWebViewClient(null);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
