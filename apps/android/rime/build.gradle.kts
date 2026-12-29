plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// librime.so is built from the pinned sources (native/build.py; nothing is rebuilt while the pins are unchanged) and the engine data from the pinned
// rime-ice (shared/assemble.py). Fetch the pins first, see android/README.md.
val buildRime = tasks.register<Exec>("buildRime") {
    group = "t-input"
    description = "Builds librime for arm64."
    workingDir = rootProject.projectDir
    commandLine("python3", "-I", rootProject.file("native/build.py").absolutePath)
}

val dataDir = layout.buildDirectory.dir("rime-assets")
val assembleData = tasks.register<Exec>("assembleRimeData") {
    group = "t-input"
    description = "Puts the pinned schema and dictionaries into the assets."
    val script = rootProject.file("../shared/assemble.py")
    inputs.file(script)
    inputs.file(rootProject.file("../shared/pins.json"))
    inputs.dir(rootProject.file("../shared/rime"))
    outputs.dir(dataDir)
    val out = dataDir.get().asFile
    doFirst { delete(out) }
    commandLine("python3", "-I", script.absolutePath, File(out, "rime").absolutePath)
}

tasks.named("preBuild") { dependsOn(buildRime, assembleData) }

android {
    namespace = "local.tinput.engine"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    defaultConfig {
        minSdk = 26
        ndk { abiFilters += "arm64-v8a" }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        externalNativeBuild { cmake { arguments += "-DANDROID_STL=c++_static" } }
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.31.6"
        }
    }
    sourceSets["main"].assets.srcDir(dataDir)
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("junit:junit:4.13.2")
}
