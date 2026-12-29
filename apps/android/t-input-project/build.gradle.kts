// The Android keyboard of T-Input. engine/ holds librime and its JNI layer, app/ the keyboard. The versions of the tools are set here.
plugins {
    id("com.android.application") version "8.7.3" apply false
    id("com.android.library") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}

// The one version of T-Input (../VERSION, shared with the Mac build) and its Android version code.
val versionName: String = rootProject.file("../VERSION").readText().trim()
extra["tinputVersionName"] = versionName
extra["tinputVersionCode"] = versionName.split(".").map { it.toInt() }.let { (major, minor, patch) -> major * 1_000_000 + minor * 1_000 + patch }
