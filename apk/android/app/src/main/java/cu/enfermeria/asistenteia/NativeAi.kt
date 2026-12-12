package cu.enfermeria.asistenteia

/**
 * Puente JNI con las dos IA nativas (native-ai/src/main/cpp/ai_engine_jni.cpp):
 * whisper.cpp (transcripción) y llama.cpp (Qwen). La librería "ai_engine" se
 * compila con CMake/NDK para arm64-v8a. Los modelos se cargan perezosamente
 * en el primer uso y quedan en memoria mientras la app vive; en un teléfono
 * con poca RAM eso es el coste fijado por Jordanys (modelos base, ~1,2 GB
 * en disco; en RAM Whisper Base ~200 MB y Qwen 1.5B Q4 ~1,1 GB).
 */
object NativeAi {
    init {
        try { System.loadLibrary("ai_engine") } catch (e: UnsatisfiedLinkError) {
            // En la vista previa web no hay librería nativa: el shim offline
            // usa el analizador por reglas y lo dice. En la APK la librería
            // existe; si faltara, el error se propaga y se muestra, no se finge.
            throw e
        }
    }

    /** Transcribe un WAV (16 kHz mono) completo con Whisper Base, en español. */
    @JvmStatic external fun transcribe(modelPath: String, wavPath: String): String

    /** Carga Whisper Base en memoria sin transcribir. Lo llama el plugin al
        empezar a grabar: ANTES transcribeChunk devolvía "" en silencio si
        nadie había llamado antes a transcribe(), así que la transcripción
        en directo nunca aparecía en el primer pase. */
    @JvmStatic external fun loadWhisper(modelPath: String): Boolean

    /** Transcribe un trozo de audio en memoria (muestras PCM 16 kHz). */
    @JvmStatic external fun transcribeChunk(samples: ShortArray): String

    /** Completa un prompt con Qwen 1.5B (llama.cpp) y devuelve el texto. */
    @JvmStatic external fun complete(modelPath: String, prompt: String, maxTokens: Int): String
}
