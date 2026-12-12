package cu.enfermeria.asistenteia

import android.content.Context
import android.os.StatFs
import android.util.Log
import java.io.File

/**
 * Los modelos van INCLUIDOS en la APK (assets/models/), como Jordanys fijó:
 * nada de descarga posterior, nada de modelos ligeros. En el primer arranque
 * se copian de assets a filesDir/models/ (whisper.cpp y llama.cpp necesitan
 * rutas de archivo reales). Es una copia local, sin internet, y solo se hace
 * una vez.
 *
 * Correcciones de robustez (auditoría 2026-12-11):
 *  - ANTES no se comprobaba el espacio libre: copiar 1,2 GB en un teléfono
 *    casi lleno dejaba un archivo truncado y la app fallaba después sin
 *    decir por qué. Ahora se exige espacio libre suficiente ANTES de copiar.
 *  - ANTES el tope era un mínimo aproximado (Qwen >= 1.000.000.000 bytes):
 *    una copia truncada de 1,05 GB pasaba como válida. Ahora el tamaño
 *    esperado es EXACTO (el verificado por SHA-256).
 *  - ANTES se escribía directamente sobre el destino: si la copia se
 *    interrumpía (apagado, falta de espacio), quedaba un archivo corrupto
 *    que además pasaba el control de tamaño. Ahora se copia a un archivo
 *    temporal y solo se renombra al destino cuando el tamaño es exacto;
 *    un parcial se borra.
 *  - ANTES cualquier error de E/S se propagaba sin control desde el hilo
 *    de MainActivity. Ahora installIfNeeded devuelve false y registra el
 *    motivo; la app sigue funcionando para consultar el cuaderno.
 * Coste conocido y no evitable con este diseño: los modelos ocupan
 * ~1,27 GB en la APK (assets, sin comprimir) Y otros ~1,27 GB copiados en
 * filesDir: ~2,5 GB en total en el teléfono. Documentado en README.md.
 */
object ModelsInstaller {
    private const val TAG = "ModelsInstaller"

    // Tamaños EXACTOS verificados (SHA-256 en models/SHA256SUMS.txt).
    val MODELS = listOf(
        "ggml-base.bin" to 147_951_465L,
        "qwen2.5-1.5b-instruct-q4_k_m.gguf" to 1_117_320_736L
    )
    /** Margen de seguridad que debe quedar libre DESPUÉS de copiar. */
    private const val MARGEN_LIBRE_BYTES = 150_000_000L

    fun installIfNeeded(context: Context, onProgress: (String, Int) -> Unit = { _, _ -> }): Boolean {
        return try {
            val dir = File(context.filesDir, "models")
            if (!dir.exists()) dir.mkdirs()
            var ok = true
            for ((name, exactSize) in MODELS) {
                val dest = File(dir, name)
                if (dest.exists() && dest.length() == exactSize) continue
                if (dest.exists() && dest.length() != exactSize) {
                    Log.w(TAG, "$name incompleto/corrupto (${dest.length()} bytes, se esperaban $exactSize): se vuelve a copiar.")
                    dest.delete()
                }
                // Espacio libre ANTES de copiar lo que falta.
                val stat = StatFs(context.filesDir.absolutePath)
                val libre = stat.availableBytes
                val falta = MODELS.filter { (n, s) ->
                    val d = File(dir, n); !(d.exists() && d.length() == s)
                }.sumOf { it.second }
                if (libre < falta + MARGEN_LIBRE_BYTES) {
                    Log.e(TAG, "Espacio libre insuficiente para copiar los modelos: libres=$libre, necesarios~$falta + margen $MARGEN_LIBRE_BYTES. Libera espacio e inicia la app de nuevo.")
                    return false
                }
                onProgress(name, 0)
                val tmp = File(dir, "$name.tmp")
                try {
                    context.assets.open("models/$name").use { input ->
                        tmp.outputStream().use { output -> input.copyTo(output) }
                    }
                    if (tmp.length() != exactSize) {
                        Log.e(TAG, "$name: copia incompleta (${tmp.length()} de $exactSize bytes).")
                        tmp.delete(); ok = false; continue
                    }
                    if (!tmp.renameTo(dest)) {
                        Log.e(TAG, "$name: no se pudo mover la copia temporal a su sitio.")
                        tmp.delete(); ok = false; continue
                    }
                } catch (e: Exception) {
                    tmp.delete()
                    Log.e(TAG, "$name: error copiando el modelo: ${e.message}")
                    ok = false; continue
                }
                onProgress(name, 100)
            }
            ok
        } catch (e: Exception) {
            Log.e(TAG, "installIfNeeded falló: ${e.message}")
            false
        }
    }
}
