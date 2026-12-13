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

# Write flexible default config\paths.json (overwritten by INSTALL-PROD.bat to match chosen app & media folders)
New-Item -ItemType Directory -Force -Path (Join-Path $AppDest "config") | Out-Null
$prodDefaultPaths = @'
{
  "environment": "production",
  "mediaRoot": "Z:\\",
  "movies": "Z:\\movies",
  "tv": "Z:\\tv",
  "downloadWatchFolders": [
    "Z:\\downloads\\incoming",
    "Z:\\downloads\\completed"
  ],
  "artworkCache": "D:\\projects\\newflix\\data\\library-artwork",
  "subtitlesCache": "D:\\projects\\newflix\\data\\subtitles",
  "temp": "D:\\projects\\newflix\\data\\temp",
  "database": "D:\\projects\\newflix\\data\\library.sqlite"
}
'@
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $AppDest "config\paths.json"), $prodDefaultPaths, $utf8NoBom)

# Write config\version.json with current git commit so PROD Admin can check GitHub for updates
try {
  $gitSha = (git -C $Root rev-parse HEAD 2>$null).Trim()
  $gitMsg = (git -C $Root log -1 --pretty=%s 2>$null).Trim()
  $gitDate = (git -C $Root log -1 --pretty=%cI 2>$null).Trim()
  if ($gitSha) {
    $verObj = [ordered]@{
      sha       = $gitSha
      shortSha  = $gitSha.Substring(0, [Math]::Min(7, $gitSha.Length))
      message   = $gitMsg
      date      = $gitDate
      updatedAt = (Get-Date).ToUniversalTime().ToString("o")
      repo      = "delloop-lab/newflix"
      branch    = "main"
    } | ConvertTo-Json -Depth 3
    [System.IO.File]::WriteAllText((Join-Path $AppDest "config\version.json"), $verObj, $utf8NoBom)
    Write-Host "  Recorded version.json ($($gitSha.Substring(0,7)))"
  }
} catch {}

# Optionally copy .env (TMDB / OpenSubtitles keys)
if ($IncludeEnv -and (Test-Path (Join-Path $Root ".env"))) {
  Copy-Item -Force (Join-Path $Root ".env") (Join-Path $AppDest ".env")
  Write-Host "  Included .env (API keys)"
}

# Seed current "Who's watching?" profiles & their custom avatar photos into the USB bundle
# (kept local inside the private USB bundle -- never committed to GitHub)
$seedOutFile = Join-Path $AppDest "config\profiles.seed.json"
$seedAvatarsDest = Join-Path $AppDest "config\seed-avatars"
$nodeCmdForSeed = (Get-Command node -ErrorAction SilentlyContinue).Source
if ($nodeCmdForSeed) {
  $seedScript = @'
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const projectRoot = process.env.SEED_PROJECT_ROOT;
const seedOutFile = process.env.SEED_OUT_FILE;
const seedAvatarsDest = process.env.SEED_AVATARS_DEST;

const localCfg = path.join(projectRoot, 'config', 'paths.local.json');
const mainCfg = path.join(projectRoot, 'config', 'paths.json');
const cfgPath = fs.existsSync(localCfg) ? localCfg : mainCfg;
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const dbPath = path.resolve(cfg.database || path.join(projectRoot, 'data', 'library.sqlite'));
const artworkDirs = [
  cfg.artworkCache ? path.resolve(cfg.artworkCache) : null,
  path.join(projectRoot, 'data', 'library-artwork'),
  'D:\\newflix-media\\library-artwork',
].filter(Boolean);

if (!fs.existsSync(dbPath)) process.exit(0);
const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare('SELECT name, color, avatar FROM profiles ORDER BY id ASC').all();
db.close();
if (!rows.length) process.exit(0);

fs.mkdirSync(path.dirname(seedOutFile), { recursive: true });
fs.mkdirSync(seedAvatarsDest, { recursive: true });

let copiedAvatars = 0;
const cleaned = rows.map((row) => {
  const name = String(row.name || '').trim().replace(/^Lou\s*&\s*CLaire$/i, 'Lou & Claire');
  const color = String(row.color || '#e50914').trim();
  const avatar = String(row.avatar || 'preset:classic').trim();
  if (avatar.startsWith('file:')) {
    const fileName = path.basename(avatar.slice(5));
    for (const dir of artworkDirs) {
      const candidate = path.join(dir, fileName);
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, path.join(seedAvatarsDest, fileName));
        copiedAvatars += 1;
        break;
      }
    }
  }
  return { name, color, avatar };
});

