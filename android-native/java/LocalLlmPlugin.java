package com.flo.ialocale;

import android.app.ActivityManager;
import android.content.Context;
import android.os.PowerManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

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
 * Plugin Capacitor « LocalLlm » : télécharge des modèles GGUF et les fait
 * tourner sur le téléphone avec llama.cpp.
 */
@CapacitorPlugin(name = "LocalLlm")
public class LocalLlmPlugin extends Plugin {

    // moteur partagé avec le serveur local (ApiService) : une seule génération à la fois
    private final ExecutorService inference = LlmEngine.inference;
    private final ExecutorService downloads = Executors.newCachedThreadPool();
    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();
    private final AtomicBoolean stopFlag = LlmEngine.stopFlag;

    private File modelsDir() {
        return LlmEngine.modelsDir(getContext());
    }

    private static boolean safeName(String name) {
        return name != null && name.matches("[A-Za-z0-9._+-]+\\.gguf");
    }


    @PluginMethod
    public void status(PluginCall call) {
        JSArray list = new JSArray();
        File[] files = modelsDir().listFiles();
        if (files != null) {
            for (File f : files) {
                if (!f.getName().endsWith(".gguf")) continue;
                JSObject o = new JSObject();
                o.put("file", f.getName());
                o.put("size", f.length());
                list.put(o);
            }
        }
        ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        JSObject ret = new JSObject();
        ret.put("models", list);
        ret.put("loaded", LlmEngine.loadedFile);
        ret.put("server", ApiService.isRunning());
        ret.put("ramMb", mi.totalMem / (1024 * 1024));
        call.resolve(ret);
    }

    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url");
        final String file = call.getString("file");
        if (url == null || !url.startsWith("https://") || !safeName(file)) {
            call.reject("Lien ou nom de fichier invalide.");
            return;
        }
        if (cancels.containsKey(file)) {
            call.reject("Ce modèle est déjà en cours de téléchargement.");
            return;
        }
        final AtomicBoolean cancel = new AtomicBoolean(false);
        cancels.put(file, cancel);

