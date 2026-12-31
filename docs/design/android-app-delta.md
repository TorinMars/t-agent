# Android app: a smaller APK and updates that fetch only what changed

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The Android app's size and its delta updates: the release build (R8 with the app kept whole, resource shrinking, English and Chinese only), the keep rules and what each protects, the checks after R8 and the kept mappings; updates that rebuild the new APK from the installed one plus Range requests (phone from the engine, engine from GitHub), every fallback, Range on the engine and on GitHub, why the core's bytes repeat, measured sizes, what a phone must prove.

> Code: `apps/android/app/build.gradle.kts` and `proguard-rules.pro` (the release build), `scripts/android-app/build.js` (the checks after R8, the kept mappings, the note about deltas), `apps/android/.../core/ApkDelta.kt` (the planner and the download of the phone, pure, with `ApkDeltaTest.kt`), `Updater.kt` (the engine's file by Range, progress), `AboutActivity.kt` (the numbers on the check row), `services/apk-delta.js` (the planner of the engine and the build) and `services/android-apk.js` (the engine's fetch from GitHub), `scripts/h5-shell/AndroidApp.jsx` (the progress in Settings). Tests: `test/apk-delta.test.js`, `test/android-apk.test.js`, `test/android-app.test.js`, `ApkDeltaTest.kt`, `scripts/test-h5-android-app-browser.cjs`. The user's request (task 326, 2026-12-10).

## Where the bytes were

