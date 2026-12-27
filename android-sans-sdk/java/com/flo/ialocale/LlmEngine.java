package com.flo.ialocale;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Moteur llama.cpp partagé entre l'interface (plugin LocalLlm) et le serveur local
 * (ApiService). Une seule file d'exécution : jamais deux générations en même temps.
 */
final class LlmEngine {
    private LlmEngine() {}

    static final ExecutorService inference = Executors.newSingleThreadExecutor();
    static final AtomicBoolean stopFlag = new AtomicBoolean(false);
    static volatile boolean nativeReady = false;
    static volatile String loadedFile = null;
    static volatile int loadedCtx = 0;

    static File modelsDir(Context ctx) {
        File dir = new File(ctx.getFilesDir(), "models");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    static synchronized void ensureNative(Context ctx) {
        if (nativeReady) return;
        LlamaBridge.init(ctx.getApplicationInfo().nativeLibraryDir);
        nativeReady = true;
    }

    static int threadCount() {
        int cores = Runtime.getRuntime().availableProcessors();
        // les gros cœurs font l'essentiel du travail : au-delà de 4, ça ralentit souvent
        return Math.max(2, Math.min(4, cores - 2));
    }

    /** À appeler sur le fil {@link #inference}. @return null si OK, sinon le message d'erreur. */
    static String loadOnThread(Context ctx, String file, int nCtx) {
        ensureNative(ctx);
        if (file.equals(loadedFile) && nCtx == loadedCtx) return null;
        File f = new File(modelsDir(ctx), file);
        if (!f.exists()) return "Modèle absent du téléphone.";
        loadedFile = null;
        String err = LlamaBridge.load(f.getAbsolutePath(), nCtx, threadCount());
        if (err != null) return err;
        loadedFile = file;
        loadedCtx = nCtx;
        return null;
    }

    /** À appeler sur le fil {@link #inference}. */
    static void unloadOnThread() {
        if (!nativeReady) return;
        LlamaBridge.unload();
        loadedFile = null;
    }

    static List<String[]> listModels(Context ctx) {
        List<String[]> out = new ArrayList<>();
        File[] files = modelsDir(ctx).listFiles();
        if (files != null) for (File f : files) if (f.getName().endsWith(".gguf")) out.add(new String[]{f.getName(), String.valueOf(f.length())});
        return out;
    }

    /** Génération complète (bloquante) pour le serveur local : passe par la même file que l'appli. */
    static String chatBlocking(Context ctx, String file, String[] roles, String[] contents, float temperature, int maxTokens, int nCtx) throws Exception {
        Future<String> f = inference.submit(new java.util.concurrent.Callable<String>() {
            @Override public String call() throws Exception {
                String err = loadOnThread(ctx, file, nCtx);
                if (err != null) throw new Exception(err);
                stopFlag.set(false);
                final ByteArrayOutputStream acc = new ByteArrayOutputStream();
                int[] stats = new int[2];
                String gerr = LlamaBridge.generate(roles, contents, temperature, maxTokens, false, new LlamaBridge.TokenCallback() {
                    @Override public boolean onToken(byte[] bytes) {
                        acc.write(bytes, 0, bytes.length);
                        return !stopFlag.get();
                    }
                }, stats);
                if (gerr != null) throw new Exception(gerr);
                return new String(acc.toByteArray(), StandardCharsets.UTF_8);
            }
        });
        try {
            return f.get(15, TimeUnit.MINUTES);
        } catch (java.util.concurrent.ExecutionException e) {
            Throwable c = e.getCause();
            throw c instanceof Exception ? (Exception) c : new Exception(String.valueOf(c));
        }
    }
}
