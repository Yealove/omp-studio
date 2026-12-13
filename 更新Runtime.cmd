@echo off
setlocal EnableExtensions
chcp 65001 >nul
title OMP Studio - Update Runtime
cd /d "%~dp0"

set "SKIP_BUILD=0"
set "NO_LAUNCH=0"
:parse
if "%~1"=="" goto parsed
if /i "%~1"=="--skip-build" set "SKIP_BUILD=1"
if /i "%~1"=="--no-launch" set "NO_LAUNCH=1"
shift
goto parse
:parsed

echo.
echo ============================================================
echo  OMP Studio - local Runtime build + preview
echo ============================================================
echo  Repo   : %CD%
echo  Note   : close any running OMP Studio preview before launching.
if "%SKIP_BUILD%"=="1" (echo  Build  : reuse existing artifact) else (echo  Build  : rebuild Runtime)
if "%NO_LAUNCH%"=="1" (echo  Launch : build only) else (echo  Launch : start preview)
echo ============================================================
echo.

where node.exe >nul 2>nul
if errorlevel 1 goto :no_node
where npm.cmd >nul 2>nul
if errorlevel 1 goto :no_npm

set "BUN=%USERPROFILE%\.bun\bin\bun.exe"
if exist "%BUN%" set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
if not exist "%BUN%" (
  where bun.exe >nul 2>nul
  if errorlevel 1 goto :no_bun
  set "BUN=bun.exe"
)

set "ARCH="
for /f "delims=" %%a in ('node -p "process.arch"') do set "ARCH=%%a"
if not defined ARCH goto :fail

if "%SKIP_BUILD%"=="1" goto :after_build

echo [1/5] Applying Studio overlay...
call npm.cmd run omp:overlay:apply
if errorlevel 1 goto :fail

echo [2/5] Regenerating Runtime patches...
call npm.cmd run omp:patches:regen
if errorlevel 1 goto :fail

echo [3/5] Checking native addon...
set "NATIVE_ADDON=omp-patch\vendor\oh-my-pi\packages\natives\native\pi_natives.win32-%ARCH%.node"
if not exist "%NATIVE_ADDON%" (
  echo       Native addon missing; compiling with CARGO_BUILD_JOBS=1...
  set "CARGO_BUILD_JOBS=1"
  call npm.cmd run omp:build:natives
  if errorlevel 1 goto :fail
) else (
  echo       Stamping existing pi_natives.win32-%ARCH%.node with the current natives version...
  call "%BUN%" "omp-patch\vendor\oh-my-pi\scripts\stamp-native-version.ts" "%NATIVE_ADDON%"
  if errorlevel 1 goto :fail
)

echo [4/5] Building Runtime JS bundle...
call "%BUN%" --cwd=omp-patch/vendor/oh-my-pi/packages/coding-agent run build
if errorlevel 1 goto :fail

echo [5/5] Signing Runtime artifact with the local key...
call npm.cmd run omp:keys
if errorlevel 1 goto :fail
node.exe scripts\runtime-artifact.mjs
if errorlevel 1 goto :fail
goto :artifact

:after_build
echo [1/1] Reusing the existing Runtime artifact.

:artifact
set "RUNTIME_VERSION="
for /f "delims=" %%v in ('node -e "const s=require('./omp-patch/patches/series.json');const p=require('./omp-patch/vendor/oh-my-pi/packages/coding-agent/package.json');process.stdout.write(p.version+'-'+s.patchsetVersion)"') do set "RUNTIME_VERSION=%%v"
if not defined RUNTIME_VERSION goto :fail

set "ARTIFACT_DIR=%CD%\packages\runtime-installer\dist\artifacts\win32-%ARCH%\%RUNTIME_VERSION%"
if not exist "%ARTIFACT_DIR%\runtime-manifest.json" (
  echo [ERROR] Runtime artifact not found:
  echo         %ARTIFACT_DIR%
  goto :fail
)

set "KEY_DIR=%APPDATA%\omp-studio\keys"
if not exist "%KEY_DIR%\trusted-public.pem" goto :no_keys
set "OMP_RUNTIME_SIGNING_KEY_ID="
for /f "usebackq delims=" %%k in ("%KEY_DIR%\key-id.txt") do set "OMP_RUNTIME_SIGNING_KEY_ID=%%k"
if not defined OMP_RUNTIME_SIGNING_KEY_ID set "OMP_RUNTIME_SIGNING_KEY_ID=omp-studio-local"
set "OMP_RUNTIME_TRUSTED_PUBLIC_KEY=%KEY_DIR%\trusted-public.pem"
set "OMP_ARTIFACT_DIR=%ARTIFACT_DIR%"
set "OMP_STUDIO_TRANSCRIPT_TIMING=1"

rem Keep this local Runtime out of the production app's shared Runtime root.
set "OMP_PRODUCTION_PREVIEW_STATE=%CD%\.preview-runtime"

echo.
echo Runtime artifact ready:
echo   version : %RUNTIME_VERSION%
echo   path    : %ARTIFACT_DIR%
echo   key     : %OMP_RUNTIME_SIGNING_KEY_ID%
echo   root    : %OMP_PRODUCTION_PREVIEW_STATE%\runtimes
echo.

if "%NO_LAUNCH%"=="1" (
  echo Build only. Start preview later with:
  echo   set "OMP_ARTIFACT_DIR=%ARTIFACT_DIR%"
  echo   set "OMP_RUNTIME_TRUSTED_PUBLIC_KEY=%KEY_DIR%\trusted-public.pem"
  echo   set "OMP_RUNTIME_SIGNING_KEY_ID=%OMP_RUNTIME_SIGNING_KEY_ID%"
  echo   set "OMP_PRODUCTION_PREVIEW_STATE=%OMP_PRODUCTION_PREVIEW_STATE%"
  echo   preview.cmd
  echo.
  pause
  exit /b 0
)

echo Starting preview with the new Runtime...
echo Keep this window open; closing it stops the preview.
echo.
call preview.cmd
exit /b %errorlevel%

:no_node
echo [ERROR] Node.js was not found. Install Node.js 22 or newer.
goto :fail
:no_npm
echo [ERROR] npm was not found. Reinstall Node.js with npm enabled.
goto :fail
:no_bun
echo [ERROR] Bun was not found. Expected:
echo         %USERPROFILE%\.bun\bin\bun.exe
echo         or "bun" on PATH.
goto :fail
:no_keys
echo [ERROR] Local Runtime signing key not found in:
echo         %KEY_DIR%
echo         Run: npm run omp:keys
goto :fail
:fail
echo.
echo [FAILED] Runtime update did not finish. See the message above.
pause
exit /b 1