fs.writeFileSync(seedOutFile, JSON.stringify(cleaned, null, 2) + '\n', 'utf8');
console.log(`SEEDED_PROFILES:${cleaned.map((p) => p.name).join(', ')} (${copiedAvatars} avatar file(s))`);
'@
  $env:SEED_PROJECT_ROOT = $Root
  $env:SEED_OUT_FILE = $seedOutFile
  $env:SEED_AVATARS_DEST = $seedAvatarsDest
  $seedResult = & $nodeCmdForSeed --no-warnings -e $seedScript
  Remove-Item Env:\SEED_PROJECT_ROOT, Env:\SEED_OUT_FILE, Env:\SEED_AVATARS_DEST -ErrorAction SilentlyContinue
  if ($seedResult) {
    $line = ($seedResult | Select-Object -Last 1) -replace '^SEEDED_PROFILES:', ''
    Write-Host "  Bundled Who's watching profiles: $line"
  }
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

# 6. Write START-NEWFLIX.bat inside app folder (with auto-restart support for Admin Update button)
$startBat = @'
@echo off
setlocal
cd /d "%~dp0"
title Newflix Media Manager
set "PATH=%~dp0tools\node;%~dp0tools\ffmpeg;%~dp0tools\platform-tools;%PATH%"
set "NEWFLIX_SUPERVISED=1"
rem Extra libuv threads so slow NAS reads/copies never starve web requests.
set "UV_THREADPOOL_SIZE=16"

echo ============================================
echo   Newflix Media Manager
echo ============================================
echo App folder:      %~dp0
echo Admin Dashboard: http://localhost:8787
echo TV Preview:      http://localhost:8787/tv/
echo.

if not exist "%~dp0tools\node\node.exe" (
  echo ERROR: Missing "%~dp0tools\node\node.exe"
  echo The USB install did not finish copying the tools folder.
  echo Please re-run INSTALL-PROD.bat from the USB stick and wait for "Install complete!".
  pause
  exit /b 1
)
if not exist "%~dp0node_modules\tsx\dist\cli.mjs" (
  echo ERROR: Missing "%~dp0node_modules\tsx\dist\cli.mjs"
  echo The USB install did not finish copying node_modules.
  echo Please re-run INSTALL-PROD.bat from the USB stick and wait for "Install complete!".
  pause
  exit /b 1
)
if not exist "%~dp0src\server.ts" (
  echo ERROR: Missing "%~dp0src\server.ts"
  pause
  exit /b 1
)

echo Launching server... browser will open automatically once http://localhost:8787 is ready.
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -Command "for ($i=0; $i -lt 40; $i++) { try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process 'http://localhost:8787'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"

:loop
"%~dp0tools\node\node.exe" "%~dp0node_modules\tsx\dist\cli.mjs" "%~dp0src\server.ts"
set "EXITCODE=%ERRORLEVEL%"
if "%EXITCODE%"=="42" (
  echo.
  echo Restarting Newflix after update...
  timeout /t 2 /nobreak >nul
  goto loop
)
if not "%EXITCODE%"=="0" (
  echo.
  echo Newflix stopped unexpectedly (exit code %EXITCODE%^). Restarting in 5 seconds...
  echo Close this window to stop Newflix.
  timeout /t 5 /nobreak >nul
  goto loop
)
echo.
echo Newflix server stopped.
pause
'@
Set-Content -Path (Join-Path $AppDest "START-NEWFLIX.bat") -Value $startBat -Encoding ASCII

# 7. Write interactive one-click INSTALL-PROD.bat at USB root (supports custom app folder + separate media drive)
$installBat = @'
@echo off
setlocal
title Newflix PROD Installer (Offline USB)
echo ============================================
echo   Newflix PROD Installer (Offline USB)
echo ============================================
echo.
set "TARGET=D:\projects\newflix"
set /p "TARGET=App install folder [%TARGET%]: "
if "%TARGET:~-1%"=="\" set "TARGET=%TARGET:~0,-1%"
set "MEDIA=Z:\"
set /p "MEDIA=Media drive or root folder [%MEDIA%]: "

echo.
echo [Step 1/6] Checking target folder and media drive...
echo   Target folder: %TARGET%
if not exist "%TARGET%" (
  echo   Target folder does not exist yet -- will be created fresh.
  goto :check_media
)

set "HAS_FILES="
for /f "delims=" %%A in ('dir /b /a "%TARGET%" 2^>nul') do set "HAS_FILES=1"
if not defined HAS_FILES (
  echo   Target folder exists and is empty -- safe to install.
  goto :check_media
)

if exist "%TARGET%\START-NEWFLIX.bat" goto :confirm_update

