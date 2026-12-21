@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0src-tauri\target\release\quickdrop.exe" (
    start "" "%~dp0src-tauri\target\release\quickdrop.exe"
    exit /b 0
)

echo Starte QuickDrop im Dev-Modus (Vite + Tauri)...
npm run tauri dev
