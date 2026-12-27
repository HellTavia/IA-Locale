# IA Locale

Deux IA qui tournent chez toi, sans compte ni abonnement :

- **Chat** : un assistant pour discuter, comme ChatGPT.
- **Code** : un assistant de programmation, pour quand tu es hors ligne.

| | Windows / Linux | Android |
|---|---|---|
| Moteur | [Ollama](https://ollama.com) (utilise ta carte graphique) | llama.cpp intégré à l'appli |
| Modèle Chat conseillé | Qwen 3.5 9B (Qwen 3.5 2B avec une carte 4 Go) | Qwen 3.5 4B |
| Modèle Code conseillé | Qwen 2.5 Coder 14B (7B avec 8 Go, 3B avec 4 Go) | Qwen 2.5 Coder 3B |
| Hors ligne | oui | oui |

Sur Android, l'appli utilise **le PC quand il est joignable** (à la maison ou via ton VPN) et bascule toute seule sur **le téléphone** sinon. Le badge en haut à droite indique où tourne le modèle.

Les conversations restent sur tes appareils : aucun service en ligne ne les reçoit.

## Pourquoi cette appli

Les assistants en ligne demandent un compte, souvent un abonnement, et une
connexion. IA Locale répond à deux besoins : **continuer à coder avec une aide
quand il n'y a pas d'Internet**, et **discuter avec une IA sans envoyer ses
conversations à une entreprise**. D'où deux modes séparés, avec chacun son modèle
et ses consignes, et une même interface sur l'ordinateur et le téléphone.

## Comment ça marche

```
                 ┌─ PC joignable ? ── oui → Ollama sur le PC (carte graphique)
Ta question ─────┤
                 └─ non ───────────────→ llama.cpp dans le téléphone
```

1. **Sur l'ordinateur**, l'interface parle à **Ollama**, qui charge le modèle dans
   la carte graphique, et dans la RAM si le modèle est trop gros.
2. **Sur le téléphone**, le mode Auto essaie d'abord le PC à travers le Wi-Fi ou un
   VPN. S'il ne répond pas, le modèle téléchargé sur le téléphone prend le relais
   avec **llama.cpp**, sans réseau.
3. Internet ne sert qu'à télécharger les modèles, une seule fois.
4. Les fichiers joints (PDF, Word, code) sont lus sur l'appareil, puis ajoutés au
   message.

---

## 1. Obtenir les applis

### Le plus simple : laisser GitHub compiler

1. Crée un dépôt GitHub (privé si tu veux) et envoies-y ce dossier.
2. Onglet **Actions** → « Compiler IA Locale » → **Run workflow**.
3. Au bout d'environ 15 minutes, télécharge les artefacts en bas de la page :
   - `IA-Locale-Windows` : l'installeur et une version portable (.exe)
   - `IA-Locale-Linux` : un `.AppImage` (toutes distributions) et un `.deb` (Debian, Ubuntu, Mint…)
   - `IA-Locale-Android` : `IA-Locale.apk`

Si tu crées une étiquette `v1.0.0` (`git tag v1.0.0 && git push --tags`), les fichiers sont aussi publiés dans une *Release*.

Pour que GitHub fabrique un APK **signé avec ta clé** (voir plus bas), ajoute deux secrets dans *Settings → Secrets and variables → Actions* :
- `KEYSTORE_BASE64` : le contenu de `signature/ialocale.jks` encodé en base64.
  - Sous Linux : `base64 -w0 signature/ialocale.jks`
  - Sous Windows : `certutil -encodehex -f signature\ialocale.jks cle.txt 0x40000001`, puis colle le contenu de `cle.txt`.
- `KEYSTORE_PASSWORD` : le mot de passe écrit dans `signature\keystore.properties`.

Sans ces secrets, GitHub fabrique un APK de test (debug).

### Ou compiler l'APK sous Linux sans SDK, sans Gradle et sans npm

`build-apk-sans-sdk.sh` fabrique l'APK signé sans Android Studio, sans SDK ni NDK Android, sans Gradle et sans npm. Tout est récupéré sur GitHub puis compilé sur place :

- les en-têtes et bibliothèques d'Android, à partir de bionic (AOSP) ;
- libc++ et compiler-rt pour arm64 (LLVM 18) ;
- llama.cpp ;
- l'outil dx (Java → DEX) et aapt2.

La signature APK v2 est faite par `android-sans-sdk/apk_tools.py`.

```bash
sudo apt install git clang-18 lld-18 llvm-18 cmake make openjdk-21-jdk python3-cryptography
./build-apk-sans-sdk.sh
```

La première fois, compte 20 à 30 minutes. Les fois suivantes, 1 à 2 minutes. Le résultat est `IA-Locale-<version>.apk`, à côté du script. La clé de signature est la même que pour les autres scripts : le dossier `signature/`.

Dans cette version, Capacitor est remplacé par une petite coque Android maison (`android-sans-sdk/java`). L'interface et le moteur llama.cpp, eux, ne changent pas. Elle demande **Android 10 ou plus récent**, sur un téléphone arm64.

### Ou compiler l'APK signé sous Linux, sans Android Studio

Il faut seulement Node.js 20 ou plus, `unzip` et `curl` (ou `wget`). Ensuite :

```bash
chmod +x build-apk.sh
./build-apk.sh            # APK signé (release)
./build-apk.sh --debug    # APK de test
```

La première fois, le script télécharge ce qui manque dans `~/.local/share/ia-locale-build`, sans `sudo` : le JDK 21 (Temurin), les outils Android en ligne de commande, le SDK, le NDK et CMake (environ 3 Go). Si tu as déjà un SDK (`ANDROID_HOME` ou `~/Android/Sdk`), il le réutilise. Ensuite il crée ta clé, compile et vérifie la signature, comme sous Windows.

Pour installer directement sur le téléphone branché en USB (débogage USB activé) :

```bash
~/.local/share/ia-locale-build/android-sdk/platform-tools/adb install -r IA-Locale.apk
```

Seuls les PC Linux x86_64 sont pris en charge : Google ne publie pas le NDK pour Linux ARM.

### Ou compiler l'APK signé sous Windows, sans Android Studio

Double-clique sur **`build-apk.bat`**. Il :
1. trouve Node.js, le JDK 21 (il réutilise celui déjà installé) et le SDK Android ;
2. construit l'interface et le projet Android ;
3. **crée ta clé de signature** la première fois (dans le dossier `signature`) ;
4. compile l'APK **release** signé, puis vérifie la signature ;
5. dépose `IA-Locale.apk` à côté du script.

La première compilation prend 10 à 20 minutes, car llama.cpp est compilé. Les suivantes sont bien plus rapides.

> ⚠️ **Sauvegarde le dossier `signature`** (clé USB, NAS…). Android n'accepte une mise à jour que si elle est signée avec la même clé. Si tu la perds, il faudra désinstaller l'appli (et ses modèles téléchargés) pour installer la nouvelle version. Ne mets jamais ce dossier sur GitHub : le `.gitignore` l'exclut déjà.

Si tu avais déjà installé une version de test (debug), désinstalle-la une fois avant d'installer la version signée : les deux clés sont différentes.

Le NDK et CMake 3.22.1 sont nécessaires pour llama.cpp. Gradle les installe normalement tout seul. Sinon : `sdkmanager "ndk;29.0.13113456" "cmake;3.22.1"` (dans `cmdline-tools\latest\bin` du SDK).

### Appli de bureau, en ligne de commande

Il faut Node.js 22.

```bash
npm install
npm run win:start     # ou linux:start : lancer directement
npm run win:dist      # installeur Windows (dans release/)
npm run linux:dist    # AppImage + .deb (dans release/), à lancer depuis Linux
```

---

## 2. Installer sur le PC (Windows)

### Le plus simple : version sans installation

Prends `IA-Locale-<version>-Windows.zip` (ou fabrique-la avec `python3 scripts/build-web.py IA-Locale-Windows/app` puis copie le contenu de `windows/` à côté). Ensuite :
1. Décompresse le zip.
2. Installe Ollama.
3. Double-clique sur **`IA-Locale.bat`**.

Le script démarre Ollama, puis sert l'interface sur `http://localhost:8765` et l'ouvre dans une fenêtre Edge à part. Tout s'arrête quand tu fermes cette fenêtre. Il n'y a ni npm ni Electron à installer. Pour un raccourci sur le bureau : `Creer-raccourci-bureau.bat`.

### Ou l'appli Electron (.exe)


1. Installe **Ollama** : https://ollama.com/download/windows
2. Installe et ouvre **IA Locale**. Si Windows affiche « Windows a protégé votre ordinateur », clique sur *Informations complémentaires* → *Exécuter quand même* (l'appli n'est pas signée).
3. Ouvre les **Réglages** (roue dentée) et clique sur **Télécharger** pour :
   - **Qwen 3.5 9B** (Chat, 6,6 Go)
   - **Qwen 2.5 Coder 14B** (Code, 9 Go)

C'est prêt. Avec une carte graphique de 12 Go (RTX 3060 par exemple), chacun de ces deux modèles tient entièrement dans la carte graphique : les réponses s'affichent plus vite que tu ne peux les lire.

> **Qwen 3.6 35B** est nettement plus fort pour le code, mais il fait 23 Go : il ne tient pas en entier dans la carte graphique et utilise la RAM en complément. Il faut au moins 32 Go de RAM, et il sera plus lent.

### Gros modèles MoE (PC avec beaucoup de RAM)

Les réglages proposent une section « Gros modèles MoE » : Qwen3 Coder 30B, Qwen 3.6 35B, gpt-oss 20B et 120B. Ces modèles contiennent beaucoup d'« experts », mais n'en utilisent que quelques-uns pour chaque mot. Ils demandent donc beaucoup de mémoire, en additionnant RAM et VRAM, mais peu de calcul. Comme ils débordent de la carte graphique, une partie tourne sur le processeur.

Sous chaque réponse, IA Locale affiche la répartition, par exemple « 15 % GPU / 85 % CPU ». Le premier message après le lancement peut prendre une à trois minutes, le temps de charger le modèle en mémoire.

### Mettre les modèles sur un autre disque

1. Quitte Ollama : clic droit sur l'icône du lama, puis *Quit Ollama*.
2. Déplace le dossier `%USERPROFILE%\.ollama\models`, par exemple vers `D:\Ollama\models` :
   ```bat
   robocopy "%USERPROFILE%\.ollama\models" "D:\Ollama\models" /E /MOVE
   setx OLLAMA_MODELS "D:\Ollama\models"
   ```
3. Relance Ollama depuis le menu Démarrer, puis vérifie avec `ollama list`.

### Rendre le PC accessible au téléphone

Par défaut, Ollama n'accepte que les connexions venant du PC lui-même. Pour que le téléphone puisse l'utiliser, ouvre un **Invite de commandes en administrateur** et tape :

```bat
setx OLLAMA_HOST 0.0.0.0
netsh advfirewall firewall add rule name="Ollama" dir=in action=allow protocol=TCP localport=11434
```

Puis quitte Ollama (icône près de l'horloge → *Quit Ollama*) et relance-le.

Pour connaître l'adresse du PC : `ipconfig` → ligne « Adresse IPv4 » (par exemple `192.168.1.20`).

---

## 2 bis. Installer sur un PC Linux

1. Installe **Ollama** (il démarre tout seul en service) :
   ```bash
   curl -fsSL https://ollama.com/install.sh | sh
   ```
   Le script détecte les cartes NVIDIA. Il faut que le pilote NVIDIA propriétaire soit installé ; vérifie avec `nvidia-smi`.
2. Installe **IA Locale** :
   - **.deb** (Debian, Ubuntu, Mint…) : `sudo apt install ./IA-Locale-1.0.0-amd64.deb`, puis lance-la depuis le menu des applications.
   - **AppImage** (toutes les distributions) : `chmod +x IA-Locale-*.AppImage`, puis double-clique dessus. Sur Ubuntu 22.04 et plus récent, il faut d'abord `sudo apt install libfuse2` (ou `libfuse2t64` sur Ubuntu 24.04).
3. Dans les **Réglages**, télécharge les modèles comme sous Windows.

### Rendre le PC Linux accessible au téléphone

```bash
sudo systemctl edit ollama
```

Ajoute ces deux lignes dans la zone indiquée, puis enregistre :

```ini
[Service]
Environment="OLLAMA_HOST=0.0.0.0"
```

Ensuite :

```bash
sudo systemctl restart ollama
sudo ufw allow 11434/tcp    # seulement si le pare-feu ufw est actif
ip -4 addr                  # adresse du PC (ex. 192.168.1.20)
```

Si le service Ollama est arrêté, le bouton *Démarrer Ollama* de l'appli lance `ollama serve` avec ton compte. Les modèles ne sont alors pas au même endroit que ceux du service : préfère `sudo systemctl start ollama`.

---

## 3. Installer sur le téléphone (Android)

1. Copie `IA-Locale.apk` sur le téléphone et installe-le (autorise l'installation depuis cette source si Android le demande).
2. Ouvre les **Réglages** :
   - **Ordinateur** : mets l'adresse du PC, par exemple `192.168.1.20` (le port `:11434` est ajouté tout seul), puis **Tester**.
   - **Téléphone** : télécharge **Qwen 3.5 4B** (Chat) et **Qwen 2.5 Coder 3B** (Code). Ça prend environ 5 Go en tout ; fais-le en Wi-Fi et garde l'appli ouverte. Si le téléchargement est coupé, relance-le : il reprend où il s'était arrêté.
3. **Où faire tourner l'IA** :
   - **Auto** (conseillé) : le PC s'il répond, sinon le téléphone.
   - **Toujours le PC** ou **Toujours le téléphone**.

Dehors, connecte d'abord ton VPN maison : l'appli joindra le PC à la même adresse qu'à la maison.

Sur le Pixel 7, compte environ 6 à 10 jetons par seconde avec les modèles 3–4B (à peu près la vitesse de lecture), et quelques secondes d'attente avant le début de chaque réponse. Pour un téléphone avec 4 Go de RAM, prends **Qwen 3.5 2B**.

Tu peux aussi ajouter n'importe quel modèle **GGUF** avec son lien direct Hugging Face (`…/resolve/main/…gguf`).

### Partager le modèle avec les autres applis (ex. Mon Budget)

Dans les **Réglages → Partager avec les autres applis**, coche **Activer le serveur local**. IA Locale ouvre alors sur le téléphone un petit serveur compatible Ollama, à l'adresse `http://127.0.0.1:11434`, qui utilise le **modèle Chat** choisi pour le téléphone. Les autres applis s'en servent comme d'Ollama sur le PC, sans retélécharger de modèle.

- Il n'est joignable **que depuis le téléphone** (127.0.0.1), pas depuis le réseau.
- Une notification « serveur local actif » reste affichée tant qu'il tourne (Android l'exige pour qu'il continue en arrière-plan). Le bouton **Arrêter** de la notification le coupe.
- Il redémarre tout seul à l'ouverture d'IA Locale si la case est cochée.
- Les générations de l'appli et du serveur passent par la même file : jamais deux en même temps.
- API prise en charge : `GET /api/tags`, `POST /api/chat`, `POST /api/generate` (avec `stream`, `format: "json"`, `options.temperature`, `options.num_ctx`, `options.num_predict`).

---

## 4. Joindre des fichiers

Pour joindre un fichier, tu as trois possibilités :
- le **trombone** à gauche de la zone de texte ;
- le glisser-déposer dans la fenêtre ;
- **Ctrl+V** d'un fichier.

Formats lus, entièrement sur l'appareil :
- **texte et code**, en UTF-8 ou en encodage Windows ;
- **CSV, JSON, logs** ;
- **PDF avec du texte**, grâce à pdf.js. Les PDF scannés ne sont pas lus : il faudrait une reconnaissance de caractères ;
- **Word (.docx)** et **OpenDocument (.odt)** ;
- **images**, avec un modèle Ollama qui comprend les images (Qwen 3.5) sur le PC.

Le contenu est ajouté au message envoyé au modèle. Si un fichier dépasse la mémoire du modèle (le contexte), il est tronqué et l'appli te prévient : augmente alors le contexte dans les réglages. Les images ne sont pas gardées après un redémarrage de l'appli.

## 4 bis. Conseils

- **Réfléchir avant de répondre** (réglages) : Qwen 3.5 peut raisonner avant de répondre. C'est plus juste, surtout pour les problèmes compliqués, mais nettement plus lent, surtout sur le téléphone.
- **Mémoire de conversation (contexte)** : quantité de texte dont le modèle se souvient. Quand la conversation dépasse, les plus vieux messages sont oubliés. Sur le téléphone, 4096 est un bon compromis ; 8192 demande plus de RAM.
- **Consignes** : chaque mode a ses propres consignes, modifiables dans les réglages.
- Sur ordinateur : **Entrée** envoie, **Maj + Entrée** va à la ligne.

---

## 5. En cas de problème

| Symptôme | Solution |
|---|---|
| « Ollama injoignable » sur le PC | Lance Ollama, ou clique sur *Démarrer Ollama* dans les réglages. |
| Le téléphone ne trouve pas le PC | Vérifie `OLLAMA_HOST`, le pare-feu, l'adresse IP et le VPN. Teste `http://IP-DU-PC:11434` dans le navigateur du téléphone : il doit afficher « Ollama is running ». |
| Le PC répond mais le téléphone affiche une erreur 403 | Windows : ajoute `setx OLLAMA_ORIGINS *`. Linux : ajoute `Environment="OLLAMA_ORIGINS=*"` dans `systemctl edit ollama`. Puis relance Ollama. |
| L'AppImage ne démarre pas | Installe `libfuse2` (ou `libfuse2t64`), ou utilise le `.deb`. |
| `build-apk.sh` : « Permission denied » | `chmod +x build-apk.sh`, ou lance-le avec `bash build-apk.sh`. |
| « Pas assez de mémoire » sur le téléphone | Choisis un contexte plus petit ou un modèle plus léger (2B). |
| Réponses lentes sur le téléphone | Désactive « réfléchir », ferme les autres applis, ou utilise le PC. |

---

## Organisation du code

```
index.html, src/           interface commune (Vite, sans framework)
  src/engines/ollama.js    client Ollama (PC)
  src/engines/device.js    moteur du téléphone (plugin natif)
  src/models.js            catalogue des modèles et réglages par défaut
electron/                  appli Windows / Linux
android-native/            code natif Android
  cpp/llama_jni.cpp        pont JNI vers llama.cpp (version b12359)
  java/LocalLlmPlugin.java plugin Capacitor : téléchargement, chargement, génération
  java/LlmEngine.java      moteur partagé (une génération à la fois)
  java/LocalApiServer.java serveur local compatible Ollama (127.0.0.1:11434)
  java/ApiService.java     service de premier plan qui garde le serveur actif
  java/MiniJson.java       lecteur/écrivain JSON minimal pour le serveur
scripts/prepare-android.mjs  crée et configure le projet Android
build-apk-sans-sdk.sh       APK signé sans SDK, NDK, Gradle ni npm (Linux)
android-sans-sdk/          coque Android sans Capacitor + outils (stubs, signature v2)
build-apk.sh / build-apk.bat  APK signé sans Android Studio (Linux / Windows)
.github/workflows/build.yml  compilation automatique (APK, EXE, AppImage, .deb)
```

Licence : GPL-3.0-or-later (voir [LICENSE](LICENSE)). llama.cpp est sous licence MIT ; les modèles Qwen sont sous licence Apache 2.0.
