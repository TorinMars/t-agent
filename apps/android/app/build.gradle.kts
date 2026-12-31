import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The app version is the T-Agent version of the release that last built the app: android_version of ../../VERSION.json (for example 2.213.0), else app_version
// (the rule of lib/product-version.js).
val versionText: String = rootProject.file("../../VERSION.json").readText()
fun versionField(name: String): String? = Regex("\"$name\"\\s*:\\s*\"(\\d+\\.\\d+\\.\\d+)\"").find(versionText)?.groupValues?.get(1)
val appVersion: String = versionField("android_version") ?: versionField("app_version") ?: throw GradleException("VERSION.json has no app_version")
val appVersionCode: Int = appVersion.split(".").map { it.toInt() }.let { (major, minor, patch) -> major * 1_000_000 + minor * 1_000 + patch }

// Release signing: apps/android/signing.properties (git-ignored; storeFile, storePassword, keyAlias, keyPassword), else the debug keystore,
// so that every build on this machine installs over the one before it.
val signingFile = rootProject.file("signing.properties")
val signingProps = Properties().apply { if (signingFile.exists()) signingFile.inputStream().use { load(it) } }

// The VPN core ("The core" in docs/design/android-vpn.md): tagent-core, mihomo (unmodified, pinned in core/go.mod) plus the HTTP/HTTPS capture, built
// from apps/android/core by scripts/android-app/build-core.js (Go; a cached build is reused while the source is unchanged). It is packed as
// lib/arm64-v8a/libtagentcore.so (its own process, GPL-3.0); the launcher library (src/main/cpp) starts it.
val buildCore = tasks.register<Exec>("buildCore") {
    group = "t-agent"
    description = "Builds tagent-core (the VPN core) for arm64 and puts it and its licence notice in place."
    workingDir = rootProject.projectDir
    commandLine("node", rootProject.file("../../scripts/android-app/build-core.js").absolutePath)
    inputs.dir(rootProject.file("core"))
    inputs.file(rootProject.file("../../scripts/android-app/build-core.js"))
    outputs.file(file("src/main/jniLibs/arm64-v8a/libtagentcore.so"))
    outputs.dir(file("src/main/assets/licenses"))
}
// -PnoNative (the JVM tests in CI) leaves out the native builds.
val noNative = providers.gradleProperty("noNative").isPresent
if (!noNative) tasks.named("preBuild") { dependsOn(buildCore) }

// The phone's member of the private network ("The phone as a member" in docs/design/private-network.md): tagent-mesh-tun from apps/mesh, packed as
// lib/arm64-v8a/libtagentmesh.so and started by MeshVpnService with the launcher library, like the core.
val buildMesh = tasks.register<Exec>("buildMesh") {
    group = "t-agent"
    description = "Builds tagent-mesh-tun (the private network member) for arm64 and puts it in place."
    workingDir = rootProject.projectDir
    commandLine("node", rootProject.file("../../scripts/android-app/build-mesh.js").absolutePath)
    inputs.dir(rootProject.file("../mesh"))
    inputs.file(rootProject.file("../../scripts/android-app/build-mesh.js"))
    outputs.file(file("src/main/jniLibs/arm64-v8a/libtagentmesh.so"))
}
if (!noNative) tasks.named("preBuild") { dependsOn(buildMesh) }

android {
    namespace = "local.tagent.android"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    defaultConfig {
        applicationId = "local.tagent.android"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
        // arm64 phones are the target; x86_64 (an emulator) gets the launcher too, but no core (docs/design/android-vpn.md).
        ndk { abiFilters += setOf("arm64-v8a", "x86_64") }
        // Only the languages the app has: English, and Chinese with its regions (aapt2 keeps a region only when it is named; "zh" alone drops zh-rCN).
        // The libraries' translations for some 80 other languages are left out ("The release build" in docs/design/android-app-delta.md). AGP 8.7 has no
        // androidResources.localeFilters yet (it came with 8.9); resourceConfigurations is the same filter.
        resourceConfigurations += listOf("en", "zh", "zh-rCN", "zh-rTW", "zh-rHK", "b+zh+Hans", "b+zh+Hant")
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    signingConfigs {
        create("release") {
            if (signingFile.exists()) {
                storeFile = rootProject.file(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            } else {
                storeFile = File(System.getProperty("user.home"), ".android/debug.keystore")
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        release {
            // R8 shrinks the libraries (T-Music's Media3 and Guava, AndroidX, Material, Kotlin) and keeps every class of the app itself, without renaming
            // ("Size" in docs/design/android-music.md; the rules are in proguard-rules.pro).
            isMinifyEnabled = true
            // Removes the libraries' resources nothing uses. The app's own resources all stay: proguard-rules.pro keeps its R classes, and
            // scripts/android-app/build.js checks after the build that every resource the app declares is in the APK.
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        abortOnError = true
        warningsAsErrors = false
    }
    packaging {
        // The core is an executable that Android must unpack into the app's native library folder (a file the system can run), not map from the APK.
        jniLibs.useLegacyPackaging = true
        // The core is packed byte for byte as scripts/android-app/build-core.js built it (already without symbols): the build's strip step would rewrite it
        // (scripts/android-app/build.js checks the hash in the APK).
        jniLibs.keepDebugSymbols += "**/libtagentcore.so"
        // Stripped already by rime/native/build.py: kept as it is, so that a delta update reuses it.
        jniLibs.keepDebugSymbols += "**/librime.so"
        resources.excludes += setOf("META-INF/LICENSE*", "META-INF/AL2.0", "META-INF/LGPL2.1")
    }
}

dependencies {
    implementation(project(":keyboard"))
    implementation(project(":browser"))
    implementation(project(":wire"))
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    // T-Music's player ("Playback" in docs/design/android-music.md): ExoPlayer for local files and the media session with its notification. 1.9.4 is the
    // newest stable line that builds with compile SDK 35 and Kotlin 2.0 (1.10 needs compile SDK 36, 1.11 also Kotlin 2.2). No media3-ui: the screens are ours.
    implementation("androidx.media3:media3-exoplayer:1.9.4")
    implementation("androidx.media3:media3-session:1.9.4")

    // Reads and writes the YAML of the Clash profile (core/VpnConfig.kt). Pure Java, no java.beans, so it runs on Android and in the unit tests.
    implementation("org.snakeyaml:snakeyaml-engine:2.8")

    testImplementation("junit:junit:4.13.2")
}
