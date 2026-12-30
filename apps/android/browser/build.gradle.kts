plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// The phone browser (T-Agent Browser): its activity and WebViews, in the process :browser ("The phone browser joins the app" in docs/design/app-merge.md). Its
// resources start with browser_ so that they cannot be replaced by the app's of the same name. The app keeps its classes (proguard-rules.pro of :app).
android {
    namespace = "local.tagent.android.browser"
    compileSdk = 35
    resourcePrefix = "browser_"

    defaultConfig {
        // The app's: the browser's components are off below Android 10 (BrowserComponent.kt), where the browser role does not exist.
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
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303") // org.json is only a stub in the unit tests' android.jar

    androidTestImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
