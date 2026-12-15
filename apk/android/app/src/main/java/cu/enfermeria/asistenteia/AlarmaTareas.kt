package cu.enfermeria.asistenteia

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONObject

/**
 * Alarma local real para tareas con fecha/hora (2026-12-15).
 *
 * Antes la tarea solo llevaba `alarma: true` en el shim y el comentario de
 * sendTaskToCalendar prometía un AlarmManager que no existía: ninguna
 * alarma sonaba con la app cerrada. Esto lo hace de verdad, sin internet:
 *
 *  - AiEnginePlugin.scheduleAlarm(id, titulo, texto, epochMillis) programa
 *    una alarma exacta (setExactAndAllowWhileIdle) si Android lo permite;
 *    si el permiso de alarmas exactas está denegado (Android 12+), cae a
 *    una alarma inexacta y lo dice en la respuesta (exacta=false), nunca
 *    finge precisión que no tiene.
 *  - La alarma queda guardada en SharedPreferences: si el teléfono se
 *    reinicia, BootReceiver (BOOT_COMPLETED, permiso ya declarado en el
 *    manifiesto) la reprograma. Al sonar, se borra de la lista.
 *  - Al llegar la hora suena el tono de notificación del sistema, vibra y
 *    aparece una notificación con paciente/cama y la tarea; al tocarla se
 *    abre la aplicación. Funciona con la app cerrada y la pantalla apagada.
 *
 * Permisos ya presentes en AndroidManifest.xml: POST_NOTIFICATIONS,
 * SCHEDULE_EXACT_ALARM, USE_EXACT_ALARM, VIBRATE, RECEIVE_BOOT_COMPLETED.
 * Ojo: POST_NOTIFICATIONS hay que pedirlo en tiempo de ejecución
 * (AiEnginePlugin ya lo pide junto al micrófono; scheduleAlarm también).
 */
object AlarmaTareas {
    private const val PREFS = "alarmas_tareas"
    private const val CANAL = "alarmas_tareas"
    const val EXTRA_ID = "alarma_id"
    const val EXTRA_TITULO = "alarma_titulo"
    const val EXTRA_TEXTO = "alarma_texto"

    data class Resultado(val exacta: Boolean, val aviso: String)

    private fun codigo(id: String): Int = id.hashCode() and 0x3FFFFFFF

    private fun intentAlarma(context: Context, id: String, titulo: String, texto: String): PendingIntent {
        val intent = Intent(context, AlarmaReceiver::class.java).apply {
            action = "cu.enfermeria.asistenteia.ALARMA_TAREA"
            putExtra(EXTRA_ID, id)
            putExtra(EXTRA_TITULO, titulo)
            putExtra(EXTRA_TEXTO, texto)
        }
        return PendingIntent.getBroadcast(
            context, codigo(id), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    /** Programa (o reprograma) la alarma de una tarea. epochMillis en hora local del teléfono. */
    fun programar(context: Context, id: String, titulo: String, texto: String, epochMillis: Long): Resultado {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val datos = JSONObject()
            .put("titulo", titulo)
            .put("texto", texto)
            .put("epochMillis", epochMillis)
        prefs.edit().putString(id, datos.toString()).apply()

        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pi = intentAlarma(context, id, titulo, texto)
        val puedeExacta = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        return if (puedeExacta) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, epochMillis, pi)
            Resultado(true, "Alarma exacta programada.")
        } else {
            // Sin permiso de alarmas exactas Android puede retrasarla unos
            // minutos; se programa igual y se avisa con claridad.
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, epochMillis, pi)
            Resultado(false, "Alarma programada, pero Android no permite alarmas exactas a esta aplicación: puede sonar con unos minutos de retraso. Actívalas en Ajustes > Aplicaciones > Asistente IA Enfermería Cuba > Alarmas y recordatorios.")
        }
    }

    /** Cancela la alarma de una tarea (al completarla, borrarla o cambiar su hora). */
    fun cancelar(context: Context, id: String) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.cancel(intentAlarma(context, id, "", ""))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(id).apply()
    }

    /** Reprograma todas las alarmas futuras. Se llama tras reiniciar el teléfono. */
    fun reprogramarTodas(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ahora = System.currentTimeMillis()
        for ((id, valor) in prefs.all) {
            try {
                val datos = JSONObject(valor as String)
                val epoch = datos.optLong("epochMillis", 0L)
                if (epoch > ahora) {
                    programar(context, id, datos.optString("titulo"), datos.optString("texto"), epoch)
                } else {
                    prefs.edit().remove(id).apply()
                }
            } catch (t: Throwable) {
                prefs.edit().remove(id).apply()
            }
        }
    }

    fun mostrarNotificacion(context: Context, id: String, titulo: String, texto: String) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val canal = NotificationChannel(
                CANAL, "Alarmas de tareas", NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Aviso con sonido cuando llega la hora de una tarea (laboratorio, salón de operaciones, medicamentos)."
                enableVibration(true)
            }
            manager.createNotificationChannel(canal)
        }
        val abrir = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piAbrir = PendingIntent.getActivity(
            context, codigo(id), abrir,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notificacion = NotificationCompat.Builder(context, CANAL)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(titulo.ifBlank { "Tarea de enfermería" })
            .setContentText(texto)
            .setStyle(NotificationCompat.BigTextStyle().bigText(texto))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION))
            .setVibrate(longArrayOf(0, 400, 200, 400))
            .setAutoCancel(true)
            .setContentIntent(piAbrir)
            .build()
        try {
            manager.notify(codigo(id), notificacion)
        } catch (t: Throwable) {
            // Sin permiso de notificaciones Android la descarta; la alarma
            // ya sonó en el sistema y no hay nada más que hacer aquí.
            android.util.Log.w("AlarmaTareas", "No se pudo mostrar la notificación: ${t.message}")
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(id).apply()
    }
}

/** Recibe la alarma cuando llega su hora y muestra la notificación. */
class AlarmaReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(AlarmaTareas.EXTRA_ID) ?: return
        val titulo = intent.getStringExtra(AlarmaTareas.EXTRA_TITULO) ?: "Tarea de enfermería"
        val texto = intent.getStringExtra(AlarmaTareas.EXTRA_TEXTO) ?: ""
        AlarmaTareas.mostrarNotificacion(context, id, titulo, texto)
    }
}

/** Tras reiniciar el teléfono, reprograma las alarmas que aún no han sonado. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            AlarmaTareas.reprogramarTodas(context)
        }
    }
}
