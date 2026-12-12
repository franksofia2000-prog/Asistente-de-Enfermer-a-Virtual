#!/bin/bash
# Plan B del SDK: sdkmanager falla en esta VM al descargar (su DownloadCache
# no tolera el proxy de salida: NoSuchElementException en doTunneling),
# aunque el listado sí funciona. Este script descarga los mismos paquetes
# con curl (que sí atraviesa el proxy) y los descomprime en su sitio:
#   platform-tools r37, platforms;android-34, build-tools 34.0.0,
#   ndk 26.3.11579264 (r26d). Total ~860 MB.
# Uso: bash scripts/install-sdk-direct.sh
set -e
APK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/sdk}"
mkdir -p "$ANDROID_HOME" "$APK_DIR/tools/sdk-dl"
cd "$APK_DIR/tools/sdk-dl"
dl() { [ -f "$2" ] || curl -sL -o "$2" "https://dl.google.com/android/repository/$1"; ls -lh "$2"; }
dl platform-tools_r37.0.4-linux.zip platform-tools.zip
dl platform-34-ext12_r01.zip platform-34.zip
dl build-tools_r34-linux.zip build-tools.zip
dl android-ndk-r26d-linux.zip ndk.zip
mkdir -p "$ANDROID_HOME/licenses"
# Hash de la licencia del SDK Android (la misma que acepta sdkmanager).
echo "8933bad161af4178b1185d1a37fbf41ea5269c55" > "$ANDROID_HOME/licenses/android-sdk-license"
echo "d56f5187479451eabf01fb78af6dfcb131a6481e" > "$ANDROID_HOME/licenses/android-sdk-preview-license"
unzip -q -o platform-tools.zip -d "$ANDROID_HOME"
mkdir -p "$ANDROID_HOME/platforms/android-34"
unzip -q -o platform-34.zip -d "$ANDROID_HOME/platforms/android-34"
mkdir -p "$ANDROID_HOME/build-tools/34.0.0"
unzip -q -o build-tools.zip -d "$ANDROID_HOME/build-tools/34.0.0"
mkdir -p "$ANDROID_HOME/ndk/26.3.11579264"
unzip -q -o ndk.zip -d "$APK_DIR/tools/sdk-dl"/ndk-tmp && mv "$APK_DIR/tools/sdk-dl"/ndk-tmp/android-ndk-r26d/* "$ANDROID_HOME/ndk/26.3.11579264"/ && rm -rf "$APK_DIR/tools/sdk-dl"/ndk-tmp
ls "$ANDROID_HOME" "$ANDROID_HOME/platforms/android-34/android.jar" "$ANDROID_HOME/build-tools/34.0.0/aapt2" "$ANDROID_HOME/ndk/26.3.11579264/ndk-build" "$ANDROID_HOME/platform-tools/adb" 2>&1
echo "SDK DIRECTO OK"
