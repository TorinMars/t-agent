// set-default-browser: the small native helper of T-Agent Browser (item 1.6, "Default-browser registration" in docs/design/browser-app.md).
// macOS has one call that makes an app the default handler of a URL scheme (NSWorkspace.setDefaultApplication, macOS 12+); Electron does not wrap it.
//
//   set-default-browser [--set] [--app <path to the .app>]   make the app the default handler of http and https (macOS asks the person to confirm)
//   set-default-browser --status                            print the current default handler of http and https, changes nothing
//   set-default-browser --self-test                         check the logic against a fake workspace; touches no setting
//
// The app is, by default, the bundle that holds this helper (<App>.app/Contents/Resources/set-default-browser). Built by scripts/build-browser-app.js
// (swiftc, target macOS 12) and put into the app's Resources. Exit code 0 = done, 1 = a failure (the reason is on stderr).
import AppKit
import Foundation

let schemes = ["http", "https"]

// The part of NSWorkspace this helper uses, so the self-test can replace it with a fake.
protocol Workspace {
    func defaultApplication(forScheme scheme: String) -> URL?
    func setDefaultApplication(at appURL: URL, scheme: String, completion: @escaping (Error?) -> Void)
}

struct SystemWorkspace: Workspace {
    func defaultApplication(forScheme scheme: String) -> URL? {
        guard let probe = URL(string: "\(scheme)://example.com/") else { return nil }
        return NSWorkspace.shared.urlForApplication(toOpen: probe)
    }
    func setDefaultApplication(at appURL: URL, scheme: String, completion: @escaping (Error?) -> Void) {
        NSWorkspace.shared.setDefaultApplication(at: appURL, toOpenURLsWithScheme: scheme, completion: completion)
    }
}

// The .app that holds a file (the first path part that ends in ".app"), or nil.
func appBundleURL(containing path: String) -> URL? {
    var parts: [String] = []
    for part in path.split(separator: "/", omittingEmptySubsequences: true) {
        parts.append(String(part))
        if part.hasSuffix(".app") { return URL(fileURLWithPath: "/" + parts.joined(separator: "/"), isDirectory: true) }
    }
    return nil
}

func describe(_ url: URL?) -> String {
    guard let url = url else { return "none" }
    let id = Bundle(url: url)?.bundleIdentifier ?? "unknown bundle id"
    return "\(id) (\(url.path))"
}

// "http: <id> (<path>)" for every scheme, one per line.
func statusLines(_ workspace: Workspace) -> [String] {
    return schemes.map { "\($0): \(describe(workspace.defaultApplication(forScheme: $0)))" }
}

// Sets the schemes one after the other (the second after the first was accepted); stops at the first error. Calls `done` with nil or the message.
func setDefaults(_ workspace: Workspace, app: URL, remaining: [String] = schemes, done: @escaping (String?) -> Void) {
    guard let scheme = remaining.first else { done(nil); return }
    workspace.setDefaultApplication(at: app, scheme: scheme) { error in
        if let error = error { done("Could not set the default for \(scheme): \(error.localizedDescription)"); return }
        setDefaults(workspace, app: app, remaining: Array(remaining.dropFirst()), done: done)
    }
}

// MARK: self-test

final class FakeWorkspace: Workspace {
    var calls: [String] = []
    var failScheme: String? = nil
    var current: [String: URL] = [:]
    func defaultApplication(forScheme scheme: String) -> URL? { return current[scheme] }
    func setDefaultApplication(at appURL: URL, scheme: String, completion: @escaping (Error?) -> Void) {
        calls.append("\(scheme)=\(appURL.path)")
        if failScheme == scheme { completion(NSError(domain: "fake", code: 1, userInfo: [NSLocalizedDescriptionKey: "refused"])); return }
        current[scheme] = appURL
        completion(nil)
    }
}

func selfTest() -> Int32 {
    var failures: [String] = []
    func check(_ ok: Bool, _ what: String) { if !ok { failures.append(what) } }

    check(appBundleURL(containing: "/Applications/T-Agent Browser.app/Contents/Resources/set-default-browser")?.path == "/Applications/T-Agent Browser.app", "finds the app that holds the helper")
    check(appBundleURL(containing: "/usr/local/bin/set-default-browser") == nil, "a helper outside an app has no bundle")
    check(describe(nil) == "none", "no handler reads as none")

    let app = URL(fileURLWithPath: "/Applications/T-Agent Browser.app", isDirectory: true)
    let fake = FakeWorkspace()
    var result: String?? = .none
    setDefaults(fake, app: app) { result = .some($0) }
    check(fake.calls == ["http=/Applications/T-Agent Browser.app", "https=/Applications/T-Agent Browser.app"], "sets http, then https, to the given app")
    check(result != nil && result! == nil, "a clean run reports no error")
    check(statusLines(fake).count == 2 && statusLines(fake)[0].hasPrefix("http: "), "status has one line per scheme")

    let failing = FakeWorkspace()
    failing.failScheme = "http"
    var failure: String?? = .none
    setDefaults(failing, app: app) { failure = .some($0) }
    check(failing.calls.count == 1, "stops at the first refused scheme")
    check(failure != nil && failure!?.contains("http") == true && failure!?.contains("refused") == true, "reports the scheme and the reason")

    if failures.isEmpty { print("set-default-browser self-test: ok"); return 0 }
    for failure in failures { FileHandle.standardError.write(Data("self-test failed: \(failure)\n".utf8)) }
    print("set-default-browser self-test: FAILED")
    return 1
}

// MARK: main

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.contains("--self-test") { exit(selfTest()) }
if arguments.contains("--status") {
    for line in statusLines(SystemWorkspace()) { print(line) }
    exit(0)
}
for argument in arguments where argument.hasPrefix("--") && argument != "--set" && argument != "--app" {
    fail("Unknown option \(argument). Use --set, --status or --self-test.")
}
var appURL: URL?
if let index = arguments.firstIndex(of: "--app") {
    guard index + 1 < arguments.count else { fail("--app needs the path of the .app") }
    appURL = URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
} else {
    let me = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().path
    appURL = appBundleURL(containing: me)
}
guard let target = appURL, FileManager.default.fileExists(atPath: target.appendingPathComponent("Contents/Info.plist").path) else {
    fail("This helper is not inside an app bundle; pass --app <path to the .app>.")
}
setDefaults(SystemWorkspace(), app: target) { error in
    if let error = error { fail(error) }
    print("Default browser set to \(target.path)")
    exit(0)
}
// The system's confirmation sheet waits for the person; give up after two minutes.
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { fail("Timed out waiting for the confirmation.") }
RunLoop.main.run()
