#!/bin/bash
# Compila la APK debug (sin firmar; instalable por adb / archivo).
# Requisitos previos, en orden: install-toolchain.sh, fetch-native.sh,
# prepare-models.sh, build-web.sh, npm install + npx cap sync android.
# La compilación nativa (whisper.cpp + llama.cpp, arm64) es la parte lenta:
# 30-90 min en una máquina pequeña. No interrumpir a la mitad.
# NOTA (2026-12-11): en la VM de Muse la compilación falla porque el daemon
# de Gradle usa TCP en 127.0.0.1 y el sandbox lo deniega (other_tcp en Deny).
# En una máquina normal este script funciona tal cual; ver BUILD-STATUS.md.
set -e
APK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
if [ -x "$HOME/tools/jdk-21/bin/java" ]; then export JAVA_HOME="$HOME/tools/jdk-21"; else export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}"; fi
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
# Gradle (wrapper y dependencias) necesita el proxy de esta VM: se deriva
# de $https_proxy en tiempo de ejecución, nunca se escribe en archivos.
if [ -n "$https_proxy" ]; then
  _p="${https_proxy#http://}"; _up="${_p%@*}"; _hp="${_p#*@}"
  export GRADLE_OPTS="-Dhttps.proxyHost=${_hp%:*} -Dhttps.proxyPort=${_hp#*:} -Dhttps.proxyUser=${_up%:*} -Dhttps.proxyPassword=${_up#*:} -Dhttp.proxyHost=${_hp%:*} -Dhttp.proxyPort=${_hp#*:} -Dhttp.proxyUser=${_up%:*} -Dhttp.proxyPassword=${_up#*:} -Dhttp.nonProxyHosts=localhost|127.0.0.1"
fi

[ -f "$APK_DIR/web/www/index.html" ] || { echo "FALTA web/www — primero: bash scripts/build-web.sh"; exit 1; }
[ -f "$APK_DIR/android/app/src/main/assets/models/ggml-base.bin" ] || { echo "FALTAN modelos en assets — primero: bash scripts/prepare-models.sh"; exit 1; }
[ -d "$APK_DIR/native-ai/vendor/whisper.cpp" ] || { echo "FALTA whisper.cpp — primero: bash scripts/fetch-native.sh"; exit 1; }
cd "$APK_DIR"
npm install --no-audit --no-fund
npx cap sync android
cd "$APK_DIR/android"
./gradlew assembleDebug --stacktrace
APK="$APK_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
ls -lh "$APK"
echo "APK generada: $APK"
echo "Instalar en el ZTE: adb install -r \"$APK\""
