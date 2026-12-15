// ai_engine_jni.cpp — JNI para Whisper Base (whisper.cpp) y Qwen 1.5B (llama.cpp).
// Compilado con CMake/NDK para arm64-v8a. Los modelos van incluidos en la APK.
// NOTA DE VERIFICACIÓN: este archivo se escribió contra las API C estables de
// whisper.cpp (whisper_init_from_file / whisper_full) y de llama.cpp
// (llama_model_load_from_file / llama_context / llama_decode / llama_sampler).
// Al clonar las versiones fijadas en scripts/fetch-native.sh hay que compilar
// y, si la API de llama.cpp cambió en esa revisión, adaptar solo esta capa
// JNI (la interfaz Kotlin NativeAi no cambia). No se ha compilado todavía
// en esta máquina: ver BUILD-STATUS.md.
#include <jni.h>
#include <string>
#include <vector>
#include <mutex>
#include <cmath>
#include <android/log.h>
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, "AiEngine", __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, "AiEngine", __VA_ARGS__)
#include "whisper.h"
#include "llama.h"

static std::mutex g_mutex;
static whisper_context* g_whisper = nullptr;
static std::string g_whisper_path;
static llama_model* g_model = nullptr;
static llama_context* g_ctx = nullptr;
static std::string g_qwen_path;

static std::string jstring_to_std(JNIEnv* env, jstring s) {
    if (!s) return "";
    const char* c = env->GetStringUTFChars(s, nullptr);
    std::string out(c ? c : "");
    if (c) env->ReleaseStringUTFChars(s, c);
    return out;
}
static jstring std_to_jstring(JNIEnv* env, const std::string& s) {
    // NewStringUTF exige UTF-8 modificado válido; un byte inválido de un
    // segmento de Whisper puede abortar el proceso en una APK depurable.
    // Se sustituye cualquier secuencia inválida por '?' antes de cruzar JNI.
    std::string out; out.reserve(s.size());
    for (size_t i = 0; i < s.size();) {
        unsigned char c = (unsigned char)s[i];
        if (c == 0) { out += '?'; i++; continue; }
        if (c < 0x80) { out += (char)c; i++; continue; }
        int len = (c >= 0xF0) ? 4 : (c >= 0xE0) ? 3 : (c >= 0xC0) ? 2 : 0;
        bool ok = len > 0 && i + len <= s.size();
        if (ok) for (int k = 1; k < len; k++) if (((unsigned char)s[i+k] & 0xC0) != 0x80) ok = false;
        if (!ok) { out += '?'; i++; continue; }
        out.append(s, i, len); i += len;
    }
    jstring r = env->NewStringUTF(out.c_str());
    if (!r && env->ExceptionCheck()) env->ExceptionClear();
    return r;
}

static whisper_context* whisper_loaded(const std::string& path) {
    if (g_whisper && g_whisper_path == path) return g_whisper;
    if (g_whisper) { whisper_free(g_whisper); g_whisper = nullptr; }
    whisper_context_params params = whisper_context_default_params();
    params.use_gpu = false;   // solo CPU: no hay backend GPU en la APK
    params.flash_attn = false;
    LOGI("Cargando Whisper desde %s", path.c_str());
    g_whisper = whisper_init_from_file_with_params(path.c_str(), params);
    LOGI("Whisper cargado: %s", g_whisper ? "si" : "NO");
    if (g_whisper) g_whisper_path = path;
    return g_whisper;
}

// Lee un WAV PCM 16 kHz mono y devuelve las muestras como float [-1, 1].
static bool read_wav_pcm16(const std::string& path, std::vector<float>& out) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return false; }
    long size = ftell(f);
    if (size < 44) { fclose(f); return false; }
    if (fseek(f, 44, SEEK_SET) != 0) { fclose(f); return false; } // cabecera WAV estándar de 44 bytes
    long data = size - 44;
    if (data % 2 != 0) data--; // un byte suelto al final no es una muestra
    std::vector<int16_t> pcm(data / 2);
    // ANTES el resultado de fread no se comprobaba: un WAV truncado se
    // transcribía como si estuviera completo. Ahora se exige leerlo entero.
    if (data > 0 && fread(pcm.data(), 1, (size_t)data, f) != (size_t)data) { fclose(f); return false; }
    fclose(f);
    out.resize(pcm.size());
    for (size_t i = 0; i < pcm.size(); i++) out[i] = pcm[i] / 32768.0f;
    return true;
}

