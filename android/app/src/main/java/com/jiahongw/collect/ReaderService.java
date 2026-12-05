package com.jiahongw.collect;

import android.content.Context;
import android.net.Uri;
import android.text.Html;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

final class ReaderService {
    static final class Failure extends Exception { Failure(String message) { super(message); } }
    private final SessionVault vault;
    ReaderService(Context context) { vault = new SessionVault(context); }

    JSONObject call(String action, JSONObject args) throws Exception {
        String token = vault.read();
        if (action.equals("session")) return new JSONObject().put("signedIn", token != null);
        if (action.equals("login")) {
            JSONObject credentials = new JSONObject().put("email", args.getString("email"))
                    .put("password", args.getString("password"));
            String issued = request("POST", "/api/auth/sign-in/email", null, credentials).getString("token");
            if (issued.isEmpty()) throw new Failure("登录失败");
            vault.save(issued);
            return new JSONObject();
        }
        if (token == null) throw new Failure("请重新登录");
        if (action.equals("logout")) {
            try { request("DELETE", "/api/native/session", token, null); }
            finally { vault.clear(); }
            return new JSONObject();
        }
        String path = "/api/native/articles";
        if (action.equals("articles")) {
            return request("GET", path + "?after=" + Uri.encode(args.optString("after")), token, null)
                    .getJSONObject("data");
        }
        String id = args.getString("id");
        if (id.isEmpty() || id.equals(".") || id.equals("..")) throw new Failure("无效的文章");
        path += "/" + Uri.encode(id);
        if (action.equals("article")) {
            JSONObject item = request("GET", path, token, null).getJSONObject("data");
            item.put("contentText", Html.fromHtml(item.optString("content"), Html.FROM_HTML_MODE_COMPACT).toString());
            return item;
        }
        String field = args.getString("field");
        if (!field.equals("isStarred") && !field.equals("isRead")) throw new Failure("无效的操作");
        JSONObject change = new JSONObject().put("field", field).put("value", args.getBoolean("value"))
                .put("version", args.getLong("version"));
        return request("PATCH", path, token, change).getJSONObject("data");
    }

    private JSONObject request(String method, String path, String token, JSONObject body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(BuildConfig.ORIGIN + path).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod(method);
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(20000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Origin", BuildConfig.ORIGIN);
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = connection.getResponseCode();
            if (status == 401 && token != null) {
                vault.clear();
                throw new Failure("请重新登录");
            }
            if (status == 409) throw new Failure("文章已在其他设备更新，请刷新后重试");
            if (status < 200 || status >= 300) throw new Failure(token == null ? "登录失败，请检查邮箱和密码" : "服务请求失败");
            try (BufferedReader input = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder result = new StringBuilder();
                for (String line; (line = input.readLine()) != null;) result.append(line);
                return new JSONObject(result.toString());
            }
        } finally { connection.disconnect(); }
    }
}
