package cu.enfermeria.asistenteia

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/** Grabación continua 16 kHz mono. La grabación nunca se pausa sola.
 * Correcciones 2026-12-12: la transcripción va en un hilo trabajador
 * aparte (antes bloqueaba el bucle de lectura mientras Whisper pensaba y
 * se perdía audio), se captura todo Throwable (un Error nativo mataba el
 * hilo en silencio), se usa VOICE_RECOGNITION (ganancia y supresión de
 * ruido para dictado) y se informa diagnóstico: segundos, nivel del
 * micrófono, trozos transcritos y último error. */
class AudioRecorder(
    private val wavFile: File,
    private val onPartialText: (String) -> Unit,
    private val onError: (String) -> Unit = {},
    private val whisperModelPath: String? = null,
    private val onDiag: (String) -> Unit = {}
) {
    val isRecording: Boolean get() = recording.get()
    private val recording = AtomicBoolean(false)
    private var thread: Thread? = null
    private var audioRecord: AudioRecord? = null
    // Cola con contrapresión (2026-12-15): si Whisper va más lento que la
    // voz, los trozos en espera se FUSIONAN en uno más largo (hasta 30 s)
    // en vez de acumularse sin límite; transcribir 30 s de una vez es más
    // eficiente que tres trozos de 12 s con solape.
    private val cola = LinkedBlockingQueue<ShortArray>()
    private val finCola = AtomicBoolean(false)
    @Volatile var trozosEnCola: Int = 0; private set
    @Volatile var ultimoTrozoMs: Long = 0; private set
    @Volatile var fuenteAudio: String = ""; private set
    @Volatile var picoMaximo: Int = 0; private set
    private var trabajador: Thread? = null
    @Volatile var segundosGrabados: Int = 0; private set
    @Volatile var nivelPorcentaje: Int = 0; private set
    @Volatile var trozosTranscritos: Int = 0; private set
    @Volatile var ultimoError: String? = null; private set
    private var ultimoTextoEntregado: String = ""

    companion object { const val SAMPLE_RATE = 16000 }

    private fun diag() {
        try {
            onDiag("segundos=$segundosGrabados;nivel=$nivelPorcentaje;trozos=$trozosTranscritos;encolados=$trozosEnCola;ultimoMs=$ultimoTrozoMs;fuente=$fuenteAudio;pico=$picoMaximo;error=${ultimoError ?: ""}")
        } catch (t: Throwable) {}
    }
    private fun error(msg: String) { ultimoError = msg; diag(); try { onError(msg) } catch (t: Throwable) {} }

    fun start() {
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) throw IllegalStateException("Micrófono no disponible (código $minBuf).")
        var rec: AudioRecord? = null
        for (fuente in intArrayOf(MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.CAMCORDER)) {
            try {
                val r = AudioRecord(fuente, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, minBuf * 8)
                if (r.state == AudioRecord.STATE_INITIALIZED) { rec = r
                    fuenteAudio = when (fuente) { MediaRecorder.AudioSource.MIC -> "MIC"
                        MediaRecorder.AudioSource.VOICE_RECOGNITION -> "VOICE_RECOGNITION"; else -> "CAMCORDER" }
                    break }
                r.release()
            } catch (t: Throwable) { /* probar la siguiente fuente */ }
        }
        val grabadora = rec ?: throw IllegalStateException(
            "Micrófono no disponible: no se pudo inicializar. ¿Otra aplicación lo está usando?")
        audioRecord = grabadora
        recording.set(true)
        finCola.set(false)
        trabajador = Thread({
            while (!finCola.get() || cola.isNotEmpty()) {
                val primero = try { cola.poll(500, TimeUnit.MILLISECONDS) } catch (t: Throwable) { null } ?: continue
                var fusion = primero
                // Fusionar lo que ya espera, hasta 12 s en total (antes
                // 30 s: si Whisper se atrasaba, el texto llegaba en
                // bloques enormes y tardísimos; 12 s limita ese atraso
                // sin perder la eficiencia de trozos algo mayores).
                while (fusion.size < SAMPLE_RATE * 12) {
                    val siguiente = cola.poll() ?: break
                    fusion = fusion + siguiente
                }
                trozosEnCola = cola.size
                transcribirTrozo(fusion)
                trozosEnCola = cola.size
                diag()
            }
        }, "whisper-trozos").apply { isDaemon = true; start() }
        thread = Thread({
            try {
                grabadora.startRecording()
                if (grabadora.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                    error("El micrófono no empezó a grabar. Revisa el permiso de micrófono en Ajustes de Android.")
                }
                val out = FileOutputStream(wavFile)
                writeWavHeader(out, 0)
                val buffer = ShortArray(minBuf)
                var totalSamples = 0L
                // Reparación 2026-12-20 (dictado lento): antes se cortaba
                // en bloques fijos de 6 s (+1 s de solape = 7 s de audio)
                // y no aparecía ni una palabra hasta transcribir el bloque
                // entero; si Whisper iba más lento que la voz, la cola se
                // fusionaba hasta 30 s y el atraso crecía sin límite.
                // Ahora se corta por FRASES, como el dictado del teléfono:
                // al detectar una pausa de 0,6 s tras al menos 2,5 s de
                // voz, ese trozo se transcribe ya; solo si se habla sin
                // parar se fuerza el corte a los 8 s, con 0,5 s de solape
                // para no perder la palabra del límite (se deduplica al
                // entregar, ver entregarTexto).
                var chunk = ShortArray(SAMPLE_RATE * 8)
                var chunkLen = 0
                var solape = ShortArray(0)
                var silencioMuestras = 0
                var vozEnTrozo = false
                var pico = 0
                var ultimoDiag = System.currentTimeMillis()
                while (recording.get()) {
                    val read = try { grabadora.read(buffer, 0, buffer.size) } catch (t: Throwable) {
                        error("El micrófono dejó de entregar audio: ${t.message}"); break
                    }
                    if (read > 0) {
                        val bytes = ByteArray(read * 2)
                        for (i in 0 until read) {
                            val v = buffer[i].toInt()
                            if (abs(v) > pico) pico = abs(v); if (abs(v) > picoMaximo) picoMaximo = abs(v)
                            bytes[i * 2] = (v and 0xFF).toByte()
                            bytes[i * 2 + 1] = ((v shr 8) and 0xFF).toByte()
                        }
                        try { out.write(bytes) } catch (t: Throwable) {}
                        totalSamples += read
                        segundosGrabados = (totalSamples / SAMPLE_RATE).toInt()
                        // Nivel del bloque para detectar pausas (RMS).
                        var sumaCuadrados = 0.0
                        for (i in 0 until read) {
                            val v = buffer[i].toDouble(); sumaCuadrados += v * v
                        }
                        val rms = kotlin.math.sqrt(sumaCuadrados / read)
                        if (rms < 250.0) silencioMuestras += read
                        else { silencioMuestras = 0; if (rms > 450.0) vozEnTrozo = true }
                        var pos = 0
                        while (pos < read) {
                            val cabe = minOf(chunk.size - chunkLen, read - pos)
                            System.arraycopy(buffer, pos, chunk, chunkLen, cabe)
                            chunkLen += cabe; pos += cabe
                            val pausaDeFrase = vozEnTrozo &&
                                chunkLen >= SAMPLE_RATE * 5 / 2 &&
                                silencioMuestras >= SAMPLE_RATE * 3 / 5
                            if (pausaDeFrase || chunkLen >= chunk.size) {
                                val trozo = solape + chunk.copyOf(chunkLen)
                                // Solape solo en corte forzado (sin pausa):
                                // en pausa natural la frase ya terminó.
                                solape = if (pausaDeFrase) ShortArray(0)
                                    else chunk.copyOfRange(chunkLen - SAMPLE_RATE / 2, chunkLen)
                                cola.put(trozo); trozosEnCola = cola.size; diag()
                                chunk = ShortArray(SAMPLE_RATE * 8); chunkLen = 0
                                silencioMuestras = 0; vozEnTrozo = false
                            }
                        }
                        val ahora = System.currentTimeMillis()
                        if (ahora - ultimoDiag >= 2000) {
                            ultimoDiag = ahora
                            nivelPorcentaje = (kotlin.math.sqrt(pico.toDouble() / 32768.0) * 100).toInt().coerceIn(0, 100)
                            pico = 0
                            diag()
                        }
                    } else if (read < 0) {
                        error("El micrófono no está entregando audio (código $read). Revisa el permiso de micrófono de la aplicación en Ajustes de Android y vuelve a pulsar Escuchar.")
                        break
                    }
                }
                if (chunkLen >= SAMPLE_RATE / 2) {
                    val trozo = solape + chunk.copyOf(chunkLen)
                    cola.put(trozo); trozosEnCola = cola.size; diag()
                }
                try { out.close() } catch (t: Throwable) {}
                try { rewriteWavHeader(wavFile, totalSamples.toInt()) } catch (t: Throwable) {}
            } catch (t: Throwable) {
                error("La grabación se detuvo por un error: ${t.message}")
            } finally {
                try { grabadora.stop() } catch (t: Throwable) {}
                try { grabadora.release() } catch (t: Throwable) {}
                recording.set(false)
                diag()
            }
        }, "grabacion-pase").apply { isDaemon = true }
        thread?.start()
        diag()
    }

    private fun transcribirTrozo(samples: ShortArray) {
        try {
            if (whisperModelPath != null && !NativeAi.loadWhisperSeguro(whisperModelPath)) {
                error("Whisper no pudo cargar su modelo dentro del teléfono. Cierra otras aplicaciones, vuelve a abrir esta y pulsa Escuchar de nuevo.")
                return
            }
            val t0 = System.currentTimeMillis()
            val text = NativeAi.transcribeChunkSeguro(normalizarGanancia(samples))
            ultimoTrozoMs = System.currentTimeMillis() - t0
            if (text.startsWith("\u0001ERROR:")) {
                error(text.removePrefix("\u0001ERROR:"))
                return
            }
            if (text.isNotBlank()) trozosTranscritos++
            if (text.isNotBlank()) entregarTexto(text.trim()) else if (nivelPorcentaje <= 1) {
                ultimoError = "Whisper no oyó voz en el último trozo (nivel del micrófono muy bajo). Habla cerca del teléfono."
            }
            diag()
        } catch (t: Throwable) {
            error(t.message ?: "Whisper no pudo transcribir el audio.")
        }
    }

    /** Ganancia automática: en el ZTE de Jordanys la voz normal llegaba
     * casi a cero y solo gritando transcribía. Se amplifica el trozo hasta
     * un pico objetivo, con tope x12 y sin saturar, antes de Whisper. */
    private fun normalizarGanancia(samples: ShortArray): ShortArray {
        var pico = 1
        for (v in samples) { val a = abs(v.toInt()); if (a > pico) pico = a }
        if (pico >= 12000) return samples
        val ganancia = minOf(12.0, 16000.0 / pico)
        if (ganancia <= 1.05) return samples
        return ShortArray(samples.size) { i ->
            (samples[i] * ganancia).toInt().coerceIn(-32767, 32767).toShort()
        }
    }

    /** Entrega sin repetir el solape de 2 s: si el trozo nuevo empieza
     * repitiendo el final del anterior, esa parte se recorta. */
    @Synchronized
    private fun entregarTexto(texto: String) {
        var nuevo = texto
        val prev = ultimoTextoEntregado.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }
        val act = nuevo.split(Regex("\\s+")).filter { it.isNotBlank() }
        var quitar = 0
        val maximo = minOf(prev.size, act.size, 12)
        for (k in maximo downTo 2) {
            if (prev.takeLast(k).joinToString(" ") == act.take(k).joinToString(" ").lowercase()) { quitar = k; break }
        }
        if (quitar > 0) nuevo = act.drop(quitar).joinToString(" ")
        if (nuevo.isNotBlank()) {
            ultimoTextoEntregado = texto
            try { onPartialText(nuevo) } catch (t: Throwable) {}
        }
    }

    fun stop() {
        recording.set(false)
        try { thread?.join(15000) } catch (t: Throwable) {}
        thread = null
        // Esperar la transcripción del trozo final sin bloquear la interfaz:
        // stopRecording ya se llama en segundo plano desde el plugin.
        finCola.set(true)
        try {
            trabajador?.join(180000)
            if (trabajador?.isAlive == true) {
                ultimoError = "Whisper no terminó de transcribir todo el audio en 3 minutos; quedó audio sin transcribir."
            }
        } catch (t: Throwable) {}
        diag()
    }

    private fun writeWavHeader(out: FileOutputStream, dataSize: Int) {
        val header = ByteArray(44)
        "RIFF".toByteArray().copyInto(header, 0)
        writeInt(header, 4, 36 + dataSize)
        "WAVE".toByteArray().copyInto(header, 8)
        "fmt ".toByteArray().copyInto(header, 12)
        writeInt(header, 16, 16); writeShort(header, 20, 1); writeShort(header, 22, 1)
        writeInt(header, 24, SAMPLE_RATE); writeInt(header, 28, SAMPLE_RATE * 2)
        writeShort(header, 32, 2); writeShort(header, 34, 16)
        "data".toByteArray().copyInto(header, 36)
        writeInt(header, 40, dataSize)
        out.write(header)
    }
    private fun rewriteWavHeader(file: File, totalSamples: Int) {
        val dataSize = totalSamples * 2
        java.io.RandomAccessFile(file, "rw").use {
            it.seek(4); it.write(intToBytes(36 + dataSize))
            it.seek(40); it.write(intToBytes(dataSize))
        }
    }
    private fun intToBytes(v: Int) = byteArrayOf((v and 0xFF).toByte(), ((v shr 8) and 0xFF).toByte(), ((v shr 16) and 0xFF).toByte(), ((v shr 24) and 0xFF).toByte())
    private fun writeInt(b: ByteArray, off: Int, v: Int) { intToBytes(v).copyInto(b, off) }
    private fun writeShort(b: ByteArray, off: Int, v: Int) { b[off] = (v and 0xFF).toByte(); b[off + 1] = ((v shr 8) and 0xFF).toByte() }
}
