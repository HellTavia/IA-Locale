package com.flo.ialocale;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Pont entre l'interface web (WebView) et le moteur natif, sans Capacitor.
 * Côté JavaScript : window.IALocaleNative.call(id, méthode, argsJson) ; la réponse
 * revient par window.__ialocale._resolve(id, ok, données) et les événements
 * (« token », « download ») par window.__ialocale._emit(nom, données).
 * Les méthodes sont les mêmes que celles de l'ancien plugin LocalLlm.
 */
final class NativeBridge {
    private static final String TAG = "IALocale";

    private final Activity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService inference = LlmEngine.inference;
    private final ExecutorService downloads = Executors.newCachedThreadPool();
    private final ExecutorService calls = Executors.newCachedThreadPool();
    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<String, AtomicBoolean>();
    private final AtomicBoolean stopFlag = LlmEngine.stopFlag;

    NativeBridge(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    private Context ctx() { return activity.getApplicationContext(); }

    private File modelsDir() { return LlmEngine.modelsDir(ctx()); }

    private static boolean safeName(String name) {
        return name != null && name.matches("[A-Za-z0-9._+-]+\\.gguf");
    }

    // ------------------------------------------------------------------ envoi vers JS

    private void js(final String code) {
        main.post(new Runnable() {
            @Override public void run() {
                try { web.evaluateJavascript(code, null); } catch (Throwable t) { Log.w(TAG, "evaluateJavascript", t); }
            }
        });
    }

    private void resolve(String id, JSONObject data) {
        js("window.__ialocale&&window.__ialocale._resolve(" + JSONObject.quote(id) + ",true," + (data == null ? "{}" : data.toString()) + ")");
    }

    private void reject(String id, String message) {
        js("window.__ialocale&&window.__ialocale._resolve(" + JSONObject.quote(id) + ",false," + JSONObject.quote(message == null ? "Erreur" : message) + ")");
    }

    private void emit(String event, JSONObject data) {
        js("window.__ialocale&&window.__ialocale._emit(" + JSONObject.quote(event) + "," + data.toString() + ")");
    }

    private static JSONObject obj(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1] == null ? JSONObject.NULL : kv[i + 1]);
        } catch (Exception ignored) { }
        return o;
    }

    // ------------------------------------------------------------------ entrée depuis JS

    @JavascriptInterface
    public void call(final String id, final String method, final String argsJson) {
        calls.execute(new Runnable() {
            @Override public void run() {
                JSONObject a;
                try { a = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson); }
                catch (Exception e) { reject(id, "Arguments invalides"); return; }
                try {
                    dispatch(id, method, a);
                } catch (Throwable t) {
                    Log.e(TAG, method, t);
                    reject(id, "Erreur interne (" + method + ") : " + t.getMessage());
                }
            }
        });
    }

    private void dispatch(String id, String method, JSONObject a) throws Exception {
        if ("status".equals(method)) status(id);
        else if ("download".equals(method)) download(id, a.optString("url", null), a.optString("file", null));
        else if ("cancelDownload".equals(method)) { AtomicBoolean c = cancels.get(a.optString("file", "")); if (c != null) c.set(true); resolve(id, null); }
        else if ("remove".equals(method)) remove(id, a.optString("file", null));
        else if ("load".equals(method)) load(id, a.optString("file", null), a.optInt("nCtx", 4096));
        else if ("generate".equals(method)) generate(id, a);
        else if ("stop".equals(method)) { stopFlag.set(true); if (LlmEngine.nativeReady) LlamaBridge.stop(); resolve(id, null); }
        else if ("startServer".equals(method)) startServer(id, a.optString("model", null), a.optInt("nCtx", 4096));
        else if ("setServerModel".equals(method)) { ApiService.defaultModel = a.optString("model", null); resolve(id, null); }
        else if ("stopServer".equals(method)) { ApiService.stop(ctx()); resolve(id, null); }
        else if ("serverStatus".equals(method)) resolve(id, serverInfo());
        else reject(id, "Méthode inconnue : " + method);
    }

    // ------------------------------------------------------------------ modèles

    private void status(String id) throws Exception {
        JSONArray list = new JSONArray();
        File[] files = modelsDir().listFiles();
        if (files != null) {
            for (File f : files) {
                if (!f.getName().endsWith(".gguf")) continue;
                list.put(obj("file", f.getName(), "size", f.length()));
            }
        }
        ActivityManager am = (ActivityManager) ctx().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        resolve(id, obj("models", list, "loaded", LlmEngine.loadedFile, "server", ApiService.isRunning(),
                "ramMb", mi.totalMem / (1024 * 1024)));
    }

    private void download(final String id, final String url, final String file) {
        if (url == null || !url.startsWith("https://") || !safeName(file)) { reject(id, "Lien ou nom de fichier invalide."); return; }
        if (cancels.containsKey(file)) { reject(id, "Ce modèle est déjà en cours de téléchargement."); return; }
        final AtomicBoolean cancel = new AtomicBoolean(false);
        cancels.put(file, cancel);
        downloads.execute(new Runnable() {
            @Override public void run() { doDownload(id, url, file, cancel); }
        });
    }

    private void doDownload(String id, String url, String file, AtomicBoolean cancel) {
        PowerManager pm = (PowerManager) ctx().getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ialocale:download");
        lock.acquire(3 * 60 * 60 * 1000L);
        File part = new File(modelsDir(), file + ".part");
        File done = new File(modelsDir(), file);
        HttpURLConnection conn = null;
        try {
            long have = part.exists() ? part.length() : 0;
            String current = url;
            int code = 0;
            // suit les redirections (Hugging Face renvoie vers son CDN)
            for (int hop = 0; hop < 8; hop++) {
                conn = (HttpURLConnection) new URL(current).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", "IA-Locale/1.1");
                if (have > 0) conn.setRequestProperty("Range", "bytes=" + have + "-");
                code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null) break;
                    current = new URL(new URL(current), loc).toString();
                    continue;
                }
                break;
            }
            if (code == 416 && have > 0) { // déjà entièrement téléchargé
                if (done.exists()) done.delete();
                if (!part.renameTo(done)) throw new Exception("impossible d'enregistrer le fichier");
                resolve(id, obj("file", file, "size", done.length()));
                return;
            }
            if (code != 200 && code != 206) throw new Exception("le serveur a répondu " + code);
            boolean append = code == 206 && have > 0;
            if (!append) have = 0;
            long len = conn.getContentLengthLong();
            long total = len > 0 ? len + have : -1;
            byte[] buf = new byte[256 * 1024];
            long received = have;
            long lastEmit = 0;
            InputStream in = conn.getInputStream();
            FileOutputStream out = new FileOutputStream(part, append);
            try {
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (cancel.get()) throw new InterruptedException("annulé");
                    out.write(buf, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit > 400) {
                        lastEmit = now;
                        emit("download", obj("file", file, "received", received, "total", total));
                    }
                }
            } finally {
                try { out.close(); } catch (Exception ignored) { }
                try { in.close(); } catch (Exception ignored) { }
            }
            if (total > 0 && received < total) throw new Exception("téléchargement incomplet, relance-le pour reprendre");
            if (done.exists()) done.delete();
            if (!part.renameTo(done)) throw new Exception("impossible d'enregistrer le fichier");
            resolve(id, obj("file", file, "size", done.length()));
        } catch (InterruptedException e) {
            part.delete();
            reject(id, "Téléchargement annulé.");
        } catch (Exception e) {
            // le fichier partiel est gardé : le prochain essai reprendra où il s'est arrêté
            reject(id, "Échec du téléchargement : " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
            cancels.remove(file);
            if (lock.isHeld()) lock.release();
        }
    }

    private void remove(final String id, final String file) {
        if (!safeName(file)) { reject(id, "Nom de fichier invalide."); return; }
        inference.execute(new Runnable() {
            @Override public void run() {
                if (file.equals(LlmEngine.loadedFile)) LlmEngine.unloadOnThread();
                new File(modelsDir(), file).delete();
                new File(modelsDir(), file + ".part").delete();
                resolve(id, null);
            }
        });
    }

    private void load(final String id, final String file, final int nCtx) {
        if (!safeName(file)) { reject(id, "Nom de fichier invalide."); return; }
        inference.execute(new Runnable() {
            @Override public void run() {
                try {
                    String err = LlmEngine.loadOnThread(ctx(), file, nCtx);
                    if (err != null) reject(id, err); else resolve(id, null);
                } catch (Throwable t) {
                    reject(id, "Chargement impossible : " + t.getMessage());
                }
            }
        });
    }

    private void generate(final String id, JSONObject a) throws Exception {
        final JSONArray roles = a.optJSONArray("roles");
        final JSONArray contents = a.optJSONArray("contents");
        final float temperature = (float) a.optDouble("temperature", 0.7);
        final int maxTokens = a.optInt("maxTokens", 2048);
        final boolean think = a.optBoolean("think", false);
        if (roles == null || contents == null || roles.length() != contents.length()) { reject(id, "Conversation invalide."); return; }
        stopFlag.set(false);
        inference.execute(new Runnable() {
            @Override public void run() {
                try {
                    if (LlmEngine.loadedFile == null) { reject(id, "Aucun modèle chargé."); return; }
                    int n = roles.length();
                    String[] r = new String[n];
                    String[] c = new String[n];
                    for (int i = 0; i < n; i++) { r[i] = roles.getString(i); c[i] = contents.getString(i); }
                    final long t0 = System.nanoTime();
                    final long[] firstToken = {0};
                    int[] stats = new int[2];
                    String err = LlamaBridge.generate(r, c, temperature, maxTokens, think, new LlamaBridge.TokenCallback() {
                        @Override public boolean onToken(byte[] bytes) {
                            if (firstToken[0] == 0) firstToken[0] = System.nanoTime();
                            emit("token", obj("text", new String(bytes, StandardCharsets.UTF_8)));
                            return !stopFlag.get();
                        }
                    }, stats);
                    if (err != null) { reject(id, err); return; }
                    long end = System.nanoTime();
                    double genSec = firstToken[0] > 0 ? (end - firstToken[0]) / 1e9 : 0;
                    resolve(id, obj("tokens", stats[1], "promptTokens", stats[0],
                            "promptMs", firstToken[0] > 0 ? (firstToken[0] - t0) / 1000000L : 0,
                            "tps", genSec > 0 && stats[1] > 1 ? (stats[1] - 1) / genSec : 0));
                } catch (Throwable t) {
                    reject(id, "Erreur pendant la génération : " + t.getMessage());
                }
            }
        });
    }

    // ------------------------------------------------------------------ serveur local

    private JSONObject serverInfo() {
        JSONObject o = obj("running", ApiService.isRunning(), "port", LocalApiServer.DEFAULT_PORT, "model", ApiService.defaultModel);
        if (ApiService.lastError != null) { try { o.put("error", ApiService.lastError); } catch (Exception ignored) { } }
        return o;
    }

    private void startServer(final String id, String model, int nCtx) {
        // Android 13+ : autorisation d'afficher la notification du service
        if (Build.VERSION.SDK_INT >= 33
                && ctx().checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            main.post(new Runnable() {
                @Override public void run() { activity.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 4211); }
            });
        }
        try {
            ApiService.start(ctx(), model, nCtx);
        } catch (Exception e) {
            reject(id, "Impossible de démarrer le serveur : " + e.getMessage());
            return;
        }
        // laisse le temps au service d'ouvrir le port
        main.postDelayed(new Runnable() {
            @Override public void run() { resolve(id, serverInfo()); }
        }, 600);
    }

    void destroy() {
        stopFlag.set(true);
        for (AtomicBoolean c : cancels.values()) c.set(true);
        // le moteur reste en mémoire si le serveur local tourne (Mon Budget peut l'utiliser)
        if (LlmEngine.nativeReady && !ApiService.isRunning()) {
            inference.execute(new Runnable() { @Override public void run() { LlmEngine.unloadOnThread(); } });
        }
        downloads.shutdownNow();
        calls.shutdown();
    }
}
