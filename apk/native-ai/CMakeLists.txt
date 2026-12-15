# native-ai/CMakeLists.txt — whisper.cpp + llama.cpp para arm64-v8a.
# Las fuentes se clonan con scripts/fetch-native.sh en native-ai/vendor/
# (versiones fijadas; no se suben al repo del proyecto).
cmake_minimum_required(VERSION 3.22.1)
project(ai_engine)

# Nunca Debug: sin optimización Whisper no da abasto en tiempo real
# (demostrado 2026-12-15: 36,4 s frente a 4,5 s por trozo en escritorio).
set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
if(NOT CMAKE_BUILD_TYPE STREQUAL "Release")
  message(FATAL_ERROR "El nativo debe compilarse en Release, no en ${CMAKE_BUILD_TYPE}")
endif()
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# ORDEN IMPORTANTE (2026-12-11): llama.cpp PRIMERO y whisper.cpp después.
# Ambos proyectos hacen `if (NOT TARGET ggml) add_subdirectory(ggml)`, así
# que el ggml que se compila es el del primero que se añade. Con whisper
# primero, llama.cpp compilaba contra el ggml viejo de whisper y fallaba
# con `use of undeclared identifier 'ggml_gated_linear_attn'` en
# llama.cpp:995. El ggml propio de llama.cpp sí declara esa función
# (ggml/include/ggml.h:1884), así que llama define ggml y whisper lo
# reutiliza. Verificado: la compilación anterior llegó a compilar el
# ggml de whisper y el JNI, y solo falló en llama.cpp por esa función.

# Enlace estático y sin OpenMP (2026-12-12): con librerías compartidas,
# libggml/libwhisper/libllama y el runtime OpenMP (libomp.so) pueden no
# quedar empaquetados en la APK y System.loadLibrary("ai_engine") falla
# con UnsatisfiedLinkError, que NO es una Exception y mataba el hilo de
# grabación en silencio (0 caracteres). Todo estático dentro de
# libai_engine.so elimina esa dependencia. GGML_NATIVE OFF y arquitectura
# base armv8-a: el binario se compila en un runner x86_64 para un ZTE
# arm64 modesto; nada de instrucciones del equipo que compila.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_CPU_KLEIDIAI OFF CACHE BOOL "" FORCE)
set(GGML_CPU_ARM_ARCH "armv8-a" CACHE STRING "" FORCE)
set(GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)

# llama.cpp: solo la librería (sin ejemplos, sin servidor, sin tests).
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
add_subdirectory(vendor/llama.cpp llama.cpp)

# whisper.cpp: solo el núcleo (sin ejemplos, sin servidor).
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
add_subdirectory(vendor/whisper.cpp whisper.cpp)

add_library(ai_engine SHARED src/main/cpp/ai_engine_jni.cpp)
target_compile_options(ai_engine PRIVATE -O3 -DNDEBUG)
target_link_libraries(ai_engine whisper llama log android)
target_include_directories(ai_engine PRIVATE
    vendor/whisper.cpp/include
    vendor/whisper.cpp/ggml/include
    vendor/llama.cpp/include
    vendor/llama.cpp/ggml/include
)
