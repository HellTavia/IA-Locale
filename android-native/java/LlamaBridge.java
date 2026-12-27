package com.flo.ialocale;

/** Accès direct à llama.cpp (bibliothèque native libialocale.so). */
public final class LlamaBridge {
    static {
        System.loadLibrary("ialocale");
    }

    private LlamaBridge() {}

    /** Reçoit chaque morceau de texte (UTF-8). Renvoyer false arrête la génération. */
    public interface TokenCallback {
        boolean onToken(byte[] utf8);
    }

    public static native void init(String nativeLibDir);

    /** @return null si le modèle est chargé, sinon le message d'erreur. */
    public static native String load(String path, int nCtx, int nThreads);

    public static native void unload();

    public static native void stop();

    /**
     * Génère la réponse à la conversation donnée.
     * @param stats reçoit {jetons du prompt calculés, jetons générés}
     * @return null si tout va bien, sinon le message d'erreur.
     */
    public static native String generate(String[] roles, String[] contents, float temperature,
                                         int maxTokens, boolean think, TokenCallback cb, int[] stats);
}
