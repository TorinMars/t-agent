// T-Agent iPhone app: which addresses stay in the web view and which open in Safari, who may talk to the app from the page,
// the camera and microphone rule, and download names. Pure functions (Foundation only), covered by the self-test.
import Foundation

// MARK: - Origins

/// Scheme, host and port of an http(s) address; the port is the effective one (80 or 443 when none is written).
struct Origin: Equatable {
    var scheme: String
    var host: String
    var port: Int
}

func origin(of url: URL) -> Origin? {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), let scheme = parts.scheme?.lowercased(),
          scheme == "http" || scheme == "https", let host = parts.percentEncodedHost, !host.isEmpty else { return nil }
    return Origin(scheme: scheme, host: host.lowercased(), port: parts.port ?? (scheme == "https" ? 443 : 80))
}

func sameOrigin(_ url: URL, _ server: URL) -> Bool {
    guard let a = origin(of: url), let b = origin(of: server) else { return false }
    return a == b
}

/// A WKSecurityOrigin-like triple (protocol, host, port 0 meaning the default) against the server.
func sameOrigin(scheme: String, host: String, port: Int, server: URL) -> Bool {
    let lower = scheme.lowercased()
    guard lower == "http" || lower == "https", let target = origin(of: server) else { return false }
    let effective = port == 0 ? (lower == "https" ? 443 : 80) : port
    var normalizedHost = host.lowercased()
    if normalizedHost.contains(":") && !normalizedHost.hasPrefix("[") { normalizedHost = "[" + normalizedHost + "]" }
    return Origin(scheme: lower, host: normalizedHost, port: effective) == target
}

// MARK: - Navigation

enum NavigationDecision: Equatable {
    /// Load it in the web view.
    case allow
    /// Cancel it here and hand the address to the system (Safari, Mail, Phone, Messages).
    case openExternally
    /// Cancel it.
    case cancel
}

/// What to do with a navigation. `mainFrame` is false for an iframe; `newWindow` is true for target=_blank and window.open
/// (the app never opens a second web view).
/// - http(s) of the server's own origin loads in place; as a new window it opens in Safari.
/// - http(s) of another origin opens in Safari from the main frame or a new window; an iframe loads it in place.
/// - about:blank, about:srcdoc and blob: load in place (never as a new window); data: only in an iframe.
/// - mailto:, tel: and sms: go to their app from the main frame or a new window; everything else is cancelled
///   (file:, javascript:, t-agent: and unknown schemes).
func navigationDecision(url: URL?, server: URL, mainFrame: Bool, newWindow: Bool) -> NavigationDecision {
    guard let url = url, let scheme = url.scheme?.lowercased() else { return .cancel }
    switch scheme {
    case "about":
        let text = url.absoluteString.lowercased()
        return (!newWindow && (text == "about:blank" || text == "about:srcdoc")) ? .allow : .cancel
    case "http", "https":
        if newWindow { return .openExternally }
        if sameOrigin(url, server) { return .allow }
        return mainFrame ? .openExternally : .allow
    case "blob":
        return newWindow ? .cancel : .allow
    case "data":
        return (newWindow || mainFrame) ? .cancel : .allow
    case "mailto", "tel", "sms":
        return (mainFrame || newWindow) ? .openExternally : .cancel
    default:
        return .cancel
    }
}

// MARK: - Messages from the page

enum HapticStyle: Equatable {
    case light, medium, strong
}

/// What the page can ask of the app (`window.webkit.messageHandlers.<name>.postMessage(body)`).
enum PageMessage: Equatable {
    case open(URL)
    case haptic(HapticStyle)
    case hideKeyboard
    case appSettings
}

let pageMessageNames = ["tagentOpen", "tagentHaptic", "tagentKeyboard", "tagentApp"]

/// Checks one message of the page. Only the main frame of the server's own origin may send; the body must be exactly what the
/// handler expects. `tagentOpen` takes an http(s) address (at most 4096 characters, with a host, no user or password, no spaces
/// or control characters); the others take a fixed word. Anything else is nil and nothing happens.
func pageMessage(name: String, body: Any?, isMainFrame: Bool, scheme: String, host: String, port: Int, server: URL) -> PageMessage? {
    guard isMainFrame, sameOrigin(scheme: scheme, host: host, port: port, server: server), let text = body as? String else { return nil }
    switch name {
    case "tagentOpen":
        guard !text.isEmpty, text.utf16.count <= 4096, !text.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7F }),
              let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil, let url = parts.url else { return nil }
        return .open(url)
    case "tagentHaptic":
        switch text {
        case "light": return .haptic(.light)
        case "medium": return .haptic(.medium)
        case "strong": return .haptic(.strong)
        default: return nil
        }
    case "tagentKeyboard":
        return text == "hide" ? .hideKeyboard : nil
    case "tagentApp":
        return text == "settings" ? .appSettings : nil
    default:
        return nil
    }
}

/// The microphone and camera prompt of a page: granted only for the server's own origin.
func grantsMediaCapture(scheme: String, host: String, port: Int, server: URL) -> Bool {
    sameOrigin(scheme: scheme, host: host, port: port, server: server)
}

// MARK: - Page addresses

/// The server's page at `path` (a path with query and fragment, as `pagePath` gives it) under `base`; nil when it would leave the origin.
func serverPageURL(base: URL, path: String) -> URL? {
    guard path.hasPrefix("/"), !path.hasPrefix("//") else { return nil }
    var root = base.absoluteString
    while root.hasSuffix("/") { root.removeLast() }
    guard let url = URL(string: root + path), sameOrigin(url, base) else { return nil }
    return url
}

/// The path, query and fragment of an address of the server (to load the same page at another address), or nil.
func pagePath(of url: URL?, server: URL) -> String? {
    guard let url = url, sameOrigin(url, server), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
    var path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
    if let query = parts.percentEncodedQuery { path += "?" + query }
    if let fragment = parts.percentEncodedFragment { path += "#" + fragment }
    return path
}

/// The health address of a server: any HTTP answer from it means "reachable".
func healthURL(base: URL) -> URL? {
    serverPageURL(base: base, path: "/api/system/version")
}

/// True when the page of the server at `url` is the signed-in page ("/" or "/h5"), not the login or pairing page.
func isSignedInPage(_ url: URL?, server: URL) -> Bool {
    guard let url = url, sameOrigin(url, server) else { return false }
    let path = url.path.isEmpty ? "/" : url.path
    return path == "/" || path == "/h5"
}

// MARK: - Downloads

/// A file name for a download: the last part of the suggested name, without control characters, colons or a leading dot,
/// at most 200 characters; "download" when nothing is left.
func safeDownloadName(_ suggested: String?) -> String {
    var name = (suggested ?? "").components(separatedBy: "/").last ?? ""
    name = String(String.UnicodeScalarView(name.unicodeScalars.map { scalar in
        (CharacterSet.controlCharacters.contains(scalar) || CharacterSet.newlines.contains(scalar) || scalar == ":" || scalar == "\\")
            ? "_" : scalar
    }))
    name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    while name.hasPrefix(".") { name.removeFirst() }
    name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if name.count > 200 {
        let ext = (name as NSString).pathExtension
        let keep = ext.isEmpty || ext.count > 16 ? 200 : 199 - ext.count
        name = String(name.prefix(keep)) + (ext.isEmpty || ext.count > 16 ? "" : "." + ext)
    }
    return name.isEmpty ? "download" : name
}
