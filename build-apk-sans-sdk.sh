#!/usr/bin/env bash
# IA Locale : APK Android signé SANS SDK Android, sans NDK, sans Gradle, sans npm.
#
# Tout vient de dépôts git publics (GitHub) et est compilé ici :
#   - bionic (AOSP)          -> en-têtes et bibliothèques « stub » d'Android
#   - LLVM 18                -> compiler-rt, libc++, libc++abi, libunwind pour Android arm64
#   - llama.cpp (b12359)     -> moteur d'IA, lié dans libialocale.so
#   - dalvik/dx (AOSP)       -> conversion Java -> DEX
#   - aapt2 (prébuilt Apktool) et android.jar (Sable/android-platforms)
# La signature APK v2 est faite par android-sans-sdk/apk_tools.py.
#
# Il faut (Linux x86_64) : git, clang + lld (version 18 conseillée), llvm-ar, cmake,
# make, JDK 17+ (javac, keytool), python3 avec le module « cryptography ».
#   Debian/Ubuntu : sudo apt install git clang-18 lld-18 llvm-18 cmake make openjdk-21-jdk python3-cryptography
#
# Usage : ./build-apk-sans-sdk.sh
# La première fois : environ 20 à 30 min (téléchargements + compilation), ensuite 1 à 2 min.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
ROOT="$PWD"
KIT="$ROOT/android-sans-sdk"
TOOLS="${IA_TOOLS_DIR:-$HOME/.local/share/ia-locale-sans-sdk}"
API=29                          # Android 10 minimum (TLS natif)
TARGET="aarch64-linux-android$API"
LLAMA_TAG="b12359"
LLVM_TAG="llvmorg-18.1.3"
VERSION_NAME="$(python3 -c 'import json;print(json.load(open("package.json"))["version"])')"
VERSION_CODE="$(python3 -c 'import json;v=json.load(open("package.json"));print(v.get("versionCode") or int("".join(f"{int(x):02d}" for x in v["version"].split("."))))')"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die()  { printf '\n\033[31mErreur : %s\033[0m\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "« $1 » est introuvable ($2)."; }
first() { for c in "$@"; do command -v "$c" >/dev/null 2>&1 && { echo "$c"; return; }; done; echo ""; }

[ "$(uname -m)" = "x86_64" ] || die "aapt2 fourni n'existe que pour Linux x86_64."
need git git; need cmake cmake; need make make; need javac "JDK 17 ou plus"; need keytool "JDK"; need python3 python3
python3 -c 'import cryptography' 2>/dev/null || die "module Python « cryptography » absent (sudo apt install python3-cryptography)."
CLANG="$(first clang-18 clang)"; CLANGXX="$(first clang++-18 clang++)"
AR="$(first llvm-ar-18 llvm-ar)"; RANLIB="$(first llvm-ranlib-18 llvm-ranlib)"
[ -n "$CLANG" ] && [ -n "$CLANGXX" ] && [ -n "$AR" ] || die "clang / llvm-ar introuvables (sudo apt install clang-18 lld-18 llvm-18)."
LLD="$(first ld.lld ld.lld-18)"; [ -n "$LLD" ] || { [ -x /usr/lib/llvm-18/bin/ld.lld ] && LLD=/usr/lib/llvm-18/bin/ld.lld; }
[ -n "$LLD" ] || die "ld.lld introuvable (sudo apt install lld-18)."
LLD="$(command -v "$LLD" || echo "$LLD")"
mkdir -p "$TOOLS"
SR="$TOOLS/sysroot"
RES="$TOOLS/clang-resource"          # dossier « resource » de clang avec nos builtins (pas besoin de sudo)
CFLAGS_T="--target=$TARGET --sysroot=$SR -resource-dir=$RES --rtlib=compiler-rt --unwindlib=libunwind -fPIC -mno-outline-atomics"

sparse_clone() { # url dossier ref chemins...
  local url="$1" dir="$2" ref="$3"; shift 3
  [ -d "$dir/.git" ] && return 0
  rm -rf "$dir"
  if [ "$ref" = "HEAD" ]; then git clone -q --depth 1 --filter=blob:none --sparse "$url" "$dir"
  else git clone -q --depth 1 --branch "$ref" --filter=blob:none --sparse "$url" "$dir"; fi
  (cd "$dir" && git sparse-checkout set --no-cone "$@")
}

# ----------------------------------------------------------------------------- sources
bold "[1/7] Sources (git, une seule fois)"
sparse_clone https://github.com/aosp-mirror/platform_bionic "$TOOLS/bionic" HEAD \
  '/libc/include/**' '/libc/kernel/**' '/libc/arch-common/**' '/libc/*.map.txt' '/libm/*.map.txt' '/libdl/*.map.txt'
sparse_clone https://github.com/llvm/llvm-project "$TOOLS/llvm" "$LLVM_TAG" \
  '/libcxx/**' '/libcxxabi/**' '/libunwind/**' '/compiler-rt/lib/builtins/**' '/compiler-rt/cmake/**' '/compiler-rt/include/**' '/runtimes/**' '/cmake/**' '/llvm/cmake/**' '/llvm/utils/llvm-lit/**'
sparse_clone https://github.com/iBotPeaches/Apktool "$TOOLS/apktool" HEAD '/brut.apktool/apktool-lib/src/main/resources/prebuilt/linux/aapt2'
sparse_clone https://github.com/Sable/android-platforms "$TOOLS/platforms" HEAD '/android-34/android.jar'
sparse_clone https://github.com/aosp-mirror/platform_dalvik "$TOOLS/dalvik" HEAD '/dx/src/**'
[ -d "$TOOLS/llama.cpp/.git" ] || git clone -q --depth 1 --branch "$LLAMA_TAG" https://github.com/ggml-org/llama.cpp "$TOOLS/llama.cpp"
AAPT2="$TOOLS/apktool/brut.apktool/apktool-lib/src/main/resources/prebuilt/linux/aapt2"
ANDROID_JAR="$TOOLS/platforms/android-34/android.jar"
chmod +x "$AAPT2"

# ----------------------------------------------------------------------------- sysroot
if [ ! -f "$SR/.ok" ]; then
  bold "[2/7] Sysroot Android (en-têtes bionic + bibliothèques stub)"
  B="$TOOLS/bionic"; L="$SR/usr/lib/aarch64-linux-android/$API"; ST="$TOOLS/stubs-src"
  rm -rf "$SR" "$ST"; mkdir -p "$SR/usr/include" "$L" "$ST"
  cp -r "$B/libc/include/." "$SR/usr/include/"
  for d in linux asm-generic drm misc mtd rdma scsi sound video xen regulator; do cp -r "$B/libc/kernel/uapi/$d" "$SR/usr/include/"; done
  cp -r "$B/libc/kernel/uapi/asm-arm64/asm" "$SR/usr/include/asm"
  cp -r "$B/libc/kernel/android/uapi/." "$SR/usr/include/"
  cp "$KIT/sysroot-extra/log.h" "$SR/usr/include/android/log.h"
  JH="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")/include"
  cp "$JH/jni.h" "$JH/linux/jni_md.h" "$SR/usr/include/"
  # dossier resource de clang : ses en-têtes (arm_neon.h, stddef.h…) + nos builtins
  rm -rf "$RES"; mkdir -p "$RES/lib/linux"
  cp -r "$("$CLANG" -print-resource-dir)/include" "$RES/include"
  STUB="$CLANG --target=$TARGET -fPIC -O2 -fno-builtin -w -nostdlib -shared --ld-path=$LLD"
  for lib in libc:libc/libc.map.txt libm:libm/libm.map.txt libdl:libdl/libdl.map.txt; do
    n="${lib%%:*}"; m="${lib#*:}"
    python3 -I "$KIT/gen_stubs.py" "$B/$m" "$ST/$n.c" "$ST/$n.ver" >/dev/null
    $STUB -Wl,--version-script="$ST/$n.ver" -Wl,-soname,$n.so -o "$L/$n.so" "$ST/$n.c"
  done
  $STUB -Wl,-soname,liblog.so -o "$L/liblog.so" "$KIT/sysroot-extra/liblog.c"
  "$CLANG" --target=$TARGET --sysroot="$SR" -fPIC -O2 -I"$B/libc" -c "$B/libc/arch-common/bionic/crtbegin_so.c" -o "$L/crtbegin_so.o"
  "$CLANG" --target=$TARGET -c "$KIT/sysroot-extra/crtend_so.S" -o "$L/crtend_so.o"
  cp "$L/crtbegin_so.o" "$L/crtbegin_dynamic.o"; cp "$L/crtend_so.o" "$L/crtend_android.o"
  for n in pthread rt; do "$AR" rcs "$SR/usr/lib/aarch64-linux-android/lib$n.a"; done

  bold "[3/7] compiler-rt (builtins arm64)"
  R="$TOOLS/llvm/compiler-rt/lib/builtins"; O="$TOOLS/build-builtins"; rm -rf "$O"; mkdir -p "$O"
  for f in "$R"/*.c; do
    n="$(basename "$f" .c)"
    case $n in *i386*|*x86*|*ppc*|*arm*|*riscv*|*apple*|*darwin*|atomic_flag*|*gcc_personality*|*xf*|*xc3*|atomic_*fence) continue;; esac
    "$CLANG" --target=$TARGET --sysroot="$SR" -O2 -fPIC -fno-builtin -mno-outline-atomics -fvisibility=hidden -DVISIBILITY_HIDDEN -w -c "$f" -o "$O/$n.o" 2>/dev/null || echo "  (ignoré : $n)"
  done
  "$AR" rcs "$RES/lib/linux/libclang_rt.builtins-aarch64-android.a" "$O"/*.o

  bold "[4/7] libc++ / libc++abi / libunwind pour Android"
  cat > "$TOOLS/android.cmake" <<EOF
set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR aarch64)
set(ANDROID 1)
set(CMAKE_SYSROOT $SR)
set(CMAKE_C_COMPILER $CLANG)
set(CMAKE_CXX_COMPILER $CLANGXX)
set(CMAKE_ASM_COMPILER $CLANG)
set(CMAKE_C_COMPILER_TARGET $TARGET)
set(CMAKE_CXX_COMPILER_TARGET $TARGET)
set(CMAKE_ASM_COMPILER_TARGET $TARGET)
set(CMAKE_AR $AR)
set(CMAKE_RANLIB $RANLIB)
set(CMAKE_C_FLAGS_INIT "-resource-dir=$RES --rtlib=compiler-rt --unwindlib=libunwind -fPIC -mno-outline-atomics -ffunction-sections -fdata-sections")
set(CMAKE_CXX_FLAGS_INIT "-resource-dir=$RES --rtlib=compiler-rt --unwindlib=libunwind -fPIC -mno-outline-atomics -ffunction-sections -fdata-sections")
set(CMAKE_EXE_LINKER_FLAGS_INIT "--ld-path=$LLD")
set(CMAKE_SHARED_LINKER_FLAGS_INIT "--ld-path=$LLD")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
EOF
  rm -rf "$TOOLS/build-rt"
  cmake -S "$TOOLS/llvm/runtimes" -B "$TOOLS/build-rt" -DCMAKE_TOOLCHAIN_FILE="$TOOLS/android.cmake" -DCMAKE_BUILD_TYPE=Release \
    -DLLVM_ENABLE_RUNTIMES="libunwind;libcxxabi;libcxx" -DCMAKE_INSTALL_PREFIX="$SR/usr" -DLLVM_INCLUDE_TESTS=OFF \
    -DLIBUNWIND_ENABLE_SHARED=OFF -DLIBUNWIND_USE_COMPILER_RT=ON -DLIBUNWIND_INSTALL_LIBRARY_DIR=lib/aarch64-linux-android -DLIBUNWIND_INCLUDE_TESTS=OFF \
    -DLIBCXXABI_ENABLE_SHARED=OFF -DLIBCXXABI_USE_LLVM_UNWINDER=ON -DLIBCXXABI_ENABLE_STATIC_UNWINDER=ON -DLIBCXXABI_USE_COMPILER_RT=ON \
    -DLIBCXXABI_INSTALL_LIBRARY_DIR=lib/aarch64-linux-android -DLIBCXXABI_INCLUDE_TESTS=OFF \
    -DLIBCXX_ENABLE_SHARED=OFF -DLIBCXX_ENABLE_STATIC_ABI_LIBRARY=ON -DLIBCXX_USE_COMPILER_RT=ON -DLIBCXX_INCLUDE_BENCHMARKS=OFF -DLIBCXX_INCLUDE_TESTS=OFF \
    -DLIBCXX_INSTALL_LIBRARY_DIR=lib/aarch64-linux-android -DLIBCXX_INSTALL_INCLUDE_DIR=include/c++/v1 -DLIBCXX_INSTALL_INCLUDE_TARGET_DIR=include/c++/v1 \
    -DLIBCXX_ABI_NAMESPACE=__ialocale -DLIBCXX_HARDENING_MODE=none >/dev/null
  cmake --build "$TOOLS/build-rt" -j"$(nproc)" >/dev/null
  cmake --install "$TOOLS/build-rt" >/dev/null
  touch "$SR/.ok"
else
  bold "[2-4/7] Sysroot Android déjà prêt ($SR)"
fi

# ----------------------------------------------------------------------------- llama.cpp
LIBSO="$TOOLS/out/libialocale.so"
if [ ! -f "$TOOLS/build-llama/src/libllama.a" ]; then
  bold "[5/7] llama.cpp pour arm64 (10 à 15 min)"
  cmake -S "$TOOLS/llama.cpp" -B "$TOOLS/build-llama" -DCMAKE_TOOLCHAIN_FILE="$TOOLS/android.cmake" -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF -DLLAMA_BUILD_COMMON=ON -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
    -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_OPENSSL=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_LLAMAFILE=OFF \
    -DGGML_BACKEND_DL=OFF -DGGML_CPU_KLEIDIAI=OFF -DGGML_SYSTEM_ARCH=ARM -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 -DGGML_CCACHE=OFF >/dev/null
  cmake --build "$TOOLS/build-llama" -j"$(nproc)" --target llama llama-common >/dev/null
fi
bold "[5/7] Pont JNI -> libialocale.so"
BL="$TOOLS/build-llama"; LL="$TOOLS/llama.cpp"; mkdir -p "$TOOLS/out"
"$CLANGXX" $CFLAGS_T -std=c++17 -O2 -ffunction-sections -fdata-sections \
  -I"$LL/include" -I"$LL/common" -I"$LL/ggml/include" -I"$LL/vendor" \
  -shared --ld-path="$LLD" -static-libstdc++ -Wl,--exclude-libs,ALL -Wl,--gc-sections \
  -Wl,-z,max-page-size=16384 -Wl,--build-id -s -Wl,-soname,libialocale.so -o "$LIBSO" "$ROOT/android-native/cpp/llama_jni.cpp" \
  -Wl,--start-group "$BL/common/libllama-common.a" "$BL/common/libllama-common-base.a" "$BL/vendor/cpp-httplib/libcpp-httplib.a" \
  "$BL/src/libllama.a" "$BL/ggml/src/libggml.a" "$BL/ggml/src/libggml-cpu.a" "$BL/ggml/src/libggml-base.a" -Wl,--end-group -llog -ldl -lm

# ----------------------------------------------------------------------------- Java / DEX
bold "[6/7] Java -> DEX, ressources, assets"
if [ ! -f "$TOOLS/dx.jar" ]; then
  rm -rf "$TOOLS/dx-classes"; mkdir -p "$TOOLS/dx-classes"
  javac -nowarn -encoding UTF-8 -d "$TOOLS/dx-classes" $(find "$TOOLS/dalvik/dx/src" -name '*.java' | grep -v -E '/junit/|Test') 2>/dev/null
  (cd "$TOOLS/dx-classes" && jar cfe "$TOOLS/dx.jar" com.android.dx.command.Main .)
fi
OUT="$ROOT/build-sans-sdk"; rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/root/lib/arm64-v8a" "$OUT/root/assets/www"
javac -source 8 -target 8 -encoding UTF-8 -nowarn -Xlint:-options -bootclasspath "$ANDROID_JAR" -d "$OUT/classes" $(find "$KIT/java" -name '*.java')
java -jar "$TOOLS/dx.jar" --dex --min-sdk-version=26 --output="$OUT/root/classes.dex" "$OUT/classes"
cp "$LIBSO" "$OUT/root/lib/arm64-v8a/"
python3 "$ROOT/scripts/build-web.py" "$OUT/root/assets/www" >/dev/null
"$AAPT2" compile --dir "$KIT/res" -o "$OUT/res.zip"
"$AAPT2" link -o "$OUT/base.apk" --manifest "$KIT/AndroidManifest.xml" -I "$ANDROID_JAR" \
  --min-sdk-version $API --target-sdk-version 34 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" -R "$OUT/res.zip" --auto-add-overlay
python3 "$KIT/apk_tools.py" assemble "$OUT/base.apk" "$OUT/unsigned.apk" "$OUT/root"

# ----------------------------------------------------------------------------- signature
bold "[7/7] Signature"
if [ ! -f signature/keystore.properties ]; then
  mkdir -p signature; chmod 700 signature
  PASS="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  keytool -genkeypair -storetype PKCS12 -keystore signature/ialocale.jks -alias ialocale -keyalg RSA -keysize 4096 \
    -validity 10000 -storepass "$PASS" -keypass "$PASS" -dname "CN=fLO, OU=IA Locale, O=Perso, C=FR" 2>/dev/null
  printf 'storeFile=ialocale.jks\nstorePassword=%s\nkeyAlias=ialocale\nkeyPassword=%s\n' "$PASS" "$PASS" > signature/keystore.properties
  chmod 600 signature/*
  printf '\033[33m  Nouvelle clé dans « signature/ » : SAUVEGARDE-LA, sinon pas de mise à jour possible.\033[0m\n'
fi
STORE="signature/$(sed -n 's/^storeFile=//p' signature/keystore.properties)"
PASS="$(sed -n 's/^storePassword=//p' signature/keystore.properties)"
APK="$ROOT/IA-Locale-$VERSION_NAME.apk"
python3 "$KIT/apk_tools.py" sign "$OUT/unsigned.apk" "$APK" "$STORE" "$PASS"
python3 "$KIT/apk_tools.py" verify "$APK"
bold "Terminé : $APK"
