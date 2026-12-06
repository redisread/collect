package com.jiahongw.collect;

import android.content.Context;
import android.net.Uri;
import java.io.BufferedReader;
import java.io.IOException;
import org.json.JSONArray;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

final class ReaderService {
    static final class Failure extends Exception {
        final int status;
        final JSONObject current;
        Failure(String message) { this(0, message, null); }
        Failure(int status, String message, JSONObject current) {
            super(message);
            this.status = status;
            this.current = current;
        }
    }
    private final SessionVault vault;
    private final Context context;
    ReaderService(Context context) {
        this.context = context;
        vault = new SessionVault(context);
    }

    JSONObject call(String action, JSONObject args) throws Exception {
        try (OfflineLibrary library = new OfflineLibrary(context)) {
            return call(action, args, library);
        }
    }

    private JSONObject call(String action, JSONObject args, OfflineLibrary library) throws Exception {
        String token = vault.read();
        if (action.equals("session")) return new JSONObject().put("signedIn", token != null);
        if (action.equals("login")) {
            JSONObject credentials = new JSONObject().put("email", args.getString("email"))
                    .put("password", args.getString("password"));
            String issued = request("POST", "/api/auth/sign-in/email", null, credentials).getString("token");
            if (issued.isEmpty()) throw new Failure("登录失败");
            library.clear();
            vault.save(issued);
            return new JSONObject();
        }
        if (token == null) throw new Failure("请重新登录");
        try {
            if (action.equals("logout")) {
                vault.clear();
                library.clear();
                try { request("DELETE", "/api/native/session", token, null); }
                catch (IOException offline) { /* Local sign-out still completes. */ }
                return new JSONObject();
            }
            if (action.equals("articles") || action.equals("article") || action.equals("subscription")) {
                try { reconcileUncertainSubscriptions(library, token); }
                catch (IOException unavailable) { /* Offline reads use the last confirmed library. */ }
            }
            if (action.equals("subscription")) return subscription(library, token, args);
            if (action.equals("smartGroups")) {
                JSONObject response = request("GET", "/api/smart-folders", token, null);
                return new JSONObject().put("success", true).put("data", response.getJSONArray("data"));
            }
            if (action.equals("smartGroupArticles")) {
                String groupId = args.optString("groupId");
                if (groupId.isEmpty() || groupId.equals(".") || groupId.equals("..")) throw new Failure("无效的智能分组");
                int page = Math.max(1, args.optInt("page", 1));
                String path = "/api/smart-folders/" + Uri.encode(groupId)
                        + "/articles?page=" + page + "&pageSize=30&view=compact&includeVersions=true";
                try {
                    return request("GET", path, token, null).getJSONObject("data");
                } catch (Failure missing) {
                    if (missing.status == 404) throw new Failure(404, "智能分组已删除，请刷新分组", null);
                    throw missing;
                }
            }
            if (action.equals("sync")) {
                boolean serverResponded = false;
                boolean unavailable = false;
                JSONArray updates = new JSONArray();
                for (String id : library.pending()) {
                    try {
                        JSONObject row = sendFavorite(library, id, token);
                        updates.put(row);
                        serverResponded = true;
                    } catch (IOException offline) { unavailable = true; break; }
                }
                JSONArray progress = new JSONArray();
                for (String id : library.pendingProgress()) {
                    OfflineLibrary.Progress intent = library.progress(id);
                    if (intent == null) continue;
                    try {
                        JSONObject row = sendProgress(library, id, token, intent);
                        serverResponded = true;
                        if (row != null) progress.put(row);
                    } catch (Failure missing) {
                        if (missing.status != 404) throw missing;
                        serverResponded = true;
                        // A deleted article cannot accept progress. Retire only the
                        // revision we attempted, then keep syncing later articles.
                        library.reconcileProgress(id, intent.revision, null);
                        progress.put(new JSONObject().put("id", id).put("removed", true));
                    } catch (IOException offline) { unavailable = true; break; }
                }
                return new JSONObject().put("rows", updates).put("progress", progress)
                        .put("pending", !library.pending().isEmpty())
                        .put("progressPending", !library.pendingProgress().isEmpty())
                        // A completed sync has to reach the service for all queued
                        // edits. Transient 408/429/5xx are surfaced as IOException,
                        // so they must not clear the offline state just because this
                        // method returned normally with the remaining queue intact.
                        .put("syncConfirmed", serverResponded && !unavailable);
            }
            if (action.equals("articles")) {
                String after = args.optString("after");
                String feedId = args.optString("feedId");
                String folderId = args.has("folderId") && !args.isNull("folderId") ? args.getString("folderId") : null;
                String cacheKey = library.pageCacheKey(feedId, folderId, after);
                String path = "/api/native/articles?after=" + Uri.encode(after);
                if (!feedId.isEmpty()) path += "&feedId=" + Uri.encode(feedId);
                if (folderId != null) path += "&folderId=" + Uri.encode(folderId);
                JSONObject page = fetchCached(library, "page", cacheKey, path, token, feedId, after, folderId);
                return library.pageWithLocalEdits(page);
            }
            if (action.equals("search")) {
                String query = args.optString("query").trim();
                if (query.isEmpty()) throw new Failure("请输入关键词");
                int page = Math.max(1, args.optInt("page", 1));
                String path = "/api/articles/search?q=" + Uri.encode(query)
                        + "&page=" + page + "&pageSize=30&view=compact&includeVersions=true";
                String feedId = args.optString("feedId");
                if (!feedId.isEmpty()) path += "&feedId=" + Uri.encode(feedId);
                else if (args.has("folderId")) path += "&folderId=" + Uri.encode(args.optString("folderId"));
                try {
                    return request("GET", path, token, null).getJSONObject("data");
                } catch (IOException unavailable) {
                    throw new Failure("联网搜索需要连接网络，恢复网络后重试");
                }
            }
            String id = args.getString("id");
            if (id.isEmpty() || id.equals(".") || id.equals("..")) throw new Failure("无效的文章");
            String path = "/api/native/articles/" + Uri.encode(id);
            if (action.equals("article")) return library.overlay(fetchCached(library, "article", id, path, token));
            if (action.equals("progress")) {
                int value = Math.max(0, Math.min(100, args.getInt("value")));
                library.enqueueProgress(id, value);
                try {
                    JSONObject row = sendProgress(library, id, token);
                    return row.put("progressPending", !library.pendingProgress().isEmpty());
                } catch (IOException unavailable) {
                    return new JSONObject().put("id", id).put("readingProgress", value).put("progressPending", true);
                }
            }
            if (!action.equals("change")) throw new Failure("未知操作");
            String field = args.getString("field");
            if (!field.equals("isStarred") && !field.equals("isRead") && !field.equals("isReadLater")) throw new Failure("无效的操作");
            boolean value = args.getBoolean("value");
            // Compact search/group results lack laterVersion. Resolve it only on an explicit
            // read-later command, with the same account token as the conditional write.
            long version = field.equals("isReadLater") && !args.has("version")
                    ? request("GET", path, token, null).getJSONObject("data").getLong("laterVersion")
                    : args.getLong("version");
            if (field.equals("isStarred")) {
                library.enqueue(id, value, version);
                try {
                    JSONObject row = sendFavorite(library, id, token);
                    return row;
                } catch (IOException offline) {
                    return new JSONObject().put("id", id).put("isStarred", value).put("pending", true);
                }
            }
            JSONObject change = new JSONObject().put("field", field).put("value", value).put("version", version);
            JSONObject row = request("PATCH", path, token, change).getJSONObject("data");
            library.reconcile(id, row, false);
            return library.overlay(row);
        } catch (Failure failure) {
            if (failure.status == 401) { vault.clear(); library.clear(); }
            throw failure;
        }
    }

