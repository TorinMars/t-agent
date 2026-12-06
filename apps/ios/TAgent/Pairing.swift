// T-Agent iPhone app: the pairing link (`t-agent://pair?d=<base64url JSON>`) a QR code or a copied link carries, and the
// addresses the person types. Pure functions (Foundation only), covered by the self-test in apps/ios/SelfTest. Everything that
// comes from a QR code or a link is untrusted, so every field is checked and anything unexpected is refused with a plain message.
import Foundation

// MARK: - Model

/// Another engine the paired engine knows (it takes over while the first is down).
struct LinkedEngine: Codable, Equatable {
    var name: String
    var id: String
    var urls: [URL]
}

struct PairingLink: Equatable {
    var name: String
    var id: String
    var urls: [URL]
    /// The server path of the page that signs in with the code: "/.../app-pair".
    var pairPath: String
    /// The one-time sign-in code. Lives in memory only; it is never saved.
    var code: String
    /// Milliseconds since 1970.
    var expiresAtMs: Double
    var linked: [LinkedEngine]

    var expiresAt: Date { Date(timeIntervalSince1970: expiresAtMs / 1000) }

    func isExpired(now: Date) -> Bool { expiresAt <= now }

    /// Whole seconds the code still works, never below 0.
    func secondsLeft(now: Date) -> Int { max(0, Int(expiresAt.timeIntervalSince(now).rounded(.up))) }
}

struct PairingError: Error, Equatable {
    var message: String
}

let expiredCodeMessage = "This code has expired. Make a new one on your computer."
let maxPairingLinkLength = 4096

// MARK: - Parsing

/// Parses and validates a pairing link. Strict: a wrong version, a bad field or an unknown shape is an error with a short reason.
/// An expired code still parses (the caller says it has expired, see `isExpired`).
func parsePairingLink(_ text: String) -> Result<PairingLink, PairingError> {
    func fail(_ message: String) -> Result<PairingLink, PairingError> { .failure(PairingError(message: message)) }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return fail("This is not a T-Agent pairing link.") }
    guard trimmed.utf16.count <= maxPairingLinkLength else { return fail("This pairing link is too long.") }
    let lower = trimmed.lowercased()
    guard lower.hasPrefix("t-agent:") else { return fail("This is not a T-Agent pairing link.") }
    guard lower.hasPrefix("t-agent://pair?") else { return fail("This T-Agent link is not a pairing link.") }

    var query = String(trimmed.dropFirst("t-agent://pair?".count))
    if let hash = query.firstIndex(of: "#") { query = String(query[query.startIndex..<hash]) }
    var data: String?
    for part in query.split(separator: "&", omittingEmptySubsequences: true) {
        let pieces = part.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        guard pieces.count == 2, pieces[0] == "d" else { continue }
        if data != nil { return fail("This pairing link is damaged.") }
        data = String(pieces[1])
    }
    guard let encoded = data, !encoded.isEmpty, let bytes = decodeBase64URL(encoded) else { return fail("This pairing link is damaged.") }
    guard let object = (try? JSONSerialization.jsonObject(with: bytes, options: [])) as? [String: Any] else {
        return fail("This pairing link is damaged.")
    }

    guard let version = object["v"], isJSONNumber(version), (version as? NSNumber)?.doubleValue == 1 else {
        return fail("This pairing link is from a different version of T-Agent. Update the app or the server.")
    }
    guard let name = cleanName(object["name"]) else { return fail("The pairing link has no valid engine name.") }
    guard let id = cleanEngineId(object["id"]) else { return fail("The pairing link has no valid engine id.") }
    guard let rawUrls = object["urls"] as? [Any], !rawUrls.isEmpty, rawUrls.count <= 6 else {
        return fail("The pairing link needs one to six addresses.")
    }
    var urls: [URL] = []
    for item in rawUrls {
        guard let text = item as? String, let url = validatedBaseURL(text) else { return fail("The pairing link has an address that is not valid.") }
        if !urls.contains(url) { urls.append(url) }
    }
    guard let pair = object["pair"] as? String, isValidPairPath(pair) else { return fail("The pairing link has no valid sign-in path.") }
    guard let code = object["code"] as? String, isValidPairingCode(code) else { return fail("The pairing link has no valid sign-in code.") }
    guard let exp = object["exp"], isJSONNumber(exp), let expiry = (exp as? NSNumber)?.doubleValue, expiry.isFinite else {
        return fail("The pairing link has no valid expiry time.")
    }

    var linked: [LinkedEngine] = []
    if let rawLinked = object["linked"], !(rawLinked is NSNull) {
        guard let entries = rawLinked as? [Any], entries.count <= 4 else { return fail("The pairing link lists too many other engines.") }
        for entry in entries {
            guard let item = entry as? [String: Any], let linkedName = cleanName(item["name"]), let linkedId = cleanEngineId(item["id"]),
                  let linkedUrls = item["urls"] as? [Any], linkedUrls.count <= 6 else { return fail("The pairing link has an other engine that is not valid.") }
            var good: [URL] = []
            for value in linkedUrls {
                if let text = value as? String, let url = validatedBaseURL(text), !good.contains(url) { good.append(url) }
            }
            // An entry without a usable address is of no use: leave it out.
            if !good.isEmpty { linked.append(LinkedEngine(name: linkedName, id: linkedId, urls: good)) }
        }
    }
    return .success(PairingLink(name: name, id: id, urls: urls, pairPath: pair, code: code, expiresAtMs: expiry, linked: linked))
}

