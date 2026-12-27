cmake_minimum_required(VERSION 3.22.1)
project(ialocale C CXX)

# Toujours compiler llama.cpp optimisé, même pour l'APK « debug »
# (sinon la génération serait 10 à 50 fois plus lente).
set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Version de llama.cpp figée : l'API a été vérifiée avec cette version.
set(LLAMA_CPP_TAG "b12359")

# Options de llama.cpp (même recette que l'exemple Android officiel)
set(BUILD_SHARED_LIBS     ON  CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON    ON  CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS     OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS     OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES  OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER    OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_APP       OFF CACHE BOOL "" FORCE)
set(LLAMA_OPENSSL         OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE           OFF CACHE BOOL "" FORCE)
set(GGML_BACKEND_DL       ON  CACHE BOOL "" FORCE)
set(GGML_CPU_ALL_VARIANTS ON  CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE        OFF CACHE BOOL "" FORCE)
if(ANDROID_ABI STREQUAL "arm64-v8a")
    set(GGML_SYSTEM_ARCH  "ARM" CACHE STRING "" FORCE)
    set(GGML_CPU_KLEIDIAI ON  CACHE BOOL "" FORCE)
    set(GGML_OPENMP       ON  CACHE BOOL "" FORCE)
else()
    set(GGML_SYSTEM_ARCH  "x86" CACHE STRING "" FORCE)
    set(GGML_CPU_KLEIDIAI OFF CACHE BOOL "" FORCE)
    set(GGML_OPENMP       OFF CACHE BOOL "" FORCE)
endif()

# Sources de llama.cpp : dossier local s'il existe (téléchargé par le script
# de préparation), sinon téléchargement automatique à la compilation.
set(LLAMA_LOCAL "${CMAKE_CURRENT_LIST_DIR}/llama.cpp")
if(EXISTS "${LLAMA_LOCAL}/CMakeLists.txt")
    set(LLAMA_SRC "${LLAMA_LOCAL}")
    add_subdirectory("${LLAMA_SRC}" build-llama)
else()
    include(FetchContent)
    FetchContent_Declare(llama_cpp
        URL https://github.com/ggml-org/llama.cpp/archive/refs/tags/${LLAMA_CPP_TAG}.tar.gz)
    FetchContent_MakeAvailable(llama_cpp)
    set(LLAMA_SRC "${llama_cpp_SOURCE_DIR}")
endif()

add_library(ialocale SHARED llama_jni.cpp)

target_include_directories(ialocale PRIVATE
    ${LLAMA_SRC}/include
    ${LLAMA_SRC}/common
    ${LLAMA_SRC}/ggml/include
    ${LLAMA_SRC}/vendor)

target_link_libraries(ialocale llama llama-common android log)