    // A disconnect can lose the response after the server commits an unsubscribe.
    // Read back the result without issuing a second destructive request.
    private void reconcileUncertainSubscriptions(OfflineLibrary library, String token) throws Exception {
        for (String id : library.unsubscribeChecks()) {
            String encoded = Uri.encode(id);
            JSONObject feed;
            try { feed = request("GET", "/api/feeds/" + encoded, token, null).getJSONObject("data"); }
            catch (Failure failure) {
                if (failure.status != 404) throw failure;
                library.applyUnsubscribe(new JSONArray().put(id), new JSONArray());
                continue;
            }
            if (feed.isNull("unsubscribedAt")) {
                library.finishCheck(id);
                continue;
            }
            JSONArray retained = new JSONArray();
            String after = "";
            do {
                JSONObject page = request("GET", "/api/native/articles?feedId=" + encoded + "&after=" + Uri.encode(after), token, null)
                        .getJSONObject("data");
                JSONArray rows = page.getJSONArray("articles");
                for (int i = 0; i < rows.length(); i++) retained.put(rows.getJSONObject(i));
                after = page.isNull("next") ? "" : page.getString("next");
            } while (!after.isEmpty());
            library.applyUnsubscribe(new JSONArray().put(id), retained);
        }
    }

    private JSONObject subscription(OfflineLibrary library, String token, JSONObject args) throws Exception {
        String operation = args.getString("operation");
        if (operation.equals("feeds") || operation.equals("folders")) {
            try {
                JSONObject list = request("GET", "/api/" + operation, token, null);
                library.save("subscriptions", operation, list);
                return list;
            } catch (IOException unavailable) {
                JSONObject cached = library.read("subscriptions", operation);
                if (cached == null) throw new Failure("订阅列表尚未缓存，请联网刷新");
                return cached.put("offline", true);
            }
        }
        String path;
        String method = "POST";
        JSONObject body = new JSONObject(args.toString());
        body.remove("operation");
        switch (operation) {
            case "addFeed": path = "/api/feeds"; break;
            case "moveFeeds": path = "/api/feeds/batch/move"; break;
            case "addFolder": path = "/api/folders"; break;
            case "orderFolders": path = "/api/folders/reorder"; break;
            case "updateFeed":
            case "renameFolder":
            case "removeFolder": {
                String id = body.getString("id");
                if (id.isEmpty() || id.equals(".") || id.equals("..")) throw new Failure("无效的订阅或文件夹");
                body.remove("id");
                path = (operation.equals("updateFeed") ? "/api/feeds/" : "/api/folders/") + Uri.encode(id);
                method = operation.equals("removeFolder") ? "DELETE" : "PUT";
                break;
            }
            case "unsubscribe":
                // Serialize this with favorite edits on the native request queue.
                // The server deletes unstarred articles as part of unsubscribe.
                for (String id : library.pending()) {
                    try {
                        sendFavorite(library, id, token);
                    } catch (IOException unavailable) {
                        throw new Failure("尚有收藏未同步，请联网后再退订");
                    }
                }
                if (library.acknowledgeFavoriteConflicts(body.getJSONArray("ids")))
                    throw new Failure("收藏状态已在其他设备修改，请核对后再次确认退订");
                library.trackUnsubscribe(body.getJSONArray("ids"));
                path = "/api/feeds/batch/unsubscribe";
                break;
            default: throw new Failure("未知订阅操作");
        }
        JSONObject result;
        try { result = request(method, path, token, method.equals("DELETE") ? null : body); }
        catch (IOException unavailable) { throw new Failure("暂时无法确认操作结果，请联网刷新后重试"); }
        if (operation.equals("unsubscribe")) {
            JSONObject change = result.getJSONObject("data");
            library.applyUnsubscribe(body.getJSONArray("ids"), change.getJSONArray("articles"));
        } else library.applyCatalog(operation, result.getJSONObject("data"));
        return result;
    }

