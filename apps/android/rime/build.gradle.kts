import groovy.json.JsonSlurper

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// librime and its JNI layer for the keyboard ("Engine" in docs/design/input-engine.md). The engine is built from the pinned sources by native/build.py
// (nothing is rebuilt while the pins are unchanged; needs Python 3, the NDK and CMake 3.31.6). The dictionary is not in the APK: the app downloads the pinned
// rime-ice release on first use, so only its address and checksum are built in, from apps/input-shared/pins.json.
// -PnoNative leaves the native part out, for runs of the unit tests where the tools of the native build are not there.
val noNative = providers.gradleProperty("noNative").isPresent

@Suppress("UNCHECKED_CAST")
val pins = JsonSlurper().parse(rootProject.file("../input-shared/pins.json")) as Map<String, Map<String, String>>

val buildRime = tasks.register<Exec>("buildRime") {
    group = "t-agent"
    description = "Builds librime for arm64."
    workingDir = rootProject.projectDir
    commandLine("python3", "-I", file("native/build.py").absolutePath)
}

// Our own Rime patches, the only data the APK carries for the engine.
val assets = layout.buildDirectory.dir("input-assets")
val copyPatches = tasks.register<Copy>("copyRimePatches") {
    from(rootProject.file("../input-shared/rime"))
    into(assets.map { it.dir("rime/user") })
}

tasks.named("preBuild") {
    dependsOn(copyPatches)
    if (!noNative) dependsOn(buildRime)
}

android {
    namespace = "local.tagent.android.rime"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    defaultConfig {
        minSdk = 26
        ndk { abiFilters += "arm64-v8a" }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        externalNativeBuild { cmake { arguments += "-DANDROID_STL=c++_static" } }
        buildConfigField("String", "DICTIONARY_VERSION", "\"${pins.getValue("rime-ice").getValue("version")}\"")
        buildConfigField("String", "DICTIONARY_URL", "\"${pins.getValue("rime-ice").getValue("url")}\"")
        buildConfigField("String", "DICTIONARY_SHA256", "\"${pins.getValue("rime-ice").getValue("sha256")}\"")
        buildConfigField("String", "WORDS_URL", "\"${pins.getValue("frequency-words").getValue("url")}\"")
        buildConfigField("String", "WORDS_SHA256", "\"${pins.getValue("frequency-words").getValue("sha256")}\"")
        buildConfigField("String", "LIBRIME_VERSION", "\"${pins.getValue("librime-source").getValue("version")}\"")
        consumerProguardFiles("consumer-rules.pro")
    }
    if (!noNative) {
        externalNativeBuild {
            cmake {
                path = file("src/main/cpp/CMakeLists.txt")
                version = "3.31.6"
            }
        }
    }
    buildFeatures { buildConfig = true }
    sourceSets["main"].assets.srcDir(assets)
    // A library's test APK would otherwise target minSdk, and Android 14+ covers such an app with a warning that the on-device tests cannot see past.
    testOptions { targetSdk = 35 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("junit:junit:4.13.2")
}
