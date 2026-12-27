// Pont JNI entre l'appli Android et llama.cpp.
// Une seule conversation active à la fois ; le début du prompt déjà calculé
// est réutilisé d'un message à l'autre pour répondre plus vite.

#include <jni.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <exception>
#include <mutex>
#include <string>
#include <vector>

#include "chat.h"
#include "common.h"
#include "llama.h"
#include "sampling.h"

#ifdef __ANDROID__
#include <android/log.h>
#define LOG_TAG "IALocale"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)
#else
#include <cstdio>
#define LOGI(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))
#define LOGE(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))
#endif

namespace {

std::mutex                 g_mutex;
llama_model              * g_model = nullptr;
llama_context            * g_ctx   = nullptr;
common_chat_templates_ptr  g_tmpls;
std::vector<llama_token>   g_cache;        // tokens actuellement dans la mémoire du contexte
std::vector<llama_token>   g_ckpt_tokens;  // point de sauvegarde (modèles récurrents/hybrides)
std::vector<uint8_t>       g_ckpt_state;
bool                       g_needs_ckpt = false;
std::atomic<bool>          g_stop{false};
constexpr int              N_BATCH = 512;

#ifdef __ANDROID__
void log_cb(ggml_log_level level, const char * text, void *) {
    int prio = level == GGML_LOG_LEVEL_ERROR ? ANDROID_LOG_ERROR
             : level == GGML_LOG_LEVEL_WARN  ? ANDROID_LOG_WARN
             : ANDROID_LOG_DEBUG;
    __android_log_write(prio, "llama", text);
}
#endif

void free_all() {
    g_tmpls.reset();
    if (g_ctx)   { llama_free(g_ctx);         g_ctx = nullptr; }
    if (g_model) { llama_model_free(g_model); g_model = nullptr; }
    g_cache.clear();
    g_ckpt_tokens.clear();
    g_ckpt_state.clear();
    g_ckpt_state.shrink_to_fit();
}

std::string jstr(JNIEnv * env, jstring s) {
    if (!s) return {};
    // GetStringUTFChars renvoie du « Modified UTF-8 » : on passe par les
    // octets UTF-8 réels pour gérer correctement les émojis.
    jclass cls = env->GetObjectClass(s);
    jmethodID getBytes = env->GetMethodID(cls, "getBytes", "(Ljava/lang/String;)[B");
    jstring enc = env->NewStringUTF("UTF-8");
    auto arr = (jbyteArray) env->CallObjectMethod(s, getBytes, enc);
    env->DeleteLocalRef(enc);
    env->DeleteLocalRef(cls);
    if (!arr) return {};
    jsize n = env->GetArrayLength(arr);
    std::string out((size_t) n, '\0');
    env->GetByteArrayRegion(arr, 0, n, reinterpret_cast<jbyte *>(&out[0]));
    env->DeleteLocalRef(arr);
    return out;
}

// Longueur du plus long préfixe UTF-8 complet (on ne coupe pas un caractère en deux).
size_t utf8_complete_prefix(const std::string & s) {
    size_t i = 0, last_ok = 0;
    while (i < s.size()) {
        auto c = (unsigned char) s[i];
        size_t n = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xE ? 3 : (c >> 3) == 0x1E ? 4 : 1;
        if (i + n > s.size()) break;
        i += n;
        last_ok = i;
    }
    return last_ok;
}

std::vector<llama_token> render_prompt(const std::vector<common_chat_msg> & msgs, bool think) {
    common_chat_templates_inputs in;
    in.messages = msgs;
    in.add_generation_prompt = true;
    in.enable_thinking = think;
    common_chat_params params;
    try {
        in.use_jinja = true;
        params = common_chat_templates_apply(g_tmpls.get(), in);
    } catch (const std::exception & e) {
        LOGE("modèle jinja refusé (%s), essai du format simple", e.what());
        in.use_jinja = false;
        params = common_chat_templates_apply(g_tmpls.get(), in);
    }
    const llama_vocab * vocab = llama_model_get_vocab(g_model);
    std::vector<llama_token> tokens;
    bool first = true;
    for (const auto & part : params.prompt.parts) {
        // le texte saisi par l'utilisateur n'est jamais interprété comme jetons spéciaux
        auto t = common_tokenize(vocab, part.text, first, !part.is_input);
        tokens.insert(tokens.end(), t.begin(), t.end());
        first = false;
    }
    return tokens;
}

jstring err(JNIEnv * env, const std::string & msg) {
    return env->NewStringUTF(msg.c_str());
}

} // namespace

