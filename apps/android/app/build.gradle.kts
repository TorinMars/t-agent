import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The app version is the T-Agent version: app_version of ../../VERSION.json (for example 2.213.0).
val appVersion: String = Regex("\"app_version\"\\s*:\\s*\"(\\d+\\.\\d+\\.\\d+)\"")
    .find(rootProject.file("../../VERSION.json").readText())?.groupValues?.get(1)
    ?: throw GradleException("VERSION.json has no app_version")
val appVersionCode: Int = appVersion.split(".").map { it.toInt() }.let { (major, minor, patch) -> major * 1_000_000 + minor * 1_000 + patch }

// Release signing: apps/android/signing.properties (git-ignored; storeFile, storePassword, keyAlias, keyPassword), else the debug keystore,
// so that every build on this machine installs over the one before it.
val signingFile = rootProject.file("signing.properties")
val signingProps = Properties().apply { if (signingFile.exists()) signingFile.inputStream().use { load(it) } }

// The VPN core ("The core" in docs/design/android-vpn.md): the official mihomo executable, fetched and checked by scripts/android-app/fetch-mihomo.js from the pinned
// apps/android/mihomo.json. It is packed as lib/arm64-v8a/libmihomo.so (unmodified, its own process); the launcher library (src/main/cpp) starts it.
val fetchMihomo = tasks.register<Exec>("fetchMihomo") {
    group = "t-agent"
    description = "Fetches the pinned official mihomo executable and its licence text (checked by SHA-256)."
    workingDir = rootProject.projectDir
    commandLine("node", rootProject.file("../../scripts/android-app/fetch-mihomo.js").absolutePath)
    // Node 24 and later use the proxy variables of the shell when this is set (a machine behind a proxy); it does nothing otherwise.
    environment("NODE_USE_ENV_PROXY", "1")
    inputs.file(rootProject.file("mihomo.json"))
    outputs.file(file("src/main/jniLibs/arm64-v8a/libmihomo.so"))
    outputs.dir(file("src/main/assets/licenses"))
}
tasks.named("preBuild") { dependsOn(fetchMihomo) }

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
            isMinifyEnabled = false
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
        // The core is shipped byte for byte as its authors built it: the build's strip step would rewrite it (scripts/android-app/build.js checks the hash in the APK).
        jniLibs.keepDebugSymbols += "**/libmihomo.so"
        resources.excludes += setOf("META-INF/LICENSE*", "META-INF/AL2.0", "META-INF/LGPL2.1")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    // Reads and writes the YAML of the Clash profile (core/VpnConfig.kt). Pure Java, no java.beans, so it runs on Android and in the unit tests.
    implementation("org.snakeyaml:snakeyaml-engine:2.8")

    testImplementation("junit:junit:4.13.2")
}
