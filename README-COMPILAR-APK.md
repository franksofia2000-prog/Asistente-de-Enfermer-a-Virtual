# Asistente IA Enfermería Cuba — proyecto completo para compilar la APK Android

Autor: Jordanys Frank Sotero Vaillant — proyecto de tesis
«Asistente de inteligencia artificial offline para la gestión del cuidado de
enfermería en una sala hospitalaria en Cuba: impacto en la agilidad y la
seguridad del cuidado».

App 100 % offline para enfermería en Cuba. Dos IA en el propio teléfono,
sin nube: **Whisper Base** (transcribe el pase de guardia) y **Qwen 1.5B**
(resume y ordena por cama). Contenido actual: 748 fichas de medicamentos,
47 técnicas, 18 fichas de Entrena (urgencias/emergencias), 30 exámenes,
calculadora de medicamentos, módulo Lab, pacientes, panel de administrador.

## Icono de la aplicación instalada: Florence Nightingale

El icono que se verá en la pantalla del teléfono al instalar la APK es la
imagen editada y aprobada por Jordanys: Florence Nightingale, «Dama de la
Lámpara», con el corazón con fuego dentro de la lámpara y luz alrededor de
su contorno. Ya está generado en todos los tamaños y colocado en:

```
apk/android/app/src/main/res/mipmap-mdpi/ic_launcher.png            (48×48)
apk/android/app/src/main/res/mipmap-hdpi/ic_launcher.png            (72×72)
apk/android/app/src/main/res/mipmap-xhdpi/ic_launcher.png           (96×96)
apk/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png          (144×144)
apk/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png         (192×192)
apk/android/app/src/main/res/mipmap-*/ic_launcher_round.png         (redondo)
apk/android/app/src/main/res/mipmap-*/ic_launcher_foreground.png    (108–432 px, adaptativo)
apk/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml
apk/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml
apk/android/app/src/main/res/values/ic_launcher_background.xml       (#0E1626)
```

El `AndroidManifest.xml` ya apunta a ese icono:

```xml
android:icon="@mipmap/ic_launcher"
android:roundIcon="@mipmap/ic_launcher_round"
```

La imagen original completa va en la raíz del ZIP:
`icono-florence-nightingale-original.webp` y su recorte cuadrado
`icono-florence-nightingale-1024.png`. La misma imagen va dentro de la app
en `web-app-fuente/client/src/assets/lampara-florence-nightingale.webp`.

> Nota honesta sobre el ZIP: el archivo `.zip` en el teléfono u ordenador
> se ve como un archivo comprimido normal, porque el sistema operativo pone
> ese icono según el tipo de archivo y no se puede cambiar desde dentro del
> ZIP. El icono de Florence es el de la **aplicación ya instalada**: al
> compilar e instalar la APK, en la pantalla del teléfono se verá Florence
> Nightingale con su lámpara.

## Qué contiene este ZIP

```
README-COMPILAR-APK.md          Este archivo. Empieza por aquí.
icono-florence-nightingale-original.webp   Imagen aprobada, completa.
icono-florence-nightingale-1024.png        Recorte cuadrado del icono.
apk/                            Proyecto Android (Capacitor 7) listo para compilar.
  android/                      Proyecto Gradle: MainActivity, manifiesto con el
                                icono de Florence, plugin nativo AiEngine, iconos.
  native-ai/                    Puente JNI + fuentes whisper.cpp y llama.cpp
                                (vendor/, versiones fijadas por scripts/fetch-native.sh).
  web/www/                      Web ya construida (contenido actual) + offline-shim.js.
  web/www-snapshot-2026-12-11/  Copia de client/dist de la que sale web/www.
  web/offline-shim.js           Capa offline: resuelve las acciones en el teléfono
                                (localStorage), sin servidor ni internet.
  scripts/                      install-toolchain, fetch-native, prepare-models,
                                build-web, build-apk.
  models/SHA256SUMS.txt         Hashes de los modelos (los modelos NO van en el ZIP).
  capacitor.config.ts           appId cu.enfermeria.asistenteia.
  README.md, BUILD-STATUS.md    Notas e historial verificado del proyecto.
web-app-fuente/                 Código fuente completo de la app web (React +
                                TypeScript): client/src con las 748 fichas,
                                técnicas, Entrena, calculadora, ilustraciones SVG.
```

No van en el ZIP, a propósito: `node_modules/`, salidas de compilación
(`build/`, `.gradle/`, `.cxx/`, APK anteriores), la base de datos del
prototipo web (`app.db`) y **los dos modelos de IA** (ver siguiente sección).

## Los modelos de IA NO van en el ZIP (pesan ~1,2 GB)

Un ZIP de 1,2 GB no se puede enviar bien por chat, así que hay que
descargarlos una vez y colocarlos donde se indica. Son estos, exactos, sin
sustituirlos por modelos ligeros (decisión de Jordanys: Whisper Base +
Qwen 1.5B, incluidos en la APK desde el principio):

| Modelo | Archivo | Tamaño exacto | SHA-256 |
|---|---|---:|---|
| Whisper Base | `ggml-base.bin` | 147.951.465 bytes | `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe` |
| Qwen2.5-1.5B-Instruct Q4_K_M | `qwen2.5-1.5b-instruct-q4_k_m.gguf` | 1.117.320.736 bytes | `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` |

