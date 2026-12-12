# Estado de la APK — verificado el 2026-12-11

> **¡SÍ hay `.apk`!** Generada el 2026-12-11 a las 12:58 CET y
> verificada (ver sección "¡APK GENERADA!" más abajo):
> `android/app/build/outputs/apk/debug/app-debug.apk`, 1,2 GB, firma
> debug válida, con Whisper Base + Qwen 1.5B dentro.
> **Pero OJO: esta APK NO incluye la calculadora de medicamentos**
> (se terminó en el prototipo web después de compilar); para
> incluirla hay que refrescar el snapshot y recompilar.

## Verificado (probado de verdad en esta sesión)

| Cosa | Resultado |
|---|---|
| Ruta elegida | Capacitor 7: reutiliza la UI web del prototipo y añade puente nativo (whisper.cpp + llama.cpp por JNI). Una reescritura nativa perdería todo el contenido (técnicas 40, fichas 748, exámenes 30, Entrena 18). |
| Proyecto Android canónico | Generado con `npx cap add android` (Capacitor 7.4.0) y luego fusionado con el manifiesto offline, MainActivity Kotlin, plugin AiEngine, AudioRecorder, ModelsInstaller y `app/build.gradle` con CMake/NDK, arm64-v8a, modelos sin comprimir. |
| `web/offline-shim.js` | Sintaxis OK (`node --check`) y **probado en Node con localStorage simulado**: getState devuelve 4 pacientes (camas 5, 7, 9, 12), 5 notas, 5 labs y el saludo; `procesarTranscripcion` con un pase de ejemplo crea 4 notas y 1 tarea (curación 11:30, cama 5), 1 descartado; `stopListening` deja estado `resumen_pendiente` y **no borra** las notas; PIN admin de 4 dígitos generado y verificado correctamente. |
| Analizador por reglas (fallback) | Hereda la última cama mencionada (regla 6 del prompt). Límite conocido: una tarea sin verbo explícito ("Hemograma a las 19:00") no genera tarea por reglas; Qwen sí la genera. El resumen dice "(modo sin Qwen)" cuando se usa este camino. |
| `web/www` | Generado por `scripts/build-web.sh`: snapshot del prototipo + shim insertado antes del bundle. |
| Modelos — Whisper Base | Descargado: `models/ggml-base.bin`, **147.951.465 bytes, magic 0x67676d6c ("ggml") verificado**, SHA-256 empieza por `60ed5bc3dd14eea8`. Correcto. |
| whisper.cpp / llama.cpp | Clonados en `native-ai/vendor/` (whisper.cpp `8a9ad78`, llama.cpp `d709084`). Las API JNI usadas (`whisper_init_from_file_with_params`, `whisper_full`, `llama_model_load_from_file`, `llama_init_from_model`, `llama_decode`, `llama_sampler_*`, `llama_batch_get_one`, `llama_vocab_is_eog`, `llama_token_to_piece`) **existen en las cabeceras clonadas**. |
| JDK 21 | Adoptium Temurin 21.0.13.1 instalado en `~/tools/jdk-21` (`java -version` verificado). |
| Android cmdline tools | Descargadas e instaladas en `~/Android/sdk/cmdline-tools/latest`. |
| SDK (platform-34, build-tools 34, NDK 26.3, platform-tools) | **Instalado y verificado**: `~/Android/sdk/` contiene `platforms/android-34/android.jar`, `build-tools/34.0.0/aapt2`, `ndk/26.3.11579264/ndk-build` y `platform-tools/adb` (salida de `scripts/install-sdk-direct.sh`: "SDK DIRECTO OK"). `sdkmanager` no pudo descargar por el proxy (su DownloadCache falla en el túnel CONNECT); se descargaron los 4 paquetes con curl y se descomprimieron en su sitio. |
| Modelo Qwen 1.5B | **Descargado y verificado**: `models/qwen2.5-1.5b-instruct-q4_k_m.gguf`, **1.117.320.736 bytes (~1,04 GiB), magic `GGUF`**, SHA-256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`. Copiado a `android/app/src/main/assets/models/` por `scripts/prepare-models.sh` ("OK: modelos en assets y con tamaño correcto"). |
| Gradle 8.11.1 | Instalado en `~/tools/gradle-8.11.1` (`gradle --version` verificado). El wrapper no pudo descargar su distribución por el mismo proxy; se instaló Gradle directo con curl. |
| `npx cap sync android` | **Verificado**: "Sync finished", `android/app/src/main/assets/public/` contiene `index.html` + `offline-shim.js` + assets. El manifiesto conserva los permisos (RECORD_AUDIO, FOREGROUND_SERVICE_MICROPHONE, etc.) y las clases Kotlin están en su sitio. |

## BLOQUEADOR: Gradle no puede compilar en esta VM (2026-12-11 07:05 CET)

**La compilación del APK está bloqueada, no por el código, sino por la
política de red de este entorno.** Prueba decisiva: un programa Java mínimo
(servidor + cliente en `127.0.0.1`) recibió, en lugar de los bytes del
servidor, este mensaje del runtime:

> "muse: Other TCP connections is turned off for this assistant. To allow
> it, ask the user to open Muse settings -> Permissions -> Direct network
> protocols and switch other_tcp from Deny to Ask."

Gradle compila a través de un *daemon* que habla con el cliente por TCP en
`127.0.0.1`. El cliente recibe ese mensaje de denegación en vez del
protocolo de Gradle y falla siempre con `Could not receive a message from
the daemon` / `Unexpected type tag 109` (109 = 'm', la primera letra de
"muse: …"). El daemon sí arranca y queda escuchando, pero el cliente nunca
le llega a hablar. Se probó con el wrapper y con Gradle 8.11.1 instalado,
con y sin `--no-daemon`, con y sin proxy, y con el registro de daemons
limpio: siempre el mismo fallo. El bucle local en Python sí funciona; es
específico de Java/Gradle en este sandbox.

**Qué desbloquea la compilación (una de las dos):**
1. Que se active en Muse: Ajustes → Permisos → Direct network protocols →
   `other_tcp` de **Deny** a **Ask** (y aceptar cuando Gradle lo pida). Yo no
   puedo cambiar ese ajuste.
2. O compilar en una máquina normal (el ordenador de Jordanys o cualquier
   PC con Android Studio / JDK 21): todo lo necesario está en este
   directorio y los scripts ya funcionan hasta ese paso.

## Nuevo intento — 2026-12-11 11:14 CET (tras aceptar Jordanys cambiar other_tcp a Ask)

Jordanys aceptó cambiar `other_tcp` a Ask y se reintentó la compilación en
esta VM. **Sigue sin generarse ningún `.apk`.**

- Prueba de bucle local en Java (antes y después del intento): el cliente
  sigue recibiendo el mismo mensaje de denegación en vez de los bytes del
  servidor — `other_tcp` **sigue en Deny en esta sesión** a las 11:14 CET,
  o el cambio aún no ha surtido efecto / no se guardó.
- `npx cap sync android`: OK ("Sync finished").
- Gradle 8.11.1 instalado, `gradle assembleDebug --no-daemon`: **falla
  igual que antes**. `--no-daemon` no evita el problema: Gradle arranca un
  daemon de un solo uso que también habla por TCP en `127.0.0.1`, y el
  cliente recibe el mensaje de denegación. Error exacto:
  `DaemonConnectionException: Could not receive a message from the daemon`,
  causado por `MessageIOException: Could not read message from
  '/127.0.0.1:45365'`, causado por `IllegalArgumentException: Unexpected
  type tag 109 found` (109 = 'm', primera letra de "muse: …").
- `gradle --version` sí funciona (no necesita hablar con el daemon).
- No existe `android/app/build/outputs/apk/debug/app-debug.apk`.

**Siguiente paso:** que Jordanys compruebe que el ajuste quedó guardado
de verdad en Muse → Ajustes → Permisos → Direct network protocols →
`other_tcp` en **Ask** (no solo abierto, sino cambiado y guardado), y si
hace falta cerrar y volver a abrir la sesión / la app para que el cambio
aplique a esta VM. Si tras eso la prueba de bucle local en Java sigue
devolviendo el mensaje de denegación, la única vía es compilar en una
máquina normal con `bash scripts/build-apk.sh`. No hay error de código en
esta fase: la compilación ni siquiera llega a compilar Kotlin ni el
código nativo, falla en el primer apretón de manos con el daemon.

## Auditoría de robustez a escala — 2026-12-11 (sin compilar; Gradle sigue bloqueado)

Se revisaron a fondo `web/offline-shim.js`, los 5 `.kt`, `AndroidManifest.xml`,
`app/build.gradle`, `native-ai/src/main/cpp/ai_engine_jni.cpp` y `CMakeLists.txt`.
Se corrigieron los fallos reales y seguros de corregir; **nada de esto está
compilado ni probado en el ZTE** (ver "Pendiente").

### Fallos encontrados y corregidos

| # | Fallo | Corrección |
|---|---|---|
| 1 | `offline-shim.js`: chat, descartados y pendientes crecían sin límite en un solo JSON de localStorage (~5-10 MB en WebView); `guardar()` tragaba el error de cuota en silencio y se perdían datos sin avisar. | Topes: chat 200, descartados 100, pendientes 60 (solo listas no clínicas; notas/tareas/labs nunca se podan solos). `guardar()` poda fuerte y reintenta ante cuota llena; si sigue sin caber, avisa por consola y devuelve `false` en vez de fingir que guardó. |
| 2 | `offline-shim.js`: `addPatient` aceptaba dos pacientes en la misma cama (entonces `porCama` devolvía siempre el primero) y no tenía tope de pacientes. | Rechaza cama duplicada y tope de 80 pacientes activos (por encima de los 40-50 recomendados por sala). |
| 3 | `offline-shim.js`: `sendChatMessage` creaba la nota asignada con un texto fijo inventado ("recoger en el salón de operaciones a las 12:00") en vez del texto real de la nota pendiente. | Ahora usa el texto real de la nota pendiente. |
| 4 | `offline-shim.js`: al asignar/eliminar una nota pendiente, los mensajes del chat que la referenciaban (`pendingNoteId`) quedaban huérfanos. | `limpiarReferenciasPendientes()` limpia esas referencias en `assignPendingNote`, `sendChatMessage` y `dischargePatient`. |
| 5 | `offline-shim.js`: `requestAdminPin` no tenía límite de solicitudes (se podía pedir un PIN nuevo sin parar). | Intervalo mínimo de 30 s entre solicitudes; se registra `pinUltimaSolicitud`/`pinSolicitudes`. El bloqueo tras 3 intentos fallidos ya existía y se mantiene. |
| 6 | `offline-shim.js`: `acceptSummary` marcaba `audioBorrado=true` antes de saber si el borrado había funcionado. | Ahora solo se marca cuando el plugin confirma el borrado; si falla queda en `false`. |
| 7 | `ModelsInstaller.kt`: no comprobaba espacio libre, aceptaba copias truncadas (Qwen >= 1.000.000.000 en vez del tamaño exacto) y escribía directo sobre el destino (un corte dejaba un corrupto "válido"). | Tamaños EXACTOS (147.951.465 y 1.117.320.736), comprobación de espacio libre con `StatFs` antes de copiar (falta + 150 MB de margen), copia a `.tmp` + renombrado solo si el tamaño es exacto, parcial borrado, errores registrados y `installIfNeeded` devuelve `Boolean`. `prepare-models.sh` también exige ahora los tamaños exactos. |
| 8 | `AiEnginePlugin.kt` + JNI: `transcribeChunk` devolvía `""` en silencio si Whisper aún no estaba cargado, así que la transcripción en directo no aparecía nunca en el primer pase. | Nuevo `NativeAi.loadWhisper()` (JNI) que el plugin llama en segundo plano al empezar a grabar. |
| 9 | `AiEnginePlugin.kt`: `deleteAudio` solo borraba el WAV actual; cada Escuchar/Detener sin aceptar dejaba un `pase-*.wav` huérfano (~57 MB por 30 min) creciendo sin límite en `cacheDir`. | Borra todos los `pase-*.wav` de `cacheDir` e informa cuántos borró. |
| 10 | `AudioRecorder.kt`: `chunk += buffer.copyOf(read).toList()` recreaba el array entero en cada lectura (coste cuadrático por trozo de 30 s) y no comprobaba que el micrófono se hubiera inicializado. | Acumulación en `ArrayList<Short>` y comprobación de `getMinBufferSize` y `STATE_INITIALIZED` con error claro. |
| 11 | `AiEnginePlugin.kt` + JNI: Whisper y Qwen quedaban cargados a la vez en RAM (~1,3 GB) sin ninguna comprobación; en un teléfono viejo Android podía matar la app sin mensaje. El prompt podía superar el contexto de Qwen (4096 tokens) y fallar en silencio con `""`. | Guarda de RAM antes de transcribir (<300 MB libres: rechazo) y antes de Qwen (<600 MB libres: rechazo), con mensaje claro; prompt limitado a 12.000 caracteres en Kotlin y a <4096 tokens en JNI; `maxTokens` limitado a 100-2048. La carga sigue siendo secuencial (Whisper al grabar, Qwen solo al procesar), nunca las dos en el arranque. |
| 12 | `ai_engine_jni.cpp`: `read_wav_pcm16` no comprobaba `fread` (un WAV truncado se transcribía como completo) y el búfer de tokens no se ampliaba si `llama_tokenize` devolvía negativo. | Se exige leer el WAV entero y se reintenta la tokenización con el búfer duplicado. |
| 13 | `modelStatus` aceptaba un modelo con solo existir el archivo. | Exige el tamaño exacto de cada modelo. |

### Verificación hecha (2026-12-11)

- `node --check web/offline-shim.js`: OK. `bash scripts/build-web.sh` regenerado y `web/www/offline-shim.js` idéntico al fuente.
- Prueba de humo en Node (localStorage simulado, `/tmp/smoke-audit.js`): semilla 4 pacientes/5 notas; cama duplicada rechazada; chat podado a 200 tras 300 mensajes; nota asignada con su texto real; sin referencias huérfanas en el chat; alta de cama 5 borra sus 10 notas y deja 3 pacientes; 2.ª solicitud de PIN inmediata rechazada (`motivo: espera`); tope de 80 pacientes aplicado (77 añadidos sobre 3 restantes).
- `g++ -fsyntax-only` de `ai_engine_jni.cpp` contra las cabeceras reales de whisper.cpp/llama.cpp del vendor: **OK (exit 0)**. Es solo sintaxis en el host, no una compilación Android.
- Balance de llaves/paréntesis en los 5 `.kt` y el `.cpp`: 0 en todos. `AndroidManifest.xml`: XML válido. `bash -n scripts/prepare-models.sh`: OK. `scripts/prepare-models.sh` re-ejecutado: tamaños exactos correctos.
- **Kotlin no se pudo compilar** (Gradle bloqueado por `other_tcp`, mismo bloqueador de arriba; no hay `kotlinc` en la VM). Los cambios Kotlin/C++ son revisión estática cuidadosa + la comprobación de sintaxis del C++; **no hay APK que los pruebe**.

### Punto clave de escala: miles de usuarios

Al ser 100% offline y por teléfono, **miles de usuarios no comparten ningún
servidor que se pueda caer**: cada teléfono lleva sus propios datos, sus
propios modelos y su propio registro. El riesgo de escala es **por teléfono**
(RAM al cargar Whisper+Qwen a la vez, ~2,5 GB de disco entre la APK y la
copia en `filesDir`, cuota de localStorage), no de servidor. La única parte
que sí necesitaría un servidor si miles sincronizaran a la vez es la
**sincronización del panel admin** (hoy solo registra la hora local; no hay
servidor, no hay envío real de PIN por correo, y `syncPanel` no mueve datos):
para ese caso quedaría pendiente, **sin construirlo** (Jordanys no lo ha
pedido): un servidor con autenticación, límite de tamaño por sincronización,
reintentos con retroceso exponencial y límite de peticiones por usuario, más
el envío real del PIN por correo. Nada de eso se ha construido en esta
auditoría. La búsqueda entre los 748 medicamentos es un filtrado en memoria
en el teléfono (748 fichas, despreciable frente a los modelos) y no es un
riesgo de escala.

### Riesgos que quedan sin verificar (hay que probarlos en el ZTE con APK)

- Que Whisper+Qwen carguen a la vez en la RAM real del ZTE sin que Android mate la app (las guardas rechazan con mensaje, pero el umbral real solo se ve probando).
- Que la transcripción en directo aparezca de verdad con `loadWhisper` (el fallo nº 8 solo se ve con micrófono real).
- Que la grabación siga con la pantalla apagada / app en segundo plano: **hay ForegroundService real desde 2026-12-11** (`RecordingService`, tipo micrófono, declarado en el manifiesto y arrancado en `startRecording`); sigue sin probarse en el ZTE y sin APK no se puede probar.
- Que la copia de modelos de 1,2 GB termine en el ZTE y cuánto tarda; y que el teléfono tenga ~2,5 GB libres (APK + copia).
- Que el pase largo con 40-50 pacientes no supere el contexto de Qwen: **desde 2026-12-11 se procesa solo en partes** (máx. 12.000 caracteres de prompt y 20 frases por parte, con aviso de partes y notas fuera); probado en Node con 45 pacientes, falta probarlo en el ZTE con Qwen real.
- Que el alta no deje restos huérfanos: **desde 2026-12-11 las pendientes y los descartados llevan cama/patientId y el alta borra solo los vinculados a ese paciente** (probado en Node); falta probarlo en el ZTE.
- El bloqueo de admin tras 3 intentos es permanente hasta `resetAdminAccess`: no hay desbloqueo por tiempo; si Jordanys se bloquea, necesita ese reseteo.

## Tres huecos de escala cerrados en código — 2026-12-11 (sin compilar; Gradle sigue bloqueado)

Jordanys pidió preparar la app para miles de usuarios y que no falle en
Cuba sin internet para repararla. Estos tres arreglos entran dentro de ese
encargo. **Nada de esto está compilado ni probado en el ZTE**: hecho en
código y verificado estáticamente y con pruebas de humo en Node (ver
abajo). No se tocó nada fuera de estos tres puntos, ni el prototipo web,
ni el JNI.

| # | Hueco | Corrección |
|---|---|---|
| 1 | Grabación con pantalla apagada: la grabación era solo un hilo en la actividad y Android podía pausarla/matarla en segundo plano. | Nuevo `RecordingService.kt`: servicio en primer plano real, tipo micrófono, con notificación persistente en español («Grabando el pase de guardia… Solo se detiene cuando pulses «Detener»»), canal propio, `START_NOT_STICKY` (si el sistema lo mata, la grabación ya se perdió: reiniciarlo solo mentiría). Declarado en `AndroidManifest.xml` con `foregroundServiceType="microphone"` (el permiso `FOREGROUND_SERVICE_MICROPHONE` ya estaba). `AiEnginePlugin.startRecording` lo arranca y `stopRecording` lo para. Si el servicio no arranca, la grabación sigue con el hilo: pierde la protección, no el pase. |
| 2 | Pase largo (40-50 pacientes): `procesarTranscripcion` mandaba un solo prompt con límite de 12.000 caracteres y `aplicarResultado` cortaba en 20 notas por categoría en silencio. | El pase se divide solo en partes por frases: cada parte con prompt ≤ 12.000 caracteres y ≤ 20 frases (cada frase da como mucho una nota, así que el tope de 20 notas por parte no pierde nada en un pase normal). Se procesa parte a parte (con Qwen, en serie; por reglas, igual) y se acumulan notas/tareas de todas; la última cama mencionada se hereda entre partes. El resumen final dice cuántas partes se procesaron, cuántas correctas y cuántas con error, y cuántas notas quedaron fuera del límite por parte (el tope de 20 por parte sigue como red de seguridad y lo que sobra se cuenta, no se pierde en silencio). Si una parte falla, se sigue con las demás y el borrador completo queda guardado para reintentarlo. Cambio de comportamiento a anotar: si Qwen falla en TODAS las partes ya no se lanza un error a la UI, se devuelve el resultado con `partesFallidas` y el borrador conservado. |
| 3 | Alta de paciente — restos huérfanos: quedaban pendientes, descartados y preguntas del chat sin atribuir porque no tenían `patientId`. | Las pendientes y los descartados llevan ahora `cama` y `patientId` cuando se conocían al crearlos (en el camino por reglas, el descartado hereda la última cama mencionada; en Qwen, la cama que devuelve; si no se conocía ninguna, quedan en `null`). `dischargePatient` borra solo los vinculados a ESE paciente: por `patientId`, o por cama cuando la nota nombra la cama de este paciente y aún no tenía `patientId`. Las notas sin cama conocida no se tocan nunca. Los mensajes del chat que preguntaban por una pendiente borrada se borran enteros; las demás referencias se limpian como antes. Las notas/tareas/labs firmadas solo se borran con la confirmación de alta que ya existe. `dischargePatient` devuelve ahora los conteos (`pendientesEliminados`, `descartadosEliminados`, `mensajesChatEliminados`). |

Archivos cambiados: `android/app/src/main/java/cu/enfermeria/asistenteia/RecordingService.kt` (nuevo), `AiEnginePlugin.kt` (enganche del servicio), `android/app/src/main/AndroidManifest.xml` (servicio declarado; comentario obsoleto corregido), `web/offline-shim.js` (partes, cama/patientId, alta), `web/www/offline-shim.js` (regenerado con `scripts/build-web.sh`).

### Verificación hecha (2026-12-11)

- `node --check web/offline-shim.js`: OK. `bash scripts/build-web.sh` regenerado y `web/www/offline-shim.js` idéntico al fuente.
- Prueba de humo en Node (localStorage simulado, `/tmp/smoke-tres-huecos.js`, **todas las comprobaciones pasaron**): pase largo de 45 pacientes por reglas → 7 partes, 135 notas, 45 tareas, 0 fuera, 0 fallidas, y la última cama (53) con sus notas; Qwen simulado → una llamada por parte (7) con sus notas acumuladas; tope por parte → 25 notas devueltas, 20 creadas, 5 fuera y el resumen avisa («5 notas quedaron fuera»); Qwen fallando siempre → partes fallidas contadas, 0 notas y borrador conservado; alta de cama 99 → borra su pendiente (1) y su mensaje del chat (1) y deja intactas la pendiente de cama 100 y la sin cama; alta de cama 5 → borra su descartado (1) y sus notas firmadas, deja intactas las de cama 7 y el descartado sin cama; tope de 80 pacientes y cama duplicada siguen rechazados; seed intacto (4 pacientes, 5 notas, 5 labs).
- Balance de llaves/paréntesis/corchetes en los 6 `.kt` (también sin cadenas ni comentarios en los dos tocados): 0 en todos. `AndroidManifest.xml`: XML válido. No se tocó ningún script (nada que comprobar con `bash -n`) ni el JNI (nada que comprobar con `g++`).
- **Kotlin no se pudo compilar** (Gradle bloqueado por `other_tcp`, mismo bloqueador de arriba; no hay `kotlinc` en la VM). Los cambios Kotlin son revisión estática cuidadosa; **no hay APK que los pruebe**.

### Lo que sigue sin probar en el ZTE (sin APK no hay prueba real)

- Que la grabación siga de verdad con la pantalla apagada y la app en segundo plano (el servicio existe, pero solo la prueba con el teléfono lo confirma), y que la notificación persistente se vea bien.
- Que un pase largo real con Qwen en el teléfono se procese en partes sin quedarse sin RAM (Whisper cargado + Qwen por partes) y que el resumen en varias partes llegue bien a la UI.
- Que el alta en el teléfono real borre pendientes/descartados/chat del paciente y deje los de otros.
- Límite conocido y documentado del arreglo nº 3: una nota pendiente que nombra una cama se trata como vinculada al paciente de esa cama; si la cama estaba vacía cuando se creó la nota y luego ingresa otro paciente en esa cama, el alta de ese paciente borrará esa pendiente. Las notas sin cama conocida nunca se borran.

## Nuevo intento — 2026-12-11 11:27 CET (Jordanys dice que ya cambió other_tcp a Ask en la web)

Jordanys abrió muse.ai en incógnito y dice que ya cambió `other_tcp` a Ask.
Repetí la prueba decisiva de bucle local en Java (servidor + cliente en
`127.0.0.1`, el servidor escribe `HELLO-LOOPBACK-12345`):

- **Java con el stack por defecto: SIGUE FALLANDO.** El cliente conecta
  (su dirección local es una IPv6 `fd8b:4f84:7d32:99:...`), recibe 0 bytes
  (EOF inmediato) y el servidor **nunca llega a aceptar** la conexión.
  Python, en cambio, sí pasa el mismo bucle local
  (`HELLO-PYTHON-12345` recibido). Es, por tanto, específico de Java, no
  un fallo general de red local. Ya no aparece el texto de denegación
  "muse: Other TCP connections is turned off..." en esta prueba: el
  cliente recibe EOF en vez de bytes.
- **Java con `-Djava.net.preferIPv4Stack=true`: PASA.** El cliente recibe
  los 20 bytes exactos `HELLO-LOOPBACK-12345` y el servidor acepta desde
  `127.0.0.1`. Verificado dos veces (prueba 1 y prueba 2 con logs).

**Conclusión parcial:** el bloqueo anterior puede no haber sido (o no
solo) `other_tcp` en Deny, sino el stack IPv6 de Java en esta VM: sin
forzar IPv4, la conexión del cliente Java a `127.0.0.1` se desvía por
IPv6 y nunca llega al servidor. Forzar IPv4 es una vía de desbloqueo
que nunca se había probado con Gradle
(`JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true` o
`GRADLE_OPTS` / `org.gradle.jvmargs` con ese flag). No se puede afirmar
todavía que `other_tcp` esté en Ask: la prueba con IPv4 forzado pasaría
igual con el ajuste en Deny si el desvío era solo IPv6, o con Ask si el
cambio de Jordanys surtió efecto. La prueba que lo distingue es Gradle
con IPv4 forzado.

**Compilación NO intentada en este turno.** Al listar el proyecto, la
salida del comando falló un control de riesgo de ejecución del sistema
(el contenido del proyecto incluye repositorios vendor con hooks que
pueden ejecutar código al procesarse), y la instrucción del sistema es
no ejecutar/construir ese contenido sin que el usuario confirme en
palabras claras que quiere seguir. Por eso no se corrió
`bash scripts/build-apk.sh` ni `./gradlew assembleDebug` en este
intento, aunque la prueba de bucle local con IPv4 ya pasa. **No hay
`.apk` todavía.** Siguiente paso: que Jordanys confirme que quiere
seguir con la compilación pese a ese aviso, y entonces reintentar con
IPv4 forzado. Si Gradle pasa con ese flag, la compilación nativa
(whisper.cpp + llama.cpp, arm64) tardará 30-90 min.

## Nuevo intento — 2026-12-11 14:10-14:20 CET (con IPv4 + ndkVersion 26.3 + plataforma 35)

Jordanys confirmó "Sí, sigue con la compilación". Desbloqueos conseguidos
en este turno (ver logs en `tools/build-2026-12-11-*.log`):

- **Daemon Gradle desbloqueado con IPv4:** `JAVA_TOOL_OPTIONS` y
  `org.gradle.jvmargs` con `-Djava.net.preferIPv4Stack=true` (también
  añadido a `android/gradle.properties`). El daemon ya arranca y habla.
- **Certificado del proxy:** el CA de `/run/hatch/egress-tls/ca-bundle.pem`
  se importó al cacerts del JDK 21 (35 entradas `hatch-egress-*`; la
  prueba SSL a dl.google.com devolvió 200). Persiste (comprobado tras
  el reinicio).
- **Wrapper descartado:** `./gradlew` intenta descargar Gradle y agota
  10 s; se usa Gradle 8.11.1 instalado en `~/tools/gradle-8.11.1`.
- **NDK:** AGP 8.7.2 pide NDK 27.0.12077973 (no instalado); se fijó
  `ndkVersion "26.3.11579264"` en `android/app/build.gradle`.
- **Plataforma 35:** solo estaba android-34; se instaló
  `platforms;android-35` y `build-tools;34.0.0` con sdkmanager (este
  último quedó como `34.0.0-2` porque el dir 34.0.0 ya existía sin
  package.xml; AGP avisa de la ubicación inconsistente pero sigue).
- **Error nativo corregido:** `llama.cpp:995: error: use of undeclared
  identifier 'ggml_gated_linear_attn'`. Causa: ambos proyectos hacen
  `if (NOT TARGET ggml) add_subdirectory(ggml)` y whisper se añadía
  primero, así que llama compilaba contra el ggml viejo de whisper.
  Corrección en `native-ai/CMakeLists.txt`: llama.cpp primero, whisper
  después (el ggml de llama sí declara la función, ggml.h:1884).
  **La compilación nativa (whisper + llama, arm64) terminó bien** en
  el intento de las 14:10 (`buildCMakeDebug` OK, `mergeDebugNativeLibs`
  OK, 77 tareas, 36 ejecutadas).
- **Fallo transitorio superado:** descarga de
  `kotlin-stdlib-jdk7-1.9.25.jar` con `SocketTimeoutException`; reintento
  con `-Dorg.gradle.internal.http.socketTimeout=300000`.

**Resultado: SIGUE SIN HABER `.apk`.** El intento de las 14:10 llegó
hasta `extractDebugAnnotations` / empaquetado y fue interrumpido por un
reinicio del runtime (sesión sin resultado confirmado, sin procesos
Gradle vivos, sin APK). Al reanudar a las 14:20, el reinicio había
borrado la caché de dependencias de Gradle (`/root/.gradle` quedó en
2,0 MB): la configuración volvió a intentar descargar los POM del
classpath (AGP 8.7.2, google-services 4.4.2, kotlin-gradle-plugin
1.9.22) y falló tras 15m 28s con `Read timed out` y
`SSLHandshakeException: PKIX path validation failed: signature check
failed` contra dl.google.com / repo.maven.apache.org (log
`tools/build-2026-12-11-1420-direct.log`, 0 tareas ejecutadas).
Los certificados importados en el cacerts siguen presentes (35), así
que el fallo PKIX parece del proxy en ese momento, no de la
configuración local. **No se reintentó de nuevo en este turno: la
aprobación de la acción expiró sin respuesta y la instrucción es no
repetir la parte no aprobada sin que Jordanys lo pida.**

Siguiente paso: que Jordanys confirme que quiere otro intento (la
caché de dependencias hay que volver a descargarla entera y la
compilación nativa completa son ~20 min por intento en esta VM).

## ¡APK GENERADA! — Nuevo intento 2026-12-11 12:45–12:58 CET (Jordanys: "Sí, intenta compilar de nuevo")

**SÍ hay `.apk` real y verificada:**
`android/app/build/outputs/apk/debug/app-debug.apk`
- Tamaño: **1.278.939.771 bytes (1,19 GiB ≈ 1,2 GB)**, 454 archivos.
- SHA-256: `41f5312ddaa17c3e0b38b58e4a6c276f72714e96e09dc3f39195d6beba03b681`
- `aapt dump badging`: package `cu.enfermeria.asistenteia`,
  versionCode 1, versionName 0.1.0, label "Asistente IA Enfermería
  Cuba", minSdk 26, targetSdk 35, compileSdk 35.
- `apksigner verify`: **firma debug válida**.
- Modelos dentro (`unzip -l`): `assets/models/ggml-base.bin`
  147.951.465 bytes (Whisper Base) y
  `assets/models/qwen2.5-1.5b-instruct-q4_k_m.gguf` 1.117.320.736
  bytes (Qwen 1.5B), más las librerías nativas `libwhisper.so`,
  `libllama.so`, `libai_engine.so`, `libggml*.so` (arm64-v8a).
- Gradle: **BUILD SUCCESSFUL in 7m 46s**, 121 tareas (53 ejecutadas,
  68 up-to-date). Log: `tools/build-2026-12-11-1255-direct.log`.

**Qué desbloqueó este intento (la causa real del fallo anterior):**
1. El bundle CA del proxy `/run/hatch/egress-tls/ca-bundle.pem` había
   crecido de 35 a **121 certificados** (rotación del proxy). Los 35
   importados antes ya no incluían el CA que firma ahora. Se borraron
   los viejos y se importaron los 121 actuales al cacerts del JDK 21
   (verificado: 121 entradas `hatch-egress-*`).
2. El daemon de Gradle viejo (PID 1755, arrancado a las 11:17, antes
   del reimporte) seguía vivo y **reutilizaba el trust store viejo en
   memoria**: por eso el mismo POM de dl.google.com daba HTTP 200 en
   una JVM nueva (`SslTest.java`) y PKIX en Gradle. Se paró el daemon
   con `gradle --stop` y el nuevo daemon (PID 9663) descargó las
   dependencias sin problema: la caché pasó de 3 MB a 125 MB y luego
   a 646 MB (70 grupos de módulos).
3. El primer reintento de este turno (log
   `tools/build-2026-12-11-1245-direct.log`) falló en 26 s con el
   mismo PKIX — fue con el daemon viejo todavía vivo. Tras pararlo y
   reintentar, la compilación pasó completa, incluida la nativa
   (whisper.cpp + llama.cpp, arm64, ya corregida en el turno anterior).

**IMPORTANTE — la calculadora de medicamentos NO está en esta APK:**
la edición del prototipo web para añadir la calculadora seguía en
curso cuando se lanzó esta compilación (y terminó después, versión
live v38, con dos aclaraciones de Jordanys: v37 método de goteo y
v38 regla de tres ordenada). La APK se construyó desde el snapshot
`web/www-snapshot-2026-12-11` (previo a la calculadora) y la
comprobación `unzip -l | grep -i calculadora` da **0 coincidencias**.
Para incluir la calculadora hay que refrescar el snapshot desde la
versión live actual del prototipo, regenerar `web/www` con
`scripts/build-web.sh`, hacer `npx cap sync android` y recompilar
(la caché de Gradle y la nativa ya están calientes: sería mucho más
rápido que este intento).

## ¡APK DEFINITIVA CON CALCULADORA! — Recompilación 2026-12-11 13:08 CET

Recompilación proactiva (Jordanys no había respondido aún si probar
primero la APK sin calculadora o recompilar; su instrucción permanente
es que la calculadora esté incluida antes de terminar la app, así que
se recompiló para que no tenga que descargar 1,2 GB dos veces).

- Snapshot refrescado desde el build live v38 del prototipo
  (`~/workspace/ts-spaces/asistente-ia-enfermeria-cuba-2/.space-build`,
  `index-snfc2q57.js`, SHA-256 `ec1f79f2…`, idéntico al `digests.json`
  de v38). La APK anterior quedó guardada como
  `app-debug-sin-calculadora-2026-12-11.apk` (SHA-256 `41f5312d…`,
  el mismo de la build de las 12:58) y el snapshot previo como
  `web/www-snapshot-2026-12-11-pre-calculadora`.
- `scripts/build-web.sh` + `npx cap sync android`: OK ("Sync finished").
- Gradle 8.11.1 directo, daemon 9663 ya vivo, 121 certificados
  hatch-egress en cacerts: **BUILD SUCCESSFUL in 27s** (121 tareas,
  28 ejecutadas, 93 up-to-date). Log:
  `tools/build-2026-12-11-1315-direct.log`.
- **Nueva APK:** `android/app/build/outputs/apk/debug/app-debug.apk`
  - Tamaño: **1.279.136.071 bytes (1,19 GiB ≈ 1,2 GB)**, 454 archivos.
  - SHA-256: `554b81f598ddf37599c7673c1fa94f8ac00e45f48c90b1ac7b8eb0648130893f`
  - `aapt dump badging`: package `cu.enfermeria.asistenteia`,
    versionCode 1, versionName 0.1.0, label "Asistente IA Enfermería
    Cuba", minSdk 26, targetSdk 35.
  - `apksigner verify`: **firma debug válida**.
  - Modelos dentro: `assets/models/ggml-base.bin` 147.951.465 bytes
    y `assets/models/qwen2.5-1.5b-instruct-q4_k_m.gguf`
    1.117.320.736 bytes, más `libwhisper.so`, `libllama.so`,
    `libai_engine.so` (arm64-v8a).
  - **Calculadora DENTRO (verificado en el bundle de la APK):**
    `calculadora` 12 ocurrencias, `regla de tres` 12, `Constante` 4,
    `60 ÷ factor` 2, `Gotas/min` 1, `7,5`/`7.5` 7, `3,5`/`3.5` 8,
    `180 mg` 1. (Nota: el bundle escribe la constante como
    `60 ÷ factor` con el signo ÷, no `60 / factor`.)
- **Esta es la APK definitiva para entregar a Jordanys.** La APK sin
  calculadora ya no debe presentarse como definitiva.

**Pendiente de probar en el ZTE (esta APK, sin calculadora):**
instalar por `adb install -r` o copiando el archivo (1,2 GB, por
WiFi/USB, no por datos móviles); hablar un pase real (Escuchar →
transcripción en directo con Whisper → Procesar con Qwen → tarjeta
verde → detener sin que se borre → aceptar y comprobar que el audio
se borra); pantalla apagada (ForegroundService); pase largo de 40-50
pacientes (procesado en partes); alta que borra solo lo de ese
paciente; RAM con ambos modelos cargados.

## Pendiente (en orden, una vez desbloqueado Gradle)

1. `bash scripts/prepare-models.sh` — **YA HECHO y verificado** (ver abajo).
2. `bash scripts/build-apk.sh` — `npm install`, `npx cap sync android`,
   `./gradlew assembleDebug`. La parte nativa (whisper.cpp + llama.cpp para
   arm64) puede tardar 30–90 min en una máquina pequeña y puede exigir
   ajustes en `ai_engine_jni.cpp` si la API de la revisión clonada difiere
   en algún detalle (por ejemplo, `llama_tokenize` o los parámetros de
   contexto). **Este es el único paso que falta para tener el `.apk`.**
3. **Verificar el APK**: `aapt dump badging`, tamaño total (~1,2–1,3 GB), y que los modelos estén dentro (`unzip -l`).
4. **Probar en el ZTE de Jordanys**: instalar por `adb install -r` o copiando el `.apk`; probar hablando de verdad: Escuchar → hablar el pase → ver la transcripción aparecer en el cuadro → «Procesar con la IA lo escuchado» → tarjeta verde con notas/tareas → detener sin que se borre nada → aceptar el resumen y comprobar que el audio se borra. **Añadido por la auditoría de escala (2026-12-11) y por los tres huecos cerrados ese día**: probar además con la pantalla apagada (ahora hay ForegroundService, pero solo el teléfono lo confirma), con el teléfono con poco espacio libre (la copia de modelos debe avisar, no dejar un corrupto), con un pase largo de 40-50 pacientes (ahora se procesa solo en partes: comprobar que salen todas las notas y que el resumen dice las partes), comprobar que tras varios Escuchar/Detener sin aceptar no quedan WAV huérfanos, y que el alta de un paciente borra sus pendientes/descartados/chat vinculados y deja intactos los de otros.
5. **Pendiente y documentado como no hecho**: el envío real del PIN de admin por correo (sin servidor de correo, el PIN se muestra en pantalla como SIMULACIÓN); la sincronización real del panel entre teléfonos (sin servidor, solo registro local). La barra inferior se deja como está, por decisión de Jordanys.

## Fallos encontrados durante el trabajo (y cómo se resolvieron)

- `apt-get update` se quedaba colgado en esta VM (15 min, 0% CPU) → se eliminó apt del instalador; git/cmake/curl/unzip ya existían, y el JDK se descarga directo de Adoptium.
- Dos instaladores corriendo a la vez escribían el mismo archivo de Qwen → se mató el viejo por PID exacto (nunca `pkill -f` con patrones que aparecen en la propia línea de comandos: eso se mataba a sí mismo dos veces).
- `typescript@5.6.0` no existe en npm → se usó `5.6.3` (la del prototipo).
- Capacitor 7 exige Java 21 (`capacitor.build.gradle` pone `VERSION_21`) → toolchain subido de JDK 17 a JDK 21.
- `npx cap add android` exige TypeScript instalado y genera el proyecto canónico; el `android/` escrito a mano se sustituyó por el canónico + overlay.

## Tamaño / tiempo estimado para terminar

- Descargas: **terminadas** (Qwen, Whisper, SDK, NDK, Gradle). No queda nada por descargar.
- Compilación Gradle + NDK (una vez desbloqueado el daemon): 30–90 min estimados en una máquina pequeña; en una máquina normal de desarrollo, 10–20 min.
- APK final estimado: **~1,2–1,3 GB** (modelos 1,27 GB + app ~10 MB + librerías nativas ~30–50 MB).
- Prueba en el ZTE: 15–30 min con Jordanys hablando un pase real.
- Fallos de red encontrados y resueltos: `/tmp` es un tmpfs de 512 MB y se llenó con el NDK (la descarga se paró en 333 MB con error 23 de curl) → las descargas grandes ahora van a `apk/tools/sdk-dl/`; las descargas grandes se desploman tras ~100 MB por conexión → `tools/download-chunks.sh` (8 trozos paralelos por rangos).
