cmake_minimum_required(VERSION 3.25)
project(tagent_rime LANGUAGES CXX)

# The thin JNI layer over librime's C API. librime.so and rime_api.h are put in place by native/build.py.
add_library(rime SHARED IMPORTED)
set_target_properties(rime PROPERTIES IMPORTED_LOCATION "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/librime.so")

add_library(tagentrime SHARED tagent_rime_jni.cpp)
target_compile_features(tagentrime PRIVATE cxx_std_17)
target_include_directories(tagentrime PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_link_libraries(tagentrime PRIVATE rime)
target_link_options(tagentrime PRIVATE -Wl,-z,max-page-size=16384)
