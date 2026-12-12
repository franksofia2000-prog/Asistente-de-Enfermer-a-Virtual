# Asistente IA Enfermería Cuba — compilación de la APK

Autor: Jordanys Frank Sotero Vaillant — proyecto de tesis
«Asistente de inteligencia artificial offline para la gestión del cuidado de
enfermería en una sala hospitalaria en Cuba: impacto en la agilidad y la
seguridad del cuidado».

Este repositorio contiene lo necesario para compilar la aplicación Android
descargable: el proyecto Capacitor en `apk/`, con la web ya construida
(748 fichas de medicamentos, 47 técnicas, 18 fichas de Entrena, 30 exámenes
y calculadora de medicamentos) y el puente nativo Whisper + Qwen.

La compilación la hace GitHub Actions
(`.github/workflows/compilar-apk.yml`): instala JDK 21, Android SDK 35,
NDK 26.3 y CMake 3.22.1, descarga whisper.cpp y llama.cpp en sus versiones
fijadas, descarga Whisper Base y Qwen 1.5B verificando su SHA-256 completo,
compila la APK (alrededor de 1,27 GB, con los dos modelos dentro y sin
comprimir), la verifica y la publica en Releases para descargarla en el
teléfono.

Notas de empaquetado:

- Los modelos no están en el repositorio: se descargan al compilar y se
  verifican por tamaño exacto y SHA-256 (`apk/scripts/prepare-models.sh`).
- Los archivos binarios (iconos de Florence Nightingale, pantallas de
  arranque, imagen webp y `gradle-wrapper.jar`) viajan en
  `binarios.tar.gz.b64` y el workflow los restaura antes de compilar.
- La APK se publica en Releases y no como artefacto de Actions, porque el
  plan gratuito incluye 500 MB de artefactos y la APK supera 1,2 GB.
