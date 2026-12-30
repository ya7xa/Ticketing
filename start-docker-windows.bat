@echo off
cd /d "%~dp0"
docker info >nul 2>nul
if errorlevel 1 (
  echo Install Docker Desktop from https://www.docker.com and start it first, then open this file again.
  pause
  exit /b 1
)
if not exist .env powershell -NoProfile -ExecutionPolicy Bypass -File scripts\new-env.ps1
docker compose up -d --build --wait
if errorlevel 1 goto failed
start http://localhost:3000
echo Running at http://localhost:3000. You can close this window.
pause
exit /b 0
:failed
echo Something went wrong. Run "docker compose logs" in this folder to see why.
pause
