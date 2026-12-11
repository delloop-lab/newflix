<#
.SYNOPSIS
  Packs a self-contained, offline USB deployment folder for moving Newflix from DEV to PROD.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-usb-bundle.ps1 -OutDir E:\Newflix-Prod-USB
#>
param(
  [string]$OutDir = "C:\projects\newflix\usb-bundle",
  [switch]$IncludeEnv = $true
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$AppDest = Join-Path $OutDir "newflix"

Write-Host "Building Newflix USB bundle in: $OutDir" -ForegroundColor Cyan
if (Test-Path $OutDir) { Remove-Item -Recurse -Force $OutDir }
New-Item -ItemType Directory -Force -Path $AppDest | Out-Null

# 1. Copy core app files (excluding DEV database, DEV paths.local.json, and Android build tree)
$itemsToCopy = @("src", "public", "package.json", "package-lock.json", "tsconfig.json", "node_modules")
foreach ($item in $itemsToCopy) {
  $srcPath = Join-Path $Root $item
  if (Test-Path $srcPath) {
    Write-Host "  Copying $item..."
    Copy-Item -Recurse -Force $srcPath (Join-Path $AppDest $item)
  }
}

# Copy config\paths.json only (NOT paths.local.json so PROD starts clean)
New-Item -ItemType Directory -Force -Path (Join-Path $AppDest "config") | Out-Null
Copy-Item -Force (Join-Path $Root "config\paths.json") (Join-Path $AppDest "config\paths.json")

# Optionally copy .env (TMDB / OpenSubtitles keys)
if ($IncludeEnv -and (Test-Path (Join-Path $Root ".env"))) {
  Copy-Item -Force (Join-Path $Root ".env") (Join-Path $AppDest ".env")
  Write-Host "  Included .env (API keys)"
}

# 2. Bundle pre-built Fire TV APK
$apkCandidates = @(
  (Join-Path $Root "dist\newflix-tv.apk"),
  (Join-Path $Root "android\app\build\outputs\apk\debug\app-debug.apk")
)
$apkSrc = $apkCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $apkSrc) {
  throw "APK not found. Build android\app\build\outputs\apk\debug\app-debug.apk first."
}
New-Item -ItemType Directory -Force -Path (Join-Path $AppDest "dist") | Out-Null
Copy-Item -Force $apkSrc (Join-Path $AppDest "dist\newflix-tv.apk")
Write-Host "  Bundled Fire TV APK: $apkSrc"

# 3. Bundle minimal ADB platform-tools (adb.exe + DLLs only, ~10 MB)
$adbCandidates = @(
  "D:\Android\Sdk\platform-tools\adb.exe",
  (Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools\adb.exe")
)
$adbExe = $adbCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($adbExe) {
  $adbDir = Split-Path -Parent $adbExe
  $destAdb = Join-Path $AppDest "tools\platform-tools"
  New-Item -ItemType Directory -Force -Path $destAdb | Out-Null
  foreach ($f in @("adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll")) {
    $fp = Join-Path $adbDir $f
    if (Test-Path $fp) { Copy-Item -Force $fp $destAdb }
  }
  Write-Host "  Bundled portable ADB from $adbDir"
} else {
  Write-Warning "ADB not found — PROD PC will need ADB or use Fire TV Downloader URL."
}

# 4. Bundle portable Node.js binary matching compiled better-sqlite3 native module
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if ($nodeExe) {
  $destNode = Join-Path $AppDest "tools\node"
  New-Item -ItemType Directory -Force -Path $destNode | Out-Null
  Copy-Item -Force $nodeExe (Join-Path $destNode "node.exe")
  Write-Host "  Bundled portable node.exe ($nodeExe)"
} else {
  Write-Warning "node.exe not found on PATH."
}

# 5. Bundle FFmpeg / FFprobe if present on PATH
$ffmpegExe = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
$ffprobeExe = (Get-Command ffprobe -ErrorAction SilentlyContinue).Source
if ($ffmpegExe -or $ffprobeExe) {
  $destFf = Join-Path $AppDest "tools\ffmpeg"
  New-Item -ItemType Directory -Force -Path $destFf | Out-Null
  if ($ffmpegExe) { Copy-Item -Force $ffmpegExe $destFf }
  if ($ffprobeExe) { Copy-Item -Force $ffprobeExe $destFf }
  Write-Host "  Bundled portable FFmpeg/FFprobe"
} else {
  Write-Warning "ffmpeg/ffprobe not found on PATH."
}

# 6. Write START-NEWFLIX.bat inside app folder
$startBat = @'
@echo off
setlocal
cd /d "%~dp0"
set "PATH=%~dp0tools\node;%~dp0tools\ffmpeg;%~dp0tools\platform-tools;%PATH%"
echo Starting Newflix Media Manager...
echo Admin Dashboard: http://localhost:8787
echo TV Preview:      http://localhost:8787/tv/
start "" http://localhost:8787
"%~dp0tools\node\node.exe" "%~dp0node_modules\tsx\dist\cli.mjs" "%~dp0src\server.ts"
pause
'@
Set-Content -Path (Join-Path $AppDest "START-NEWFLIX.bat") -Value $startBat -Encoding ASCII

# 7. Write one-click INSTALL-PROD.bat at USB root
$installBat = @'
@echo off
setlocal
set "TARGET=C:\Newflix"
echo ============================================
echo   Newflix PROD Installer (Offline USB)
echo ============================================
echo Installing Newflix to %TARGET% ...
if not exist "%TARGET%" mkdir "%TARGET%"
robocopy "%~dp0newflix" "%TARGET%" /E /NFL /NDL /NJH /NJS /NC /NS
if errorlevel 8 (
  echo ERROR: Copy failed.
  pause
  exit /b 1
)

echo Opening Windows Firewall for port 8787 (LAN Fire Sticks)...
netsh advfirewall firewall show rule name="Newflix Media Manager" >nul 2>&1
if errorlevel 1 (
  netsh advfirewall firewall add rule name="Newflix Media Manager" dir=in action=allow protocol=TCP localport=8787 >nul 2>&1
)

echo Creating Desktop shortcut...
powershell -NoProfile -Command "$ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Start Newflix.lnk'); $s.TargetPath='%TARGET%\START-NEWFLIX.bat'; $s.WorkingDirectory='%TARGET%'; $s.Save()"

echo.
echo Install complete! Launching Newflix...
echo In the Admin UI that opens:
echo   1. Go to Settings -^> select your PROD Incoming, Completed, Movies, and TV folders.
echo   2. Go to Fire TV  -^> add your PROD Fire Stick IP and click Install ^& Configure.
echo.
start "" "%TARGET%\START-NEWFLIX.bat"
pause
'@
Set-Content -Path (Join-Path $OutDir "INSTALL-PROD.bat") -Value $installBat -Encoding ASCII

Write-Host ""
Write-Host "USB bundle ready at: $OutDir" -ForegroundColor Green
Write-Host "Copy the contents of $OutDir onto a USB stick, plug into the PROD PC, and run INSTALL-PROD.bat." -ForegroundColor Green