static std::string whisper_run(whisper_context* ctx, const std::vector<float>& pcm) {
    whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.language = "es";          // fijado a español, como se decidió
    params.translate = false;
    params.print_realtime = false;
    params.print_progress = false;
    params.print_timestamps = false;
    params.no_timestamps = true;
    params.suppress_blank = true;
    params.suppress_nst = true;
    params.temperature = 0.0f;
    params.no_context = true;
    // Prompt inicial con vocabulario del pase: ayuda con habla rapida,
    // numeros de cama, horas y terminos de enfermeria en espanol.
    params.initial_prompt = "Pase de guardia de enfermeria en Cuba. Cama 5, cama 9, cama 12. Antibioticoterapia, temperatura, curacion de la herida, paciente afebril, tolera la via oral, hemograma, laboratorio, salon de operaciones, signos vitales, hidratacion, dipirona, ceftriaxona, furosemida.";
    params.n_threads = 4;
    // Contexto de audio proporcional al trozo (50 frames/s): con el valor
    // por defecto (1500 = 30 s) cada trozo de 10 s pagaba el codificador
    // completo de 30 s en un procesador modesto y el primer texto tardaba
    // decenas de segundos en aparecer.
    int audio_ctx = (int)std::ceil((double)pcm.size() / 16000.0 * 50.0) + 64;
    if (audio_ctx < 256) audio_ctx = 256;
    if (audio_ctx > 1500) audio_ctx = 1500;
    params.audio_ctx = audio_ctx;
    LOGI("whisper_full: %zu muestras, audio_ctx=%d", pcm.size(), audio_ctx);
    if (pcm.empty()) return "";
    int rc = whisper_full(ctx, params, pcm.data(), (int)pcm.size());
    LOGI("whisper_full rc=%d segmentos=%d", rc, rc == 0 ? whisper_full_n_segments(ctx) : -1);
    if (rc != 0) return std::string("\x01ERROR:Whisper no pudo transcribir (codigo ") + std::to_string(rc) + ").";
    std::string text;
    int n = whisper_full_n_segments(ctx);
    for (int i = 0; i < n; i++) {
        const char* seg = whisper_full_get_segment_text(ctx, i);
        if (seg) { if (!text.empty()) text += " "; text += seg; }
    }
    return text;
}

extern "C" JNIEXPORT jstring JNICALL
Java_cu_enfermeria_asistenteia_NativeAi_transcribe(JNIEnv* env, jclass, jstring modelPath, jstring wavPath) {
    std::lock_guard<std::mutex> lock(g_mutex);
    std::string model = jstring_to_std(env, modelPath);
    std::string wav = jstring_to_std(env, wavPath);
    whisper_context* ctx = whisper_loaded(model);
    if (!ctx) return std_to_jstring(env, "");
    std::vector<float> pcm;
    if (!read_wav_pcm16(wav, pcm)) return std_to_jstring(env, "");
    return std_to_jstring(env, whisper_run(ctx, pcm));
}

