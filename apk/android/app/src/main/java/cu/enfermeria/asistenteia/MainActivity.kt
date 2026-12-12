package cu.enfermeria.asistenteia

import com.getcapacitor.BridgeActivity

/**
 * Actividad principal de la APK. Capacitor carga web/www (la UI del
 * prototipo + offline-shim.js) y registra el plugin nativo AiEngine:
 * micrófono -> Whisper Base -> Qwen 1.5B, todo dentro del teléfono.
 * La barra inferior se deja como está por decisión de Jordanys: no se
 * toca su comportamiento en esta actividad.
 */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        // Capacitor exige registrar los plugins locales ANTES de
        // super.onCreate(); después, el puente ya se inicializó y
        // window.Capacitor.Plugins.AiEngine puede no existir en la web
        // (Escuchar parecía grabar, pero nunca llegaba al micrófono).
        registerPlugin(AiEnginePlugin::class.java)
        super.onCreate(savedInstanceState)
        // Copia local (sin internet) de los modelos incluidos en la APK a
        // filesDir/models/, una sola vez, en segundo plano. La app funciona
        // sin los modelos para consultar el cuaderno, pero Escuchar con voz
        // real exige que estén copiados; AiEngine.modelStatus lo dice.
        // installIfNeeded ya no lanza excepciones sin control (devuelve
        // false y registra el motivo); si falla por falta de espacio, la
        // enfermera debe liberar espacio y reiniciar la app.
        Thread {
            val ok = ModelsInstaller.installIfNeeded(this)
            if (!ok) android.util.Log.e("MainActivity", "Modelos no instalados (ver log de ModelsInstaller): Escuchar con voz real no funcionará hasta liberar espacio y reiniciar.")
        }.start()
    }
}
