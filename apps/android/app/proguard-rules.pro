# R8 for the release build ("Size" in docs/design/android-music.md). The aim is to shrink the libraries (Media3, Guava, AndroidX, Material, Kotlin), which
# ship their own rules, without risk to the app: nothing is renamed, and every class of the app is kept whole (the services, receivers and screens of the
# manifest, the native launcher's JNI methods, the classes the page bridge and the accessibility services use).
-dontobfuscate
-keep class local.tagent.android.** { *; }
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod

# The YAML engine of the VPN profile and the ZXing scanner are kept whole: small, and used in ways this file cannot list one by one.
-keep class org.snakeyaml.engine.** { *; }
-keep class com.google.zxing.** { *; }
-keep class com.journeyapps.barcodescanner.** { *; }
-dontwarn java.beans.**
