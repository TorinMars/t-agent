// T-Agent.app: reopening the installed app from the page ("Running app" in docs/design/mac-app.md). The server rebuilds and replaces the bundle
// while this process runs the old one, so the page offers "Reopen" and posts 'reopen' to the `tagentReopen` handler (MainWindow.swift). The new app
// is started only after this one has ended: a short detached shell waits for the process id to go away, then runs /usr/bin/open on the bundle's path.
// The decisions are pure (covered by --self-test); nothing here runs in the self-test. See main.swift.
import AppKit

/// The bundle id of the app (scripts/build-mac-app.js).
let appBundleID = "local.t-agent.app"

/// The bundle to start: the installed one in the order the server looks (services/app-info.js): ~/Applications, then /Applications, only when its
/// bundle id is this app's; else the bundle this process runs from. Nil when there is no app bundle at all (a bare binary).
func reopenBundlePath(home: String, running: String, bundleID: (String) -> String?) -> String? {
    let installed = [(home as NSString).appendingPathComponent("Applications/T-Agent.app"), "/Applications/T-Agent.app"]
    if let found = installed.first(where: { bundleID($0) == appBundleID }) { return found }
    return running.hasSuffix(".app") ? running : nil
}

/// The command that starts `bundle` after process `pid` has ended (at most 30 s; then it gives up). The path is an argument, never script text.
func reopenCommand(pid: Int32, bundle: String) -> (path: String, arguments: [String]) {
    let script = "i=0; while /bin/kill -0 \"$1\" 2>/dev/null; do i=$((i+1)); [ $i -gt 150 ] && exit 1; /bin/sleep 0.2; done; exec /usr/bin/open -n \"$2\""
    return ("/bin/sh", ["-c", script, "t-agent-reopen", String(pid), bundle])
}

/// The bundle id in `<bundle>/Contents/Info.plist`, read from the file (Bundle caches what it read first).
func bundleIdentifier(at bundle: String) -> String? {
    let plist = (bundle as NSString).appendingPathComponent("Contents/Info.plist")
    return NSDictionary(contentsOfFile: plist)?["CFBundleIdentifier"] as? String
}

/// Starts the waiter and quits. When it cannot be started, this app stays open.
func reopenInstalledApp() {
    guard let bundle = reopenBundlePath(home: NSHomeDirectory(), running: Bundle.main.bundlePath, bundleID: bundleIdentifier(at:)) else { return }
    let command = reopenCommand(pid: ProcessInfo.processInfo.processIdentifier, bundle: bundle)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: command.path)
    process.arguments = command.arguments
    do { try process.run() } catch {
        NSLog("T-Agent: could not reopen: %@", error.localizedDescription)
        return
    }
    NSApp.terminate(nil)
}
