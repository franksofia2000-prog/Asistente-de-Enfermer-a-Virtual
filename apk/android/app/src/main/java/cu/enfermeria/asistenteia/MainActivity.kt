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
        // Botón atrás del teléfono (triángulo), pedido el 2026-12-15: antes
        // salía de la aplicación desde cualquier panel. Ahora retrocede
        // panel a panel siguiendo el historial de la WebView (la web crea
        // una entrada de historial por pestaña/sección/panel y escucha
        // popstate); solo en el panel principal, sin historial detrás,
        // otro atrás sale de la aplicación. Si la web pasa a usar el
        // plugin @capacitor/app (backButton), hay que quitar este bloque
        // para no retroceder dos veces.
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView != null && webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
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
