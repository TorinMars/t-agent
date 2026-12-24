// Starts and stops the VPN core (the mihomo executable) as a child process of the app, "The fd launcher" in docs/design/android-vpn.md.
//
// Why this exists: the VpnService hands the app a tun file descriptor, and the core (a separate process under the same UID) must read and write packets on it.
// Java's ProcessBuilder closes every descriptor it does not know before exec, so the descriptor cannot be passed that way. This library forks, keeps exactly
// that one descriptor open in the child (the close-on-exec flag cleared, everything else above 2 closed), points the standard output and error at a log file,
// and runs the executable. Nothing else is in it: no network, no parsing, no knowledge of mihomo.
//
//   start(bin, args, workDir, tunFd, logPath) -> pid (> 0), or -errno when the process could not be started (a failed exec is reported through a pipe);
//                 tunFd -1: the process gets no descriptor (the private network's helper beside the VPN)
//   poll(pid)  -> -1 while it runs; its exit code once it ended (128 + the signal when a signal ended it); the child is reaped by this call
//   waitFor(pid) -> blocks until the process ends and returns its exit code like poll (255 when it is not our child any more: stop() or poll() reaped it).
//                 The service's watch thread sleeps in it instead of polling once a second (no wake-up while the core runs).
//   stop(pid)  -> SIGTERM, up to 2 s of waiting, then SIGKILL; returns the exit code like poll
#define _GNU_SOURCE 1 // pipe2
#include <errno.h>
#include <fcntl.h>
#include <jni.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAX_CLOSE_FD 32768

static int exit_code_of(int status) {
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
    return 255;
}

static void sleep_ms(long ms) {
    struct timespec spec = { ms / 1000, (ms % 1000) * 1000000L };
    nanosleep(&spec, NULL);
}

// Only async-signal-safe calls between fork and exec (plus nothing that allocates).
static void child_run(const char *bin, char *const argv[], const char *work_dir, int tun_fd, const char *log_path, int report_fd) {
    sigset_t empty;
    sigemptyset(&empty);
    sigprocmask(SIG_SETMASK, &empty, NULL);
    for (int sig = 1; sig < 32; sig++) {
        if (sig != SIGKILL && sig != SIGSTOP) signal(sig, SIG_DFL);
    }
    int null_fd = open("/dev/null", O_RDONLY);
    int log_fd = open(log_path, O_WRONLY | O_CREAT | O_APPEND, 0600);
    if (log_fd < 0 || null_fd < 0) goto fail;
    if (dup2(null_fd, 0) < 0 || dup2(log_fd, 1) < 0 || dup2(log_fd, 2) < 0) goto fail;
    if (work_dir[0] != '\0' && chdir(work_dir) < 0) goto fail;
    // The tun descriptor stays open for the executable; every other descriptor above 2 is closed (the report pipe is close-on-exec and closes itself).
    if (tun_fd >= 0 && fcntl(tun_fd, F_SETFD, 0) < 0) goto fail;
    struct rlimit limit;
    int top = MAX_CLOSE_FD;
    if (getrlimit(RLIMIT_NOFILE, &limit) == 0 && limit.rlim_cur != RLIM_INFINITY && (int) limit.rlim_cur < top) top = (int) limit.rlim_cur;
    for (int fd = 3; fd < top; fd++) {
        if (fd != tun_fd && fd != report_fd) close(fd);
    }
    execv(bin, argv);
fail:;
    int error = errno;
    ssize_t ignored = write(report_fd, &error, sizeof(error));
    (void) ignored;
    _exit(127);
}

