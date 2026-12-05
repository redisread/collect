package com.jiahongw.collect;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.HashMap;
import java.util.Map;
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
        db.execSQL("CREATE TABLE IF NOT EXISTS favorites(id TEXT PRIMARY KEY, value INTEGER NOT NULL, version INTEGER NOT NULL)");
    }

    @Override public void close() { db.close(); }

    void clear() {
        db.beginTransaction();
        try {
            db.delete("documents", null, null);
            db.delete("favorites", null, null);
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
        return item;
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
        if (page.optBoolean("offline") && !page.isNull("next") && read("page", page.getString("next")) == null) {
            page.put("next", JSONObject.NULL);
        }
        return page.put("pending", !edits.isEmpty());
    }

    // Commit the authoritative state and clear the pending intent together.
    void reconcile(String id, JSONObject row, boolean finishFavorite) throws JSONException {
        db.beginTransaction();
        try {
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
            JSONObject body = read("article", id);
            if (body != null) {
                for (java.util.Iterator<String> keys = row.keys(); keys.hasNext();) {
                    String key = keys.next();
                    body.put(key, row.get(key));
                }
                save("article", id, body);
            }
            if (finishFavorite) discardFavorite(id);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    void discardFavorite(String id) { db.delete("favorites", "id=?", new String[]{id}); }
}
