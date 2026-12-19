package com.yeren.quant;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.util.Base64;
import android.widget.Toast;

import java.io.OutputStream;
import java.security.MessageDigest;

/**
 * 野人量化 · Android 壳
 *
 * 设计取舍：不引 androidx、不引 Gradle，只用系统 WebView 加载本地 assets。
 * 原因是整个应用是纯前端 + JSONP 直连，没有任何需要原生补齐的能力，
 * 壳越薄越不容易在低端机上出问题。
 *
 * 关键设置：
 *  - setAllowUniversalAccessFromFileURLs：file:// 页面才能往 https 接口注入 script
 *  - setDomStorageEnabled：localStorage（主题、持仓、复盘缓存）依赖它
 *  - setMixedContentMode：避免部分 ROM 把 https 请求判成混合内容拦掉
 */
public class MainActivity extends Activity {

    private static final String HOME_URL = "file:///android_asset/www/index.html";
    private static final String DEFAULT_BG = "#0b0d10";

    private WebView web;
    private Updater updater;
    private ValueCallback<Uri[]> fileCallback;
    private byte[] pendingExport;
    private String pendingExportId;
    private boolean exportBusy;
    private final String bridgeToken = java.util.UUID.randomUUID().toString();
    /* 系统栏留白（状态栏/小白条），edge-to-edge 模式下注入页面 CSS 变量 */
    private int safeTop = 0;

    /* ============================================================
     * 加固（2026-11-24）
     *
     * 这套 App 的业务逻辑全在 assets/www，解压 APK 就能读。三道闸：
     *   ① 前端混淆（tools/obfuscate.js，构建期）—— 读不出可维护的源码
     *   ② 签名校验（这里）—— 改了 assets 必须重签，证书一变就拒绝启动
     *   ③ 关掉 WebView 远程调试 —— 防止 adb 挂 chrome://inspect 直接审 DOM
     * 说明：不做 DEX 加壳。dex 只有 23KB 的壳代码，加固它保护不了 www，
     * 反而引入兼容性风险（社区方案 dpt-shell 等针对的是业务 dex）。
     * ============================================================ */
    private static final String EXPECTED_CERT_SHA256 =
        "0e0d0d30525219d363b6b237bb05e6c5028764141babc34ad19ae3363abf8d3b";

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // release 包默认就关，这里显式写死，避免以后排查问题时打开 debuggable 忘关
        WebView.setWebContentsDebuggingEnabled(false);

        if (!signatureOk()) {
            showTamper();
            return;
        }

