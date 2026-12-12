package cu.enfermeria.asistenteia

import android.media.ToneGenerator
import android.media.AudioManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/**
 * Plugin Capacitor "AiEngine": el puente entre la web (offline-shim.js) y
 * las dos IA nativas. Todo ocurre en el teléfono, sin internet:
 *
 *   micrófono (AudioRecorder, 16 kHz mono) -> Whisper Base (JNI)
 *     -> texto (se va escribiendo en el cuadro de Escuchar) -> Qwen 1.5B (JNI)
 *     -> JSON { notasAsignadas, notasSinAsignar, descartados, resumenBreve }
 *
 * Reglas que este plugin respeta:
 *  - La grabación NUNCA se pausa sola: startRecording graba hasta que la
 *    enfermera llama a stopRecording. Ni un error de transcripción, ni una
 *    pregunta de Qwen, ni un cambio de pantalla la detienen. La protege
 *    además RecordingService (primer plano, tipo micrófono) para que la
 *    pantalla apagada tampoco la pare.
 *  - stopRecording NO borra nada: el WAV queda en el teléfono y el borrador
 *    de texto queda guardado. Solo deleteAudio (al aceptar el resumen) lo
 *    borra.
 *  - La pregunta de Qwen llega por el chat de texto y suena un tono CORTO
 *    tipo WhatsApp (playShortTone), nunca una alarma larga.
 * Guardas de memoria (auditoría 2026-12-11): Whisper (~200 MB en RAM) y
 * Qwen 1.5B (~1,1 GB en RAM + contexto) quedan cargados a la vez mientras
 * la app vive; en un teléfono viejo con 2-3 GB eso puede agotar la RAM.
 * Antes de cargar Qwen se comprueba la RAM disponible y se rechaza con un
 * mensaje claro en vez de dejar que el sistema mate la app. La carga es
 * secuencial (primero Whisper al grabar, Qwen solo al procesar), nunca las
 * dos a la vez en el arranque.
 */
@CapacitorPlugin(name = "AiEngine")
class AiEnginePlugin : Plugin() {

    private var recorder: AudioRecorder? = null
    private var recordingFile: File? = null

    /** RAM disponible ahora mismo en el teléfono, en bytes. */
    private fun memoriaDisponibleBytes(): Long {
        val am = context.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager
        val info = android.app.ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        return info.availMem
    }

    private fun whisperPath() = File(context.filesDir, "models/ggml-base.bin").absolutePath
    private fun qwenPath() = File(context.filesDir, "models/qwen2.5-1.5b-instruct-q4_k_m.gguf").absolutePath

    /** Empieza a grabar el pase. Devuelve el archivo WAV local. */
    @PluginMethod
    fun startRecording(call: PluginCall) {
        if (recorder?.isRecording == true) { call.resolve(JSObject().put("recording", true)); return }
        val file = File(context.cacheDir, "pase-${System.currentTimeMillis()}.wav")
        recorder = AudioRecorder(file) { partialText ->
            // Whisper va transcribiendo por trozos: cada trozo se envía a la
            // web para que aparezca en el cuadro de Escuchar en directo.
            val ret = JSObject()
            ret.put("text", partialText)
            notifyListeners("transcript", ret)
            // Puente directo por si la web no está escuchando el evento:
            bridge?.eval("window.EnfermeriaAI && window.EnfermeriaAI.onTranscript && window.EnfermeriaAI.onTranscript(${org.json.JSONObject.quote(partialText)})", null)
        }
        recorder?.start()
        recordingFile = file
        // Servicio en primer plano (2026-12-11): sin él Android podía
        // pausar/matar la grabación al apagarse la pantalla. Se arranca
        // ANTES de que empiece el audio y solo se para en stopRecording.
        // Si no arranca, la grabación sigue con el hilo (ver
        // RecordingService.start): pierde la protección, no el pase.
        RecordingService.start(context)
        // Precarga de Whisper en segundo plano: sin esto, transcribeChunk
        // devolvía "" porque el modelo aún no estaba cargado (ver NativeAi).
        Thread {
            try { NativeAi.loadWhisper(whisperPath()) } catch (e: Exception) { /* se reintentará en transcribe() y el error se mostrará allí */ }
        }.start()
        val ret = JSObject()
        ret.put("recording", true)
        ret.put("file", file.absolutePath)
        call.resolve(ret)
    }

    /** La enfermera detiene la grabación. NO borra el audio ni el texto. */
    @PluginMethod
    fun stopRecording(call: PluginCall) {
        recorder?.stop()
        recorder = null
        // La grabación la detiene solo la enfermera: aquí se para también
        // el servicio en primer plano (y con él su notificación).
        RecordingService.stop(context)
        val ret = JSObject()
        ret.put("recording", false)
        ret.put("file", recordingFile?.absolutePath)
        call.resolve(ret)
    }

