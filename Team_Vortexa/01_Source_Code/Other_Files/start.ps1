# PowerShell script to launch Saahayak FastAPI Backend and React Frontend in dedicated windows
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

Write-Host "Starting Saahayak Agentic Grievance System..." -ForegroundColor Green

# Resolve Python interpreter (prefer venv if present)
$pythonExe = "python"
if (Test-Path "$scriptDir\backend\.venv\Scripts\python.exe") {
    $pythonExe = "$scriptDir\backend\.venv\Scripts\python.exe"
} elseif (Test-Path "$scriptDir\.venv\Scripts\python.exe") {
    $pythonExe = "$scriptDir\.venv\Scripts\python.exe"
}
Write-Host "Using Python: $pythonExe" -ForegroundColor DarkGray

# Ensure Nodemailer root dependencies are installed
if (-not (Test-Path "$scriptDir\node_modules")) {
    Write-Host "Installing root Node dependencies (Nodemailer)..." -ForegroundColor Yellow
    Push-Location $scriptDir
    npm install
    Pop-Location
}

# Ensure Frontend dependencies are installed
if (-not (Test-Path "$scriptDir\frontend\node_modules")) {
    Write-Host "Installing frontend dependencies..." -ForegroundColor Yellow
    Push-Location "$scriptDir\frontend"
    npm install
    Pop-Location
}

# Seed database if missing on first run
if (-not (Test-Path "$scriptDir\backend\grievances.db")) {
    Write-Host "Seeding SQLite database and FAISS index..." -ForegroundColor Yellow
    & $pythonExe "$scriptDir\backend\app\seed.py"
}

# 1. Check Port 8000 (FastAPI Backend)
$port8000Active = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
if (-not $port8000Active) {
    Write-Host "Launching FastAPI Backend on Port 8000..." -ForegroundColor Cyan
    $backendCmd = "cd '$scriptDir'; & '$pythonExe' -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000"
    Start-Process powershell -ArgumentList "-NoExit", "-Command", $backendCmd

    Write-Host "Waiting for FastAPI Backend (/api/health) to come online before starting Vite..." -ForegroundColor DarkGray
    $deadline = (Get-Date).AddSeconds(60)
    $backendReady = $false
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8000/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -eq 200) {
                $backendReady = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if ($backendReady) {
        Write-Host "FastAPI Backend is healthy on Port 8000." -ForegroundColor Green
    } else {
        Write-Host "Backend still initializing after 60s; starting Frontend anyway (UI will auto-connect)." -ForegroundColor Yellow
    }
} else {
    Write-Host "FastAPI Backend is already active on Port 8000." -ForegroundColor Yellow
}

# 2. Check Port 5173 (React Frontend)
$port5173Active = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
if (-not $port5173Active) {
    Write-Host "Launching React Frontend UI on Port 5173..." -ForegroundColor Cyan
    $frontendCmd = "cd '$scriptDir'; npm run frontend"
    Start-Process powershell -ArgumentList "-NoExit", "-Command", $frontendCmd
} else {
    Write-Host "React Frontend UI is already active on Port 5173." -ForegroundColor Yellow
}

Write-Host "=========================================================" -ForegroundColor Green
Write-Host "Saahayak Services Are Launching!" -ForegroundColor Green
Write-Host "Frontend : http://localhost:5173/" -ForegroundColor Cyan
Write-Host "Backend  : http://127.0.0.1:8000/" -ForegroundColor Cyan
Write-Host "API Docs : http://127.0.0.1:8000/docs" -ForegroundColor Cyan
Write-Host "Stop All : .\stop.bat (or npm run stop)" -ForegroundColor Cyan
Write-Host "=========================================================" -ForegroundColor Green
