#!/bin/bash
# Clona whisper.cpp y llama.cpp en versiones fijadas (native-ai/vendor/).
# Sin estas fuentes no compila la parte nativa (ai_engine_jni.cpp).
set -e
APK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$APK_DIR/native-ai/vendor"
cd "$APK_DIR/native-ai/vendor"
if [ ! -d whisper.cpp ]; then git clone --depth 1 --branch v1.7.4 https://github.com/ggerganov/whisper.cpp.git whisper.cpp; fi
if [ ! -d llama.cpp ]; then git clone --depth 1 --branch b4755 https://github.com/ggerganov/llama.cpp.git llama.cpp; fi
echo "whisper.cpp: $(cd whisper.cpp && git rev-parse --short HEAD)"
echo "llama.cpp:   $(cd llama.cpp && git rev-parse --short HEAD)"
echo "OK. Si la API de llama.cpp cambió en esa revisión, adaptar solo native-ai/src/main/cpp/ai_engine_jni.cpp (ver su cabecera)."
