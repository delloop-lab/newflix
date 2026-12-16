# Newflix Fire TV app

Native Android TV / Fire Stick client for your Newflix server. Uses **Leanback** browse UI and **Media3 ExoPlayer** so MKV / AC3 / E-AC3 play much better than Silk.

## Default server

Built-in default: `http://10.245.222.7:8787`  
Change it in-app under **Setup → Server settings**.

## One-time tooling (this PC)

1. **JDK 17+** (required)
2. **Android SDK** on `D:\Android\Sdk` (C: is tight on space)
3. Open `android/` in **Android Studio**, or build with Gradle below

### Build debug APK

```powershell
cd C:\projects\newflix\android
.\gradlew.bat assembleDebug
```

APK: `app\build\outputs\apk\debug\app-debug.apk`

### Install on Fire Stick

1. Stick: Settings → My Fire TV → Developer options → **ADB debugging** + **Apps from Unknown Sources**
2. Same Wi‑Fi as the PC
3. Find Stick IP (Settings → Network)
4. From the PC:

```powershell
adb connect FIRESTICK_IP:5555
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

5. Launch **Newflix** from the Fire Stick apps row  
6. Confirm Newflix server is running on the PC (`npm run start`)

## What works in v0.1

- Home rows from `/api/tv/home`
- Series → episode list
- ExoPlayer playback of `/media/movie/:id` and `/media/episode/:id`
- Resume progress posted back to the server
- Server URL setting

## Signing

Debug builds use the standard Android debug keystore. A local copy lives at
`android/keystore/debug.keystore` (gitignored) with alias `androiddebugkey`
and passwords `android` / `android`.

There is **no release / Play Store certificate** in this project yet. If the
Fire Stick was installed from this PC’s debug APK, that debug keystore is what
you need to resign or `adb install -r` over the existing app.

## Not yet

- Subtitle track picker UI (ExoPlayer can still use sidecar VTT later)
- Watch Next / Amazon launcher integration
- Store listing / signed release builds
