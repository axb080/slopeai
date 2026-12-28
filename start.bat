@echo off
setlocal
title WorldDrive 3D - Launcher

cd /d "%~dp0"

echo ============================================================================
echo   WorldDrive 3D - Fiat Punto (IL 04 DOE)
echo   100%% Free OpenStreetMap (OpenFreeMap + Overpass + Photon/Nominatim + DEM)
echo ============================================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Please install Node.js from https://nodejs.org/ and try again.
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [1/3] Installing dependencies...
    call npm.cmd install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
) else (
    echo [1/3] Dependencies already installed.
)

if not exist "public\draco" (
    echo [2/3] Copying local DRACO and KTX2 decoders...
    call npm.cmd run copy-decoders
) else (
    echo [2/3] Local decoders ready.
)

echo [3/3] Starting local dev server and opening browser...
echo Press Ctrl+C in this window to stop the server.
echo.
call npm.cmd run dev -- --open --bypass-lock

pause
