package site.keye3tuido.ezms.offline;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.ezms.local";
    private static final String HOME_URL = "https://" + APP_HOST + "/index.html";
    private static final Map<String, String> MIME_TYPES = createMimeTypes();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private WebView webView;
    private boolean exiting;

    private static final class NativeStore {
        private final SharedPreferences prefs;

        NativeStore(Context context) {
            this.prefs = context.getApplicationContext().getSharedPreferences("ezms_offline_store", MODE_PRIVATE);
        }

        @JavascriptInterface
        public String getItem(String key) {
            return key == null ? null : prefs.getString(key, null);
        }

        @JavascriptInterface
        public void setItem(String key, String value) {
            if (key == null) return;
            prefs.edit().putString(key, value).commit();
        }

        @JavascriptInterface
        public void removeItem(String key) {
            if (key == null) return;
            prefs.edit().remove(key).commit();
        }
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        root.setClipChildren(false);

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        webView.setBackgroundColor(Color.WHITE);
        webView.addJavascriptInterface(new NativeStore(this), "ezmsNativeStore");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                if (isFinishing() || isDestroyed()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton("确定", (dialog, which) -> result.confirm())
                    .setNegativeButton("取消", (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"GET".equalsIgnoreCase(request.getMethod()) || !isLocalAppUrl(uri)) {
                    return emptyResponse(403, "Forbidden");
                }
                String path = assetPath(uri);
                if (path == null) return emptyResponse(404, "Not Found");
                String mime = mimeType(path);
                if (mime == null) return emptyResponse(404, "Not Found");
                try {
                    byte[] bytes = readAsset(getAssets(), path);
                    String encoding = isBinaryMime(mime) ? null : "UTF-8";
                    return new WebResourceResponse(
                        mime,
                        encoding,
                        200,
                        "OK",
                        Collections.singletonMap("Cache-Control", "no-store"),
                        new ByteArrayInputStream(bytes)
                    );
                } catch (IOException e) {
                    return emptyResponse(404, "Not Found");
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame()) return false;
                if (isLocalAppUrl(uri)) return false;
                if (request.hasGesture()) {
                    Toast.makeText(MainActivity.this, "当前为纯离线版，无法打开外部链接。", Toast.LENGTH_SHORT).show();
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!isLocalAppUrl(Uri.parse(url))) return;
                // 让玩法指南、开源协议和动图原图均在应用内打开，方便按返回键回到游戏。
                view.evaluateJavascript(
                    "(function(){"
                        + "document.querySelectorAll('a[target=\"_blank\"]').forEach(function(a){"
                        + "try{if(new URL(a.href,location.href).origin===location.origin)a.removeAttribute('target');}catch(e){}"
                        + "});"
                        + "})();",
                    null
                );
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        SystemBars.configure(this, root);
        webView.loadUrl(HOME_URL);
    }

    private static boolean isLocalAppUrl(Uri uri) {
        return uri != null
            && "https".equalsIgnoreCase(uri.getScheme())
            && APP_HOST.equalsIgnoreCase(uri.getHost());
    }

    private static String assetPath(Uri uri) {
        String raw = uri.getPath();
        if (raw == null || raw.isEmpty() || "/".equals(raw)) return "index.html";
        String path = raw.startsWith("/") ? raw.substring(1) : raw;
        if (path.isEmpty()) return "index.html";
        if (path.endsWith("/")) path += "index.html";
        if (path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0) return null;
        for (String part : path.split("/")) {
            if (part.isEmpty() || ".".equals(part) || "..".equals(part)) return null;
        }
        return path;
    }

    private static String mimeType(String path) {
        if ("LICENSE".equals(path)) return "text/plain";
        int dot = path.lastIndexOf('.');
        if (dot < 0) return null;
        String ext = path.substring(dot + 1).toLowerCase(Locale.ROOT);
        return MIME_TYPES.get(ext);
    }

    private static boolean isBinaryMime(String mime) {
        return mime.startsWith("image/") && !"image/svg+xml".equals(mime);
    }

    private static byte[] readAsset(AssetManager assets, String path) throws IOException {
        try (InputStream in = assets.open(path);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = in.read(buffer)) != -1) {
                out.write(buffer, 0, count);
            }
            return out.toByteArray();
        }
    }

    private static WebResourceResponse emptyResponse(int status, String reason) {
        return new WebResourceResponse(
            "text/plain",
            "UTF-8",
            status,
            reason,
            Collections.singletonMap("Cache-Control", "no-store"),
            new ByteArrayInputStream(new byte[0])
        );
    }

    private static Map<String, String> createMimeTypes() {
        Map<String, String> map = new HashMap<>();
        map.put("html", "text/html");
        map.put("js", "application/javascript");
        map.put("mjs", "application/javascript");
        map.put("css", "text/css");
        map.put("json", "application/json");
        map.put("svg", "image/svg+xml");
        map.put("gif", "image/gif");
        map.put("png", "image/png");
        map.put("jpg", "image/jpeg");
        map.put("jpeg", "image/jpeg");
        map.put("webp", "image/webp");
        map.put("txt", "text/plain");
        return map;
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.evaluateJavascript("if(window.ezmsSaveGame)window.ezmsSaveGame();", null);
        }
        super.onPause();
    }

    @Override
    protected void onStop() {
        if (webView != null) {
            webView.evaluateJavascript("if(window.ezmsSaveGame)window.ezmsSaveGame();", null);
        }
        super.onStop();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        if (webView != null && !exiting) {
            exiting = true;
            ui.postDelayed(() -> {
                if (!isFinishing() && !isDestroyed()) finish();
            }, 120);
            webView.evaluateJavascript("if(window.ezmsSaveGame)window.ezmsSaveGame();", ignored -> {
                if (!isFinishing() && !isDestroyed()) finish();
            });
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