// Carga Whisper sin transcribir (la llama el plugin al empezar a grabar).
// ANTES no existía: transcribeChunk devolvía "" si el modelo no estaba
// cargado, y la transcripción en directo no aparecía nunca en el primer pase.
extern "C" JNIEXPORT jboolean JNICALL
Java_cu_enfermeria_asistenteia_NativeAi_loadWhisper(JNIEnv* env, jclass, jstring modelPath) {
    std::lock_guard<std::mutex> lock(g_mutex);
    std::string model = jstring_to_std(env, modelPath);
    return whisper_loaded(model) != nullptr ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jstring JNICALL
Java_cu_enfermeria_asistenteia_NativeAi_transcribeChunk(JNIEnv* env, jclass, jshortArray samples) {
    std::lock_guard<std::mutex> lock(g_mutex);
    // El modelo se carga perezosamente: el primer trozo usa el modelo ya
    // copiado en filesDir/models/ggml-base.bin por ModelsInstaller.
    // La ruta exacta la resuelve el plugin; aquí se usa la última cargada.
    if (!g_whisper) return std_to_jstring(env, "\x01ERROR:El modelo Whisper no esta cargado en memoria.");
    if (!samples) return std_to_jstring(env, "\x01ERROR:Trozo de audio vacio.");
    jsize n = env->GetArrayLength(samples);
    std::vector<jshort> raw(n);
    env->GetShortArrayRegion(samples, 0, n, raw.data());
    std::vector<float> pcm(n);
    for (jsize i = 0; i < n; i++) pcm[i] = raw[i] / 32768.0f;
    return std_to_jstring(env, whisper_run(g_whisper, pcm));
}

extern "C" JNIEXPORT jstring JNICALL
Java_cu_enfermeria_asistenteia_NativeAi_complete(JNIEnv* env, jclass, jstring modelPath, jstring prompt, jint maxTokens) {
    std::lock_guard<std::mutex> lock(g_mutex);
    std::string model = jstring_to_std(env, modelPath);
    std::string pr = jstring_to_std(env, prompt);
    if (!g_model || g_qwen_path != model) {
        if (g_ctx) { llama_free(g_ctx); g_ctx = nullptr; }
        if (g_model) { llama_model_free(g_model); g_model = nullptr; }
        llama_model_params mparams = llama_model_default_params();
        g_model = llama_model_load_from_file(model.c_str(), mparams);
        if (!g_model) return std_to_jstring(env, "\x01ERROR:Qwen no pudo cargar su modelo.");
        llama_context_params cparams = llama_context_default_params();
        cparams.n_ctx = 4096;
        cparams.n_threads = 4;
        g_ctx = llama_init_from_model(g_model, cparams);
        if (!g_ctx) return std_to_jstring(env, "\x01ERROR:Qwen no pudo crear su contexto.");
        g_qwen_path = model;
    }
    const llama_vocab* vocab = llama_model_get_vocab(g_model);
    // ANTES el búfer de tokens era pr.size()+16 y si llama_tokenize
    // devolvía negativo (búfer corto) se devolvía "" en silencio. Ahora se
    // duplica el búfer y se reintenta; solo se falla si sigue sin caber.
    // (Un prompt en español con tildes puede necesitar más tokens que
    // bytes en casos extremos; el límite de 12.000 caracteres del plugin
    // mantiene el búfer inicial en un tamaño razonable.)
    std::vector<llama_token> tokens(pr.size() + 16);
    int n_tokens = llama_tokenize(vocab, pr.c_str(), (int)pr.size(), tokens.data(), (int)tokens.size(), true, false);
    if (n_tokens < 0) {
        tokens.resize(tokens.size() * 2);
        n_tokens = llama_tokenize(vocab, pr.c_str(), (int)pr.size(), tokens.data(), (int)tokens.size(), true, false);
    }
    if (n_tokens < 0) return std_to_jstring(env, "");
    // Guarda de contexto: si el prompt ya llena n_ctx=4096, llama_decode
    // fallaría en silencio. Se rechaza devolviendo "" (el plugin ya filtra
    // por longitud, esto es la segunda barrera).
    if (n_tokens >= 4096) return std_to_jstring(env, "");
    tokens.resize(n_tokens);
    llama_kv_cache_clear(g_ctx); // sin esto la 2ª llamada reusa la caché de la 1ª
    llama_batch batch = llama_batch_get_one(tokens.data(), n_tokens);
    if (llama_decode(g_ctx, batch) != 0) return std_to_jstring(env, "\x01ERROR:Qwen no pudo procesar el texto.");
    llama_sampler* sampler = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(sampler, llama_sampler_init_temp(0.2f));
    llama_sampler_chain_add(sampler, llama_sampler_init_dist(0));
    std::string out;
    for (int i = 0; i < maxTokens; i++) {
        llama_token tok = llama_sampler_sample(sampler, g_ctx, -1);
        if (llama_vocab_is_eog(vocab, tok)) break;
        char piece[64];
        int n = llama_token_to_piece(vocab, tok, piece, sizeof(piece), 0, false);
        if (n > 0) out.append(piece, n);
        llama_batch next = llama_batch_get_one(&tok, 1);
        if (llama_decode(g_ctx, next) != 0) break;
    }
    llama_sampler_free(sampler);
    return std_to_jstring(env, out);
}
