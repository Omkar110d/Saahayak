@echo off
setlocal enabledelayedexpansion
title Saahayak - System Launcher

echo =========================================================
echo       Saahayak - Agentic AI Grievance System Launcher
echo =========================================================
echo.

REM Detect Python (prefer local venv if present, else system python)
set "PYTHON_EXE=python"
if exist "%~dp0backend\.venv\Scripts\python.exe" set "PYTHON_EXE=%~dp0backend\.venv\Scripts\python.exe"
if exist "%~dp0.venv\Scripts\python.exe" set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
echo [OK] Python executable: %PYTHON_EXE%

REM Ensure root Node dependencies (Nodemailer) exist
if not exist "%~dp0node_modules" (
    echo [SETUP] Installing root Node dependencies ^(Nodemailer^)...
    call npm --prefix "%~dp0." install
)

REM Ensure Frontend dependencies exist
if not exist "%~dp0frontend\node_modules" (
    echo [SETUP] Installing frontend dependencies...
    call npm --prefix "%~dp0frontend" install
)

REM Seed SQLite database on first run if missing
if not exist "%~dp0backend\grievances.db" (
    echo [SETUP] Seeding SQLite database and FAISS index...
    "%PYTHON_EXE%" "%~dp0backend\app\seed.py"
)

echo.

REM 1. Check and start FastAPI Backend on Port 8000
netstat -ano | findstr /C:":8000 " | findstr /I "LISTENING" >nul
if %errorlevel% neq 0 (
    echo [1/2] Starting FastAPI Backend on Port 8000...
    start "Saahayak Backend" /D "%~dp0" cmd /k "%PYTHON_EXE% -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000"
    echo [WAIT] Waiting for FastAPI Backend health check before starting Vite...
    powershell -NoProfile -Command "$d=(Get-Date).AddSeconds(60); while((Get-Date)-lt $d){ try{ $r=Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/health' -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop; if($r.StatusCode -eq 200){ exit 0 } }catch{}; Start-Sleep -Milliseconds 500 }; exit 0"
) else (
    echo [1/2] FastAPI Backend is already active on Port 8000.
)

REM 2. Check and start React Frontend on Port 5173
netstat -ano | findstr /C:":5173 " | findstr /I "LISTENING" >nul
if %errorlevel% neq 0 (
    echo [2/2] Starting React Frontend on Port 5173...
    start "Saahayak Frontend" /D "%~dp0" cmd /k "npm run frontend"
) else (
    echo [2/2] React Frontend UI is already active on Port 5173.
)

echo.
echo =========================================================
echo All Saahayak Services Launched!
echo   Frontend Web UI : http://localhost:5173/
echo   Backend API     : http://127.0.0.1:8000/
echo   API Docs        : http://127.0.0.1:8000/docs
echo   Health Check    : http://127.0.0.1:8000/api/health
echo   Stop All        : stop.bat
echo =========================================================
echo.
ping -n 3 127.0.0.1 >nul
