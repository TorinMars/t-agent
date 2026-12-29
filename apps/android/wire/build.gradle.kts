plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// What the app (main process) and the keyboard (:ime) both use: the JSON reader, the WebSocket client and the names of the calls between the two
// processes. Pure Kotlin under core/, no dependency, no resources.
android {
    namespace = "local.tagent.android.wire"
    compileSdk = 35

    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