v2.239.0, the last APK without R8: 29,435,922 bytes. Of that the VPN core `lib/arm64-v8a/libtagentcore.so` is 23.5 MB compressed (67.7 MB unpacked, already stripped), `classes.dex` and `classes2.dex` 4.0 MB compressed (10.5 MB unpacked), `resources.arsc` 1.4 MB stored (the libraries' translations for some 80 languages), the rest 0.5 MB. The core's compressed entry is the same byte for byte from release to release (same CRC-32 and compressed size in every APK since the core last changed), so some 80% of every update is a file the phone already has, and this project releases several times a day; from China an engine gets an APK from GitHub at about 20 KB/s (25 minutes for 29 MB).

## The release build

| Step | What it does | Where |
|------|--------------|-------|
| R8 (T-Music turned it on) | Shrinks and optimises the libraries; the app's own classes are kept whole and nothing is renamed (`-dontobfuscate`, compatibility mode) | `isMinifyEnabled`, `proguard-rules.pro`, `android.enableR8.fullMode=false` |
| Resource shrinking | Removes the libraries' resources nothing uses; resource files get short paths (`res/E5.ogg`) | `isShrinkResources = true` |
| Languages | Keeps English and Chinese (`zh`, `zh-rCN`, `zh-rTW`, `zh-rHK`, `b+zh+Hans`, `b+zh+Hant`: aapt2 keeps a region only when it is named, so `zh` alone would drop the libraries' `zh-rCN`) | `resourceConfigurations` (AGP 8.7 has no `androidResources.localeFilters`; it came with 8.9) |

Not changed: the core, its packaging (`useLegacyPackaging = true`: Android must unpack it to run it, and its compressed bytes are what a delta reuses), the ABI list (arm64-v8a with the core, x86_64 with the launcher only).

**The keep rules** (`proguard-rules.pro`) and what each protects:

| Rule | Protects |
|------|----------|
| `-dontobfuscate` | Every name stays: stack traces read without a mapping, reflection by name keeps working (enums read by name from stored settings, `valueOf`) |
| `-keep class local.tagent.android.** { *; }` | Every class of the app with all members: the activities, services, receivers, the tile and both accessibility services named in the manifest and XML; the page bridge's listeners (`addWebMessageListener`; the app has no `@JavascriptInterface`); `NativeLauncher`'s `external fun`s, whose names are the launcher library's JNI symbols; the app's R classes, so the resource shrinker keeps every resource of the app |
| `-keep class org.snakeyaml.engine.** { *; }` | The YAML engine that reads and writes the Clash profile (`core/VpnConfig.kt`) |
| `-keep class com.google.zxing.**`, `com.journeyapps.barcodescanner.**` | The QR scanner (its views are named in `activity_scan.xml` and `scan_barcode_view.xml`, its decoder found by its own code) |
| `-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod` | Stack traces with file and line; generics and annotations the libraries read |
| (AGP) `aapt_rules.txt` | Every class the merged manifest and the layouts name, kept by the build itself |
| (libraries) consumer rules | Media3, AndroidX, Material and Kotlin ship their own rules |

Obfuscating the libraries was measured and left out: it saves 174 KB of the compressed dex (2.29 MB to 2.11 MB) and would make every library frame of a stack trace need the mapping.

**Checks after every release build** (`scripts/android-app/build.js`, the build fails on any): every class the merged manifest names (the application, activities, aliases by their target, services, receivers, providers, androidx.startup's initializers), every class the app's XML names (view tags, `class=`, `actionViewClass=`), every class the sources import from the libraries kept whole, are in R8's `mapping.txt`; every native method is in `seeds.txt` (kept by a rule, so with its JNI name) and not renamed; every resource the app declares in `src/main/res` is in the APK (`aapt2 dump resources`; without aapt2 the build says the check did not run); and every string, plural and array of `res/values-zh` (task 325) is in the APK in its `zh` configuration, so a change of the language filter cannot drop the Chinese app (checked on the release APK of 2.244.0: 848 of 848). `lintVitalRelease` runs with `assembleRelease`.

**R8's mapping** of each release build is kept as `apps/android/dist/mapping/t-agent-<version>-mapping.txt.gz` (about 2.4 MB gzipped, 27 MB plain; the newest 60; `dist/` is not committed, and the mapping is uploaded nowhere). With `-dontobfuscate` it is needed only to read the line numbers of a frame R8 inlined into another method (`retrace` from the SDK's cmdline-tools).

## Delta updates

An APK is a zip. The new APK is rebuilt byte for byte from the old one plus the changed parts, then checked with the SHA-256 the offer already carries: the result is exactly the published file, or the attempt is thrown away.

**The reconstruction** (the same rules in `core/ApkDelta.kt` and `services/apk-delta.js`):

1. Read the last `22 + 65535` bytes of the new file by Range and find the end record (refused: none, zip64 values or the zip64 locator, more than one disk, a central directory over 4 MB, or one that does not end where the end record starts, as an APK's always does).
2. Read the central directory (from the tail when it is inside it, else one more Range). Each entry must lie before the directory; zip64 sizes and encrypted entries are refused.
3. Match entries with the old APK: the same name, CRC-32, compressed size, uncompressed size and method, at least 256 KB compressed (`MIN_REUSE_BYTES`; in practice the core and `resources.arsc`), no data descriptor on either side (such an entry is simply fetched), and a name that appears once in the old file. Nothing to reuse refuses the delta.
4. For each reused entry read its local header in the new file (30 bytes and the name, by Range) to find where its data starts: the name, method, CRC and size must agree, and the extra field (zipalign's padding) may differ from the old file's. The old file's data start is read from its own local header.
5. The plan: segments in file order covering exactly the file's size: the reused data spans (no overlap, all before the central directory) from the old file, everything else (local headers with their padding, the other entries, the APK Signing Block, the central directory, the end record) by Range.
6. Write the file in order, then check its size and SHA-256 against the offer (the phone) or the release's description (the engine).

The part on disk is always a prefix of the new file, whichever way its bytes came, so a break (an IOException, a reset, the 60 s timeout) keeps it and the next attempt continues from its end, re-planning (a few small requests) and resuming in the middle of the range it was in, or as a whole download.

**The phone** (`Updater.download` with `ApkDownload`): the old file is the installed APK (`applicationInfo.sourceDir`, read only). The engine's file is `GET /api/system/android-app/apk` with exact ranges (`Range: bytes=a-b`, a 206 with exactly that `Content-Range` of the offer's size, `Accept-Encoding: identity`); the first `ETag` is sent as `If-Range` on later ranges, so a file that changed answers 200 and the delta stops. The part is `t-agent-<v>.apk.part` with `t-agent-<v>.apk.part.info` (`<version> <size> <sha256> delta|full`) in `noBackupFilesDir/updates`; `tidy()` keeps a part of a version newer than the app, and a download of another version removes it. App settings › About shows "Downloading version X: 1.2 MB of 4.1 MB, only what changed in the 28.0 MB app" while it runs and "Only 4.1 MB of 28.0 MB was downloaded: the rest came from the installed app." under "Version X is downloaded".

**The engine** (`fetchRelease` with `base`): the old file is the app the engine offers now (its build or its last fetch), which stays in place until the new file is checked and renamed over it. The ranges go to the GitHub asset with its redirect (`Range` and `If-Range` on every hop). The part's record (`t-agent.apk.part.json`) gets `mode: 'full'` after a delta failed its check. `GET /api/system/android-app` reports `fetch_received` and `fetch_total` as the bytes fetched of those to fetch, and `fetch_size` (the whole APK) when a delta fetches less; Settings › Apps › Android app shows "Getting the changed parts of the app from GitHub… 1.2 MB of 4.1 MB (the app is 28.0 MB)".

**Every case that falls back to the whole file** (once, without asking the person): a server that ignores Range (200), answers 416 or another range or total, a file that changed under `If-Range`; no end record, zip64, several disks, a central directory too large or out of place, an entry or a local header out of bounds or naming another entry; nothing large to reuse; the installed or previous APK missing or unreadable; the rebuilt file with the wrong size or hash (it is deleted, the record says `full`, and the whole file is fetched in the same attempt). A break keeps the part for the next attempt. An old app (before this version) always downloads whole files; a new app with an old engine gets Range answers anyway (Express's `sendFile` has always answered Range and If-Range) and otherwise falls back cleanly. No route changed its contract; `fetch_size` is an added field.

**Range, verified** (2026-12-10): the engine's route answers `Range: bytes=2-5` with 206 and `Content-Range: bytes 2-5/<size>`, and the whole file (200) when `If-Range` is not its ETag (`test/android-apk.test.js`). GitHub: `https://github.com/<repo>/releases/download/v2.239.0/t-agent-2.239.0.apk` with `Range: bytes=0-99` answers 302 to `release-assets.githubusercontent.com`, which answers 206 with `Content-Range: bytes 0-99/29435922`, `Accept-Ranges: bytes`, a strong `ETag` and `Last-Modified`.

**Why the bytes repeat, and what would end the saving.** The core is packed "byte for byte as built" (`jniLibs.keepDebugSymbols`, and `build.js` checks its hash in the APK) and built reproducibly from a cache keyed by its source (`-trimpath -buildid=`); its compressed bytes then depend only on the deflater the Android Gradle Plugin's packager uses (zipflinger with the JDK's zlib) and its level. So the saving ends silently when the core changes (a new mihomo or capture code: the next update fetches the new core once) or when an AGP or JDK upgrade deflates differently (every entry once). Correctness never depends on it: a delta that reuses nothing is refused, and a rebuilt file is checked by its hash. To see a regression, every release build prints what a phone with the previous build in `dist/` fetches ("a phone on 2.240.0 fetches 3.1 MB of 25.5 MB (88% reused: lib/arm64-v8a/libtagentcore.so)", in MiB like the page) and names the core when it is not reused any more.

## Measured

| | APK | core | dex | resources.arsc | res/ | other |
|---|---|---|---|---|---|---|
| v2.239.0 (no R8) | 29,435,922 | 23,547,534 | 4,008,090 (two files) | 1,384,784 stored | 335,689 | 159,825 |
| v2.240.0 (R8) | 28,050,953 | 23,547,534 | 2,286,102 | 1,635,360 stored | 409,888 | 172,069 |
| this version (+ resource shrinking, en/zh) | 26,784,307 | 23,547,534 | 2,298,500 | 491,276 stored | 314,354 (725 files, was 1,018) | 132,643 |

On the phone the APK stays as it is in `/data/app/…/base.apk` (26.8 MB, was 29.4 MB), and the core is unpacked beside it into the native library folder (67.7 MB, as before): about 94.5 MB in all, was 97.1 MB, plus what the system compiles from the dex. Unpacked, the APK's entries are 74.2 MB (the core 67.7 MB, the dex 5.3 MB, `resources.arsc` 0.5 MB).

Delta between real files (`services/apk-delta.js`): the published v2.239.0 to the published v2.240.0 fetches 4,503,419 of 28,050,953 bytes (16%; only the core is reused, as the dex was rebuilt by R8 and `resources.arsc` changed); v2.240.0 to this version fetches 3,236,773 of 26,784,307 bytes (12%). Run through the engine's fetch against a fake GitHub with the real files, v2.239.0 to v2.240.0 took 5 requests and 4,640,631 bytes (the plan plus the 64 KB tail and a local header) and rebuilt the published file exactly. A release that does not change the Android app still changes the dex (the version is compiled into `BuildConfig`); with `resources.arsc` then reused it fetches 2,745,493 of 26,784,303 bytes (10%; measured with this version built as 2.240.1 against itself as 2.240.0). The first update to this version cannot use it on the phone (the installed app has no delta code yet); the engine's fetch of this version's APK from GitHub already does.

## What a phone must prove

Nothing here ran on a phone or an emulator (T01 has none). R8 and resource shrinking can break what the JVM tests never run, so first:

1. **R8 and resources** (unproven on a device): start the VPN with a real subscription (the profile is read and written through snakeyaml-engine) and switch Rule / Global / Direct; scan a pairing QR code (zxing's views and decoder); pair with "Open in the app"; the page's messages to the app (keyboard, haptics, links, the gesture rect, the file picker); both accessibility services (skip ads, the floating ball, with their settings screens); the Quick Settings tile; Material screens (switches, sliders, tabs, text fields, the search view in T-Music); T-Music playing with its notification and lock-screen controls; the Chinese UI once it lands (and the libraries' strings in Chinese); a crash's stack trace readable.
2. **An update from this version to the next** downloads only a few MB (the check row shows "… of … , only what changed"), installs, and the app runs; with the engine fetching from GitHub the Settings line shows the changed parts.
3. **A forced fallback** still installs: an engine without Range (or a spoiled installed copy) downloads the whole file and installs.
4. A download interrupted (airplane mode in the middle) continues at the next check and installs.