    private JSONObject fetchCached(OfflineLibrary library, String kind, String id, String path, String token) throws Exception {
        return fetchCached(library, kind, id, path, token, "");
    }

    private JSONObject fetchCached(OfflineLibrary library, String kind, String id, String path, String token, String feedId) throws Exception {
        return fetchCached(library, kind, id, path, token, feedId, id);
    }

    private JSONObject fetchCached(OfflineLibrary library, String kind, String id, String path, String token, String feedId, String after) throws Exception {
        return fetchCached(library, kind, id, path, token, feedId, after, null);
    }

    private JSONObject fetchCached(OfflineLibrary library, String kind, String id, String path, String token, String feedId, String after, String folderId) throws Exception {
        JSONObject fresh;
        try { fresh = request("GET", path, token, null).getJSONObject("data"); }
        catch (IOException offline) {
            JSONObject cached = kind.equals("page") ? library.cachedPage(after, feedId, folderId) : library.read(kind, id);
            if (cached == null) throw new Failure(kind.equals("article") ? "这篇正文尚未缓存，请联网打开" : "尚无离线列表，请联网刷新");
            return cached.put("offline", true);
        }
        library.save(kind, id, fresh);
        return fresh;
    }

    private JSONObject sendFavorite(OfflineLibrary library, String id, String token) throws Exception {
        String path = "/api/native/articles/" + Uri.encode(id);
        JSONObject intent = library.favorite(id);
        JSONObject row;
        try { row = request("PATCH", path, token, intent).getJSONObject("data"); }
        catch (Failure failure) {
            if (failure.status == 404) {
                library.reconcile(id, null, true);
                return new JSONObject().put("id", id).put("removed", true);
            }
            if (failure.status != 409 || failure.current == null) throw failure;
            // A dropped response may mean the first write already succeeded.
            row = failure.current;
            boolean conflict = row.getBoolean("isStarred") != intent.getBoolean("value");
            row.put("conflict", conflict);
            library.reconcile(id, row, true);
            return row;
        }
        library.reconcile(id, row, true);
        return row;
    }

