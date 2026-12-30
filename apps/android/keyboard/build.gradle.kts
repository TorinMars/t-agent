plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// The keyboard (T-Input): the InputMethodService, its views and settings, in the process :ime ("Processes" in docs/design/app-merge.md). Its manifest asks
// for no permission, and its resources start with input_ so that they cannot be replaced by the app's of the same name.
android {
    namespace = "local.tagent.android.keyboard"
    compileSdk = 35
    resourcePrefix = "input_"

    defaultConfig {
        minSdk = 26
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    // A library's test APK would otherwise target minSdk, and Android 14+ covers such an app with a warning that the on-device tests cannot see past.
    testOptions { targetSdk = 35 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    // VoiceProtocolTest replays the recorded exchanges the page and the Mac replay too.
    testOptions.unitTests.all { it.systemProperty("tagent.speechProtocol", rootProject.file("../../test-support/speech-protocol.json").absolutePath) }
    // WordBookTest replays the merge cases the Mac replays too.
    testOptions.unitTests.all { it.systemProperty("tagent.inputWords", rootProject.file("../../test-support/input-words.json").absolutePath) }
}

dependencies {
    implementation(project(":rime"))
    implementation(project(":wire"))
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")

    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("junit:junit:4.13.2")
}
