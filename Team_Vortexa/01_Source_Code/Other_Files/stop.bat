@echo off
title Saahayak - Shutdown
echo =========================================================
echo       Stopping All Saahayak Services...
echo =========================================================
echo.

powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8000, 5173 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }; Write-Host '[OK] Ports 8000 and 5173 terminated.'"

echo.
echo All Saahayak servers (FastAPI Backend, React Frontend) have been stopped.
echo =========================================================
ping -n 3 127.0.0.1 >nul
