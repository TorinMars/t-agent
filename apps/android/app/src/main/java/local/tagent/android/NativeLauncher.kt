package local.tagent.android

/**
 * The fd launcher ("The fd launcher" in docs/design/android-vpn.md): the few lines of C in `src/main/cpp/launcher.c` that start the VPN core as a process of its own with
 * the VpnService's tun descriptor left open for it, which Java's ProcessBuilder cannot do. The core is the official mihomo executable, unmodified (`libmihomo.so` in the
 * app's native library folder).
 */
object NativeLauncher {
    init {
        System.loadLibrary("tagentlauncher")
    }

    /** Starts `bin` with `args` (after the program name) in `workDir`, standard output and error appended to `logPath`; the pid, or minus the errno when it did not start. */
    @JvmStatic external fun start(bin: String, args: Array<String>, workDir: String, tunFd: Int, logPath: String): Int

    /** -1 while the process runs; its exit code once it ended (128 plus the signal when a signal ended it). */
    @JvmStatic external fun poll(pid: Int): Int

    /**
     * Blocks until the process ends and returns its exit code like [poll]; 255 when it is not this process's child any more ([stop] or [poll] reaped
     * it). The service's watch thread sleeps in it, so watching the core wakes nothing while it runs.
     */
    @JvmStatic external fun waitFor(pid: Int): Int

    /** SIGTERM, up to 2 seconds of waiting, then SIGKILL; returns the exit code. */
    @JvmStatic external fun stop(pid: Int): Int
}
