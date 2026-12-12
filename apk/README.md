# Asistente IA Enfermería Cuba — APK Android real

> **ESTADO HONESTO (2026-12-11 07:05 CET): NO hay todavía un `.apk` instalable.**
> El proyecto está completo y todo lo descargable está descargado y
> verificado (modelos, SDK, NDK, Gradle), pero **la compilación está
> bloqueada en esta VM**: el daemon de Gradle habla por TCP en `127.0.0.1`
> y el sandbox de este entorno lo deniega (`other_tcp` en Deny; el cliente
> recibe el mensaje de denegación en vez del protocolo de Gradle). Ver
> `BUILD-STATUS.md`, sección "BLOQUEADOR". Para compilar: activar `other_tcp`
> en Ajustes de Muse, o correr `bash scripts/build-apk.sh` en una máquina
> normal. **No se promete una APK lista hasta que exista un `.apk` real y
> verificado.**

## Por qué no basta con envolver la web tal cual

El prototipo web (`asistente-ia-enfermeria-cuba-2`) no es una app offline por
sí mismo: su cliente React llama por `POST ./actions` a acciones de servidor
(Hatch) con base SQLite en el servidor y con un modelo en la nube para ordenar
el pase. En un teléfono sin internet eso no funciona. Por eso la APK necesita:

1. **Capa offline local** (`web/offline-shim.js`): intercepta las llamadas a
   `./actions` y las resuelve en el propio teléfono, con los mismos nombres de
   acción y la misma forma de respuesta que el prototipo, guardando todo en
   `localStorage` (tablas: pacientes, notas, tareas, laboratorio, pendientes,
   descartados, chat, sesión de escucha, estadísticas, perfil, admin, sync,
   registro de accesos). Sin servidor, sin nube, sin internet.
2. **Puente nativo de IA** (`android/.../AiEnginePlugin.kt` + `native-ai/`):
   micrófono real del teléfono (AudioRecord, 16 kHz mono) → **Whisper Base**
   (whisper.cpp, JNI) → texto → **Qwen 1.5B** (llama.cpp, JNI) → JSON con
   notas/tareas/pendientes/descartados, con el mismo prompt y las mismas
   reglas que `procesarTranscripcion` del prototipo. Nunca se usa el
   reconocimiento de voz del navegador ni de Google: eso envía el audio a la
   nube y contradice el diseño offline.
3. **Modelos incluidos en la APK desde el principio** (decisión de Jordanys,
   2026-12-11 03:01 CET): nada de modelos ligeros, nada de descarga posterior.
   - `models/ggml-base.bin` — Whisper Base, ~142 MB
   - `models/qwen2.5-1.5b-instruct-q4_k_m.gguf` — Qwen2.5-1.5B-Instruct Q4_K_M, ~1,0 GB
   - Total APK estimado: **~1,2–1,3 GB**. En `android/app/build.gradle` los
     modelos van en `src/main/assets/models/` (copiados por
     `scripts/prepare-models.sh`); si el APK supera el límite de Play no
     importa: se instala por archivo, como Jordanys pidió. **Ojo al espacio
     en el teléfono: los modelos se copian además a `filesDir/models/`, así
     que ocupan ~1,27 GB en la APK y otros ~1,27 GB copiados: ~2,5 GB en
     total. `ModelsInstaller` comprueba el espacio libre antes de copiar y
     no deja copias truncadas (auditoría 2026-12-11).**

## Lo que la APK resuelve del fallo visto en web (2026-12-11 07:13 CET)

- En web, «Procesar con la IA lo escuchado» quedaba gris/inactivo con
  **0 caracteres**: no había transcripción porque no hay micrófono ni Whisper
  real en el navegador. En la APK el botón se activa con la transcripción que
  Whisper va escribiendo en directo mientras se graba.
- En web, «Detener la grabación» borraba todo y volvía a empezar de cero. En
  la APK detener **nunca borra**: el borrador de la transcripción queda
  guardado (`saveTranscriptionDraft`), el audio queda en el teléfono hasta
  que la enfermera acepta el resumen (`acceptSummary`), y solo entonces se
  borra. La grabación nunca se pausa sola: solo la enfermera la detiene.
- El aviso de «la IA sí procesó el pase» y el botón amarillo de prueba se
  mantienen tal cual en la UI, porque ya están en el prototipo.

## Estructura

