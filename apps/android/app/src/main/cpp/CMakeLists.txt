# The launcher of the VPN core (launcher.c): a tiny JNI library that starts the mihomo executable as its own process with the VpnService's tun file
# descriptor left open for it, which Java's ProcessBuilder cannot do. "The fd launcher" in docs/design/android-vpn.md.
cmake_minimum_required(VERSION 3.22.1)
project(tagentlauncher C)
add_library(tagentlauncher SHARED launcher.c)
target_compile_options(tagentlauncher PRIVATE -Wall -Wextra -Werror -O2)
# Android 15 devices with 16 KB pages need libraries aligned to it.
target_link_options(tagentlauncher PRIVATE -Wl,-z,max-page-size=16384)
