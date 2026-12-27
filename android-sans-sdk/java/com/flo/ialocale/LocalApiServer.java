package com.flo.ialocale;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Petit serveur HTTP compatible avec l'API d'Ollama, uniquement sur 127.0.0.1 :
 * les autres applis du téléphone (ex. Mon Budget) utilisent le modèle déjà téléchargé
 * par IA Locale, exactement comme elles utiliseraient Ollama sur le PC.
 *
 *   GET  /              → « Ollama is running »
 *   GET  /api/version
 *   GET  /api/tags      → modèles GGUF présents sur le téléphone
 *   POST /api/chat      → { model, messages, stream, format, options:{temperature,num_ctx,num_predict} }
 *   POST /api/generate  → { model, prompt, system, stream, format, options }
 *
 * Indépendant d'Android : la génération passe par l'interface {@link Backend}.
 */
final class LocalApiServer {

    interface Backend {
        /** Fichiers .gguf disponibles, avec leur taille en octets. */
        List<String[]> models();

        /** Modèle utilisé quand la requête n'en précise pas un qui existe. */
        String defaultModel();

        /** Génère la réponse complète (bloquant, une génération à la fois). */
        String chat(String modelFile, String[] roles, String[] contents, float temperature, int maxTokens, int nCtx) throws Exception;
    }

    static final int DEFAULT_PORT = 11434;

    private final Backend backend;
    private final int port;
    private final int defaultCtx;
    private ServerSocket socket;
    private ExecutorService pool;
    private volatile boolean running;

    LocalApiServer(Backend backend, int port, int defaultCtx) {
        this.backend = backend;
        this.port = port;
        this.defaultCtx = defaultCtx;
    }

    synchronized void start() throws Exception {
        if (running) return;
        socket = new ServerSocket(port, 16, InetAddress.getByName("127.0.0.1"));
        socket.setReuseAddress(true);
        pool = Executors.newFixedThreadPool(4);
        running = true;
        Thread t = new Thread(new Runnable() { @Override public void run() { acceptLoop(); } }, "ialocale-api");
        t.setDaemon(true);
        t.start();
    }

    synchronized void stop() {
        running = false;
        try { if (socket != null) socket.close(); } catch (Exception ignored) { }
        if (pool != null) pool.shutdownNow();
    }

    boolean isRunning() { return running; }

