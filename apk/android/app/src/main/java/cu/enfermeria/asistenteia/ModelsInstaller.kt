package cu.enfermeria.asistenteia

import android.content.Context
import android.os.StatFs
import android.util.Log
import java.io.File

/** Modelos incluidos en la APK, copiados una vez a filesDir/models/.
 * Estado visible para el diagnóstico de Escuchar: antes, si faltaba
 * espacio o la copia seguía en curso, solo quedaba un Log invisible y la
 * enfermera grababa sin que Whisper pudiera transcribir. Ahora el estado
 * y el progreso se exponen, Whisper se copia primero con su propio
 * control de espacio (antes se exigía espacio para los dos modelos antes
 * de copiar Whisper: con poco espacio libre, ni Whisper se copiaba). */
object ModelsInstaller {
    private const val TAG = "ModelsInstaller"
    val MODELS = listOf(
        "ggml-base.bin" to 147_951_465L,
        "qwen2.5-1.5b-instruct-q4_k_m.gguf" to 1_117_320_736L
    )
    private const val MARGEN_LIBRE_BYTES = 100_000_000L

    @Volatile var instalando: Boolean = false
    @Volatile var progreso: Int = -1
    @Volatile var estado: String = "sin comprobar"
    @Volatile var ultimoError: String? = null

    fun whisperListo(context: Context): Boolean {
        val f = File(context.filesDir, "models/ggml-base.bin")
        return f.exists() && f.length() == 147_951_465L
    }
    fun qwenListo(context: Context): Boolean {
        val f = File(context.filesDir, "models/qwen2.5-1.5b-instruct-q4_k_m.gguf")
        return f.exists() && f.length() == 1_117_320_736L
    }
    fun libreBytes(context: Context): Long =
        try { StatFs(context.filesDir.absolutePath).availableBytes } catch (t: Throwable) { -1L }

    @Synchronized
    fun installIfNeeded(context: Context, onProgress: (String, Int) -> Unit = { _, _ -> }): Boolean {
        if (instalando) return whisperListo(context)
        instalando = true
        try {
            val dir = File(context.filesDir, "models")
            if (!dir.exists()) dir.mkdirs()
            var ok = true
            for ((name, exactSize) in MODELS) {
                val dest = File(dir, name)
                if (dest.exists() && dest.length() == exactSize) continue
                if (dest.exists()) dest.delete()
                val libre = libreBytes(context)
                if (libre in 0 until exactSize + MARGEN_LIBRE_BYTES) {
                    val faltaMb = ((exactSize + MARGEN_LIBRE_BYTES - libre) / 1_000_000L).coerceAtLeast(1)
                    ultimoError = "Espacio libre insuficiente para instalar " +
                        (if (name.startsWith("ggml")) "Whisper" else "Qwen") +
                        ": libera al menos $faltaMb MB más en el teléfono y vuelve a abrir la aplicación."
                    estado = ultimoError!!
                    Log.e(TAG, estado)
                    if (name.startsWith("ggml")) return false
                    ok = false; continue
                }
                estado = "Preparando modelos, espera: copiando " +
                    (if (name.startsWith("ggml")) "Whisper" else "Qwen") + " dentro del teléfono…"
                progreso = 0; onProgress(name, 0)
                val tmp = File(dir, "$name.tmp")
                try {
                    context.assets.open("models/$name").use { input ->
                        tmp.outputStream().use { output ->
                            val buf = ByteArray(1024 * 1024)
                            var copiado = 0L
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                output.write(buf, 0, n); copiado += n
                                progreso = (copiado * 100 / exactSize).toInt()
                                onProgress(name, progreso)
                            }
                        }
                    }
                    if (tmp.length() != exactSize) {
                        ultimoError = "Copia incompleta de $name (${tmp.length()} de $exactSize bytes)."
                        estado = ultimoError!!; tmp.delete(); ok = false; continue
                    }
                    if (!tmp.renameTo(dest)) {
                        ultimoError = "No se pudo mover la copia de $name a su sitio."
                        estado = ultimoError!!; tmp.delete(); ok = false; continue
                    }
                } catch (t: Throwable) {
                    tmp.delete()
                    ultimoError = "Error copiando $name: ${t.message}"
                    estado = ultimoError!!; ok = false; continue
                }
                progreso = 100; onProgress(name, 100)
            }
            estado = when {
                whisperListo(context) && qwenListo(context) -> "Modelos listos: Whisper y Qwen instalados."
                whisperListo(context) -> "Whisper listo. Qwen aún no está instalado."
                else -> ultimoError ?: "Modelos no instalados."
            }
            if (whisperListo(context) && qwenListo(context)) ultimoError = null
            return ok
        } catch (t: Throwable) {
            ultimoError = "No se pudieron instalar los modelos: ${t.message}"
            estado = ultimoError!!
            return false
        } finally {
            instalando = false
        }
    }
}
