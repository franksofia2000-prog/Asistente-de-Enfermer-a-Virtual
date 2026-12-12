#!/bin/bash
# Instala JDK 21 + Android SDK (cmdline tools, platform 34, build-tools, NDK 26) en ~/Android/sdk
# y descarga los modelos Whisper Base + Qwen 1.5B Q4_K_M en apk/models/.
# Uso: bash scripts/install-toolchain.sh  (tarda 20-60 min según la red; ~3 GB de descargas)
set -e
APK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="$HOME/Android/sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
# El proxy de salida de esta VM rompe el túnel CONNECT de Java si no se le
# pasa explícitamente: se deriva de $https_proxy en tiempo de ejecución
# (nunca se escribe la contraseña en ningún archivo).
if [ -n "$https_proxy" ]; then
  _p="${https_proxy#http://}"; _up="${_p%@*}"; _hp="${_p#*@}"
  export JDK_JAVA_OPTIONS="-Dhttps.proxyHost=${_hp%:*} -Dhttps.proxyPort=${_hp#*:} -Dhttps.proxyUser=${_up%:*} -Dhttps.proxyPassword=${_up#*:} -Dhttp.proxyHost=${_hp%:*} -Dhttp.proxyPort=${_hp#*:} -Dhttp.proxyUser=${_up%:*} -Dhttp.proxyPassword=${_up#*:} -Dhttp.nonProxyHosts=localhost|127.0.0.1"
fi
mkdir -p "$ANDROID_HOME/cmdline-tools" "$APK_DIR/models" "$APK_DIR/tools"
log(){ echo "[$(date +%H:%M:%S)] $*" | tee -a "$APK_DIR/tools/install.log"; }
log "1/6 JDK 21 (Adoptium, descarga directa; apt-get update se quedaba colgado en esta VM)"
# git, cmake, unzip y curl ya existen en la VM; solo falta el JDK.
mkdir -p "$HOME/tools"
if [ ! -x "$HOME/tools/jdk-21/bin/java" ]; then
  curl -sL -o /tmp/jdk21.tar.gz https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse
  mkdir -p "$HOME/tools/jdk-21-tmp" && tar -xzf /tmp/jdk21.tar.gz -C "$HOME/tools/jdk-21-tmp" --strip-components=1
  rm -rf "$HOME/tools/jdk-21" && mv "$HOME/tools/jdk-21-tmp" "$HOME/tools/jdk-21" && rm -f /tmp/jdk21.tar.gz
fi
export JAVA_HOME="$HOME/tools/jdk-21"
export PATH="$JAVA_HOME/bin:$PATH"
java -version 2>&1 | head -1 | tee -a "$APK_DIR/tools/install.log"
log "2/6 Android cmdline tools"
cd /tmp && curl -sL -o cmdtools.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
rm -rf "$ANDROID_HOME/cmdline-tools/latest" && mkdir -p "$ANDROID_HOME/cmdline-tools/latest"
unzip -q -o cmdtools.zip -d "$ANDROID_HOME/cmdline-tools/latest-tmp" && mv "$ANDROID_HOME/cmdline-tools/latest-tmp/cmdline-tools"/* "$ANDROID_HOME/cmdline-tools/latest"/ && rm -rf "$ANDROID_HOME/cmdline-tools/latest-tmp" cmdtools.zip
yes | sdkmanager --licenses > /dev/null 2>&1 || true
log "3/6 SDK platform-34 + build-tools + platform-tools + NDK 26.3"
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0" "ndk;26.3.11579264" 2>&1 | tail -5 | tee -a "$APK_DIR/tools/install.log"
log "4/6 Modelo Whisper Base ggml-base.bin (~142 MB)"
curl -sL -o "$APK_DIR/models/ggml-base.bin" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
log "5/6 Modelo Qwen2.5-1.5B-Instruct Q4_K_M (~1,0 GB)"
curl -sL -o "$APK_DIR/models/qwen2.5-1.5b-instruct-q4_k_m.gguf" https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf
log "6/6 Verificación de tamaños"
ls -lh "$APK_DIR/models/" | tee -a "$APK_DIR/tools/install.log"
sha256sum "$APK_DIR/models/"* | tee "$APK_DIR/models/SHA256SUMS.txt"
log "TERMINADO. Siguiente: bash scripts/build-apk.sh"