echo.
echo ====================================================================
echo   WARNING: "%TARGET%" is NOT empty and is NOT a Newflix folder!
echo ====================================================================
echo Existing items inside "%TARGET%":
dir /b "%TARGET%"
echo.
echo Installing here would mix Newflix files into your existing folder.
echo Recommendation: press Enter to cancel, then use an empty folder like C:\projects\newflix
echo.
set "CONFIRM="
set /p "CONFIRM=Type YES to force writing here, or press Enter to cancel: "
if /i not "%CONFIRM%"=="YES" (
  echo Cancelled. No files were written.
  pause
  exit /b 0
)
goto :check_media

:confirm_update
echo.
echo Existing Newflix installation detected in "%TARGET%".
echo Your existing data\ (database, artwork) and config\paths.local.json will be preserved.
set "CONFIRM="
set /p "CONFIRM=Update this existing Newflix install? [Y/N, default N]: "
if /i not "%CONFIRM%"=="Y" (
  echo Cancelled. No files were written.
  pause
  exit /b 0
)

:check_media
if exist "%MEDIA%" (
  echo   Media root "%MEDIA%" found -- existing media files will NOT be modified or overwritten.
) else (
  echo   Note: Media root "%MEDIA%" is not reachable right now -- you can set exact paths in Admin -^> Settings.
)

if not exist "%TARGET%" mkdir "%TARGET%"

echo.
echo [Step 2/6] Copying core app files (src, public, config, Fire TV APK)...
robocopy "%~dp0newflix" "%TARGET%" /LEV:1 /R:2 /W:2 /NJH /NJS /NDL /NC /NS /XF paths.local.json
if errorlevel 8 goto :copy_failed
for %%D in (src public config dist) do (
  echo   - Copying %%D...
  robocopy "%~dp0newflix\%%D" "%TARGET%\%%D" /E /R:2 /W:2 /NJH /NJS /NFL /NDL /NP /XF paths.local.json
  if errorlevel 8 goto :copy_failed
)
echo   Core app files copied [OK].

echo.
echo [Step 3/6] Copying portable runtime tools (~513 MB: Node.js, FFmpeg, FFprobe, ADB)...
echo   (Live percentage shown per file -- please wait for 100%% on each file)
robocopy "%~dp0newflix\tools" "%TARGET%\tools" /E /R:2 /W:2 /NJH /NJS /NDL /NC /NS
if errorlevel 8 goto :copy_failed
echo   Portable tools copied [OK].

echo.
echo [Step 4/6] Copying Node dependencies (~4,400 files, 8 threads)...
echo   (Files scroll live below as packages copy -- typically 10-60 seconds from USB)
robocopy "%~dp0newflix\node_modules" "%TARGET%\node_modules" /E /MT:8 /R:2 /W:2 /NDL /NJH /NJS /NC /NS /NP
if errorlevel 8 goto :copy_failed
echo   Node dependencies copied [OK].

