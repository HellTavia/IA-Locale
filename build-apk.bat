@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title IA Locale - compilation de l'APK signe

echo ==============================================
echo   IA Locale : compilation de l'APK signe
echo ==============================================

rem --- Node.js ---
where node >nul 2>nul || goto :nonode

rem --- JDK 21 : JAVA_HOME, celui de Mes Heures, ou celui d'Android Studio ---
set "JDK="
if defined JAVA_HOME if exist "%JAVA_HOME%\bin\keytool.exe" set "JDK=%JAVA_HOME%"
for /d %%D in ("%LOCALAPPDATA%\MesHeures\jdk21" "%LOCALAPPDATA%\MesHeures\jdk21\*" "%LOCALAPPDATA%\IALocale\jdk21" "%LOCALAPPDATA%\IALocale\jdk21\*") do if not defined JDK if exist "%%~D\bin\keytool.exe" set "JDK=%%~D"
for %%D in ("%ProgramFiles%\Android\Android Studio\jbr" "%LOCALAPPDATA%\Programs\Android Studio\jbr") do if not defined JDK if exist "%%~D\bin\keytool.exe" set "JDK=%%~D"
if not defined JDK goto :nojdk
set "JAVA_HOME=%JDK%"
set "PATH=%JDK%\bin;%PATH%"
echo JDK : %JDK%

rem --- Dependances ---
if exist "node_modules\@capacitor\core" goto :deps_ok
echo.
echo [1/5] Installation des dependances (une seule fois)...
call npm install || goto :err
:deps_ok

echo.
echo [2/5] Interface + projet Android...
call npm run android:prepare || goto :err

rem --- SDK Android ---
if exist "android\local.properties" goto :sdk_ok
if not defined ANDROID_HOME if defined ANDROID_SDK_ROOT set "ANDROID_HOME=%ANDROID_SDK_ROOT%"
for %%P in ("%LOCALAPPDATA%\Android\Sdk" "C:\Android\Sdk" "D:\Android\Sdk" "E:\Android\Sdk" "F:\Android\Sdk" "G:\Android\Sdk" "D:\AndroidSDK" "C:\AndroidSDK") do if not defined ANDROID_HOME if exist "%%~P\platform-tools" set "ANDROID_HOME=%%~P"
if defined ANDROID_HOME goto :writesdk
echo.
echo SDK Android introuvable.
echo Astuce : copie le fichier android\local.properties de NutriMaison ou Mes Heures
echo dans le dossier android\ de ce projet, puis relance ce script.
:asksdk
set "ANDROID_HOME="
set /p "ANDROID_HOME=Sinon colle ici le chemin du SDK puis Entree : "
if not defined ANDROID_HOME goto :err
set "ANDROID_HOME=%ANDROID_HOME:"=%"
if exist "%ANDROID_HOME%\platforms" goto :writesdk
if exist "%ANDROID_HOME%\platform-tools" goto :writesdk
echo Ce dossier ne contient pas de SDK Android.
goto :asksdk
:writesdk
set "SDKP=%ANDROID_HOME:\=/%"
> "android\local.properties" echo sdk.dir=%SDKP%
echo SDK Android : %SDKP%
:sdk_ok

rem --- Cle de signature : creee une seule fois, a GARDER PRECIEUSEMENT ---
echo.
echo [3/5] Cle de signature...
if exist "signature\keystore.properties" goto :key_ok
if not exist "signature" mkdir "signature"
for /f "usebackq" %%p in (`powershell -NoProfile -Command "[guid]::NewGuid().ToString('N')"`) do set "KSPASS=%%p"
if not defined KSPASS goto :err
keytool -genkeypair -v -storetype PKCS12 -keystore "signature\ialocale.jks" -alias ialocale -keyalg RSA -keysize 4096 -validity 10000 -storepass %KSPASS% -keypass %KSPASS% -dname "CN=fLO, OU=IA Locale, O=Perso, C=FR" || goto :err
> "signature\keystore.properties" (
  echo storeFile=ialocale.jks
  echo storePassword=%KSPASS%
  echo keyAlias=ialocale
  echo keyPassword=%KSPASS%
)
echo.
echo  Nouvelle cle creee dans le dossier "signature".
echo  SAUVEGARDE CE DOSSIER (cle USB, NAS...) : sans lui, impossible
echo  de publier une mise a jour qui s'installe par-dessus l'appli.
echo.
:key_ok
echo Cle : signature\ialocale.jks

echo.
echo [4/5] Compilation de l'APK release (la 1re fois : 10 a 20 min, llama.cpp compris)...
pushd android
call gradlew.bat assembleRelease
set ERR=%ERRORLEVEL%
popd
if not "%ERR%"=="0" goto :err

set "APK=android\app\build\outputs\apk\release\app-release.apk"
if not exist "%APK%" goto :unsigned
copy /y "%APK%" "IA-Locale.apk" >nul

echo.
echo [5/5] Verification de la signature...
set "APKSIGNER="
set "SDKP="
for /f "tokens=1,* delims==" %%A in ('findstr /b "sdk.dir" "android\local.properties"') do set "SDKP=%%B"
if not defined SDKP goto :nosigner
rem local.properties d'Android Studio : C\:\\Users\\... -> C:\Users\...
set "SDKP=%SDKP:\:=:%"
set "SDKP=%SDKP:\\=\%"
set "SDKP=%SDKP:/=\%"
for /f "delims=" %%B in ('dir /b /ad /o-n "%SDKP%\build-tools" 2^>nul') do if not defined APKSIGNER if exist "%SDKP%\build-tools\%%B\apksigner.bat" set "APKSIGNER=%SDKP%\build-tools\%%B\apksigner.bat"
:nosigner
if defined APKSIGNER (
  call "%APKSIGNER%" verify --print-certs "IA-Locale.apk" | findstr /c:"Signer #1 certificate DN"
) else (
  echo apksigner introuvable, verification sautee.
)

echo.
echo Termine : IA-Locale.apk (signe) est dans ce dossier.
pause
exit /b 0

:unsigned
echo.
echo L'APK release n'a pas ete trouve (ou n'est pas signe).
echo Verifie que signature\keystore.properties existe, puis relance.
pause
exit /b 1

:nonode
echo Node.js introuvable. Installe Node 22 depuis https://nodejs.org puis relance.
pause
exit /b 1

:nojdk
echo.
echo Pas de JDK 21 trouve.
echo Telecharge https://aka.ms/download-jdk/microsoft-jdk-21-windows-x64.zip
echo et decompresse-le dans %LOCALAPPDATA%\IALocale\jdk21 puis relance ce script.
pause
exit /b 1

:err
echo.
echo La compilation a echoue. Lis le message au-dessus.
echo - "NDK not configured" ou "CMake 3.22.1 not found" : ouvre le SDK Manager
echo   (Android Studio, ou sdkmanager) et installe "NDK (Side by side)" et "CMake 3.22.1".
echo - "SDK location not found" : supprime android\local.properties et relance.
pause
exit /b 1
