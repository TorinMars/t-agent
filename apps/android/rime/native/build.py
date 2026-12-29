#!/usr/bin/env python3
"""Build librime (with librime-lua and Lua) for Android arm64 from the pinned sources.

Usage: python3 -I android/native/build.py [--force]

Fetch first: python3 -I shared/fetch.py librime-source leveldb marisa-trie opencc yaml-cpp librime-lua lua boost

The sources in vendor/ are copied into android/build/native/ and built there with the NDK, static libraries first, then one shared librime.so,
which is put into android/engine/src/main/jniLibs/arm64-v8a/ (ignored by git). Nothing is rebuilt while the pins and this script are unchanged.
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import time

NATIVE = os.path.dirname(os.path.abspath(__file__))
ANDROID = os.path.dirname(NATIVE)
ROOT = os.path.dirname(ANDROID)
VENDOR = os.path.abspath(os.environ.get("T_INPUT_VENDOR") or os.path.join(ROOT, "vendor"))
BUILD = os.path.join(ANDROID, "build", "native")
PREFIX = os.path.join(BUILD, "prefix")
OUTPUT = os.path.join(ANDROID, "engine", "src", "main", "jniLibs", "arm64-v8a", "librime.so")
STAMP = os.path.join(BUILD, "stamp")
PINS = ["librime-source", "leveldb", "marisa-trie", "opencc", "yaml-cpp", "librime-lua", "lua", "boost"]
NDK_VERSION = "27.2.12479018"
CMAKE_VERSION = "3.31.6"
ABI = "arm64-v8a"
MIN_SDK = 26


def find_sdk():
    for candidate in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"), os.path.expanduser("~/.local/android-sdk")):
        if candidate and os.path.isdir(os.path.join(candidate, "ndk")):
            return candidate
    sys.exit("no Android SDK with an NDK found (set ANDROID_HOME)")


def run(*args, **options):
    print("+ " + " ".join(args), flush=True)
    subprocess.run(list(args), check=True, **options)


def source(name, version, inner=None):
    path = os.path.join(VENDOR, name, version)
    if not os.path.isfile(os.path.join(path, ".t-input-pin")):
        sys.exit("%s %s is not fetched: python3 -I shared/fetch.py %s" % (name, version, name))
    return os.path.join(path, inner) if inner else path


def main(argv):
    force = "--force" in argv
    with open(os.path.join(ROOT, "shared", "pins.json")) as handle:
        pins = json.load(handle)
    with open(__file__, "rb") as handle:
        script = handle.read()
    stamp = hashlib.sha256(script + json.dumps([pins[n] for n in PINS], sort_keys=True).encode()).hexdigest()
    if not force and os.path.isfile(OUTPUT) and os.path.isfile(STAMP):
        with open(STAMP) as handle:
            if handle.read().strip() == stamp:
                print("librime for %s is up to date" % ABI)
                return

    sdk = find_sdk()
    ndk = os.path.join(sdk, "ndk", NDK_VERSION)
    cmake_bin = os.path.join(sdk, "cmake", CMAKE_VERSION, "bin")
    cmake = os.path.join(cmake_bin, "cmake")
    ninja = os.path.join(cmake_bin, "ninja")
    for needed in (ndk, cmake, ninja):
        if not os.path.exists(needed):
            sys.exit("missing: " + needed)
    start = time.time()
    shutil.rmtree(BUILD, ignore_errors=True)
    os.makedirs(BUILD)

    version = {name: pins[name]["version"] for name in PINS}
    lua_src = source("lua", version["lua"], "lua-" + version["lua"] + "/src")
    boost = source("boost", version["boost"], "boost_" + version["boost"].replace(".", "_"))

    # librime with librime-lua as a merged plugin and Lua in its thirdparty folder.
    rime = os.path.join(BUILD, "librime")
    shutil.copytree(source("librime-source", version["librime-source"]), rime, ignore=shutil.ignore_patterns(".git"))
    plugin = os.path.join(rime, "plugins", "lua")
    shutil.copytree(source("librime-lua", version["librime-lua"]), plugin, ignore=shutil.ignore_patterns(".git"))
    shutil.copytree(lua_src, os.path.join(plugin, "thirdparty", "lua5.4"),
                    ignore=shutil.ignore_patterns("lua.c", "luac.c", "lua.hpp", "Makefile"))

    jobs = str(os.cpu_count() or 4)
    paths = "-ffile-prefix-map=%s=. -ffile-prefix-map=%s=vendor -ffile-prefix-map=%s=ndk" % (BUILD, VENDOR, ndk)
    common = [
        "-G", "Ninja", "-DCMAKE_MAKE_PROGRAM=" + ninja,
        "-DCMAKE_TOOLCHAIN_FILE=" + os.path.join(ndk, "build", "cmake", "android.toolchain.cmake"),
        "-DANDROID_ABI=" + ABI, "-DANDROID_PLATFORM=android-%d" % MIN_SDK, "-DANDROID_STL=c++_static",
        "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_POSITION_INDEPENDENT_CODE=ON", "-DBUILD_SHARED_LIBS=OFF",
        "-DCMAKE_INSTALL_PREFIX=" + PREFIX, "-DCMAKE_FIND_ROOT_PATH=" + PREFIX,
        # Keep build paths out of the library.
        "-DCMAKE_C_FLAGS=" + paths, "-DCMAKE_CXX_FLAGS=" + paths,
        "-DCMAKE_POLICY_VERSION_MINIMUM=3.5",
    ]

    def configure(name, src, *options):
        out = os.path.join(BUILD, "obj", name)
        run(cmake, "-S", src, "-B", out, *common, *options)
        return out

    def build(out, *targets):
        command = [cmake, "--build", out, "-j", jobs]
        if targets:
            command += ["--target", *targets]
        run(*command)

    for name, options in (
        ("leveldb", ["-DLEVELDB_BUILD_TESTS=OFF", "-DLEVELDB_BUILD_BENCHMARKS=OFF", "-DHAVE_SNAPPY=OFF", "-DHAVE_CRC32C=OFF", "-DHAVE_ZSTD=OFF",
                     "-DHAVE_TCMALLOC=OFF"]),
        ("yaml-cpp", ["-DYAML_CPP_BUILD_TESTS=OFF", "-DYAML_CPP_BUILD_TOOLS=OFF", "-DYAML_CPP_BUILD_CONTRIB=OFF"]),
        ("marisa-trie", ["-DENABLE_TOOLS=OFF", "-DBUILD_TESTING=OFF"]),
    ):
        out = configure(name, source(name, version[name]), *options)
        build(out)
        run(cmake, "--install", out)

    # Only the OpenCC library: its data is built with host tools, and the simplified schema needs none of it.
    opencc_src = source("opencc", version["opencc"])
    out = configure("opencc", opencc_src, "-DUSE_SYSTEM_MARISA=ON", "-DOPENCC_ENABLE_INSTALL=OFF",
                    "-DCMAKE_INSTALL_PREFIX=/system",
                    "-DLIBMARISA=" + os.path.join(PREFIX, "lib", "libmarisa.a"), "-DCMAKE_CXX_FLAGS=%s -I%s/include" % (paths, PREFIX))
    build(out, "libopencc")
    include = os.path.join(PREFIX, "include", "opencc")
    os.makedirs(include, exist_ok=True)
    for folder in (os.path.join(opencc_src, "src"), os.path.join(out, "src")):
        for entry in os.listdir(folder):
            if entry.endswith((".h", ".hpp")):
                shutil.copy(os.path.join(folder, entry), include)
    shutil.copy(os.path.join(out, "src", "libopencc.a"), os.path.join(PREFIX, "lib"))

    out = configure(
        "rime", rime,
        "-DBUILD_SHARED_LIBS=ON", "-DBUILD_MERGED_PLUGINS=ON", "-DBUILD_STATIC=ON", "-DBUILD_TEST=OFF", "-DBUILD_DATA=OFF",
        "-DENABLE_LOGGING=OFF", "-DENABLE_EXTERNAL_PLUGINS=OFF",
        "-DBoost_INCLUDE_DIR=" + boost, "-DCMAKE_FIND_ROOT_PATH=%s;%s" % (PREFIX, boost),
        # opencc and marisa are static archives: the link order needs marisa after opencc.
        "-DCMAKE_SHARED_LINKER_FLAGS=-Wl,--exclude-libs,ALL -Wl,-z,max-page-size=16384",
    )
    build(out, "rime")

    built = os.path.join(out, "lib", "librime.so")
    strip = os.path.join(ndk, "toolchains", "llvm", "prebuilt", "darwin-x86_64" if sys.platform == "darwin" else "linux-x86_64", "bin", "llvm-strip")
    os.makedirs(os.path.dirname(OUTPUT), exist_ok=True)
    run(strip, "--strip-unneeded", "-o", OUTPUT, built)
    with open(STAMP, "w") as handle:
        handle.write(stamp + "\n")
    print("built %s: %d bytes (%d unstripped) in %d s" % (OUTPUT, os.path.getsize(OUTPUT), os.path.getsize(built), time.time() - start))


if __name__ == "__main__":
    main(sys.argv[1:])
