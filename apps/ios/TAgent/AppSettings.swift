// T-Agent iPhone app: the pure rules of App settings ("The settings tree" in docs/design/ios-app.md): the items of its first level in order, the
// script that opens the page's own Settings ("Service settings"), the check for updates (the engine's version against the app's; the app is built
// from the same T-Agent version) and the update link (an App Store or TestFlight page, set in Info.plist as TAgentUpdateURL; nothing else is opened).
import Foundation

/// The first level of App settings, in this order.
enum AppSettingsItem: Int, CaseIterable {
    case account, service, about

    var title: String {
        switch self {
        case .account: return "Account and security"
        case .service: return "Service settings"
        case .about: return "About"
        }
    }
}

/// Run in the page to open its own Settings sheet as it is (h5.js `openServiceSettings`; an older page has only `openSettings`). The answer is "ok",
/// or "no" when the page is not loaded yet: the app then loads `serviceSettingsPath`.
let serviceSettingsScript = "(function(){var u=window.H5UI,a=u&&u.actions;if(a&&a.openServiceSettings){a.openServiceSettings();return 'ok';}"
    + "if(a&&a.openSettings){a.openSettings();return 'ok';}return 'no';})()"

/// The page path that opens the Settings sheet when the page loads (h5.js: `?settings=service`).
let serviceSettingsPath = "/?settings=service"

/// Whether the answer of `serviceSettingsScript` says the sheet was opened.
func serviceSettingsOpened(_ answer: Any?) -> Bool {
    (answer as? String) == "ok"
}

/// Run in the page (callAsyncJavaScript, with the page's own login): the engine's version, or null.
let engineVersionScript = "const r = await fetch('/api/system/version', { credentials: 'same-origin', cache: 'no-store' });"
    + " if (!r.ok) return null; const j = await r.json(); return typeof j.app_version === 'string' ? j.app_version : null;"

/// The numbers of a version "X.Y.Z" (a suffix after "-" or "+" is ignored), or nil when it is not one.
func versionNumbers(_ text: String) -> [Int]? {
    let core = text.trimmingCharacters(in: .whitespaces).split(whereSeparator: { $0 == "-" || $0 == "+" }).first.map(String.init) ?? ""
    let parts = core.split(separator: ".", omittingEmptySubsequences: false)
    guard !parts.isEmpty, parts.count <= 4 else { return nil }
    var numbers: [Int] = []
    for part in parts {
        guard !part.isEmpty, part.count <= 9, part.allSatisfy({ $0.isASCII && $0.isNumber }), let value = Int(part) else { return nil }
        numbers.append(value)
    }
    return numbers
}

/// -1, 0 or 1 as `a` is older than, the same as or newer than `b`; nil when either is not a version.
func compareVersions(_ a: String, _ b: String) -> Int? {
    guard let left = versionNumbers(a), let right = versionNumbers(b) else { return nil }
    for index in 0..<max(left.count, right.count) {
        let x = index < left.count ? left[index] : 0
        let y = index < right.count ? right[index] : 0
        if x != y { return x < y ? -1 : 1 }
    }
    return 0
}

/// What "Check for updates" found.
enum UpdateCheckResult: Equatable {
    /// The engine runs this version.
    case upToDate(String)
    /// The engine runs a newer version: an app of that version can be installed.
    case available(String)
    /// The engine is older than this app.
    case engineOlder(String)
    /// The engine did not answer, or not with a version.
    case unknown
}

func updateCheck(app: String, engine: String?) -> UpdateCheckResult {
    guard let engine = engine, let order = compareVersions(engine, app) else { return .unknown }
    if order > 0 { return .available(engine) }
    if order < 0 { return .engineOlder(engine) }
    return .upToDate(engine)
}

/// The Info.plist key of the update link.
let updateURLKey = "TAgentUpdateURL"

/// The App Store or TestFlight page to open for "Update now": only an https address on apps.apple.com or testflight.apple.com, without a login part.
func updateLink(_ value: Any?) -> URL? {
    guard let text = (value as? String)?.trimmingCharacters(in: .whitespaces), !text.isEmpty, text.count <= 500,
          let url = URL(string: text), url.scheme?.lowercased() == "https", url.user == nil, url.password == nil, url.port == nil,
          let host = url.host?.lowercased(), host == "apps.apple.com" || host == "testflight.apple.com" else { return nil }
    return url
}

/// What "Update now" says when no update link is set: the app is installed from Xcode on the person's own Mac.
func updateHowTo(version: String?) -> String {
    let target = version.map { "version \($0)" } ?? "the new version"
    return "This app is installed from Xcode. To install \(target): on your Mac, pull the T-Agent repository, open apps/ios/T-Agent.xcodeproj in Xcode, "
        + "connect this iPhone and press Run. Your engine and settings stay."
}

/// The line under "Check for updates".
func updateCheckText(_ result: UpdateCheckResult) -> String {
    switch result {
    case .upToDate(let version): return "Up to date (\(version))"
    case .available(let version): return "Version \(version) is available"
    case .engineOlder(let version): return "Your engine runs \(version), which is older than this app"
    case .unknown: return "The engine could not be reached"
    }
}
