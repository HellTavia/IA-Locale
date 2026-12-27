@echo off
rem IA Locale : lance l interface (et Ollama) sans rien installer.
cd /d "%~dp0"
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0serveur.ps1"
