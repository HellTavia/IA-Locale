// Prépare le projet Android : crée le dossier android/ avec Capacitor (la
// première fois), y ajoute le moteur llama.cpp (C++ + Java) et règle Gradle.
// Le script peut être relancé sans risque.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const android = path.join(root, 'android');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'capacitor.config.json'), 'utf8'));
const pkgPath = cfg.appId.split('.');
const MARK = '// IA-LOCALE';

// PREPARE_NO_CAP=1 : n'appelle ni Vite ni Capacitor (tests du script)
const noCap = process.env.PREPARE_NO_CAP === '1';
const run = (cmd) => (noCap ? console.log('  (ignoré) ' + cmd) : execSync(cmd, { cwd: root, stdio: 'inherit' }));
const read = (p) => fs.readFileSync(p, 'utf8');
const write = (p, s) => fs.writeFileSync(p, s);
const step = (msg) => console.log(`\n▶ ${msg}`);

if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  step('Construction de l’interface');
  run('npx vite build');
}

if (!fs.existsSync(path.join(android, 'app', 'build.gradle'))) {
  step('Création du projet Android (Capacitor)');
  run('npx cap add android');
}

const appDir = path.join(android, 'app');
const mainDir = path.join(appDir, 'src', 'main');

step('Copie du code Java');
const javaDir = path.join(mainDir, 'java', ...pkgPath);
fs.mkdirSync(javaDir, { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'android-native', 'java'))) {
  let src = read(path.join(root, 'android-native', 'java', f));
  src = src.replace(/^package [\w.]+;/m, `package ${cfg.appId};`);
  write(path.join(javaDir, f), src);
}

step('Copie du moteur C++ (llama.cpp)');
const cppDir = path.join(mainDir, 'cpp');
fs.mkdirSync(cppDir, { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'android-native', 'cpp'))) {
  let src = read(path.join(root, 'android-native', 'cpp', f));
  if (f.endsWith('.cpp')) {
    // les noms des fonctions JNI dépendent du nom du paquet Java
    src = src.replaceAll('Java_com_flo_ialocale_', `Java_${cfg.appId.replaceAll('_', '_1').replaceAll('.', '_')}_`);
  }
  write(path.join(cppDir, f), src);
}
// Sources llama.cpp locales (facultatif) : LLAMA_DIR=/chemin/vers/llama.cpp
if (process.env.LLAMA_DIR && !fs.existsSync(path.join(cppDir, 'llama.cpp'))) {
  fs.cpSync(process.env.LLAMA_DIR, path.join(cppDir, 'llama.cpp'), { recursive: true });
}

step('Réglages Gradle');
const gradlePath = path.join(appDir, 'build.gradle');
let gradle = read(gradlePath);
if (!gradle.includes(MARK)) {
  gradle = gradle.replace(/defaultConfig\s*\{/, (m) => `${m}
        ${MARK} : moteur natif, uniquement pour les téléphones 64 bits (ARM)
        ndk { abiFilters 'arm64-v8a' }
        externalNativeBuild {
            cmake {
                arguments '-DCMAKE_BUILD_TYPE=Release', '-DANDROID_STL=c++_shared'
            }
        }`);
  gradle = gradle.replace(/android\s*\{/, (m) => `${m}
    ${MARK}
    externalNativeBuild {
        cmake {
            path "src/main/cpp/CMakeLists.txt"
            version "3.22.1"
        }
    }
    packaging {
        jniLibs { useLegacyPackaging = true }
    }`);
  write(gradlePath, gradle);
}

// Signature « release » : utilise signature/keystore.properties s'il existe
// (créé par build-apk.bat ou par GitHub Actions). Sinon l'APK release n'est pas signé.
const SIGN = '// IA-LOCALE-SIGN';
gradle = read(gradlePath);
if (!gradle.includes(SIGN)) {
  gradle = gradle.replace(/android\s*\{/, (m) => `${SIGN}
def iaKsFile = rootProject.file('../signature/keystore.properties')
def iaKs = new Properties()
if (iaKsFile.exists()) { iaKsFile.withInputStream { iaKs.load(it) } }

${m}
    ${SIGN}
    signingConfigs {
        release {
            if (iaKsFile.exists()) {
                storeFile rootProject.file('../signature/' + iaKs['storeFile'])
                storePassword iaKs['storePassword']
                keyAlias iaKs['keyAlias']
                keyPassword iaKs['keyPassword']
            }
        }
    }
    buildTypes {
        release {
            if (iaKsFile.exists()) { signingConfig signingConfigs.release }
        }
    }`);
  write(gradlePath, gradle);
}

// Version du NDK figée (celle de l'exemple Android de llama.cpp) : build-apk.sh
// l'installe automatiquement, Android Studio aussi.
const NDK = '// IA-LOCALE-NDK';
gradle = read(gradlePath);
if (!gradle.includes(NDK)) {
  gradle = gradle.replace(/^android\s*\{/m, (m) => `${m}\n    ${NDK}\n    ndkVersion "29.0.13113456"`);
  write(gradlePath, gradle);
}

// minSdk 28 (Android 9) minimum pour llama.cpp
const varsPath = path.join(android, 'variables.gradle');
if (fs.existsSync(varsPath)) {
  let vars = read(varsPath);
  vars = vars.replace(/minSdkVersion\s*=\s*(\d+)/, (m, v) => (parseInt(v, 10) < 28 ? 'minSdkVersion = 28' : m));
  write(varsPath, vars);
}

step('Manifeste Android');
const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
let manifest = read(manifestPath);
if (!manifest.includes('usesCleartextTraffic')) {
  // autorise http:// vers le PC (Ollama)
  manifest = manifest.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
}
if (!manifest.includes('android.permission.WAKE_LOCK')) {
  manifest = manifest.replace('</manifest>', '    <uses-permission android:name="android.permission.WAKE_LOCK" />\n</manifest>');
}
// Serveur local (127.0.0.1:11434) pour les autres applis : service de premier plan
for (const perm of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_SPECIAL_USE', 'POST_NOTIFICATIONS']) {
  if (!manifest.includes(`android.permission.${perm}"`)) {
    manifest = manifest.replace('</manifest>', `    <uses-permission android:name="android.permission.${perm}" />\n</manifest>`);
  }
}
if (!manifest.includes('.ApiService')) {
  manifest = manifest.replace('</application>', `        <service
            android:name=".ApiService"
            android:exported="false"
            android:foregroundServiceType="specialUse">
            <property
                android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="Serveur IA local (127.0.0.1) pour les autres applis du téléphone" />
        </service>
    </application>`);
}
write(manifestPath, manifest);

step('Icône');
const icon = path.join(root, 'build', 'icon.png');
const resDir = path.join(mainDir, 'res');
if (fs.existsSync(icon) && fs.existsSync(resDir)) {
  for (const d of fs.readdirSync(resDir)) {
    const dir = path.join(resDir, d);
    if (d === 'mipmap-anydpi-v26') {
      for (const f of fs.readdirSync(dir)) if (f.startsWith('ic_launcher')) fs.rmSync(path.join(dir, f));
      continue;
    }
    if (!d.startsWith('mipmap-')) continue;
    for (const f of ['ic_launcher.png', 'ic_launcher_round.png']) {
      if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(icon, path.join(dir, f));
    }
  }
}

step('Synchronisation Capacitor');
run('npx cap sync android');

console.log('\n✔ Projet Android prêt. Pour compiler l’APK :');
console.log('   cd android && ./gradlew assembleDebug   (Windows : gradlew.bat assembleDebug)');
console.log('   ou ouvre-le dans Android Studio : npx cap open android');
