#!/usr/bin/env bash
# IA Locale : compilation de l'APK Android signé, sous Linux, sans Android Studio.
# Tout ce qui manque (JDK 21, SDK Android, NDK, CMake) est téléchargé dans
# ~/.local/share/ia-locale-build, sans droits administrateur.
#
#   ./build-apk.sh           APK release signé (crée ta clé la 1re fois)
#   ./build-apk.sh --debug   APK de test, signé avec la clé de debug
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
ROOT="$PWD"
TOOLS="${IA_TOOLS_DIR:-$HOME/.local/share/ia-locale-build}"
NDK_VERSION="29.0.13113456"
CMAKE_VERSION="3.22.1"
CMDLINE_TOOLS_ZIPS=("commandlinetools-linux-15859902_latest.zip" "commandlinetools-linux-13114758_latest.zip")
MODE="release"
[ "${1:-}" = "--debug" ] && MODE="debug"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
die()  { printf '\n\033[31mErreur : %s\033[0m\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "« $1 » est introuvable. Installe-le (ex. : sudo apt install $2)."; }

download() { # url destination
  if command -v curl >/dev/null 2>&1; then curl -fL --retry 3 -o "$2" "$1"
  else wget -O "$2" "$1"; fi
}

echo "=============================================="
echo "  IA Locale : compilation de l'APK ($MODE)"
echo "=============================================="

[ "$(uname -m)" = "x86_64" ] || die "Le SDK et le NDK Android n'existent que pour Linux x86_64 (ta machine : $(uname -m))."
need unzip unzip
command -v curl >/dev/null 2>&1 || need wget wget
mkdir -p "$TOOLS"

# --- Node.js 20+ -------------------------------------------------------------
need node nodejs
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js $NODE_MAJOR est trop ancien, il faut la version 20 ou plus (https://nodejs.org ou nvm)."
info "Node.js $(node -v)"

# --- JDK 21 ------------------------------------------------------------------
java_major() { "$1/bin/java" -version 2>&1 | awk -F'"' '/version/ {split($2, v, "."); print v[1]; exit}'; }
JDK=""
for cand in "${JAVA_HOME:-}" "$TOOLS/jdk21" /usr/lib/jvm/java-21-openjdk-amd64 /usr/lib/jvm/java-21-openjdk /usr/lib/jvm/temurin-21-jdk-amd64 /usr/lib/jvm/java-21; do
  if [ -n "$cand" ] && [ -x "$cand/bin/javac" ] && [ "$(java_major "$cand")" = "21" ]; then JDK="$cand"; break; fi
done
if [ -z "$JDK" ]; then
  bold "[JDK] Téléchargement du JDK 21 (Eclipse Temurin)..."
  tmp="$TOOLS/jdk21.tar.gz"
  download "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse" "$tmp"
  rm -rf "$TOOLS/jdk21" "$TOOLS/jdk21.tmp"
  mkdir -p "$TOOLS/jdk21.tmp"
  tar -xzf "$tmp" -C "$TOOLS/jdk21.tmp"
  mv "$TOOLS"/jdk21.tmp/* "$TOOLS/jdk21"
  rm -rf "$TOOLS/jdk21.tmp" "$tmp"
  JDK="$TOOLS/jdk21"
fi
export JAVA_HOME="$JDK"
export PATH="$JAVA_HOME/bin:$PATH"
info "JDK : $JAVA_HOME"

# --- SDK Android ---------------------------------------------------------------
SDK=""
for cand in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Android/Sdk" "$TOOLS/android-sdk"; do
  if [ -n "$cand" ] && [ -d "$cand" ] && { [ -d "$cand/cmdline-tools" ] || [ -d "$cand/platforms" ]; }; then SDK="$cand"; break; fi
done
[ -n "$SDK" ] || SDK="$TOOLS/android-sdk"
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK"
mkdir -p "$SDK"

SDKMANAGER=""
for c in "$SDK/cmdline-tools/latest/bin/sdkmanager" "$SDK"/cmdline-tools/*/bin/sdkmanager; do
  [ -x "$c" ] && { SDKMANAGER="$c"; break; }
done
if [ -z "$SDKMANAGER" ]; then
  bold "[SDK] Téléchargement des outils Android en ligne de commande..."
  tmp="$TOOLS/cmdline-tools.zip"
  ok=""
  for z in "${CMDLINE_TOOLS_ZIPS[@]}"; do
    if download "https://dl.google.com/android/repository/$z" "$tmp"; then ok=1; break; fi
  done
  [ -n "$ok" ] || die "Impossible de télécharger les outils Android (dl.google.com)."
  rm -rf "$SDK/cmdline-tools/latest" "$SDK/cmdline-tools/tmp"
  mkdir -p "$SDK/cmdline-tools/tmp"
  unzip -q "$tmp" -d "$SDK/cmdline-tools/tmp"
  mv "$SDK/cmdline-tools/tmp/cmdline-tools" "$SDK/cmdline-tools/latest"
  rm -rf "$SDK/cmdline-tools/tmp" "$tmp"
  SDKMANAGER="$SDK/cmdline-tools/latest/bin/sdkmanager"
fi
info "SDK : $SDK"

# --- Dépendances npm + projet Android ----------------------------------------
if [ ! -d node_modules/@capacitor/core ]; then
  bold "[1/5] Installation des dépendances (une seule fois)..."
  npm install
fi

bold "[2/5] Interface + projet Android..."
npm run android:prepare
echo "sdk.dir=$SDK" > android/local.properties

# --- Paquets du SDK nécessaires (selon le projet) -------------------------------
COMPILE_SDK="$(grep -oE 'compileSdkVersion *= *[0-9]+' android/variables.gradle 2>/dev/null | grep -oE '[0-9]+' || echo 35)"
BUILD_TOOLS="${COMPILE_SDK}.0.0"
bold "[3/5] Composants Android (API $COMPILE_SDK, NDK $NDK_VERSION, CMake $CMAKE_VERSION)..."
missing=()
[ -d "$SDK/platform-tools" ]                   || missing+=("platform-tools")
[ -d "$SDK/platforms/android-$COMPILE_SDK" ]   || missing+=("platforms;android-$COMPILE_SDK")
[ -d "$SDK/build-tools/$BUILD_TOOLS" ]         || missing+=("build-tools;$BUILD_TOOLS")
[ -d "$SDK/ndk/$NDK_VERSION" ]                 || missing+=("ndk;$NDK_VERSION")
[ -d "$SDK/cmake/$CMAKE_VERSION" ]             || missing+=("cmake;$CMAKE_VERSION")
if [ ${#missing[@]} -gt 0 ]; then
  info "À installer : ${missing[*]} (environ 2,5 Go la première fois)"
  yes | "$SDKMANAGER" --sdk_root="$SDK" --licenses >/dev/null 2>&1 || true
  "$SDKMANAGER" --sdk_root="$SDK" "${missing[@]}"
else
  info "Tout est déjà installé."
fi

# --- Clé de signature ----------------------------------------------------------
if [ "$MODE" = "release" ]; then
  bold "[4/5] Clé de signature..."
  if [ ! -f signature/keystore.properties ]; then
    mkdir -p signature
    chmod 700 signature
    PASS="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
    keytool -genkeypair -storetype PKCS12 -keystore signature/ialocale.jks -alias ialocale \
      -keyalg RSA -keysize 4096 -validity 10000 -storepass "$PASS" -keypass "$PASS" \
      -dname "CN=fLO, OU=IA Locale, O=Perso, C=FR"
    printf 'storeFile=ialocale.jks\nstorePassword=%s\nkeyAlias=ialocale\nkeyPassword=%s\n' "$PASS" "$PASS" > signature/keystore.properties
    chmod 600 signature/keystore.properties signature/ialocale.jks
    printf '\n\033[33m  Nouvelle clé créée dans « signature/ ».\n  SAUVEGARDE CE DOSSIER (clé USB, NAS...) : sans lui, impossible de publier\n  une mise à jour qui s'"'"'installe par-dessus l'"'"'appli.\033[0m\n'
  fi
  info "Clé : signature/ialocale.jks"
fi

# --- Compilation ---------------------------------------------------------------
bold "[5/5] Compilation (la 1re fois : 10 à 20 min, llama.cpp compris)..."
cd android
chmod +x gradlew
if [ "$MODE" = "release" ]; then
  ./gradlew assembleRelease
  APK="app/build/outputs/apk/release/app-release.apk"
else
  ./gradlew assembleDebug
  APK="app/build/outputs/apk/debug/app-debug.apk"
fi
cd "$ROOT"
[ -f "android/$APK" ] || die "APK introuvable. Vérifie que signature/keystore.properties existe, puis relance."
cp "android/$APK" IA-Locale.apk

APKSIGNER="$SDK/build-tools/$BUILD_TOOLS/apksigner"
if [ -x "$APKSIGNER" ]; then
  CERTS="$("$APKSIGNER" verify --print-certs IA-Locale.apk)" || die "La signature de l'APK n'est pas valide."
  printf '%s\n' "$CERTS" | grep 'certificate DN' | head -n 1 || true
fi

bold "Terminé : $ROOT/IA-Locale.apk"
if command -v adb >/dev/null 2>&1 || [ -x "$SDK/platform-tools/adb" ]; then
  info "Pour l'installer sur le téléphone branché en USB (débogage USB activé) :"
  info "  $SDK/platform-tools/adb install -r IA-Locale.apk"
fi