echo.
echo [Step 5/6] Verifying installation and writing PROD config\paths.json...
set "VERIFY_ERR=0"
if not exist "%TARGET%\tools\node\node.exe" (
  echo   [MISSING] %TARGET%\tools\node\node.exe
  set "VERIFY_ERR=1"
) else (
  echo   [OK] Portable Node.js found
)
if not exist "%TARGET%\node_modules\tsx\dist\cli.mjs" (
  echo   [MISSING] %TARGET%\node_modules\tsx\dist\cli.mjs
  set "VERIFY_ERR=1"
) else (
  echo   [OK] TypeScript runtime tsx found
)
if not exist "%TARGET%\src\server.ts" (
  echo   [MISSING] %TARGET%\src\server.ts
  set "VERIFY_ERR=1"
) else (
  echo   [OK] Newflix server source found
)
if "%VERIFY_ERR%"=="1" (
  echo.
  echo ERROR: One or more required files failed to copy. Please check disk space and retry.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$app = '%TARGET%'.TrimEnd('\'); $med = '%MEDIA%'.TrimEnd('\'); if ($med -match '^[A-Za-z]:$') { $medRoot = $med + '\'; $medBase = $med } else { $medRoot = $med; $medBase = $med }; $obj = [ordered]@{ environment='production'; mediaRoot=$medRoot; movies=\"$medBase\movies\"; tv=\"$medBase\tv\"; downloadWatchFolders=@(\"$medBase\downloads\incoming\", \"$medBase\downloads\completed\"); artworkCache=\"$app\data\library-artwork\"; subtitlesCache=\"$app\data\subtitles\"; temp=\"$app\data\temp\"; database=\"$app\data\library.sqlite\" }; $json = ($obj | ConvertTo-Json -Depth 3) + [Environment]::NewLine; $utf8NoBom = New-Object System.Text.UTF8Encoding($false); [System.IO.File]::WriteAllText(\"$app\config\paths.json\", $json, $utf8NoBom)"
if errorlevel 1 (
  echo   ERROR: Could not write config\paths.json
  pause
  exit /b 1
)
echo   [OK] Wrote PROD config\paths.json (UTF-8 without BOM)

echo.
echo [Step 6/6] Firewall port 8787 and Desktop/Startup shortcuts...
netsh advfirewall firewall show rule name="Newflix Media Manager" >nul 2>&1
if errorlevel 1 (
  netsh advfirewall firewall add rule name="Newflix Media Manager" dir=in action=allow protocol=TCP localport=8787 >nul 2>&1
  if errorlevel 1 (
    echo   [NOTE] Firewall rule skipped ^(run as Administrator if Fire Sticks cannot reach port 8787^)
  ) else (
    echo   [OK] Opened Windows Firewall port 8787
  )
) else (
  echo   [OK] Windows Firewall port 8787 already open
)

powershell -NoProfile -Command "$ws=New-Object -ComObject WScript.Shell; $d=$ws.CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Start Newflix.lnk'); $d.TargetPath='%TARGET%\START-NEWFLIX.bat'; $d.WorkingDirectory='%TARGET%'; $d.Save(); $u=$ws.CreateShortcut([Environment]::GetFolderPath('Startup')+'\Newflix Media Manager.lnk'); $u.TargetPath='%TARGET%\START-NEWFLIX.bat'; $u.WorkingDirectory='%TARGET%'; $u.WindowStyle=7; $u.Save()"
echo   [OK] Desktop and Windows Startup shortcuts created

echo.
echo ============================================
echo   Install complete! Launching Newflix...
echo ============================================
echo In the Admin UI that opens (http://localhost:8787):
echo   1. Go to Settings -^> verify/fine-tune your exact Z: Movies, TV, Incoming, and Completed folders.
echo      (Your SQLite DB, Artwork, Subtitles, and Temp stay fast on %TARGET%\data)
echo   2. Go to Processing Queue -^> click "Scan all library folders" to catalog your existing videos.
echo   3. Go to Fire TV          -^> enter your PROD Fire Stick IP and click "Install ^& Configure".
echo.
start "Newflix Media Manager" /D "%TARGET%" "%TARGET%\START-NEWFLIX.bat"
pause
exit /b 0

:copy_failed
echo.
echo ERROR: File copy failed (robocopy exit code %ERRORLEVEL%).
echo Please check that the USB stick stayed plugged in and "%TARGET%" has enough free disk space.
pause
exit /b 1
'@
Set-Content -Path (Join-Path $OutDir "INSTALL-PROD.bat") -Value $installBat -Encoding ASCII

# 8. Write plain-English quick-start card at USB root
$readmeProd = @'
======================================================
  NEWFLIX PROD INSTALL — QUICK START
======================================================

1. Plug this USB stick into your PROD Windows PC.
2. Right-click "INSTALL-PROD.bat" -> "Run as administrator".
   - Prompts for App install folder (default: D:\projects\newflix)
   - Prompts for Media drive/root   (default: Z:\)
   - Keeps Cache & SQLite DB fast on <AppFolder>\data
   - Opens Windows Firewall port 8787 (so Fire Sticks can connect)
   - Adds Desktop shortcut + Windows Startup auto-launch
   - Starts Newflix and opens the Admin page in your browser

3. Fine-tune your exact Z: folders (Admin -> Settings):
   - Use Browse... if your Z: subfolders have different names (e.g. Z:\Movies, Z:\TV Shows, Z:\Downloads)
   - Click "Save & Apply All Folders" (saved to config\paths.local.json, safe from updates)

4. Import your existing videos (Admin -> Overview):
   - Click "Scan all library folders" (runs in background)
   - Subtitles only download on first play, so your OpenSubtitles quota is safe.

5. Install Newflix on your PROD Fire Stick (Admin -> Fire TV):
   - On the Fire Stick (one time only):
     Settings -> My Fire TV -> About -> click device name 7 times
     -> Developer Options -> turn ON "ADB debugging"
     -> Note the Fire Stick's IP under About -> Network
   - Back on the PC in Admin -> Fire TV:
     Add the Fire Stick IP -> click "Install & Configure"
     Look at the TV -> tick "Always allow" -> click Allow.
   - Newflix installs and opens ALREADY pointed at your PROD PC!
'@
Set-Content -Path (Join-Path $OutDir "README-PROD-STEPS.txt") -Value $readmeProd -Encoding UTF8

Write-Host ""
Write-Host "USB bundle ready at: $OutDir" -ForegroundColor Green
Write-Host "Copy the contents of $OutDir onto a USB stick, plug into the PROD PC, and run INSTALL-PROD.bat." -ForegroundColor Green
