@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "NODE_OPTIONS="
set "REQUIRE_EXISTING_LEDGER="
cd /d "%~dp0"
if not exist "Service\server.mjs" (
  echo Start this launcher from an extracted Channels handoff root.
  exit /b 1
)
set "arch=x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "arch=arm64"
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "arch=arm64"
set "archive=Runtimes\Node\node-v24.22.3-win-%arch%.zip"
set "digest=e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"
if "%arch%"=="arm64" set "digest=b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14"
set "runtime=node"
node -e "let [a,b]=process.versions.node.split('.').map(Number);process.exit(a===24&&b>=14?0:1)" >nul 2>&1
if errorlevel 1 (
  if not exist "%archive%" (
    echo Install Node 24.14 or later in the 24.x line or extract the full archive.
    exit /b 1
  )
  set "work=%TEMP%\channels-node-%RANDOM%-%RANDOM%"
  powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop';$zip=$env:archive;if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $env:digest){throw 'Invalid Node checksum'};New-Item -ItemType Directory -Path $env:work | Out-Null;Expand-Archive -LiteralPath $zip -DestinationPath $env:work"
  if errorlevel 1 exit /b 1
) else (
  set "work="
)
if defined work set "runtime=%work%\node-v24.22.3-win-%arch%\node.exe"
set "MODE=local"
set "BIND=127.0.0.1"
set "PORT=4317"
set "WORKERS=1"
set "LOOPBACK_PROXY="
set "RELAY_URL="
set "GATEWAY_URL="
set "LEDGER_URL="
set "CHANNEL_NATIVE_ISSUER="
set "CHANNEL_DATA=%CD%\Local-data"
cd Service
echo After startup open http://127.0.0.1:4317/ in separate profiles. Press Ctrl+C to stop.
echo Never share the Local-data directory.
"%runtime%" server.mjs
set "result=%ERRORLEVEL%"
if defined work powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Remove-Item -Recurse -LiteralPath $env:work"
exit /b %result%