JNIEXPORT jint JNICALL Java_local_tagent_android_NativeLauncher_start(JNIEnv *env, jclass clazz, jstring bin, jobjectArray args, jstring work_dir, jint tun_fd, jstring log_path) {
    (void) clazz;
    if (tun_fd != -1 && tun_fd < 3) return -EINVAL;
    const char *bin_c = (*env)->GetStringUTFChars(env, bin, NULL);
    const char *work_c = (*env)->GetStringUTFChars(env, work_dir, NULL);
    const char *log_c = (*env)->GetStringUTFChars(env, log_path, NULL);
    jsize count = (*env)->GetArrayLength(env, args);
    char **argv = calloc((size_t) count + 2, sizeof(char *));
    jstring *held = calloc((size_t) count + 1, sizeof(jstring));
    int result = -ENOMEM;
    int pipe_fds[2] = { -1, -1 };
    if (bin_c && work_c && log_c && argv && held) {
        argv[0] = (char *) bin_c;
        for (jsize i = 0; i < count; i++) {
            held[i] = (jstring) (*env)->GetObjectArrayElement(env, args, i);
            argv[i + 1] = (char *) (*env)->GetStringUTFChars(env, held[i], NULL);
        }
        if (pipe2(pipe_fds, O_CLOEXEC) < 0) {
            result = -errno;
        } else {
            pid_t pid = fork();
            if (pid < 0) {
                result = -errno;
            } else if (pid == 0) {
                child_run(bin_c, argv, work_c, tun_fd, log_c, pipe_fds[1]);
            } else {
                close(pipe_fds[1]);
                pipe_fds[1] = -1;
                int error = 0;
                ssize_t got;
                do { got = read(pipe_fds[0], &error, sizeof(error)); } while (got < 0 && errno == EINTR);
                if (got == (ssize_t) sizeof(error)) { // the exec failed
                    int status;
                    waitpid(pid, &status, 0);
                    result = -(error ? error : EIO);
                } else {
                    result = (int) pid;
                }
            }
        }
        for (jsize i = 0; i < count; i++) {
            if (held[i]) {
                if (argv[i + 1]) (*env)->ReleaseStringUTFChars(env, held[i], argv[i + 1]);
                (*env)->DeleteLocalRef(env, held[i]);
            }
        }
    }
    if (pipe_fds[0] >= 0) close(pipe_fds[0]);
    if (pipe_fds[1] >= 0) close(pipe_fds[1]);
    free(argv);
    free(held);
    if (bin_c) (*env)->ReleaseStringUTFChars(env, bin, bin_c);
    if (work_c) (*env)->ReleaseStringUTFChars(env, work_dir, work_c);
    if (log_c) (*env)->ReleaseStringUTFChars(env, log_path, log_c);
    return result;
}

JNIEXPORT jint JNICALL Java_local_tagent_android_NativeLauncher_poll(JNIEnv *env, jclass clazz, jint pid) {
    (void) env;
    (void) clazz;
    int status = 0;
    pid_t got = waitpid((pid_t) pid, &status, WNOHANG);
    if (got == 0) return -1;
    if (got < 0) return errno == ECHILD ? 255 : -1; // not our child any more (reaped already)
    return exit_code_of(status);
}

JNIEXPORT jint JNICALL Java_local_tagent_android_NativeLauncher_waitFor(JNIEnv *env, jclass clazz, jint pid) {
    (void) env;
    (void) clazz;
    int status = 0;
    pid_t got;
    do { got = waitpid((pid_t) pid, &status, 0); } while (got < 0 && errno == EINTR);
    if (got < 0) return 255; // not our child any more (reaped by stop or poll)
    return exit_code_of(status);
}

JNIEXPORT jint JNICALL Java_local_tagent_android_NativeLauncher_stop(JNIEnv *env, jclass clazz, jint pid) {
    (void) env;
    (void) clazz;
    int status = 0;
    pid_t got = waitpid((pid_t) pid, &status, WNOHANG);
    if (got != 0) return got < 0 ? 255 : exit_code_of(status);
    kill((pid_t) pid, SIGTERM);
    for (int waited = 0; waited < 2000; waited += 50) {
        got = waitpid((pid_t) pid, &status, WNOHANG);
        if (got != 0) return got < 0 ? 255 : exit_code_of(status);
        sleep_ms(50);
    }
    kill((pid_t) pid, SIGKILL);
    got = waitpid((pid_t) pid, &status, 0);
    return got < 0 ? 255 : exit_code_of(status);
}
