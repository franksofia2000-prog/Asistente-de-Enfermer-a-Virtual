#!/bin/bash
# Copia los modelos descargados a android/app/src/main/assets/models/
# y verifica su tamaño mínimo. Los modelos NO se suben a ningún repo:
# van incluidos en la APK al compilar.
set -e
APK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$APK_DIR/android/app/src/main/assets/models"
mkdir -p "$DEST"
# Verificación SHA-256 expresa antes de copiar: un modelo con el tamaño
# correcto pero corrupto o distinto no debe entrar en la APK.
verificar_sha256() {
  archivo="$1"; esperado="$2"
  real="$(sha256sum "$archivo" | awk '{print $1}')"
  [ "$real" = "$esperado" ] || { echo "ERROR SHA-256: $archivo"; echo "  esperado: $esperado"; echo "  real:     $real"; echo "Borra ese archivo, vuelve a descargarlo y no compiles con un modelo corrupto o distinto."; exit 1; }
  echo "SHA-256 correcto: $(basename "$archivo") $real"
}
[ -f "$APK_DIR/models/ggml-base.bin" ] || { echo "FALTA: $APK_DIR/models/ggml-base.bin — primero: bash scripts/install-toolchain.sh"; exit 1; }
[ -f "$APK_DIR/models/qwen2.5-1.5b-instruct-q4_k_m.gguf" ] || { echo "FALTA: $APK_DIR/models/qwen2.5-1.5b-instruct-q4_k_m.gguf — primero: bash scripts/install-toolchain.sh"; exit 1; }
verificar_sha256 "$APK_DIR/models/ggml-base.bin" "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe"
verificar_sha256 "$APK_DIR/models/qwen2.5-1.5b-instruct-q4_k_m.gguf" "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e"
for f in ggml-base.bin qwen2.5-1.5b-instruct-q4_k_m.gguf; do
  cp "$APK_DIR/models/$f" "$DEST/$f"
done
ls -lh "$DEST"
# Tamaños EXACTOS (2026-12-11): antes bastaba un mínimo aproximado y una
# copia truncada de Qwen (p. ej. 1,05 GB) pasaba como válida. Ahora se exige
# el tamaño exacto verificado por SHA-256 (models/SHA256SUMS.txt).
[ "$(stat -c%s "$DEST/ggml-base.bin")" -eq 147951465 ] || { echo "ERROR: ggml-base.bin incompleto (se esperaban 147951465 bytes)"; exit 1; }
[ "$(stat -c%s "$DEST/qwen2.5-1.5b-instruct-q4_k_m.gguf")" -eq 1117320736 ] || { echo "ERROR: Qwen GGUF incompleto (se esperaban 1117320736 bytes)"; exit 1; }
echo "OK: modelos en assets y con tamaño correcto."
