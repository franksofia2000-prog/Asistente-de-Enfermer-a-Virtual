#!/bin/bash
# Genera web/www (la web que carga la APK) a partir de la copia del
# prototipo + offline-shim.js. NO toca el prototipo original.
# - Copia web/www-snapshot-2026-12-11/ a web/www/
# - Inserta <script src="offline-shim.js"> ANTES del bundle de la app,
#   para que el interceptor de fetch esté activo cuando React arranque.
# - Copia offline-shim.js a web/www/.
set -e
APK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
rm -rf "$APK_DIR/web/www"
cp -r "$APK_DIR/web/www-snapshot-2026-12-11" "$APK_DIR/web/www"
cp "$APK_DIR/web/offline-shim.js" "$APK_DIR/web/www/offline-shim.js"
python3 - "$APK_DIR/web/www/index.html" <<'PY'
import sys
p = sys.argv[1]
html = open(p, encoding="utf-8").read()
shim = '<script src="./offline-shim.js"></script>'
if "offline-shim.js" not in html:
    # Insertar justo antes del primer <script ... src="...assets...">
    import re
    m = re.search(r'<script[^>]+src="[^"]*assets/[^"]*"[^>]*>', html)
    assert m, "no se encontró el script del bundle en index.html"
    html = html[:m.start()] + shim + "\n    " + html[m.start():]
    open(p, "w", encoding="utf-8").write(html)
    print("index.html: shim insertado antes del bundle")
else:
    print("index.html: shim ya presente")
PY
ls -lh "$APK_DIR/web/www" | head
node --check "$APK_DIR/web/www/offline-shim.js" && echo "OK: offline-shim.js sintaxis válida"
