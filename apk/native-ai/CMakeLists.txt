# native-ai/CMakeLists.txt — whisper.cpp + llama.cpp para arm64-v8a.
# Las fuentes se clonan con scripts/fetch-native.sh en native-ai/vendor/
# (versiones fijadas; no se suben al repo del proyecto).
cmake_minimum_required(VERSION 3.22.1)
project(ai_engine)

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
target_link_libraries(ai_engine whisper llama log android)
target_include_directories(ai_engine PRIVATE
    vendor/whisper.cpp/include
    vendor/whisper.cpp/ggml/include
    vendor/llama.cpp/include
    vendor/llama.cpp/ggml/include
)
