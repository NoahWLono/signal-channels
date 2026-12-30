@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0"
if not exist "App\main.js" (
  echo Launch this file in the extracted Desktop directory.
  exit /b 1
)
set "arch=x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "arch=arm64"
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "arch=arm64"
set "archive=Runtimes\electron-v45.8.0-win32-%arch%.zip"
set "digest=5fb3a836730c6252f53240e0ba40d0d4bfad652760e8c2975331f4d3329aa025"
if "%arch%"=="arm64" set "digest=239f7862a76788d64ea69d36599cd85abf0da0b50861b1d251b98b25cd187e25"
if not exist "%archive%" (
  echo Use the full review archive or supply Electron 45.8.0 for the App directory.
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_DISABLE_SANDBOX="
set "NODE_OPTIONS="
set "work=%TEMP%\channels-electron-%RANDOM%-%RANDOM%"
powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop';$zip=$env:archive;if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $env:digest){throw 'Invalid Electron checksum'};New-Item -ItemType Directory -Path $env:work | Out-Null;Expand-Archive -LiteralPath $zip -DestinationPath $env:work"
if errorlevel 1 exit /b 1
start "" /wait "%work%\electron.exe" "%CD%\App"
set "result=%ERRORLEVEL%"
powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Remove-Item -Recurse -LiteralPath $env:work"
exit /b %result%