    int port() { return port; }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket s = socket.accept();
                pool.execute(new Runnable() { @Override public void run() { handle(s); } });
            } catch (SocketException e) {
                if (!running) return;
            } catch (Exception ignored) { }
        }
    }

    // ------------------------------------------------------------------ HTTP

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(30000);
            InputStream in = sock.getInputStream();
            String head = readHead(in);
            if (head == null) return;
            String[] lines = head.split("\r\n");
            String[] req = lines[0].split(" ");
            if (req.length < 2) { send(sock, 400, "text/plain", "Bad Request"); return; }
            String method = req[0], path = req[1].split("\\?")[0];
            int len = 0;
            for (int k = 1; k < lines.length; k++) {
                int c = lines[k].indexOf(':');
                if (c > 0 && lines[k].substring(0, c).trim().equalsIgnoreCase("content-length")) {
                    len = Integer.parseInt(lines[k].substring(c + 1).trim());
                }
            }
            if (len > 8 * 1024 * 1024) { send(sock, 413, "text/plain", "Too large"); return; }
            byte[] body = new byte[len];
            int got = 0;
            while (got < len) {
                int n = in.read(body, got, len - got);
                if (n < 0) break;
                got += n;
            }
            String text = new String(body, 0, got, StandardCharsets.UTF_8);
            sock.setSoTimeout(0);
            route(sock, method, path, text);
        } catch (Exception ignored) { }
    }

    private static String readHead(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int prev3 = 0, prev2 = 0, prev1 = 0, c;
        while ((c = in.read()) >= 0) {
            b.write(c);
            if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && c == '\n') break;
            prev3 = prev2; prev2 = prev1; prev1 = c;
            if (b.size() > 64 * 1024) return null;
        }
        if (b.size() == 0) return null;
        return b.toString("ISO-8859-1");
    }

    private void route(Socket sock, String method, String path, String body) throws Exception {
        if (method.equals("OPTIONS")) { send(sock, 204, "text/plain", ""); return; }
        if (method.equals("GET") && (path.equals("/") || path.isEmpty())) { send(sock, 200, "text/plain", "Ollama is running (IA Locale)"); return; }
        if (method.equals("GET") && path.equals("/api/version")) { send(sock, 200, "application/json", "{\"version\":\"ialocale-1\"}"); return; }
        if (method.equals("GET") && path.equals("/api/tags")) { send(sock, 200, "application/json", tagsJson()); return; }
        if (method.equals("POST") && (path.equals("/api/chat") || path.equals("/api/generate"))) {
            Map<String, Object> req;
            try { req = MiniJson.obj(MiniJson.parse(body)); }
            catch (Exception e) { send(sock, 400, "application/json", "{\"error\":" + MiniJson.quote("JSON invalide : " + e.getMessage()) + "}"); return; }
            answer(sock, path.endsWith("chat"), req);
            return;
        }
        send(sock, 404, "application/json", "{\"error\":\"not found\"}");
    }

    private String tagsJson() {
        StringBuilder b = new StringBuilder("{\"models\":[");
        boolean first = true;
        for (String[] m : backend.models()) {
            if (!first) b.append(',');
            first = false;
            String name = m[0];
            b.append("{\"name\":").append(MiniJson.quote(name))
             .append(",\"model\":").append(MiniJson.quote(name))
             .append(",\"size\":").append(m[1])
             .append(",\"details\":{\"format\":\"gguf\",\"family\":").append(MiniJson.quote(family(name))).append("}}");
        }
        return b.append("],\"default\":").append(MiniJson.quote(backend.defaultModel())).append('}').toString();
    }

    private static String family(String file) {
        String f = file.toLowerCase(Locale.ROOT);
        if (f.contains("qwen")) return "qwen";
        if (f.contains("llama")) return "llama";
        if (f.contains("gemma")) return "gemma";
        if (f.contains("mistral")) return "mistral";
        return "gguf";
    }

    /** Trouve le fichier demandé : nom exact, sans « .gguf », ou contenu dans le nom ; sinon le modèle par défaut. */
    String resolveModel(String wanted) {
        List<String> files = new ArrayList<>();
        for (String[] m : backend.models()) files.add(m[0]);
        if (wanted != null && !wanted.isEmpty()) {
            String w = wanted.toLowerCase(Locale.ROOT).replace(".gguf", "");
            for (String f : files) if (f.toLowerCase(Locale.ROOT).replace(".gguf", "").equals(w)) return f;
            String loose = w.replaceAll("[^a-z0-9]", "");
            for (String f : files) if (!loose.isEmpty() && f.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "").contains(loose)) return f;
        }
        String def = backend.defaultModel();
        if (def != null && files.contains(def)) return def;
        return files.isEmpty() ? null : files.get(0);
    }

    private void answer(Socket sock, boolean chatApi, Map<String, Object> req) throws Exception {
        String model = resolveModel(MiniJson.str(req.get("model"), ""));
        if (model == null) {
            send(sock, 404, "application/json", "{\"error\":\"Aucun modèle sur le téléphone : télécharge-en un dans IA Locale.\"}");
            return;
        }
        Map<String, Object> opts = MiniJson.obj(req.get("options"));
        float temperature = (float) MiniJson.num(opts.get("temperature"), 0.3);
        int nCtx = (int) MiniJson.num(opts.get("num_ctx"), defaultCtx);
        nCtx = Math.max(2048, Math.min(8192, nCtx));
        int maxTokens = (int) MiniJson.num(opts.get("num_predict"), 1536);
        if (maxTokens <= 0) maxTokens = 1536;
        boolean json = "json".equals(MiniJson.str(req.get("format"), "")) || req.get("format") instanceof Map;
        boolean stream = MiniJson.bool(req.get("stream"), true); // comme Ollama : flux par défaut

        List<String> roles = new ArrayList<>(), contents = new ArrayList<>();
        if (chatApi) {
            for (Object o : MiniJson.arr(req.get("messages"))) {
                Map<String, Object> m = MiniJson.obj(o);
                String role = MiniJson.str(m.get("role"), "user");
                if (!role.equals("system") && !role.equals("assistant")) role = "user";
                roles.add(role);
                contents.add(MiniJson.str(m.get("content"), ""));
            }
        } else {
            String sys = MiniJson.str(req.get("system"), "");
            if (!sys.isEmpty()) { roles.add("system"); contents.add(sys); }
            roles.add("user"); contents.add(MiniJson.str(req.get("prompt"), ""));
        }
        if (roles.isEmpty()) { send(sock, 400, "application/json", "{\"error\":\"messages vides\"}"); return; }
        if (json) {
            // pas de grammaire JSON dans le moteur : on le demande clairement au modèle
            String rule = "Réponds uniquement avec du JSON valide, sans texte autour ni bloc ```.";
            if (roles.get(0).equals("system")) contents.set(0, contents.get(0) + "\n" + rule);
            else { roles.add(0, "system"); contents.add(0, rule); }
        }

        long t0 = System.nanoTime();
        String out;
        try {
            out = backend.chat(model, roles.toArray(new String[0]), contents.toArray(new String[0]), temperature, maxTokens, nCtx);
        } catch (Exception e) {
            send(sock, 500, "application/json", "{\"error\":" + MiniJson.quote(String.valueOf(e.getMessage())) + "}");
            return;
        }
        out = clean(out, json);
        long dur = System.nanoTime() - t0;

        String created = Instant.now().toString();
        String payload = chatApi
            ? "\"message\":{\"role\":\"assistant\",\"content\":" + MiniJson.quote(out) + "}"
            : "\"response\":" + MiniJson.quote(out);
        String done = "{\"model\":" + MiniJson.quote(model) + ",\"created_at\":\"" + created + "\"," + payload
            + ",\"done\":true,\"done_reason\":\"stop\",\"total_duration\":" + dur + "}";
        if (stream) {
            // flux NDJSON : un morceau avec tout le texte, puis la ligne finale
            String chunk = "{\"model\":" + MiniJson.quote(model) + ",\"created_at\":\"" + created + "\"," + payload + ",\"done\":false}";
            String empty = chatApi ? "\"message\":{\"role\":\"assistant\",\"content\":\"\"}" : "\"response\":\"\"";
            String last = "{\"model\":" + MiniJson.quote(model) + ",\"created_at\":\"" + created + "\"," + empty + ",\"done\":true,\"done_reason\":\"stop\",\"total_duration\":" + dur + "}";
            send(sock, 200, "application/x-ndjson", chunk + "\n" + last + "\n");
        } else {
            send(sock, 200, "application/json", done);
        }
    }

    private static final Pattern THINK = Pattern.compile("(?s)<think>.*?</think>\\s*");
    private static final Pattern FENCE = Pattern.compile("(?s)^\\s*```[a-zA-Z]*\\s*(.*?)\\s*```\\s*$");

    /** Retire la réflexion <think> et, pour du JSON, les blocs ``` et le texte autour. */
    static String clean(String out, boolean json) {
        if (out == null) return "";
        String s = THINK.matcher(out).replaceAll("");
        if (s.startsWith("<think>")) s = s.replaceFirst("(?s)<think>.*", ""); // réflexion non terminée
        s = s.trim();
        if (json) {
            Matcher f = FENCE.matcher(s);
            if (f.matches()) s = f.group(1).trim();
            int a = indexOfFirst(s, '{', '['), b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
            if (a >= 0 && b > a) s = s.substring(a, b + 1);
        }
        return s;
    }

    private static int indexOfFirst(String s, char x, char y) {
        int a = s.indexOf(x), b = s.indexOf(y);
        if (a < 0) return b;
        if (b < 0) return a;
        return Math.min(a, b);
    }

    private static void send(Socket sock, int code, String type, String body) throws Exception {
        byte[] data = body.getBytes(StandardCharsets.UTF_8);
        String status = code == 200 ? "OK" : code == 204 ? "No Content" : code == 400 ? "Bad Request" : code == 404 ? "Not Found" : code == 413 ? "Payload Too Large" : "Error";
        String head = "HTTP/1.1 " + code + " " + status + "\r\n"
            + "Content-Type: " + type + "; charset=utf-8\r\n"
            + "Content-Length: " + data.length + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: *\r\n"
            + "Connection: close\r\n\r\n";
        OutputStream os = new BufferedOutputStream(sock.getOutputStream());
        os.write(head.getBytes(StandardCharsets.ISO_8859_1));
        os.write(data);
        os.flush();
    }
}
