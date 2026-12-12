package cu.enfermeria.asistenteia

/** Puente JNI. Si la librería no carga, el error se guarda y se muestra en
 * el diagnóstico: UnsatisfiedLinkError es un Error, no una Exception, y
 * antes mataba el hilo de grabación en silencio (0 caracteres). */
object NativeAi {
    @Volatile var loadError: String? = null
        private set
    val libraryLoaded: Boolean get() = loadError == null
    init {
        try { System.loadLibrary("ai_engine") } catch (t: Throwable) {
            loadError = "No se pudo cargar la librería nativa de las IA: ${t.message}"
            android.util.Log.e("NativeAi", loadError, t)
        }
    }
    private fun exigirLibreria() { loadError?.let { throw IllegalStateException(it) } }
    @JvmStatic external fun transcribe(modelPath: String, wavPath: String): String
    @JvmStatic external fun loadWhisper(modelPath: String): Boolean
    @JvmStatic external fun transcribeChunk(samples: ShortArray): String
    @JvmStatic external fun complete(modelPath: String, prompt: String, maxTokens: Int): String
    fun loadWhisperSeguro(modelPath: String): Boolean {
        exigirLibreria()
        return try { loadWhisper(modelPath) } catch (t: Throwable) {
            throw IllegalStateException("Whisper no pudo cargar su modelo: ${t.message}")
        }
    }
    fun transcribeChunkSeguro(samples: ShortArray): String {
        exigirLibreria()
        return try { transcribeChunk(samples) } catch (t: Throwable) {
            throw IllegalStateException("Whisper no pudo transcribir el audio: ${t.message}")
        }
    }
    fun transcribeSeguro(modelPath: String, wavPath: String): String {
        exigirLibreria()
        return try { transcribe(modelPath, wavPath) } catch (t: Throwable) {
            throw IllegalStateException("Whisper no pudo transcribir: ${t.message}")
        }
    }
    fun completeSeguro(modelPath: String, prompt: String, maxTokens: Int): String {
        exigirLibreria()
        return try { complete(modelPath, prompt, maxTokens) } catch (t: Throwable) {
            throw IllegalStateException("Qwen no pudo completar: ${t.message}")
        }
    }
}
