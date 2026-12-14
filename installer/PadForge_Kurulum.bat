@echo off
chcp 65001 >nul
title PadForge Kurulum Sihirbazi
setlocal

echo ============================================================
echo   PadForge - Akilli Gamepad ve Makro Kurulum Sihirbazi
echo ============================================================
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0PadForge_Kurulum.ps1" %*
set EXITCODE=%ERRORLEVEL%

if not "%EXITCODE%"=="0" goto :failed
exit /b 0

:failed
echo.
echo [HATA] Kurulum sirasinda bir sorun olustu - Hata Kodu: %EXITCODE%
pause
exit /b %EXITCODE%
