package com.jiahongw.collect;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.longbridge.nsh.NshView;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final ExecutorService REQUESTS = Executors.newSingleThreadExecutor();
    private NshView reader;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        ReaderService service = new ReaderService(getApplicationContext());
        reader = new NshView(this);
        reader.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        for (String method : new String[]{"session", "login", "logout", "articles", "search", "article", "change", "progress", "sync", "subscription", "smartGroups", "smartGroupArticles"}) {
            reader.handle(method, (input, reply) -> REQUESTS.execute(() -> {
                try {
                    JSONObject args = input instanceof Map ? new JSONObject((Map<?, ?>) input) : new JSONObject();
                    String result = service.call(method, args).toString();
                    runOnUiThread(() -> { if (!isDestroyed()) reply.resolve(result); });
                } catch (Exception failure) {
                    String message = failure instanceof ReaderService.Failure ? failure.getMessage() : "操作失败，请检查网络后重试";
                    runOnUiThread(() -> { if (!isDestroyed()) reply.reject(message); });
                }
            }));
        }
        reader.handle("openLink", (input, reply) -> {
            Object value = input instanceof Map ? ((Map<?, ?>) input).get("url") : null;
            Uri link = value instanceof String ? Uri.parse((String) value) : Uri.EMPTY;
            if (!("https".equalsIgnoreCase(link.getScheme()) || "http".equalsIgnoreCase(link.getScheme()))
                    || link.getHost() == null) {
                reply.reject("无效的网页地址");
                return;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, link).addCategory(Intent.CATEGORY_BROWSABLE));
                reply.resolve(null);
            } catch (ActivityNotFoundException unavailable) {
                reply.reject("找不到可打开网页的浏览器");
            }
        });
        setContentView(reader);
        reader.loadAssetBundle("nsh");
    }

    @Override public void onBackPressed() { if (!reader.handleBack()) super.onBackPressed(); }
    @Override protected void onDestroy() { reader.destroy(); super.onDestroy(); }
}