```
apk/
  README.md                  Este archivo.
  BUILD-STATUS.md            Estado verificado paso a paso (qué se probó, qué falta).
  package.json               Capacitor 7 (web + plugin nativo).
  capacitor.config.ts        appId cu.enfermeria.asistenteia, webDir www.
  web/
    www-snapshot-2026-12-11/ Copia de client/dist del prototipo (NO editar el original).
    www/                     www final de la APK (se genera con scripts/build-web.sh).
    offline-shim.js          Capa offline: implementa las 28 acciones en el teléfono.
  android/                   Proyecto Android (Capacitor): MainActivity, manifiesto,
                             AiEnginePlugin, AudioRecorder, gradle.
  native-ai/
    CMakeLists.txt           whisper.cpp + llama.cpp para arm64-v8a (y armeabi-v7a).
    src/main/cpp/ai_engine_jni.cpp   JNI: transcribir + completar con Qwen.
    vendor/                  whisper.cpp y llama.cpp (clonados por scripts/fetch-native.sh).
  models/                    ggml-base.bin + qwen2.5-1.5b-instruct-q4_k_m.gguf
                             (descargados por scripts/install-toolchain.sh; NO en git).
  scripts/
    install-toolchain.sh     JDK 17 + SDK 34 + NDK 26 + modelos (20-60 min).
    fetch-native.sh          Clona whisper.cpp y llama.cpp (versiones fijadas).
    prepare-models.sh        Copia los modelos a android/app/src/main/assets/models/.
    build-web.sh             Genera web/www a partir del snapshot + offline-shim.
    build-apk.sh             ./gradlew assembleDebug (+ assembleRelease sin firmar).
```

## Pasos para construirla (en una máquina Linux con el toolchain instalado)

```bash
cd apk
bash scripts/install-toolchain.sh   # una sola vez; deja log en tools/install.log
bash scripts/fetch-native.sh        # clona whisper.cpp + llama.cpp
bash scripts/prepare-models.sh      # modelos -> assets (verifica SHA-256)
bash scripts/build-web.sh           # web/www lista
bash scripts/build-apk.sh           # genera android/app/build/outputs/apk/debug/app-debug.apk
```

Instalar en el ZTE de Jordanys:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
# o copiar el .apk al teléfono y abrirlo (permitir "instalar apps desconocidas").
```

## Auditoría de robustez a escala (2026-12-11, sin compilar)

Revisados `web/offline-shim.js`, los 5 `.kt`, el manifiesto, `build.gradle`,
`ai_engine_jni.cpp` y `CMakeLists.txt`. Corregidos 13 fallos reales (detalle y
verificación en `BUILD-STATUS.md`): topes de chat/descartados/pendientes
(200/100/60) y poda ante cuota llena de localStorage; rechazo de cama
duplicada y tope de 80 pacientes; nota asignada con su texto real (antes un
texto fijo inventado); limpieza de referencias huérfanas del chat al dar de
alta; intervalo de 30 s entre solicitudes de PIN; `audioBorrado` solo cuando
el borrado se confirma; copia de modelos con espacio libre comprobado antes,
tamaños exactos y copia temporal + renombrado; precarga de Whisper al grabar
(la transcripción en directo devolvía `""` en el primer pase); borrado de
todos los WAV huérfanos al aceptar; acumulación de audio sin coste cuadrático
y micrófono validado; guardas de RAM antes de Whisper/Qwen y límite de
prompt para el contexto de 4096 tokens; WAV truncado y tokenización
comprobados en JNI. Verificado: `node --check` OK, prueba de humo en Node
OK, `g++ -fsyntax-only` del JNI OK contra las cabeceras del vendor, y
`scripts/prepare-models.sh` exige ahora los tamaños exactos. **Kotlin no
compilado** (Gradle bloqueado): revisión estática solamente.

**Escala:** al ser offline por teléfono, miles de usuarios no comparten un
servidor que se caiga; el riesgo es por teléfono (RAM, ~2,5 GB de disco entre
la APK y la copia de modelos, cuota de localStorage). Solo la sincronización
del panel admin necesitaría un servidor si miles sincronizaran a la vez, y
eso queda pendiente sin construir (ver `BUILD-STATUS.md`).

## Qué NO se ha hecho todavía

- **No hay `.apk`**: el toolchain se está instalando en este momento; la
  compilación Gradle + NDK (whisper.cpp/llama.cpp para arm64) aún no se ha
  intentado en esta máquina (1,5 CPU compartidas, 8 GB RAM: la compilación
  nativa puede tardar 30–90 min).
- **El PIN de admin por correo no es real todavía**: en la APK el PIN se
  genera en el teléfono y, sin servidor de correo, se muestra en pantalla
  como en el prototipo (etiquetado SIMULACIÓN). El envío real por correo al
  email fijo `franksofia2000@gmail.com` exige un servidor; está documentado
  en `web/offline-shim.js` (`requestAdminPin`) y no se finge que funcione.
- **La sincronización del panel admin** sigue siendo local: sin servidor no
  hay sincronización real entre teléfonos; solo el registro local de uso.
- **La barra inferior se deja como está**, por decisión de Jordanys
  (2026-12-11): se mueve al scrollear y no se arregla.
- No se añade ninguna función nueva: solo lo que ya tiene el prototipo,
  más el micrófono/Whisper/Qwen reales que son el motivo de la APK.

## Contenido (sin cambios respecto al prototipo)

4 pacientes ficticios (camas 5, 7, 9, 12), técnicas 40, medicamentos 748
fichas (49 verificadas, 10 parciales, 689 pendientes: «consultar Formulario
Nacional / indicación médica», nada inventado), exámenes 30, Entrena 18,
módulo Lab, panel admin con PIN de 4 dígitos, PDF de admin, cabecera de
paciente primero (nombre obligatorio, segundo opcional, ambos apellidos
obligatorios, cama, diagnóstico, APP). Todo el contenido, Cuba; la app
española solo fue referencia de estructura.