        downloads.execute(() -> {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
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
                    conn.setRequestProperty("User-Agent", "IA-Locale/1.0");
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
                    JSObject ret = new JSObject();
                    ret.put("file", file);
                    ret.put("size", done.length());
                    call.resolve(ret);
                    return;
                }
                if (code != 200 && code != 206) {
                    throw new Exception("le serveur a répondu " + code);
                }
                boolean append = code == 206 && have > 0;
                if (!append) have = 0;
                long len = conn.getContentLengthLong();
                long total = len > 0 ? len + have : -1;

                byte[] buf = new byte[256 * 1024];
                long received = have;
                long lastEmit = 0;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(part, append)) {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        if (cancel.get()) throw new InterruptedException("annulé");
                        out.write(buf, 0, n);
                        received += n;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit > 400) {
                            lastEmit = now;
                            JSObject ev = new JSObject();
                            ev.put("file", file);
                            ev.put("received", received);
                            ev.put("total", total);
                            notifyListeners("download", ev);
                        }
                    }
                }
                if (total > 0 && received < total) throw new Exception("téléchargement incomplet, relance-le pour reprendre");
                if (done.exists()) done.delete();
                if (!part.renameTo(done)) throw new Exception("impossible d'enregistrer le fichier");
                JSObject ret = new JSObject();
                ret.put("file", file);
                ret.put("size", done.length());
                call.resolve(ret);
            } catch (InterruptedException e) {
                part.delete();
                call.reject("Téléchargement annulé.");
            } catch (Exception e) {
                // le fichier partiel est gardé : le prochain essai reprendra où il s'est arrêté
                call.reject("Échec du téléchargement : " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
                cancels.remove(file);
                if (lock.isHeld()) lock.release();
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        AtomicBoolean c = cancels.get(call.getString("file", ""));
        if (c != null) c.set(true);
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        final String file = call.getString("file");
        if (!safeName(file)) { call.reject("Nom de fichier invalide."); return; }
        inference.execute(() -> {
            if (file.equals(LlmEngine.loadedFile)) LlmEngine.unloadOnThread();
            new File(modelsDir(), file).delete();
            new File(modelsDir(), file + ".part").delete();
            call.resolve();
        });
    }

    @PluginMethod
    public void load(PluginCall call) {
        final String file = call.getString("file");
        final int nCtx = call.getInt("nCtx", 4096);
        if (!safeName(file)) { call.reject("Nom de fichier invalide."); return; }
        inference.execute(() -> {
            try {
                String err = LlmEngine.loadOnThread(getContext(), file, nCtx);
                if (err != null) { call.reject(err); return; }
                call.resolve();
            } catch (Throwable t) {
                call.reject("Chargement impossible : " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void generate(PluginCall call) {
        final JSArray roles = call.getArray("roles");
        final JSArray contents = call.getArray("contents");
        final float temperature = call.getFloat("temperature", 0.7f);
        final int maxTokens = call.getInt("maxTokens", 2048);
        final boolean think = call.getBoolean("think", false);
        if (roles == null || contents == null || roles.length() != contents.length()) {
            call.reject("Conversation invalide.");
            return;
        }
        stopFlag.set(false);
        inference.execute(() -> {
            try {
                if (LlmEngine.loadedFile == null) { call.reject("Aucun modèle chargé."); return; }
                int n = roles.length();
                String[] r = new String[n];
                String[] c = new String[n];
                for (int i = 0; i < n; i++) {
                    r[i] = roles.getString(i);
                    c[i] = contents.getString(i);
                }
                final long t0 = System.nanoTime();
                final long[] firstToken = {0};
                int[] stats = new int[2];
                String err = LlamaBridge.generate(r, c, temperature, maxTokens, think, bytes -> {
                    if (firstToken[0] == 0) firstToken[0] = System.nanoTime();
                    JSObject ev = new JSObject();
                    ev.put("text", new String(bytes, StandardCharsets.UTF_8));
                    notifyListeners("token", ev);
                    return !stopFlag.get();
                }, stats);
                if (err != null) { call.reject(err); return; }
                long end = System.nanoTime();
                double genSec = firstToken[0] > 0 ? (end - firstToken[0]) / 1e9 : 0;
                JSObject ret = new JSObject();
                ret.put("tokens", stats[1]);
                ret.put("promptTokens", stats[0]);
                ret.put("promptMs", firstToken[0] > 0 ? (firstToken[0] - t0) / 1_000_000 : 0);
                ret.put("tps", genSec > 0 && stats[1] > 1 ? (stats[1] - 1) / genSec : 0);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("Erreur pendant la génération : " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopFlag.set(true);
        if (LlmEngine.nativeReady) LlamaBridge.stop();
        call.resolve();
    }

    // ------------------------------------------------------------------ serveur local

    /** Démarre le serveur local (127.0.0.1:11434) pour les autres applis. { model, nCtx } */
    @PluginMethod
    public void startServer(PluginCall call) {
        String model = call.getString("model");
        int nCtx = call.getInt("nCtx", 4096);
        // Android 13+ : autorisation d'afficher la notification du service (sinon il tourne quand même, sans notification)
        if (android.os.Build.VERSION.SDK_INT >= 33 && getActivity() != null
                && getContext().checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            getActivity().requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 4211);
        }
        try {
            ApiService.start(getContext(), model, nCtx);
        } catch (Exception e) {
            call.reject("Impossible de démarrer le serveur : " + e.getMessage());
            return;
        }
        // laisse le temps au service d'ouvrir le port
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            JSObject ret = new JSObject();
            ret.put("running", ApiService.isRunning());
            ret.put("port", LocalApiServer.DEFAULT_PORT);
            if (ApiService.lastError != null) ret.put("error", ApiService.lastError);
            call.resolve(ret);
        }, 600);
    }

    /** Change le modèle par défaut du serveur sans le redémarrer. */
    @PluginMethod
    public void setServerModel(PluginCall call) {
        ApiService.defaultModel = call.getString("model");
        call.resolve();
    }

    @PluginMethod
    public void stopServer(PluginCall call) {
        ApiService.stop(getContext());
        call.resolve();
    }

    @PluginMethod
    public void serverStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("running", ApiService.isRunning());
        ret.put("port", LocalApiServer.DEFAULT_PORT);
        ret.put("model", ApiService.defaultModel);
        if (ApiService.lastError != null) ret.put("error", ApiService.lastError);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        stopFlag.set(true);
        for (AtomicBoolean c : cancels.values()) c.set(true);
        // le moteur reste en mémoire si le serveur local tourne (Mon Budget peut l'utiliser)
        if (LlmEngine.nativeReady && !ApiService.isRunning()) inference.execute(LlmEngine::unloadOnThread);
        downloads.shutdownNow();
        super.handleOnDestroy();
    }
}