    /** Transcribe un archivo WAV completo con Whisper Base (español). */
    @PluginMethod
    fun transcribe(call: PluginCall) {
        val path = call.getString("path") ?: recordingFile?.absolutePath
            ?: run { call.reject("No hay grabación que transcribir."); return }
        if (memoriaDisponibleBytes() < 300_000_000L) {
            call.reject("Memoria insuficiente para transcribir: cierra otras aplicaciones y vuelve a intentarlo.")
            return
        }
        Thread {
            try {
                val text = NativeAi.transcribe(whisperPath(), path)
                val ret = JSObject(); ret.put("text", text)
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject("Whisper no pudo transcribir: ${e.message}")
            }
        }.start()
    }

    /** Pasa el prompt a Qwen 1.5B en el teléfono y devuelve su texto (JSON). */
    @PluginMethod
    fun complete(call: PluginCall) {
        val prompt = call.getString("prompt") ?: run { call.reject("Falta el prompt."); return }
        // Guarda de contexto: Qwen se crea con n_ctx=4096 tokens. Un prompt
        // con 50 pacientes + un pase largo puede superar el contexto y
        // llama_decode fallaría en silencio devolviendo "". Se rechaza
        // antes, con un mensaje claro, en vez de fingir un resumen vacío.
        if (prompt.length > 12_000) {
            call.reject("El pase es demasiado largo para procesarlo de una vez (más de 12.000 caracteres): procésalo en dos partes.")
            return
        }
        // Guarda de RAM: Qwen 1.5B Q4 necesita ~1,1 GB solo para el modelo,
        // más el contexto. Con menos de 600 MB libres, cargar Qwen junto a
        // Whisper puede hacer que Android mate la app.
        if (memoriaDisponibleBytes() < 600_000_000L) {
            call.reject("Memoria insuficiente para cargar Qwen: cierra otras aplicaciones y vuelve a intentarlo.")
            return
        }
        val maxTokens = (call.getInt("maxTokens", 1200) ?: 1200).coerceIn(100, 2048)
        Thread {
            try {
                val text = NativeAi.complete(qwenPath(), prompt, maxTokens)
                val ret = JSObject(); ret.put("text", text)
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject("Qwen no pudo completar: ${e.message}")
            }
        }.start()
    }

    /** ¿Están los modelos copiados dentro del teléfono? */
    @PluginMethod
    fun modelStatus(call: PluginCall) {
        // ANTES bastaba con que el archivo existiera: una copia truncada
        // pasaba como instalada. Ahora se exige el tamaño EXACTO.
        val whisperFile = File(context.filesDir, "models/ggml-base.bin")
        val qwenFile = File(context.filesDir, "models/qwen2.5-1.5b-instruct-q4_k_m.gguf")
        val whisper = whisperFile.exists() && whisperFile.length() == 147_951_465L
        val qwen = qwenFile.exists() && qwenFile.length() == 1_117_320_736L
        val ret = JSObject()
        ret.put("whisper", whisper)
        ret.put("qwen", qwen)
        ret.put("modo", if (whisper && qwen) "modelos incluidos en la APK" else "modelos no instalados")
        call.resolve(ret)
    }

    /** Borra el audio del pase. Solo se llama al aceptar el resumen. */
    @PluginMethod
    fun deleteAudio(call: PluginCall) {
        // ANTES solo se borraba el WAV de la grabación actual: cada
        // Escuchar/Detener sin aceptar dejaba un pase-*.wav huérfano en
        // cacheDir (un pase de 30 min son ~57 MB), que crecía sin límite.
        // Ahora se borran TODOS los WAV del pase, incluido el actual.
        var borrados = 0
        try {
            context.cacheDir.listFiles()?.forEach { f ->
                if (f.name.startsWith("pase-") && f.name.endsWith(".wav") && f.delete()) borrados++
            }
        } catch (e: Exception) { /* el borrado es lo mejor que se puede; no bloquea el resumen */ }
        recordingFile = null
        val ret = JSObject(); ret.put("deleted", true); ret.put("archivosBorrados", borrados)
        call.resolve(ret)
    }

    /** Tono corto tipo WhatsApp cuando Qwen pregunta algo durante el pase. */
    @PluginMethod
    fun playShortTone(call: PluginCall) {
        try {
            val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 60)
            tg.startTone(ToneGenerator.TONE_PROP_BEEP, 180) // ~0,18 s, bajo
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ tg.release() }, 400)
        } catch (e: Exception) { /* el tono es un aviso, nunca un fallo */ }
        call.resolve(JSObject().put("played", true))
    }
}