Descarga (las mismas URL que usa `apk/scripts/install-toolchain.sh`):

```bash
cd apk
mkdir -p models
curl -L -o models/ggml-base.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
curl -L -o models/qwen2.5-1.5b-instruct-q4_k_m.gguf \
  https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf
sha256sum models/ggml-base.bin models/qwen2.5-1.5b-instruct-q4_k_m.gguf
# Compara con la tabla de arriba. Si un hash no coincide, vuelve a descargar.
bash scripts/prepare-models.sh
```

`prepare-models.sh` copia los modelos a
`apk/android/app/src/main/assets/models/` y exige los tamaños exactos; si
una copia está truncada, falla en vez de compilar una APK rota. En la APK
los modelos van sin comprimir (`noCompress "bin", "gguf"` en
`android/app/build.gradle`) y al primer arranque se copian a
`filesDir/models/`, así que en el teléfono ocupan ~1,27 GB de APK más
~1,27 GB copiados: hacen falta unos 2,5 GB libres.

## Requisitos para compilar

- **JDK 21** (Temurin/Adoptium). El proyecto compila con Java 21.
- **Android SDK** con: `platform-tools`, `platforms;android-35`
  (compileSdk/targetSdk 35, minSdk 26), `build-tools;34.0.0`,
  `ndk;26.3.11579264` y `cmake;3.22.1`.
  Ojo: `scripts/install-toolchain.sh` instala platform-34; instala también
  platform-35 o la compilación pedirá el SDK 35.
- **Gradle 8.11.1**: viene con el wrapper (`apk/android/gradlew`), no hay
  que instalarlo aparte. Android Gradle Plugin 8.7.2, Kotlin 1.9.22.
- **Node.js + npm** para Capacitor 7.4 (`apk/package.json`).
- Solo **arm64-v8a** (`abiFilters "arm64-v8a"`): es el ZTE de Jordanys y la
  inmensa mayoría de los Android actuales.
- Espacio en disco: varios GB (SDK + NDK + modelos + compilación nativa).
  La compilación nativa de whisper.cpp + llama.cpp es la parte lenta.

## Pasos exactos para compilar la APK

```bash
unzip asistente-ia-enfermeria-cuba-proyecto-completo.zip
cd asistente-ia-enfermeria-cuba-proyecto-completo/apk

# 1. Toolchain (solo la primera vez; o instala JDK 21 + SDK + NDK a mano
#    según los requisitos de arriba, incluido platforms;android-35)
bash scripts/install-toolchain.sh

# 2. Modelos: descargarlos y verificarlos como en la sección anterior
#    (si install-toolchain.sh ya los descargó, verifica los SHA-256)
bash scripts/prepare-models.sh

# 3. Fuentes nativas: ya van en native-ai/vendor/ dentro del ZIP.
#    Solo si faltan:  bash scripts/fetch-native.sh

# 4. Web de la APK: ya va construida en web/www con el contenido actual.
#    Para regenerarla desde el snapshot:  bash scripts/build-web.sh

# 5. Compilar
bash scripts/build-apk.sh
# Equivale a: npm install && npx cap sync android && cd android && ./gradlew assembleDebug
```

APK resultante:

```
apk/android/app/build/outputs/apk/debug/app-debug.apk
```

Instalar en el teléfono (por WiFi/USB, no por datos móviles: pesa ~1,3 GB):

```bash
adb install -r apk/android/app/build/outputs/apk/debug/app-debug.apk
# o copiar el .apk al teléfono y abrirlo, permitiendo «instalar apps desconocidas»
```

Al instalarla, el icono en la pantalla del teléfono será Florence
Nightingale con la lámpara.

## Si hay que reconstruir la web desde el código fuente

Para compilar la APK **no hace falta**: `apk/web/www/` ya trae la web
construida con el contenido actual (748 fichas, 47 técnicas, 18 Entrena,
30 exámenes, calculadora, ilustraciones). El código fuente va en
`web-app-fuente/` por si otra IA necesita modificarla. Aviso: su
`package.json` depende de `@hatch/space-sdk` por ruta local
(`file:/opt/hatch/...`), que fuera de ese entorno no existe; habrá que
sustituir o simular esa dependencia para reconstruir con Bun
(`bun run build:client`, que genera `client/dist/`). Después se copia
`client/dist/` a `apk/web/www-snapshot-2026-12-11/` y se corre
`bash scripts/build-web.sh` dentro de `apk/`.

## Lo que sigue siendo simulación (no fingir que funciona)

- El PIN de administrador por correo y la sincronización del panel admin
  necesitan un servidor; en la APK el PIN se genera en el teléfono y se
  muestra en pantalla etiquetado SIMULACIÓN. Todo lo demás es offline real:
  micrófono → Whisper Base → Qwen 1.5B en el propio teléfono, nunca
  reconocimiento de voz de Google ni de la nube.
- La APK es de depuración (`assembleDebug`), instalable por archivo; para
  publicarla haría falta firmarla con una clave propia (`assembleRelease`
  con keystore).
