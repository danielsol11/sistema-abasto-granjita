@echo off
cd /d "%~dp0"
title Granjita - Planeacion de sucursales
echo Abre http://127.0.0.1:4173 en tu navegador.
echo Conserva esta ventana abierta mientras uses la herramienta.
where node >nul 2>&1
if errorlevel 1 (
  "C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt\dependencies\node\bin\node.exe" server.mjs
) else (
  node server.mjs
)
pause
