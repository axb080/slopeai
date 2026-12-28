@echo off
setlocal
title WorldDrive 3D - Deploy to axb080/slopeai

cd /d "%~dp0"

echo ============================================================================
echo   WorldDrive 3D (Fiat Punto IL 04 DOE) - Push to axb080/slopeai
echo   Serverless WebRTC P2P Multiplayer on GitHub Pages
echo ============================================================================
echo.

where git >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Git is not installed or not in PATH.
    echo Download Git from https://git-scm.com/download/win
    pause
    exit /b 1
)

if not exist ".git" (
    echo [1/4] Initializing local git repository on branch main...
    git init -b main
) else (
    echo [1/4] Existing git repository detected.
)

git config user.name >nul 2>&1
if errorlevel 1 git config user.name "axb080"
git config user.email >nul 2>&1
if errorlevel 1 git config user.email "axb080@users.noreply.github.com"

echo [2/4] Staging and committing project files...
git add -A
git commit -m "WorldDrive 3D: Fiat Punto (IL 04 DOE) Update" >nul 2>&1

git remote get-url origin >nul 2>&1
if errorlevel 1 (
    git remote add origin https://github.com/axb080/slopeai.git
)

echo [3/4] Pushing to https://github.com/axb080/slopeai.git ...
git branch -M main
git push -u origin main
if errorlevel 1 (
    echo.
    echo [ERROR] Push failed. Make sure you are signed in to GitHub.
    pause
    exit /b 1
)

echo.
echo [4/4] Done! GitHub Pages settings:
echo   1. Make sure repo is Public (if on GitHub Free)
echo   2. Open https://github.com/axb080/slopeai/settings/pages
echo   3. Set Build and deployment Source = "GitHub Actions"
echo   4. Live URL: https://axb080.github.io/slopeai/
echo   5. Friends link: https://axb080.github.io/slopeai/?room=fetesti-doe
echo.
pause