/// The address that signs in: `<base><pair>#code=<code>`. The code travels in the fragment, so it is never sent to the server in a request line or logged.
func pairingLoadURL(base: URL, link: PairingLink) -> URL? {
    var root = base.absoluteString
    while root.hasSuffix("/") { root.removeLast() }
    return URL(string: root + link.pairPath + "#code=" + link.code)
}

/// "4:07" for the live countdown.
func formatCountdown(_ seconds: Int) -> String {
    let s = max(0, seconds)
    return "\(s / 60):" + (s % 60 < 10 ? "0" : "") + "\(s % 60)"
}

// MARK: - Fields

/// True for a JSON number; false for a boolean (NSNumber hides `true` behind the same class).
private func isJSONNumber(_ value: Any) -> Bool {
    guard let number = value as? NSNumber else { return false }
    return CFGetTypeID(number) != CFBooleanGetTypeID()
}

func hasUnsafeCharacters(_ text: String) -> Bool {
    text.unicodeScalars.contains { scalar in
        let v = scalar.value
        // Control characters, line and paragraph separators and the bidirectional overrides (a name must not be able to reorder what is around it).
        return v < 0x20 || v == 0x7F || (0x80...0x9F).contains(v) || v == 0x2028 || v == 0x2029 || (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v)
    }
}

/// A name of 1 to 80 characters without control characters (surrounding spaces are removed).
func cleanName(_ value: Any?) -> String? {
    guard let text = (value as? String)?.trimmingCharacters(in: .whitespaces), !text.isEmpty, text.count <= 80, !hasUnsafeCharacters(text) else { return nil }
    return text
}

func isValidEngineId(_ text: String) -> Bool {
    let bytes = Array(text.utf8)
    guard !bytes.isEmpty, bytes.count <= 64 else { return false }
    return bytes.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 }
}

func cleanEngineId(_ value: Any?) -> String? {
    guard let text = value as? String, isValidEngineId(text) else { return nil }
    return text
}

func isValidPairingCode(_ text: String) -> Bool {
    let bytes = Array(text.utf8)
    return bytes.count == 43 && bytes.allSatisfy(isBase64URLByte)
}

private func isBase64URLByte(_ byte: UInt8) -> Bool {
    (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) || byte == 45 || byte == 95
}