    private JSONObject sendProgress(OfflineLibrary library, String id, String token) throws Exception {
        return sendProgress(library, id, token, library.progress(id));
    }

    private JSONObject sendProgress(OfflineLibrary library, String id, String token, OfflineLibrary.Progress intent) throws Exception {
        if (intent == null) return null;
        JSONObject row = request("PUT", "/api/articles/" + Uri.encode(id) + "/progress?view=progress", token,
                new JSONObject().put("progress", intent.value)).getJSONObject("data");
        library.reconcileProgress(id, intent.revision, row);
        return row;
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
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                // Send the destructive POST once. If its response is lost, the
                // durable check recovers via GET instead of transport-level replay.
                if (path.equals("/api/feeds/batch/unsubscribe")) connection.setFixedLengthStreamingMode(payload.length);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(payload);
                }
            }
            int status = connection.getResponseCode();
            if (status == 408 || status == 429 || status >= 500) throw new IOException("服务暂不可用");
            if (status == 401 && token != null) throw new Failure(status, "请重新登录", null);
            if (status == 409) {
                try (BufferedReader input = new BufferedReader(new InputStreamReader(connection.getErrorStream(), StandardCharsets.UTF_8))) {
                    JSONObject envelope = readJson(input);
                    throw new Failure(status, envelope.optString("error", envelope.optString("message", "数据已变化，请刷新后重试")), envelope.optJSONObject("data"));
                }
            }
            if (status < 200 || status >= 300) throw new Failure(status, token == null ? "登录失败，请检查邮箱和密码" : "服务请求失败", null);
            try (BufferedReader input = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                return readJson(input);
            }
        } finally { connection.disconnect(); }
    }

    private JSONObject readJson(BufferedReader input) throws Exception {
        StringBuilder result = new StringBuilder();
        for (String line; (line = input.readLine()) != null;) result.append(line);
        return new JSONObject(result.toString());
    }
}
