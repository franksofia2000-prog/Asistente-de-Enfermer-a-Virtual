package cu.enfermeria.asistenteia

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Grabación continua del pase con AudioRecord (16 kHz, mono, PCM 16 bits,
 * el formato que Whisper espera). La grabación NUNCA se pausa sola: el bucle
 * solo termina cuando la enfermera llama a stop(). Los trozos de audio se
 * guardan en un WAV en el teléfono y, cada ~10 segundos, se transcriben con
 * Whisper Base en un hilo aparte; el texto parcial se entrega por
 * onPartialText para que aparezca en el cuadro de Escuchar en directo.
 * El WAV solo se borra cuando la enfermera acepta el resumen.
 */
class AudioRecorder(
    private val wavFile: File,
    private val onPartialText: (String) -> Unit,
    private val onError: (String) -> Unit = {},
    private val whisperModelPath: String? = null
) {
    val isRecording: Boolean get() = recording.get()
    private val recording = AtomicBoolean(false)
    private var thread: Thread? = null
    private var audioRecord: AudioRecord? = null

    companion object {
        const val SAMPLE_RATE = 16000
    }

    fun start() {
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT
        )
        // ANTES no se comprobaba: si getMinBufferSize devolvía un error o el
        // micrófono estaba ocupado, AudioRecord quedaba sin inicializar y
        // el hilo fallaba en silencio sin grabar nada. Ahora se rechaza
        // antes de arrancar, con un error claro.
        if (minBuf <= 0) throw IllegalStateException("Micrófono no disponible: AudioRecord.getMinBufferSize devolvió $minBuf.")
        val rec = AudioRecord(
            MediaRecorder.AudioSource.MIC, SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
            minBuf * 4
        )
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            throw IllegalStateException("Micrófono no disponible: AudioRecord no se pudo inicializar (¿otra app lo está usando?).")
        }
        audioRecord = rec
        recording.set(true)
        thread = Thread {
            rec.startRecording()
            // Cabecera WAV provisional (se reescribe el tamaño al parar).
            val out = FileOutputStream(wavFile)
            writeWavHeader(out, 0)
            val buffer = ShortArray(minBuf)
            var totalSamples = 0
            // ANTES el trozo era `chunk += buffer.copyOf(read).toList()`: cada
            // lectura creaba un array nuevo copiando TODO lo acumulado (coste
            // cuadrático por cada trozo de 30 s, ~480.000 muestras, con picos
            // de GC en un teléfono viejo). Ahora se acumula en una lista
            // (añadido amortizado O(1)) y solo se convierte a array al
            // transcribir el trozo.
            val chunk = ArrayList<Short>(SAMPLE_RATE * 10)
            while (recording.get()) {
                val read = rec.read(buffer, 0, buffer.size)
                if (read > 0) {
                    val bytes = ByteArray(read * 2)
                    for (i in 0 until read) {
                        bytes[i * 2] = (buffer[i].toInt() and 0xFF).toByte()
                        bytes[i * 2 + 1] = ((buffer[i].toInt() shr 8) and 0xFF).toByte()
                    }
                    out.write(bytes)
                    totalSamples += read
                    for (i in 0 until read) chunk.add(buffer[i])
                    // Cada 10 s de audio se transcribe el trozo con Whisper
                    // y se entrega el texto parcial al cuadro.
                    if (chunk.size >= SAMPLE_RATE * 10) {
                        transcribirTrozo(chunk)
                        chunk.clear()
                    }
                } else if (read < 0) {
                    // Sin permiso de micrófono o con el micrófono ocupado,
                    // AudioRecord puede leer errores/silencio: antes se
                    // ignoraba y la app fingía grabar sin transcribir nada.
                    onError("El micrófono no está entregando audio (código $read). Revisa el permiso de micrófono de la aplicación en Ajustes de Android y vuelve a pulsar Escuchar.")
                    break
                }
            }
            // Trozo final parcial: ANTES, al detener, todo lo grabado desde
            // el último trozo completo se perdía sin transcribir (un dictado
            // corto daba 0 caracteres). Ahora se transcribe también.
            if (chunk.size >= SAMPLE_RATE / 2) transcribirTrozo(chunk)
            chunk.clear()
            out.close()
            // Reescribir solo la cabecera con el tamaño real (sin tocar el
            // audio: abrir en modo truncado aquí borraría la grabación).
            rewriteWavHeader(wavFile, totalSamples)
            try { rec.stop() } catch (e: Exception) {}
            rec.release()
        }
        thread?.start()
    }

    private fun transcribirTrozo(chunk: ArrayList<Short>) {
        // Asegurar el modelo cargado: si no, transcribeChunk devuelve ""
        // en silencio y el cuadro queda a 0 caracteres.
        if (whisperModelPath != null) {
            val cargado = try { NativeAi.loadWhisper(whisperModelPath) } catch (e: Exception) { false }
            if (!cargado) {
                onError("Whisper no pudo cargar su modelo dentro del teléfono. Cierra otras aplicaciones, vuelve a abrir esta y pulsa Escuchar de nuevo.")
                return
            }
        }
        val text = try {
            NativeAi.transcribeChunk(chunk.toShortArray())
        } catch (e: Exception) {
            onError("Whisper no pudo transcribir el audio: ${e.message}. Comprueba que los modelos terminaron de instalarse y vuelve a intentarlo.")
            ""
        }
        if (text.isNotBlank()) onPartialText(text.trim())
    }

    fun stop() {
        recording.set(false)
        // Esperar también la transcripción del trozo final.
        thread?.join(120000)
        thread = null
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
        val raf = java.io.RandomAccessFile(file, "rw")
        raf.use {
            it.seek(4); it.write(intToBytes(36 + dataSize))
            it.seek(40); it.write(intToBytes(dataSize))
        }
    }

    private fun intToBytes(v: Int) = byteArrayOf((v and 0xFF).toByte(), ((v shr 8) and 0xFF).toByte(), ((v shr 16) and 0xFF).toByte(), ((v shr 24) and 0xFF).toByte())
    private fun writeInt(b: ByteArray, off: Int, v: Int) { intToBytes(v).copyInto(b, off) }
    private fun writeShort(b: ByteArray, off: Int, v: Int) { b[off] = (v and 0xFF).toByte(); b[off + 1] = ((v shr 8) and 0xFF).toByte() }
}
