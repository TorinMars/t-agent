import Foundation

/// Opens an app once a process has ended. The shell that waits runs in a session of its own: launchd ends the processes left in
/// an application's process group when the application ends, and a plain child would go with it.
public enum DetachedStart {
    /// `$1` the process to wait for (at most a minute), `$2` the bundle to open.
    static let script = """
    n=0
    while kill -0 "$1" 2>/dev/null; do
        n=$((n + 1))
        [ "$n" -gt 300 ] && exit 1
        sleep 0.2
    done
    exec /usr/bin/open -g "$2"
    """

    /// False when the shell could not be started.
    public static func open(_ bundle: String, after pid: Int32) -> Bool {
        var attributes: posix_spawnattr_t?
        var files: posix_spawn_file_actions_t?
        guard posix_spawnattr_init(&attributes) == 0 else { return false }
        defer { posix_spawnattr_destroy(&attributes) }
        guard posix_spawn_file_actions_init(&files) == 0 else { return false }
        defer { posix_spawn_file_actions_destroy(&files) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT))
        for descriptor: Int32 in 0...2 {
            posix_spawn_file_actions_addopen(&files, descriptor, "/dev/null", O_RDWR, 0)
        }
        let arguments = ["/bin/sh", "-c", script, "sh", String(pid), bundle]
        var argv: [UnsafeMutablePointer<CChar>?] = arguments.map { strdup($0) } + [nil]
        var envp: [UnsafeMutablePointer<CChar>?] = [strdup("PATH=/usr/bin:/bin"), strdup("HOME=" + NSHomeDirectory()), nil]
        defer { (argv + envp).forEach { free($0) } }
        var child = pid_t()
        return posix_spawn(&child, "/bin/sh", &files, &attributes, &argv, &envp) == 0
    }
}
