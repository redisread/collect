package com.jiahongw.collect;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.Map;
import java.util.TreeMap;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** One active account per installation. Clear all tables before installing a new session. */
final class OfflineLibrary implements AutoCloseable {
    private final SQLiteDatabase db;

    OfflineLibrary(Context context) {
        File file = new File(context.getNoBackupFilesDir(), "reader-cache.db");
        db = SQLiteDatabase.openOrCreateDatabase(file, null);
        db.execSQL("CREATE TABLE IF NOT EXISTS documents(kind TEXT, id TEXT, data TEXT NOT NULL, PRIMARY KEY(kind,id))");
        db.execSQL("CREATE TABLE IF NOT EXISTS favorite_conflicts(feed_id TEXT PRIMARY KEY)");
        db.execSQL("CREATE TABLE IF NOT EXISTS unsubscribe_checks(id TEXT PRIMARY KEY)");
        db.execSQL("CREATE TABLE IF NOT EXISTS favorites(id TEXT PRIMARY KEY, value INTEGER NOT NULL, version INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS reading_progress(id TEXT PRIMARY KEY, value INTEGER NOT NULL, revision INTEGER NOT NULL)");
    }

    @Override public void close() { db.close(); }

    void clear() {
        db.beginTransaction();
        try {
            db.delete("documents", null, null);
            db.delete("favorites", null, null);
            db.delete("reading_progress", null, null);
            db.delete("unsubscribe_checks", null, null);
            db.delete("favorite_conflicts", null, null);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    JSONObject read(String kind, String id) throws JSONException {
        try (SQLiteStatement query = db.compileStatement("SELECT data FROM documents WHERE kind=? AND id=?")) {
            query.bindString(1, kind);
            query.bindString(2, id);
            try { return new JSONObject(query.simpleQueryForString()); }
            catch (android.database.sqlite.SQLiteDoneException missing) { return null; }
        }
    }

    void save(String kind, String id, JSONObject data) {
        db.execSQL("INSERT OR REPLACE INTO documents(kind,id,data) VALUES(?,?,?)",
                new Object[]{kind, id, data.toString()});
        // Retain the first page for cold start even after paging far into a large library.
        int limit = kind.equals("page") ? 8 : 64;
        db.execSQL("DELETE FROM documents WHERE rowid IN (SELECT rowid FROM documents " +
                "WHERE kind=? AND id<>'' ORDER BY rowid DESC LIMIT -1 OFFSET ?)", new Object[]{kind, limit});
    }

    void enqueue(String id, boolean value, long version) {
        db.execSQL("INSERT OR REPLACE INTO favorites(id,value,version) " +
                "VALUES(?,?,COALESCE((SELECT version FROM favorites WHERE id=?),?))",
                new Object[]{id, value ? 1 : 0, id, version});
    }

    JSONObject favorite(String id) throws JSONException {
        try (Cursor c = db.rawQuery("SELECT value,version FROM favorites WHERE id=?", new String[]{id})) {
            return c.moveToFirst() ? new JSONObject().put("field", "isStarred").put("value", c.getInt(0) != 0)
                    .put("version", c.getLong(1)) : null;
        }
    }

    private List<String> ids(String query) {
        List<String> result = new ArrayList<>();
        try (Cursor c = db.rawQuery(query, null)) { while (c.moveToNext()) result.add(c.getString(0)); }
        return result;
    }

    List<String> pending() { return ids("SELECT id FROM favorites ORDER BY rowid"); }

    JSONObject overlay(JSONObject item) throws JSONException {
        JSONObject edit = favorite(item.getString("id"));
        if (edit != null) item.put("isStarred", edit.getBoolean("value"));
        return overlayProgress(item);
    }

    private JSONObject overlayProgress(JSONObject item) throws JSONException {
        Progress progress = progress(item.getString("id"));
        if (progress != null) item.put("readingProgress", progress.value).put("progressPending", true);
        return item;
    }

    static final class Progress { final int value; final long revision; Progress(int value, long revision) { this.value = value; this.revision = revision; } }
    Progress progress(String id) {
        try (Cursor c = db.rawQuery("SELECT value,revision FROM reading_progress WHERE id=?", new String[]{id})) {
            return c.moveToFirst() ? new Progress(c.getInt(0), c.getLong(1)) : null;
        }
    }
    Progress enqueueProgress(String id, int value) {
        db.execSQL("INSERT INTO reading_progress(id,value,revision) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET value=excluded.value,revision=reading_progress.revision+1", new Object[]{id, value});
        return progress(id);
    }
    List<String> pendingProgress() { return ids("SELECT id FROM reading_progress ORDER BY rowid"); }
    void reconcileProgress(String id, long revision, JSONObject row) throws JSONException {
        db.beginTransaction();
        try {
            if (row != null) {
                for (String cursor : ids("SELECT id FROM documents WHERE kind='page'")) {
                    JSONObject page = read("page", cursor); JSONArray articles = page.getJSONArray("articles");
                    for (int i = 0; i < articles.length(); i++) if (articles.getJSONObject(i).getString("id").equals(id)) {
                        articles.getJSONObject(i).put("readingProgress", row.optInt("readingProgress"));
                        save("page", cursor, page); break;
                    }
                }
                JSONObject body = read("article", id);
                if (body != null) { body.put("readingProgress", row.optInt("readingProgress")); save("article", id, body); }
            } else {
                removeCachedArticle(id);
            }
            db.delete("reading_progress", "id=? AND revision=?", new String[]{id, Long.toString(revision)});
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    private void removeCachedArticle(String id) throws JSONException {
        for (String cursor : ids("SELECT id FROM documents WHERE kind='page'")) {
            JSONObject page = read("page", cursor); JSONArray articles = page.getJSONArray("articles");
            boolean removed = false;
            for (int i = articles.length() - 1; i >= 0; i--) {
                if (articles.getJSONObject(i).getString("id").equals(id)) {
                    articles.remove(i);
                    removed = true;
                }
            }
            if (removed) save("page", cursor, page);
        }
        db.delete("documents", "kind=? AND id=?", new String[]{"article", id});
    }

    // Online cursors may point at evicted pages. Rebuild a keyset over the rows
    // actually on disk, including opened articles whose original page was evicted.
    JSONObject cachedPage(String after, String feedId, String folderId) throws JSONException {
        List<String> pages = ids("SELECT id FROM documents WHERE kind='page' ORDER BY rowid");
        List<String> bodies = ids("SELECT id FROM documents WHERE kind='article'");
        Set<String> folderFeeds = folderId == null ? null : cachedFolderFeeds(folderId);
        if (folderId != null && folderFeeds == null) return null;
        JSONArray scopedRows = null;
        if (folderId != null) {
            // Keep the exact empty response as a fallback for a folder with no
            // matching cached rows. Newer rows from other cached scopes must win.
            JSONObject scopedPage = read("page", pageCacheKey(feedId, folderId, after));
            scopedRows = scopedPage == null ? null : scopedPage.optJSONArray("articles");
        }
        if (pages.isEmpty() && bodies.isEmpty()) return null;
        TreeMap<String, JSONObject> rows = new TreeMap<>();
        for (String cursor : pages) {
            JSONArray articles = read("page", cursor).getJSONArray("articles");
            for (int i = 0; i < articles.length(); i++) {
                JSONObject row = articles.getJSONObject(i);
                if (!matchesScope(row, feedId, folderId, folderFeeds)) continue;
                rows.put(row.getString("id"), row);
            }
        }
        for (String id : bodies) {
            if (rows.containsKey(id)) continue;
            JSONObject item = read("article", id);
            if (!matchesScope(item, feedId, folderId, folderFeeds)) continue;
            item.remove("content");
            item.remove("contentText");
            item.remove("images");
            rows.put(id, item);
        }
        if (rows.isEmpty()) {
            if (scopedRows == null || scopedRows.length() != 0) return null;
            return new JSONObject().put("articles", new JSONArray()).put("next", JSONObject.NULL);
        }
        JSONArray page = new JSONArray();
        Object next = JSONObject.NULL;
        for (JSONObject row : rows.tailMap(after, false).values()) {
            if (page.length() == 200) {
                next = page.getJSONObject(199).getString("id");
                break;
            }
            page.put(row);
        }
        return new JSONObject().put("articles", page).put("next", next);
    }

    String pageCacheKey(String feedId, String folderId, String after) {
        if (folderId != null) {
            return "folder:" + folderId + (feedId.isEmpty() ? "" : ":feed:" + feedId) + ":" + after;
        }
        return (feedId.isEmpty() ? "all:" : "feed:" + feedId + ":") + after;
    }

    private boolean matchesScope(JSONObject row, String feedId, String folderId, Set<String> folderFeeds) {
        String rowFeedId = row.optString("feedId");
        if (folderId != null && !folderFeeds.contains(rowFeedId)) return false;
        return feedId.isEmpty() || feedId.equals(rowFeedId);
    }

    // Folder membership is trusted offline only when both last-confirmed catalogs
    // establish the folder and its current member feeds. Unknown relationships must
    // never widen a folder view into the all-articles cache.
    private Set<String> cachedFolderFeeds(String folderId) throws JSONException {
        JSONObject feedCatalog = read("subscriptions", "feeds");
        JSONArray feedRows = feedCatalog == null ? null : feedCatalog.optJSONArray("data");
        if (feedRows == null) return null;

        if (!folderId.isEmpty()) {
            JSONObject folderCatalog = read("subscriptions", "folders");
            JSONArray folderRows = folderCatalog == null ? null : folderCatalog.optJSONArray("data");
            if (folderRows == null) return null;
            boolean knownFolder = false;
            for (int i = 0; i < folderRows.length(); i++) {
                if (folderId.equals(folderRows.getJSONObject(i).optString("id"))) {
                    knownFolder = true;
                    break;
                }
            }
            if (!knownFolder) return null;
        }

        Set<String> memberIds = new HashSet<>();
        for (int i = 0; i < feedRows.length(); i++) {
            JSONObject feed = feedRows.getJSONObject(i);
            if (feed.has("unsubscribedAt") && !feed.isNull("unsubscribedAt")) continue;
            if (!feed.has("folderId")) continue;
            String memberFolderId = feed.isNull("folderId") ? "" : feed.optString("folderId");
            if (folderId.equals(memberFolderId)) memberIds.add(feed.optString("id"));
        }
        return memberIds;
    }

    JSONObject pageWithLocalEdits(JSONObject page) throws JSONException {
        Map<String, Boolean> edits = new HashMap<>();
        try (Cursor cursor = db.rawQuery("SELECT id,value FROM favorites", null)) {
            while (cursor.moveToNext()) edits.put(cursor.getString(0), cursor.getInt(1) != 0);
        }
        JSONArray articles = page.getJSONArray("articles");
        for (int i = 0; i < articles.length(); i++) {
            JSONObject article = articles.getJSONObject(i);
            Boolean value = edits.get(article.getString("id"));
            if (value != null) article.put("isStarred", value);
        }
        for (int i = 0; i < articles.length(); i++) {
            overlayProgress(articles.getJSONObject(i));
        }
        return page.put("pending", !edits.isEmpty()).put("progressPending", !pendingProgress().isEmpty());
    }

    // Commit the authoritative state and clear the pending intent together.
    void reconcile(String id, JSONObject row, boolean finishFavorite) throws JSONException {
        db.beginTransaction();
        try {
            if (row == null) {
                removeCachedArticle(id);
            } else {
                for (String cursor : ids("SELECT id FROM documents WHERE kind='page'")) {
                    JSONObject page = read("page", cursor);
                    JSONArray articles = page.getJSONArray("articles");
                    for (int i = 0; i < articles.length(); i++) {
                        if (articles.getJSONObject(i).getString("id").equals(id)) {
                            articles.put(i, row);
                            save("page", cursor, page);
                            break;
                        }
                    }
                }
            }
            JSONObject body = read("article", id);
            if (row != null && body != null) {
                for (java.util.Iterator<String> keys = row.keys(); keys.hasNext();) {
                    String key = keys.next();
                    body.put(key, row.get(key));
                }
                save("article", id, body);
            }
            if (finishFavorite) {
                discardFavorite(id);
                if (row != null && row.optBoolean("conflict")) {
                    db.execSQL("INSERT OR IGNORE INTO favorite_conflicts VALUES(?)", new Object[]{row.getString("feedId")});
                }
            }
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    // Background replay can resolve a conflict just before confirmation enters the queue.
    // Require a fresh confirmation for the affected feed even across a process restart.
    boolean acknowledgeFavoriteConflicts(JSONArray selected) throws JSONException {
        boolean found = false;
        db.beginTransaction();
        try {
            for (int i = 0; i < selected.length(); i++) {
                if (db.delete("favorite_conflicts", "feed_id=?", new String[]{selected.getString(i)}) > 0) found = true;
            }
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
        return found;
    }

    void trackUnsubscribe(JSONArray selected) throws JSONException {
        db.beginTransaction();
        try {
            for (int i = 0; i < selected.length(); i++)
                db.execSQL("INSERT OR IGNORE INTO unsubscribe_checks VALUES(?)", new Object[]{selected.getString(i)});
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    List<String> unsubscribeChecks() { return ids("SELECT id FROM unsubscribe_checks"); }
    void finishCheck(String id) { db.delete("unsubscribe_checks", "id=?", new String[]{id}); }

    void applyCatalog(String operation, JSONObject change) throws JSONException {
        String kind = operation.endsWith("Folder") || operation.equals("orderFolders") ? "folders" : "feeds";
        JSONObject catalog = read("subscriptions", kind);
        if (catalog == null) return;
        JSONArray rows = catalog.getJSONArray("data");
        db.beginTransaction();
        try {
            if (operation.equals("removeFolder")) {
                String id = change.getString("id");
                for (int i = rows.length() - 1; i >= 0; i--) {
                    if (id.equals(rows.getJSONObject(i).getString("id"))) rows.remove(i);
                }
                JSONObject feeds = read("subscriptions", "feeds");
                if (feeds != null) {
                    JSONArray sources = feeds.getJSONArray("data");
                    for (int i = 0; i < sources.length(); i++) {
                        JSONObject source = sources.getJSONObject(i);
                        if (id.equals(source.optString("folderId"))) source.put("folderId", JSONObject.NULL);
                    }
                    save("subscriptions", "feeds", feeds);
                }
            } else if (operation.equals("orderFolders")) {
                JSONArray folders = change.getJSONArray("folders");
                List<JSONObject> sorted = new ArrayList<>();
                for (int i = 0; i < folders.length(); i++) sorted.add(folders.getJSONObject(i));
                sorted.sort(java.util.Comparator.comparingInt(folder -> folder.optInt("sortOrder")));
                catalog.put("data", new JSONArray(sorted));
            } else {
                JSONArray updates = operation.equals("moveFeeds") ? change.getJSONArray("feeds") : new JSONArray().put(change);
                for (int i = 0; i < updates.length(); i++) {
                    JSONObject update = updates.getJSONObject(i);
                    int index = 0;
                    while (index < rows.length() && !rows.getJSONObject(index).getString("id").equals(update.getString("id"))) index++;
                    JSONObject merged = index < rows.length() ? rows.getJSONObject(index) : new JSONObject();
                    for (java.util.Iterator<String> keys = update.keys(); keys.hasNext();) {
                        String key = keys.next();
                        merged.put(key, update.get(key));
                    }
                    rows.put(index, merged);
                }
            }
            save("subscriptions", kind, catalog);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    void applyUnsubscribe(JSONArray selected, JSONArray retained) throws JSONException {
        Set<String> feedIds = new HashSet<>();
        for (int i = 0; i < selected.length(); i++) feedIds.add(selected.getString(i));
        Map<String, JSONObject> kept = new HashMap<>();
        for (int i = 0; i < retained.length(); i++) {
            JSONObject row = retained.getJSONObject(i);
            kept.put(row.getString("id"), row);
        }
        db.beginTransaction();
        try {
            for (String cursor : ids("SELECT id FROM documents WHERE kind='page'")) {
                JSONObject page = read("page", cursor);
                JSONArray rows = page.getJSONArray("articles");
                for (int i = rows.length() - 1; i >= 0; i--) {
                    JSONObject row = rows.getJSONObject(i);
                    if (!feedIds.contains(row.getString("feedId"))) continue;
                    JSONObject current = kept.get(row.getString("id"));
                    if (current == null) rows.remove(i);
                    else rows.put(i, current);
                }
                save("page", cursor, page);
            }
            for (String id : ids("SELECT id FROM documents WHERE kind='article'")) {
                JSONObject article = read("article", id);
                if (!feedIds.contains(article.getString("feedId"))) continue;
                JSONObject current = kept.get(id);
                if (current == null) db.delete("documents", "kind='article' AND id=?", new String[]{id});
                else {
                    for (java.util.Iterator<String> keys = current.keys(); keys.hasNext();) {
                        String key = keys.next();
                        article.put(key, current.get(key));
                    }
                    save("article", id, article);
                }
            }
            JSONObject catalog = read("subscriptions", "feeds");
            if (catalog != null) {
                JSONArray feeds = catalog.getJSONArray("data");
                for (int i = feeds.length() - 1; i >= 0; i--)
                    if (feedIds.contains(feeds.getJSONObject(i).getString("id"))) feeds.remove(i);
                save("subscriptions", "feeds", catalog);
            }
            for (String id : feedIds) finishCheck(id);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    void discardFavorite(String id) { db.delete("favorites", "id=?", new String[]{id}); }
}