extern "C" {

JNIEXPORT void JNICALL
Java_com_flo_ialocale_LlamaBridge_init(JNIEnv * env, jclass, jstring native_lib_dir) {
#ifdef __ANDROID__
    llama_log_set(log_cb, nullptr);
#endif
    std::string dir = jstr(env, native_lib_dir);
    ggml_backend_load_all_from_path(dir.c_str());
    llama_backend_init();
    LOGI("llama.cpp prêt : %s", llama_print_system_info());
}

JNIEXPORT jstring JNICALL
Java_com_flo_ialocale_LlamaBridge_load(JNIEnv * env, jclass, jstring jpath, jint n_ctx, jint n_threads) {
    std::lock_guard<std::mutex> lock(g_mutex);
    try {
        free_all();
        std::string path = jstr(env, jpath);

        llama_model_params mp = llama_model_default_params();
        mp.n_gpu_layers = 0; // le CPU du téléphone suffit et reste le plus fiable
        g_model = llama_model_load_from_file(path.c_str(), mp);
        if (!g_model) return err(env, "Impossible de charger le modèle (fichier abîmé ou format non pris en charge).");

        const int train_ctx = llama_model_n_ctx_train(g_model);
        llama_context_params cp = llama_context_default_params();
        cp.n_ctx           = (uint32_t) std::max(512, train_ctx > 0 ? std::min((int) n_ctx, train_ctx) : (int) n_ctx);
        cp.n_batch         = N_BATCH;
        cp.n_ubatch        = N_BATCH;
        cp.n_threads       = n_threads;
        cp.n_threads_batch = n_threads;
        g_ctx = llama_init_from_model(g_model, cp);
        if (!g_ctx) { free_all(); return err(env, "Pas assez de mémoire pour ce modèle avec ce contexte. Essaie un contexte plus petit ou un modèle plus léger."); }

        g_tmpls = common_chat_templates_init(g_model, "");
        g_needs_ckpt = llama_model_is_recurrent(g_model) || llama_model_is_hybrid(g_model);
        LOGI("modèle chargé, contexte %u, récurrent/hybride=%d", llama_n_ctx(g_ctx), (int) g_needs_ckpt);
        return nullptr;
    } catch (const std::exception & e) {
        free_all();
        return err(env, std::string("Erreur au chargement : ") + e.what());
    }
}

JNIEXPORT void JNICALL
Java_com_flo_ialocale_LlamaBridge_unload(JNIEnv *, jclass) {
    std::lock_guard<std::mutex> lock(g_mutex);
    free_all();
}

JNIEXPORT void JNICALL
Java_com_flo_ialocale_LlamaBridge_stop(JNIEnv *, jclass) {
    g_stop = true;
}

// Renvoie null si tout va bien, sinon un message d'erreur.
// stats[0] = jetons du prompt réellement calculés, stats[1] = jetons générés.
JNIEXPORT jstring JNICALL
Java_com_flo_ialocale_LlamaBridge_generate(JNIEnv * env, jclass,
                                           jobjectArray jroles, jobjectArray jcontents,
                                           jfloat temp, jint max_tokens, jboolean think,
                                           jobject callback, jintArray jstats) {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (!g_model || !g_ctx) return err(env, "Aucun modèle chargé.");
    g_stop = false;

    jclass cb_cls = env->GetObjectClass(callback);
    jmethodID on_token = env->GetMethodID(cb_cls, "onToken", "([B)Z");
    if (!on_token) return err(env, "Callback invalide.");

    common_sampler * smpl = nullptr;
    try {
        // 1. Conversation -> jetons (avec le modèle de discussion du modèle).
        std::vector<common_chat_msg> msgs;
        const jsize n = env->GetArrayLength(jroles);
        for (jsize i = 0; i < n; i++) {
            auto r = (jstring) env->GetObjectArrayElement(jroles, i);
            auto c = (jstring) env->GetObjectArrayElement(jcontents, i);
            common_chat_msg m;
            m.role = jstr(env, r);
            m.content = jstr(env, c);
            msgs.push_back(std::move(m));
            env->DeleteLocalRef(r);
            env->DeleteLocalRef(c);
        }

        const int n_ctx = (int) llama_n_ctx(g_ctx);
        const int reserve = std::clamp((int) max_tokens, 256, n_ctx / 3);
        std::vector<llama_token> tokens = render_prompt(msgs, think);

        // 2. Trop long ? On oublie les plus vieux messages (on garde les consignes et le dernier message).
        while ((int) tokens.size() > n_ctx - reserve) {
            size_t first = (!msgs.empty() && msgs[0].role == "system") ? 1 : 0;
            if (msgs.size() <= first + 1) break;
            msgs.erase(msgs.begin() + first);
            // une conversation doit commencer par l'utilisateur
            while (msgs.size() > first + 1 && msgs[first].role != "user") msgs.erase(msgs.begin() + first);
            tokens = render_prompt(msgs, think);
        }
        if ((int) tokens.size() > n_ctx - 64) {
            return err(env, "Ce message est trop long pour la mémoire du modèle. Augmente le contexte dans les réglages ou raccourcis le texte.");
        }

        // 3. Réutilise ce qui est déjà en mémoire.
        llama_memory_t mem = llama_get_memory(g_ctx);
        size_t n_keep = 0;
        while (n_keep < g_cache.size() && n_keep < tokens.size() && g_cache[n_keep] == tokens[n_keep]) n_keep++;
        if (n_keep >= tokens.size()) n_keep = tokens.size() - 1; // il faut recalculer au moins le dernier jeton

        bool reused = false;
        if (n_keep > 0 && llama_memory_seq_rm(mem, 0, (llama_pos) n_keep, -1)) {
            g_cache.resize(n_keep);
            reused = true;
        }
        if (!reused) {
            llama_memory_clear(mem, true);
            g_cache.clear();
            // modèles récurrents : on repart du dernier point de sauvegarde s'il correspond
            if (!g_ckpt_tokens.empty() && g_ckpt_tokens.size() < tokens.size() &&
                std::equal(g_ckpt_tokens.begin(), g_ckpt_tokens.end(), tokens.begin())) {
                if (llama_state_seq_set_data(g_ctx, g_ckpt_state.data(), g_ckpt_state.size(), 0) > 0) {
                    g_cache = g_ckpt_tokens;
                } else {
                    llama_memory_clear(mem, true);
                }
            }
        }

        // 4. Calcul du prompt, par paquets.
        const size_t start = g_cache.size();
        for (size_t i = start; i < tokens.size(); i += N_BATCH) {
            if (g_stop) { g_cache.clear(); llama_memory_clear(mem, true); return nullptr; }
            const size_t cnt = std::min((size_t) N_BATCH, tokens.size() - i);
            common_batch batch = common_batch_get_one(g_ctx, tokens.data() + i, (int32_t) cnt);
            if (llama_process(g_ctx, LLAMA_PROCESS_TYPE_DECODE, batch.get()) != 0) {
                g_cache.clear();
                llama_memory_clear(mem, true);
                return err(env, "Le calcul du prompt a échoué (mémoire insuffisante ?).");
            }
            g_cache.insert(g_cache.end(), tokens.begin() + i, tokens.begin() + i + cnt);
        }
        jint stats[2] = { (jint) (tokens.size() - start), 0 };

        if (g_needs_ckpt) {
            const size_t sz = llama_state_seq_get_size(g_ctx, 0);
            g_ckpt_state.resize(sz);
            if (sz && llama_state_seq_get_data(g_ctx, g_ckpt_state.data(), sz, 0) == sz) {
                g_ckpt_tokens = g_cache;
            } else {
                g_ckpt_tokens.clear();
            }
        }

        // 5. Génération jeton par jeton.
        common_params_sampling sp;
        sp.temp  = temp;
        sp.top_k = 40;
        sp.top_p = 0.95f;
        sp.min_p = 0.05f;
        sp.penalty_repeat = temp >= 0.5f ? 1.05f : 1.0f;
        smpl = common_sampler_init(g_model, sp);
        if (!smpl) return err(env, "Impossible de préparer l'échantillonneur.");

        const llama_vocab * vocab = llama_model_get_vocab(g_model);
        const int max_gen = std::min((int) max_tokens, n_ctx - (int) g_cache.size() - 1);
        std::string pending;
        int n_gen = 0;
        bool keep_going = true;

        auto emit = [&](size_t len) {
            if (len == 0) return;
            jbyteArray arr = env->NewByteArray((jsize) len);
            env->SetByteArrayRegion(arr, 0, (jsize) len, reinterpret_cast<const jbyte *>(pending.data()));
            jboolean ok = env->CallBooleanMethod(callback, on_token, arr);
            env->DeleteLocalRef(arr);
            if (env->ExceptionCheck()) { env->ExceptionClear(); ok = JNI_FALSE; }
            pending.erase(0, len);
            if (!ok) keep_going = false;
        };

        while (keep_going && !g_stop && n_gen < max_gen) {
            const llama_token id = common_sampler_sample(smpl, g_ctx, -1);
            common_sampler_accept(smpl, id, true);
            if (llama_vocab_is_eog(vocab, id)) break;

            pending += common_token_to_piece(g_ctx, id, false);
            emit(utf8_complete_prefix(pending));

            common_batch one = common_batch_get_one(g_ctx, &id, 1);
            if (llama_process(g_ctx, LLAMA_PROCESS_TYPE_DECODE, one.get()) != 0) {
                common_sampler_free(smpl);
                return err(env, "La génération a échoué en cours de route.");
            }
            g_cache.push_back(id);
            n_gen++;
        }
        emit(utf8_complete_prefix(pending));

        stats[1] = n_gen;
        if (jstats && env->GetArrayLength(jstats) >= 2) env->SetIntArrayRegion(jstats, 0, 2, stats);
        common_sampler_free(smpl);
        return nullptr;
    } catch (const std::exception & e) {
        if (smpl) common_sampler_free(smpl);
        g_cache.clear();
        if (g_ctx) llama_memory_clear(llama_get_memory(g_ctx), true);
        return err(env, std::string("Erreur : ") + e.what());
    }
}

} // extern "C"