/// "/..../app-pair": starts with "/", ends with "/app-pair", at most 200 characters of `[A-Za-z0-9._~/-]`, no ".." and no "//".
func isValidPairPath(_ text: String) -> Bool {
    let bytes = Array(text.utf8)
    guard bytes.count >= "/app-pair".count, bytes.count <= 200, text.hasPrefix("/"), text.hasSuffix("/app-pair"),
          !text.contains(".."), !text.contains("//") else { return false }
    return bytes.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 46 || $0 == 126 || $0 == 47 }
}

func decodeBase64URL(_ text: String) -> Data? {
    let bytes = Array(text.utf8)
    guard !bytes.isEmpty, bytes.allSatisfy(isBase64URLByte), bytes.count % 4 != 1 else { return nil }
    var standard = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while standard.count % 4 != 0 { standard += "=" }
    return Data(base64Encoded: standard)
}

// MARK: - Addresses

/// An http(s) address of a server as the app keeps it: scheme and host lower case, a host, no user, no password, no query, no fragment,
/// a trailing slash dropped, and nothing in the path but plain characters. nil when it is none of that.
func validatedBaseURL(_ text: String) -> URL? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf16.count <= 300, !hasUnsafeCharacters(trimmed), !trimmed.contains(" "),
          var parts = URLComponents(string: trimmed), let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
          let host = parts.host, isPlainHost(host), parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil else { return nil }
    if let port = parts.port, !(1...65535).contains(port) { return nil }
    var path = parts.percentEncodedPath
    while path.hasSuffix("/") { path.removeLast() }
    if !path.isEmpty {
        guard path.hasPrefix("/"), !path.contains(".."), !path.contains("//"),
              path.utf8.allSatisfy({ isBase64URLByte($0) || $0 == 46 || $0 == 126 || $0 == 47 || $0 == 37 }) else { return nil }
    }
    parts.scheme = scheme
    parts.host = bracketedHost(host).lowercased()
    parts.percentEncodedPath = path
    return parts.url
}

/// An IPv6 address in brackets, as a URL writes it (URLComponents answers with or without them, by system version).
private func bracketedHost(_ host: String) -> String {
    host.contains(":") && !host.hasPrefix("[") ? "[" + host + "]" : host
}

private func isPlainHost(_ rawHost: String) -> Bool {
    var host = rawHost
    if host.hasPrefix("[") && host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
    guard !host.isEmpty, host.utf8.count <= 253 else { return false }
    if host.contains(":") { return host.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 70) || ($0 >= 97 && $0 <= 102) || $0 == 58 || $0 == 46 } }
    return host.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 46 || $0 == 95 }
}

/// What the person typed on the Connect screen, as the server's origin (scheme://host[:port], no path). With no scheme, a local
/// looking host (an IP address, `localhost`, `*.local`, a name without a dot) gets http and any other host gets https.
/// A path, query or fragment the person copied from the browser is dropped. nil when it is not an address.
func manualAddress(_ text: String) -> URL? {
    var typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !typed.isEmpty, typed.utf16.count <= 300, !typed.contains(" ") else { return nil }
    if !typed.contains("://") {
        let hostPart = typed.split(whereSeparator: { "/?#".contains($0) }).first.map(String.init) ?? typed
        guard !hostPart.contains("@") else { return nil }
        var host = hostPart
        if !host.hasPrefix("["), let colon = host.lastIndex(of: ":") { host = String(host[host.startIndex..<colon]) }
        typed = (isLocalLookingHost(host) ? "http://" : "https://") + typed
    }
    guard let parts = URLComponents(string: typed), let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
          parts.user == nil, parts.password == nil, let host = parts.host else { return nil }
    var origin = URLComponents()
    origin.scheme = scheme
    origin.host = bracketedHost(host)
    origin.port = parts.port
    guard let url = origin.url?.absoluteString else { return nil }
    return validatedBaseURL(url)
}

private func isLocalLookingHost(_ host: String) -> Bool {
    let lower = host.lowercased()
    if lower == "localhost" || lower.hasSuffix(".local") || !lower.contains(".") { return true }
    let numbers = lower.split(separator: ".", omittingEmptySubsequences: false)
    return numbers.count == 4 && numbers.allSatisfy { Int($0) != nil }
}
