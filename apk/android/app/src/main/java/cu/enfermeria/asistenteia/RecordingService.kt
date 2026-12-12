package cu.enfermeria.asistenteia

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Servicio en primer plano para la grabación del pase.
 *
 * Sin este servicio la grabación era solo un hilo dentro de la actividad:
 * Android podía pausarla o matar la app al apagarse la pantalla o al pasar
 * a segundo plano, y la enfermera perdía parte del pase sin aviso. Con el
 * servicio en primer plano (tipo micrófono) el sistema sabe que la app está
 * grabando y no la mata por estar en segundo plano; la grabación solo se
 * detiene cuando la enfermera pulsa «Detener» (AiEnginePlugin.stopRecording),
 * como fija la especificación.
 *
 * El servicio NO graba por sí mismo: solo mantiene vivo el proceso mientras
 * AudioRecorder (en AiEnginePlugin) graba. Si el sistema lo matara de todas
 * formas (memoria extrema), la grabación se pierde igual; el servicio reduce
 * mucho esa probabilidad, no la elimina. No hay APK todavía, así que esto
 * está revisado estáticamente, no probado en el ZTE.
 *
 * La notificación es persistente y en español, y dice claramente que la
 * grabación sigue y cómo se detiene. No usa sonido ni vibración.
 */
class RecordingService : Service() {

    companion object {
        private const val CHANNEL_ID = "grabacion_pase"
        private const val NOTIFICATION_ID = 1

        /** Arranca el servicio. Se llama desde AiEnginePlugin.startRecording. */
        fun start(context: Context) {
            val intent = Intent(context, RecordingService::class.java)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (e: Exception) {
                // Si el servicio no arranca (por ejemplo, restricción del
                // sistema), la grabación sigue con el hilo de AudioRecorder;
                // solo pierde la protección de segundo plano. No se bloquea
                // el pase por esto.
                android.util.Log.w("RecordingService", "No se pudo arrancar el servicio en primer plano: ${e.message}")
            }
        }

        /** Para el servicio. Se llama desde AiEnginePlugin.stopRecording. */
        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, RecordingService::class.java))
            } catch (e: Exception) {
                android.util.Log.w("RecordingService", "No se pudo parar el servicio: ${e.message}")
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Grabación del pase",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Aviso persistente mientras se graba el pase de guardia."
                setSound(null, null)
                enableVibration(false)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Grabando el pase de guardia")
            .setContentText("La grabación sigue aunque se apague la pantalla. Solo se detiene cuando pulses «Detener».")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setSound(null)
            .build()
        // El tipo micrófono (API 29+) es lo que permite grabar en segundo
        // plano con la pantalla apagada; en API 26-28 no existe el
        // parámetro y se usa la variante sin tipo.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        // NOT_STICKY a propósito: si el sistema mata el servicio, la
        // grabación (que vive en el plugin) ya se perdió; reiniciar el
        // servicio solo, sin grabación, mentiría a la enfermera.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        try { stopForeground(STOP_FOREGROUND_REMOVE) } catch (e: Exception) {}
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
