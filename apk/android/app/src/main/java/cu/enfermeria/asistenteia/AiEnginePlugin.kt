package cu.enfermeria.asistenteia

import android.Manifest
import android.media.ToneGenerator
import android.media.AudioManager
import com.getcapacitor.PermissionState
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import android.os.Build
import android.speech.SpeechRecognizer
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent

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
@CapacitorPlugin(
    name = "AiEngine",
    permissions = [
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microfono"),
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notificaciones")
    ]
)
class AiEnginePlugin : Plugin() {

    private var recorder: AudioRecorder? = null
    // Dictado del propio teléfono (2026-12-22): reconocimiento en el
    // dispositivo, con resultados parciales, reiniciado tras cada frase
    // hasta que la enfermera pulsa Detener. No es Whisper.
    private var dictadoRecognizer: SpeechRecognizer? = null
    @Volatile private var dictandoTelefono: Boolean = false
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recordingFile: File? = null
    @Volatile private var ultimoError: String? = null
    @Volatile private var ultimoDiag: String = ""

    private fun evalJs(js: String) {
        try { bridge?.eval(js, null) } catch (t: Throwable) {}
    }
    private fun avisarError(msg: String) {
        ultimoError = msg
        evalJs("window.EnfermeriaAI && window.EnfermeriaAI.onError && window.EnfermeriaAI.onError(${org.json.JSONObject.quote(msg)})")
    }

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
        // RECORD_AUDIO es un permiso en tiempo de ejecución: estar en el
        // manifiesto NO basta. Antes nunca se pedía, Android entregaba
        // silencio/errores y Whisper no transcribía nada en 2 minutos.
        if (getPermissionState("microfono") != PermissionState.GRANTED) {
            requestPermissionForAliases(arrayOf("microfono", "notificaciones"), call, "permisoMicrofonoCallback")
            return
        }
        empezarGrabacion(call)
    }

    @PermissionCallback
    fun permisoMicrofonoCallback(call: PluginCall) {
        if (getPermissionState("microfono") == PermissionState.GRANTED) {
            empezarGrabacion(call)
        } else {
            call.reject("Permiso de micrófono denegado: sin él Whisper no puede escuchar el pase. Actívalo en Ajustes de Android > Aplicaciones > Asistente IA Enfermería Cuba > Permisos > Micrófono, y vuelve a pulsar Escuchar.")
        }
    }

    private fun empezarGrabacion(call: PluginCall) {
        // Sin Whisper copiado en filesDir, transcribeChunk devuelve "" en
        // silencio. Se comprueba ANTES y se dice claro, instalando en
        // segundo plano si falta.
        if (!NativeAi.libraryLoaded) {
            call.reject(NativeAi.loadError ?: "La librería nativa de las IA no cargó. Reinstala la APK actualizada.")
            return
        }
        val whisperFile = File(whisperPath())
        if (!whisperFile.exists() || whisperFile.length() != 147_951_465L) {
            Thread { ModelsInstaller.installIfNeeded(context) }.start()
            val libreMb = ModelsInstaller.libreBytes(context) / 1_000_000L
            call.reject("Preparando modelos, espera: Whisper aún no está instalado dentro del teléfono. " +
                "Estado: ${ModelsInstaller.estado} Espacio libre: $libreMb MB. " +
                "Deja la aplicación abierta unos minutos y vuelve a pulsar Escuchar; mira la línea de diagnóstico.")
            return
        }
        try {
            val file = File(context.cacheDir, "pase-${System.currentTimeMillis()}.wav")
            recorder = AudioRecorder(file, { partialText ->
                val ret = JSObject()
                ret.put("text", partialText)
                try { notifyListeners("transcript", ret) } catch (t: Throwable) {}
                evalJs("window.EnfermeriaAI && window.EnfermeriaAI.onTranscript && window.EnfermeriaAI.onTranscript(${org.json.JSONObject.quote(partialText)})")
            }, { error -> avisarError(error) }, whisperPath(), { diag ->
                ultimoDiag = diag
                evalJs("window.EnfermeriaAI && window.EnfermeriaAI.onDiag && window.EnfermeriaAI.onDiag(${org.json.JSONObject.quote(diag)})")
            })
            recorder?.start()
            recordingFile = file
            RecordingService.start(context)
            Thread {
                try {
                    if (!NativeAi.loadWhisperSeguro(whisperPath())) {
                        avisarError("Whisper no pudo cargar su modelo dentro del teléfono. Cierra otras aplicaciones, vuelve a abrir esta y pulsa Escuchar de nuevo.")
                    }
                } catch (t: Throwable) {
                    avisarError(t.message ?: "Whisper no pudo cargar su modelo.")
                }
            }.start()
            val ret = JSObject()
            ret.put("recording", true)
            ret.put("file", file.absolutePath)
            call.resolve(ret)
        } catch (t: Throwable) {
            recorder = null
            call.reject("No se pudo activar el micrófono: ${t.message}")
        }
    }

    /** La enfermera detiene la grabación. NO borra el audio ni el texto. */
    @PluginMethod
    fun stopRecording(call: PluginCall) {
        // En segundo plano: stop() transcribe el trozo final y puede tardar.
        Thread {
        recorder?.stop()
        recorder = null
        // La grabación la detiene solo la enfermera: aquí se para también
        // el servicio en primer plano (y con él su notificación).
        RecordingService.stop(context)
        val ret = JSObject()
        ret.put("recording", false)
        ret.put("file", recordingFile?.absolutePath)
        call.resolve(ret)
        }.start()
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
                val text = NativeAi.transcribeSeguro(whisperPath(), path)
                val ret = JSObject(); ret.put("text", text)
                call.resolve(ret)
            } catch (t: Throwable) {
                call.reject(t.message ?: "Whisper no pudo transcribir.")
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
                val text = NativeAi.completeSeguro(qwenPath(), prompt, maxTokens)
                val ret = JSObject(); ret.put("text", text)
                call.resolve(ret)
            } catch (t: Throwable) {
                call.reject(t.message ?: "Qwen no pudo completar.")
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
        ret.put("whisperBytes", if (whisperFile.exists()) whisperFile.length() else 0L)
        ret.put("qwenBytes", if (qwenFile.exists()) qwenFile.length() else 0L)
        ret.put("libreBytes", ModelsInstaller.libreBytes(context))
        ret.put("instalando", ModelsInstaller.instalando)
        ret.put("progreso", ModelsInstaller.progreso)
        ret.put("estadoModelos", ModelsInstaller.estado)
        ret.put("libreriaNativa", NativeAi.libraryLoaded)
        ret.put("grabando", recorder?.isRecording == true)
        ret.put("segundos", recorder?.segundosGrabados ?: 0)
        ret.put("nivel", recorder?.nivelPorcentaje ?: 0)
        ret.put("trozos", recorder?.trozosTranscritos ?: 0)
        ret.put("encolados", recorder?.trozosEnCola ?: 0)
        ret.put("ultimoTrozoMs", recorder?.ultimoTrozoMs ?: 0L)
        ret.put("fuenteAudio", recorder?.fuenteAudio ?: "")
        ret.put("picoMaximo", recorder?.picoMaximo ?: 0)
        ret.put("nativoRelease", true) // forzado en build.gradle/CMake (2026-12-15)
        ret.put("ultimoError", ultimoError ?: recorder?.ultimoError ?: ModelsInstaller.ultimoError ?: NativeAi.loadError ?: "")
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

    /**
     * Alarma local real de una tarea con fecha/hora (2026-12-15).
     * El shim la llama al aceptar una tarea con hora (y al crearla a mano):
     *   AiEngine.scheduleAlarm({ id, titulo, texto, epochMillis })
     * titulo: p. ej. "Cama 7 — María González Pérez"; texto: la tarea.
     * epochMillis: fecha+hora en milisegundos (Date.getTime() en la web).
     * Suena con la app cerrada y tras reiniciar el teléfono (AlarmaTareas).
     * Devuelve { programada, exacta, aviso }: si Android no permite alarmas
     * exactas, exacta=false y el aviso explica cómo activarlas; la alarma
     * queda programada igualmente, nunca se finge precisión.
     */
    @PluginMethod
    fun scheduleAlarm(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("Falta el id de la tarea."); return }
        val titulo = call.getString("titulo") ?: "Tarea de enfermería"
        val texto = call.getString("texto") ?: ""
        val epochMillis = (call.getDouble("epochMillis") ?: run {
            call.reject("Falta la fecha y hora de la alarma."); return
        }).toLong()
        if (epochMillis <= System.currentTimeMillis()) {
            call.reject("Esa fecha y hora ya pasaron: no se programó ninguna alarma.")
            return
        }
        // POST_NOTIFICATIONS en tiempo de ejecución: sin él la alarma se
        // programa pero Android no muestra la notificación al sonar. El
        // permiso ya se pide junto al micrófono en startRecording; aquí no
        // se bloquea la programación por él, solo se avisa en la respuesta.
        val r = AlarmaTareas.programar(context, id, titulo, texto, epochMillis)
        val ret = JSObject()
        ret.put("programada", true)
        ret.put("exacta", r.exacta)
        var aviso = r.aviso
        if (getPermissionState("notificaciones") != PermissionState.GRANTED) {
            aviso = (aviso + " Concede el permiso de notificaciones a la aplicación para ver el aviso cuando suene.").trim()
        }
        ret.put("aviso", aviso)
        call.resolve(ret)
    }

    /** Cancela la alarma de una tarea (completada, borrada o con hora nueva). */
    @PluginMethod
    fun cancelAlarm(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("Falta el id de la tarea."); return }
        AlarmaTareas.cancelar(context, id)
        call.resolve(JSObject().put("cancelada", true))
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

    /* ---------------- dictado del propio teléfono ---------------- */
    /**
     * Un solo toque en «Dictar el pase» (orden de Jordanys, 2026-12-22):
     * el cursor ya está en el recuadro (lo enfoca la pantalla) y este
     * método arranca el reconocimiento de voz DEL PROPIO TELÉFONO sin
     * que la enfermera toque el micrófono del teclado. Android no
     * permite a una aplicación activar el dictado interno del teclado
     * (IME): la vía real es SpeechRecognizer. Para no enviar audio
     * clínico a ningún servidor solo se arranca si el teléfono confirma
     * reconocimiento en el dispositivo (Android 12/API 31+,
     * isOnDeviceRecognitionAvailable + createOnDeviceSpeechRecognizer,
     * EXTRA_PREFER_OFFLINE); si no lo confirma, se rechaza con el
     * motivo en español y la pantalla deja el cursor en el recuadro
     * para dictar con el micrófono del teclado, como hasta ahora.
     * Resultados parciales según habla (onDictationPartial) y frase
     * final al cerrar cada frase (onDictationFinal); tras cada frase o
     * silencio se reinicia solo, continuo, hasta stopDictation.
     * Nunca se usa Whisper en esta vía.
     */
    @PluginMethod
    fun startDictation(call: PluginCall) {
        if (dictandoTelefono) {
            call.resolve(JSObject().put("dictando", true).put("sinInternet", true))
            return
        }
        if (getPermissionState("microfono") != PermissionState.GRANTED) {
            requestPermissionForAliases(arrayOf("microfono", "notificaciones"), call, "permisoDictadoCallback")
            return
        }
        empezarDictado(call)
    }

    @PermissionCallback
    fun permisoDictadoCallback(call: PluginCall) {
        if (getPermissionState("microfono") == PermissionState.GRANTED) {
            empezarDictado(call)
        } else {
            call.reject("Permiso de micrófono denegado: sin él no se puede dictar el pase. Actívalo en Ajustes de Android > Aplicaciones > Asistente IA Enfermería Cuba > Permisos > Micrófono, y vuelve a pulsar «Dictar el pase».")
        }
    }

    private fun sinInternetConfirmado(): Boolean =
        Build.VERSION.SDK_INT >= 31 &&
            try { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }
            catch (t: Throwable) { false }

    private fun emitirDictado(tipo: String, texto: String) {
        val ret = JSObject().put("tipo", tipo).put("texto", texto)
        try { notifyListeners("dictation", ret) } catch (t: Throwable) {}
        val funcion = when (tipo) {
            "parcial" -> "onDictationPartial"
            "final" -> "onDictationFinal"
            "error" -> "onDictationError"
            else -> "onDictationState"
        }
        evalJs("window.EnfermeriaAI && window.EnfermeriaAI.$funcion && window.EnfermeriaAI.$funcion(${org.json.JSONObject.quote(texto)})")
    }

    private fun intentDictado(): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-ES")
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "es-ES")
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            // Pausas normales del pase sin cortar la frase a la primera.
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1800L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 1000L)
        }

    private fun crearRecognizerDictado(): SpeechRecognizer? {
        return try {
            val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) { emitirDictado("estado", "escuchando") }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onError(error: Int) {
                    if (!dictandoTelefono) return
                    when (error) {
                        SpeechRecognizer.ERROR_NO_MATCH,
                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY,
                        SpeechRecognizer.ERROR_CLIENT -> reiniciarDictado(350)
                        else -> {
                            dictandoTelefono = false
                            emitirDictado("error", mensajeErrorDictado(error))
                            destruirRecognizerDictado()
                        }
                    }
                }
                override fun onResults(results: Bundle?) {
                    val texto = results
                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim().orEmpty()
                    if (texto.isNotEmpty()) emitirDictado("final", texto)
                    if (dictandoTelefono) reiniciarDictado(200)
                }
                override fun onPartialResults(partialResults: Bundle?) {
                    val texto = partialResults
                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim().orEmpty()
                    if (texto.isNotEmpty()) emitirDictado("parcial", texto)
                }
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            recognizer
        } catch (t: Throwable) {
            null
        }
    }

    private fun mensajeErrorDictado(error: Int): String = when (error) {
        SpeechRecognizer.ERROR_AUDIO -> "El micrófono falló al dictar. Revisa el permiso de micrófono y pulsa «Dictar el pase» de nuevo; lo ya dictado sigue en el recuadro."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Falta el permiso de micrófono para dictar. Actívalo en Ajustes de Android > Aplicaciones > Asistente IA Enfermería Cuba > Permisos > Micrófono."
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
            "El dictado del teléfono pidió internet y se detuvo para no enviar el pase fuera del teléfono. Dicta con el micrófono del teclado o revisa el paquete de español sin internet del teléfono."
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
            "El paquete de español sin internet no está disponible en este teléfono. Instálalo en los ajustes de dictado por voz del teléfono o dicta con el micrófono del teclado; lo ya dictado sigue en el recuadro."
        else -> "El dictado del teléfono se detuvo (error $error). Lo ya dictado sigue en el recuadro; pulsa «Dictar el pase» para seguir."
    }

    private fun destruirRecognizerDictado() {
        val recognizer = dictadoRecognizer
        dictadoRecognizer = null
        if (recognizer != null) {
            mainHandler.post {
                try { recognizer.cancel() } catch (t: Throwable) {}
                try { recognizer.destroy() } catch (t: Throwable) {}
            }
        }
    }

    private fun reiniciarDictado(esperaMs: Long) {
        mainHandler.postDelayed({
            if (!dictandoTelefono) return@postDelayed
            destruirRecognizerDictado()
            val recognizer = crearRecognizerDictado()
            if (recognizer == null) {
                dictandoTelefono = false
                emitirDictado("error", "El dictado sin internet del teléfono dejó de estar disponible. Lo ya dictado sigue en el recuadro; dicta con el micrófono del teclado.")
                return@postDelayed
            }
            dictadoRecognizer = recognizer
            try {
                recognizer.startListening(intentDictado())
            } catch (t: Throwable) {
                dictandoTelefono = false
                emitirDictado("error", "No se pudo seguir dictando: ${t.message}. Lo ya dictado sigue en el recuadro.")
            }
        }, esperaMs)
    }

    private fun empezarDictado(call: PluginCall) {
        val disponible = try { SpeechRecognizer.isRecognitionAvailable(context) }
            catch (t: Throwable) { false }
        if (!disponible) {
            call.reject("Este teléfono no ofrece reconocimiento de voz a las aplicaciones. El cursor quedó en el recuadro: dicta con el micrófono del teclado del teléfono.")
            return
        }
        if (!sinInternetConfirmado()) {
            call.reject("Este teléfono no confirma dictado en español sin internet dentro de la aplicación (hace falta Android 12 o superior y el paquete de español instalado), y no se va a enviar el pase a ningún servidor. El cursor quedó en el recuadro: dicta con el micrófono del teclado del teléfono, como hasta ahora.")
            return
        }
        mainHandler.post {
            val recognizer = crearRecognizerDictado()
            if (recognizer == null) {
                call.reject("No se pudo arrancar el dictado sin internet del teléfono. El cursor quedó en el recuadro: dicta con el micrófono del teclado del teléfono.")
                return@post
            }
            dictadoRecognizer = recognizer
            dictandoTelefono = true
            try {
                recognizer.startListening(intentDictado())
                val ret = JSObject()
                ret.put("dictando", true)
                ret.put("sinInternet", true)
                ret.put("apiAndroid", Build.VERSION.SDK_INT)
                call.resolve(ret)
            } catch (t: Throwable) {
                dictandoTelefono = false
                destruirRecognizerDictado()
                call.reject("No se pudo arrancar el dictado del teléfono: ${t.message}. El cursor quedó en el recuadro: dicta con el micrófono del teclado del teléfono.")
            }
        }
    }

    /** La enfermera detiene el dictado. Lo dictado queda en el recuadro. */
    @PluginMethod
    fun stopDictation(call: PluginCall) {
        dictandoTelefono = false
        val recognizer = dictadoRecognizer
        dictadoRecognizer = null
        if (recognizer != null) {
            mainHandler.post {
                try { recognizer.stopListening() } catch (t: Throwable) {}
                mainHandler.postDelayed({
                    try { recognizer.destroy() } catch (t: Throwable) {}
                }, 400)
            }
        }
        call.resolve(JSObject().put("dictando", false))
    }

    /**
     * Diagnóstico del dictado del propio teléfono: si este teléfono
     * confirma reconocimiento en el dispositivo (sin internet) para
     * arrancar con un solo toque en «Dictar el pase».
     */
    @PluginMethod
    fun estadoDictadoTelefono(call: PluginCall) {
        val ret = JSObject()
        ret.put("apiAndroid", Build.VERSION.SDK_INT)
        ret.put("reconocimientoDisponible",
            try { SpeechRecognizer.isRecognitionAvailable(context) } catch (t: Throwable) { false })
        ret.put("sinInternetDisponible", sinInternetConfirmado())
        ret.put("dictando", dictandoTelefono)
        call.resolve(ret)
    }

}