        // 任何初始化异常都转成可读页面，绝不让用户看到闪退
        try {
            setup();
        } catch (Throwable t) {
            showBootError(t);
        }
    }

    /**
     * 只拦「能确认签名不同」的情况。读不到签名（个别 ROM 权限异常、
     * 或者常量还没填）就放行——宁可不拦，也不能把正常用户挡在门外。
     */
    private boolean signatureOk() {
        if (EXPECTED_CERT_SHA256 == null || EXPECTED_CERT_SHA256.length() < 32) return true;
        try {
            PackageInfo pi = getPackageManager()
                .getPackageInfo(getPackageName(), PackageManager.GET_SIGNATURES);
            if (pi == null || pi.signatures == null || pi.signatures.length == 0) return true;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(pi.signatures[0].toByteArray());
            StringBuilder sb = new StringBuilder(d.length * 2);
            for (byte b : d) sb.append(String.format("%02x", b));
            return EXPECTED_CERT_SHA256.equalsIgnoreCase(sb.toString());
        } catch (Throwable t) {
            return true;
        }
    }

    /** 二次打包的阻断页：不加载 assets，直接停在这一屏 */
    private void showTamper() {
        String html =
            "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
            + "<style>body{background:#0b0d10;color:#e9edf2;font-family:sans-serif;"
            + "padding:96px 26px;line-height:1.8;margin:0}"
            + "h2{font-size:18px;margin:0 0 16px;font-weight:700}"
            + "p{color:#98a3b0;font-size:13px;margin:10px 0}</style></head><body>"
            + "<h2>安装包签名不一致</h2>"
            + "<p>当前安装包的签名与官方发布包不同，说明它不是从官方渠道下载的，"
            + "或者被二次打包过。为保护你的持仓数据，应用不会继续启动。</p>"
            + "<p>请卸载后从官方渠道重新安装。</p>"
            + "</body></html>";
        WebView v = new WebView(this);
        v.setBackgroundColor(Color.parseColor(DEFAULT_BG));
        setContentView(v);
        v.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private void setup() {
        /* 2026-11-28 120Hz 机型适配(骁龙8 Gen3 等):WebView 默认跟随系统的
           动态刷新率策略,常驻前台也未必跑满 120Hz。这里在同分辨率的所有
           支持模式里显式挑最高刷新率的那个(preferredDisplayModeId, API 23+,
           与 minSdk 一致)。只动刷新率不动分辨率;省电场景系统仍可降档。 */
        try {
            android.view.Display disp = getWindowManager().getDefaultDisplay();
            android.view.Display.Mode cur = disp.getMode();
            android.view.Display.Mode best = cur;
            for (android.view.Display.Mode m : disp.getSupportedModes()) {
                boolean sameRes = m.getPhysicalWidth() == cur.getPhysicalWidth()
                    && m.getPhysicalHeight() == cur.getPhysicalHeight();
                if (sameRes && m.getRefreshRate() > best.getRefreshRate()) best = m;
            }
            if (best.getRefreshRate() > cur.getRefreshRate() + 0.1f) {
                getWindow().getAttributes().preferredDisplayModeId = best.getModeId();
            }
        } catch (Throwable ignored) {
        }

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);

        // file:// 页面访问网络接口所需（JSONP 注入 script 标签）
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);

        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        web.setBackgroundColor(Color.parseColor(DEFAULT_BG));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return handleUrl(req.getUrl() == null ? null : req.getUrl().toString());
            }

            /** API 23+ 的主框架加载失败 */
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req != null && req.isForMainFrame()) {
                    showFatal(view, "页面资源加载失败",
                        err.getErrorCode() + " " + err.getDescription());
                }
            }

            /** API < 23 的兜底 */
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (failingUrl != null && failingUrl.equals(HOME_URL)) {
                    showFatal(view, "页面资源加载失败", errorCode + " " + description);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // 页面重载后 CSS 变量归零，重新推一次留白
                pushSafeTop();
                if (HOME_URL.equals(url)) view.evaluateJavascript("window.__ybBridgeToken=" + jsonStr(bridgeToken), null);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent chooser = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    chooser.addCategory(Intent.CATEGORY_OPENABLE);
                    chooser.setType("application/json");
                    startActivityForResult(chooser, 7301);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return true;
                }
            }
        });

        setContentView(web);
        applyEdgeToEdge();
        applyBarColor(DEFAULT_BG);
        web.loadUrl(HOME_URL);
    }

    /**
     * 安卓 11+（含安卓 15）：顶部沉浸（内容画到状态栏下，topbar 随留白长高），
     * 底部由壳层原生避让——WebView 自身 padding 掉小白条/键盘区域，
     * 留白区显示主题背景色。这样底部 tab 保持紧凑，app 内不再多出一截空白，
     * 键盘弹出（edge-to-edge 下 adjustResize 失效）也由同一处 insets 补偿。
     * 安卓 10 及以下维持旧行为（系统管栏，env() 不可靠）。
     */
    private void applyEdgeToEdge() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        try {
            Window w = getWindow();
            w.setDecorFitsSystemWindows(false);
            w.setStatusBarColor(Color.TRANSPARENT);
            w.setNavigationBarColor(Color.TRANSPARENT);
            w.getDecorView().setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    android.graphics.Insets sys = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                    // 底部取「系统栏」与「键盘」的较大者：小白条常驻，键盘弹出时让位
                    // IME未弹出时bottom为0。
                    int bottom = Math.max(sys.bottom, ime.bottom);
                    safeTop = sys.top;
                    if (web != null && web.getPaddingBottom() != bottom) {
                        web.setPadding(0, 0, 0, bottom);
                    }
                    pushSafeTop();
                    return WindowInsets.CONSUMED;
                }
            });
        } catch (Exception ignored) {
        }
    }

    /**
     * 顶部留白推给页面（topbar 长高用）；页面重载后由 onPageFinished 再推一次。
     * 关键：insets 是物理像素，而 WebView 的 CSS px 是密度无关像素（dp）——
     * 不除以 density 的话，3x 屏上一个 ~110px 的状态栏会变成 330px 的空白。
     */
    private void pushSafeTop() {
        if (web == null) return;
        float density = getResources().getDisplayMetrics().density;
        int topCss = Math.round(safeTop / density);
        final String js = "window.__ybSafeArea&&window.__ybSafeArea(" + topCss + ",0);";
        web.post(new Runnable() {
            @Override
            public void run() {
                try {
                    web.evaluateJavascript(js, null);
                } catch (Exception ignored) {
                }
            }
        });
    }

    /** 初始化阶段抛异常时的兜底显示，避免直接闪退 */
    private void showBootError(Throwable t) {
        String msg = t.getClass().getSimpleName() + ": " + String.valueOf(t.getMessage());
        try {
            if (web == null) {
                web = new WebView(this);
                setContentView(web);
            }
            showFatal(web, "启动时发生异常", msg);
        } catch (Throwable t2) {
            android.widget.TextView tv = new android.widget.TextView(this);
            tv.setText("野人量化 启动失败\n\n" + msg
                + "\n\n请截图反馈给开发者。");
            tv.setTextColor(Color.parseColor("#E9EDF2"));
            tv.setBackgroundColor(Color.parseColor(DEFAULT_BG));
            tv.setTextSize(14);
            tv.setPadding(56, 120, 56, 56);
            setContentView(tv);
        }
    }

    /** 起不来时给一个能看懂、能反馈的页面，而不是系统的 "网页无法打开" */
    private void showFatal(WebView view, String title, String detail) {
        String html =
            "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
            + "<style>body{background:#0b0d10;color:#e9edf2;font-family:sans-serif;"
            + "padding:28px 22px;line-height:1.75;margin:0}"
            + "h2{font-size:17px;margin:0 0 14px;font-weight:700}"
            + "p{color:#98a3b0;font-size:13px;margin:8px 0}"
            + "code{background:#1a1f26;padding:3px 7px;border-radius:5px;"
            + "font-size:12px;color:#f0b90b;word-break:break-all}"
            + "</style></head><body>"
            + "<h2>野人量化 启动失败</h2>"
            + "<p>" + title + "</p>"
            + "<p><code>" + detail + "</code></p>"
            + "<p style='margin-top:22px;font-size:12px'>请把这一屏截图反馈给开发者。"
            + "如果是安装包不完整，卸载后重新安装通常能解决。</p>"
            + "</body></html>";
        view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    /** 站内请求留在 WebView，外链交给系统浏览器 */
    private boolean handleUrl(String url) {
        if (url == null) return false;
        if (url.startsWith("file://") || url.startsWith("about:")) return false;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
        return true;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == 7301 && fileCallback != null) {
            fileCallback.onReceiveValue(resultCode == RESULT_OK && data != null && data.getData() != null
                ? new Uri[]{ data.getData() } : null);
            fileCallback = null;
        }
        if (requestCode == 7302) {
            final byte[] bytes;
            final String id;
            synchronized (this) { bytes = pendingExport; id = pendingExportId; pendingExport = null; pendingExportId = null; }
            if (bytes == null || id == null) {
                // 结果晚到或没有待写内容时也必须解除占位，否则之后所有保存都会被拒绝。
                synchronized (this) { exportBusy = false; }
                return;
            }
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                finishExport(id, false, "已取消保存"); return;
            }
            final Uri destination = data.getData();
            new Thread(new Runnable() {
                @Override public void run() {
                    try (OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                        if (output == null) throw new java.io.IOException("无法打开保存位置");
                        output.write(bytes); output.flush();
                    } catch (Exception e) { finishExport(id, false, "保存失败，请重新导出：" + e.getMessage()); return; }
                    finishExport(id, true, "文件已保存");
                }
            }, "yeren-export").start();
        }
    }

    private void finishExport(final String id, final boolean ok, final String message) {
        synchronized (this) { exportBusy = false; }
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (web == null) return;
                web.evaluateJavascript("window.__ybFileSaved&&window.__ybFileSaved(" + jsonStr(id) + "," + ok + "," + jsonStr(message) + "," + jsonStr(bridgeToken) + ")", null);
                Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /** 前后端约定：JS 侧切主题时把背景色同步给状态栏 */
    public class Bridge {
        @JavascriptInterface
        public boolean saveFile(final String name, final String mime, String data, final String id, String token) {
            if (!bridgeToken.equals(token) || name == null || id == null || data == null ||
                !name.matches("[a-zA-Z0-9._-]{1,120}") || id.length() > 100 || data.length() > 44739248 ||
                !("application/zip".equals(mime) || "application/json".equals(mime))) return false;
            synchronized (MainActivity.this) { if (exportBusy) return false; exportBusy = true; }
            try {
                byte[] decoded = Base64.decode(data, Base64.NO_WRAP);
                if (decoded.length > 32 * 1024 * 1024) throw new IllegalArgumentException("导出超过32MB");
                synchronized (MainActivity.this) { pendingExport = decoded; pendingExportId = id; }
            } catch (Exception e) { synchronized (MainActivity.this) { exportBusy = false; pendingExport = null; pendingExportId = null; } return false; }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent target = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        target.addCategory(Intent.CATEGORY_OPENABLE); target.setType(mime); target.putExtra(Intent.EXTRA_TITLE, name);
                        startActivityForResult(target, 7302);
                    } catch (Exception e) {
                        synchronized (MainActivity.this) { pendingExport = null; pendingExportId = null; }
                        finishExport(id, false, "无法打开保存位置，请重试");
                    }
                }
            });
            return true;
        }
        @JavascriptInterface
        public void setTheme(String bgColor) {
            final String c = bgColor;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applyBarColor(c);
                }
            });
        }

        @JavascriptInterface
        public String safeArea() {
            float d = getResources().getDisplayMetrics().density;
            return Math.round(safeTop / d) + ",0";
        }

        /* ---------- 版本信息：以 AndroidManifest 为唯一真源 ---------- */

        @JavascriptInterface
        public String versionName() {
            try {
                PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                return pi.versionName == null ? "" : pi.versionName;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public int versionCode() {
            try {
                PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    return (int) pi.getLongVersionCode();
                }
                return pi.versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        /**
         * 下载并安装更新。
         *
         * @param urlsJson  候选地址的 JSON 数组，按优先级排列（镜像在前，直链兜底）
         * @param verCode   目标版本号，用于判断缓存里的包是不是同一个
         * @param sha256    期望的内容摘要，空串表示不校验
         */
        @JavascriptInterface
        public void installUpdate(String urlsJson, int verCode, String sha256, String token) {
            if (!bridgeToken.equals(token)) return;
            String[] list;
            try {
                org.json.JSONArray arr = new org.json.JSONArray(urlsJson);
                list = new String[arr.length()];
                for (int i = 0; i < arr.length(); i++) list[i] = arr.getString(i);
            } catch (Exception e) {
                callJs("__installFail", jsonStr("地址解析失败"));
                return;
            }
            if (updater != null) updater.cancel();

            updater = new Updater(MainActivity.this, verCode, list, sha256, new Updater.Sink() {
                @Override
                public void progress(long done, long total, String msg) {
                    callJs("__progress", done + "," + total + "," + jsonStr(msg));
                }

                @Override
                public void done(String msg) {
                    callJs("__installed", jsonStr(msg));
                }

                @Override
                public void fail(String msg) {
                    callJs("__installFail", jsonStr(msg));
                }
            });
            new Thread(updater, "yb-update").start();
        }
    }

    /** 调 JS 侧 YB.update 的内部回调，任何异常都不许冒到原生 */
    private void callJs(final String fn, final String args) {
        if (web == null) return;
        final String js = "try{(window.YB&&YB.update&&YB.update." + fn + ")(" + args + ")}catch(e){}";
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    web.evaluateJavascript(js, null);
                } catch (Exception ignored) {
                }
            }
        });
    }

    /** 最小化的 JSON 字符串转义，够回调传文案用 */
    private static String jsonStr(String s) {
        if (s == null) return "\"\"";
        StringBuilder b = new StringBuilder(s.length() + 8);
        b.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        b.append('"');
        return b.toString();
    }

    private void applyBarColor(String bgColor) {
        try {
            int c = Color.parseColor(bgColor);
            Window w = getWindow();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                // edge-to-edge：状态栏透明（topbar 沉浸）；底部由壳 padding 避让，
                // 小白条区域显示窗口背景——随主题同步刷新
                w.setStatusBarColor(Color.TRANSPARENT);
                w.setNavigationBarColor(Color.TRANSPARENT);
                w.getDecorView().setBackgroundColor(c);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                w.setStatusBarColor(c);
                w.setNavigationBarColor(c);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                boolean light = isLight(c);
                View dv = w.getDecorView();
                int flags = dv.getSystemUiVisibility();
                if (light) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                } else {
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (light) {
                        flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    } else {
                        flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                }
                dv.setSystemUiVisibility(flags);
            }
            if (web != null) web.setBackgroundColor(c);
        } catch (Exception ignored) {
        }
    }

    /** 相对亮度判断，用于决定状态栏图标用深色还是浅色 */
    private boolean isLight(int c) {
        double r = Color.red(c) / 255.0;
        double g = Color.green(c) / 255.0;
        double b = Color.blue(c) / 255.0;
        return (0.299 * r + 0.587 * g + 0.114 * b) > 0.6;
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null) {
            // 先问网页：不在首页就切回首页，在首页才退出
            web.evaluateJavascript(
                "(function(){try{return window.__ybBack?window.__ybBack():'exit'}catch(e){return 'exit'}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (value == null || value.indexOf("exit") >= 0) {
                            finish();
                        }
                    }
                });
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        synchronized (this) { pendingExport = null; pendingExportId = null; exportBusy = false; }
        if (fileCallback != null) { fileCallback.onReceiveValue(null); fileCallback = null; }
        if (updater != null) {
            updater.cancel();
            updater = null;
        }
        if (web != null) {
            web.setVisibility(View.GONE);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
