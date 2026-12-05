package com.jiahongw.collect;

import android.app.Activity;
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
        for (String method : new String[]{"session", "login", "logout", "articles", "article", "change"}) {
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
        setContentView(reader);
        reader.loadAssetBundle("nsh");
    }

    @Override public void onBackPressed() { if (!reader.handleBack()) super.onBackPressed(); }
    @Override protected void onDestroy() { reader.destroy(); super.onDestroy(); }
}
