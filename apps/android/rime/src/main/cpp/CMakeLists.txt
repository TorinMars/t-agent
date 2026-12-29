cmake_minimum_required(VERSION 3.25)
project(tinput LANGUAGES CXX)

# The thin JNI layer over librime's C API. librime.so is built by native/build.py.
set(ANDROID_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../..")
add_library(rime SHARED IMPORTED)
set_target_properties(rime PROPERTIES IMPORTED_LOCATION "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/librime.so")

add_library(tinput SHARED tinput_jni.cpp)
target_compile_features(tinput PRIVATE cxx_std_17)
target_include_directories(tinput PRIVATE "${ANDROID_DIR}/../vendor/librime-source/1.19.0/src")
target_link_libraries(tinput PRIVATE rime)
target_link_options(tinput PRIVATE -Wl,-z,max-page-size=16384)
