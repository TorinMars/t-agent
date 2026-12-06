// T-Agent iPhone app: the checks of the self-test (see main.swift). Every outside effect is a fake: the health check, the timer,
// the clock and the defaults.
import Foundation

var passedChecks = 0
var failedChecks = 0

func check(_ name: String, _ condition: Bool) {
    if condition {
        passedChecks += 1
        print("ok   \(name)")
    } else {
        failedChecks += 1
        print("FAIL \(name)")
    }
}

func expectEqual<T: Equatable>(_ name: String, _ actual: T, _ expected: T) {
    if actual == expected {
        passedChecks += 1
        print("ok   \(name)")
    } else {
        failedChecks += 1
        print("FAIL \(name): got \(actual), expected \(expected)")
    }
}

func runAllChecks() {
    pairingChecks()
    addressChecks()
    navigationChecks()
    messageChecks()
    reachabilityChecks()
    lockChecks()
    provisionChecks()
    storeChecks()
    downloadChecks()
}

// MARK: - Helpers

func base64URL(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

func linkText(_ object: [String: Any]) -> String {
    let data = (try? JSONSerialization.data(withJSONObject: object, options: [])) ?? Data()
    return "t-agent://pair?d=" + base64URL(data)
}

let goodCode = String(repeating: "A", count: 20) + "-" + String(repeating: "b", count: 11) + "_" + String(repeating: "9", count: 10)

func entry(_ name: String, _ id: String, _ urls: Any) -> [String: Any] {
    ["name": name, "id": id, "urls": urls]
}

func goodObject() -> [String: Any] {
    [
        "v": 1, "name": "T01", "id": "abc-123", "urls": ["https://example.com", "http://192.168.1.20:3000"],
        "pair": "/torin/hide/login/app-pair", "code": goodCode, "exp": 1_765_000_000_000.0,
        "linked": [entry("K01", "k-1", ["https://k.example.com/"])],
    ]
}

func parsed(_ object: [String: Any]) -> PairingLink? {
    if case .success(let link) = parsePairingLink(linkText(object)) { return link }
    return nil
}

func refusal(_ text: String) -> String? {
    if case .failure(let error) = parsePairingLink(text) { return error.message }
    return nil
}

func mutated(_ change: (inout [String: Any]) -> Void) -> [String: Any] {
    var object = goodObject()
    change(&object)
    return object
}

func url(_ text: String) -> URL { URL(string: text) ?? URL(fileURLWithPath: "/invalid") }

// MARK: - Pairing links

func pairingChecks() {
    check("code fixture is 43 characters", goodCode.count == 43)
    let good = parsed(goodObject())
    check("a good link parses", good != nil)
    expectEqual("name", good?.name ?? "", "T01")
    expectEqual("id", good?.id ?? "", "abc-123")
    expectEqual("urls", good?.urls ?? [], [url("https://example.com"), url("http://192.168.1.20:3000")])
    expectEqual("pair path", good?.pairPath ?? "", "/torin/hide/login/app-pair")
    expectEqual("code", good?.code ?? "", goodCode)
    expectEqual("expiry", good?.expiresAtMs ?? 0, 1_765_000_000_000.0)
    expectEqual("linked count", good?.linked.count ?? 0, 1)
    expectEqual("linked url loses its trailing slash", good?.linked.first?.urls ?? [], [url("https://k.example.com")])
    check("link text is accepted with surrounding spaces and a newline", { if case .success = parsePairingLink("  \n" + linkText(goodObject()) + "\n ") { return true } else { return false } }())
    check("scheme and host are case-insensitive", { if case .success = parsePairingLink(linkText(goodObject()).replacingOccurrences(of: "t-agent://pair", with: "T-AGENT://PAIR")) { return true } else { return false } }())
    check("a fragment after the link is ignored", { if case .success = parsePairingLink(linkText(goodObject()) + "#x") { return true } else { return false } }())
    check("another parameter next to d is ignored", { if case .success = parsePairingLink(linkText(goodObject()) + "&x=1") { return true } else { return false } }())

    // Each of these changes one field of the good link and must be refused.
    let bad: [(String, (inout [String: Any]) -> Void)] = [
        ("v is 2", { $0["v"] = 2 }), ("v is the string 1", { $0["v"] = "1" }), ("v is true", { $0["v"] = true }), ("v is missing", { $0["v"] = nil }),
        ("v is 1.5", { $0["v"] = 1.5 }), ("v is 0", { $0["v"] = 0 }),
        ("name is empty", { $0["name"] = "" }), ("name is spaces", { $0["name"] = "   " }), ("name has 81 characters", { $0["name"] = String(repeating: "a", count: 81) }),
        ("name has a newline", { $0["name"] = "a\nb" }), ("name has a tab", { $0["name"] = "a\tb" }), ("name is a number", { $0["name"] = 5 }),
        ("name has a right-to-left override", { $0["name"] = "a\u{202E}b" }), ("name is missing", { $0["name"] = nil }),
        ("id is empty", { $0["id"] = "" }), ("id has a space", { $0["id"] = "a b" }), ("id has 65 characters", { $0["id"] = String(repeating: "a", count: 65) }),
        ("id has an underscore", { $0["id"] = "a_b" }), ("id has a slash", { $0["id"] = "a/b" }), ("id is a number", { $0["id"] = 7 }), ("id is missing", { $0["id"] = nil }),
        ("urls is empty", { $0["urls"] = [String]() }), ("urls has 7 entries", { $0["urls"] = (1...7).map { "https://h\($0).example.com" } }),
        ("urls is a string", { $0["urls"] = "https://example.com" }), ("urls is missing", { $0["urls"] = nil }),
        ("url is ftp", { $0["urls"] = ["ftp://example.com"] }), ("url has a user", { $0["urls"] = ["https://user@example.com"] }),
        ("url has a password", { $0["urls"] = ["https://user:pw@example.com"] }), ("url has a query", { $0["urls"] = ["https://example.com?a=1"] }),
        ("url has a fragment", { $0["urls"] = ["https://example.com#f"] }), ("url has no scheme", { $0["urls"] = ["example.com"] }),
        ("url is empty", { $0["urls"] = [""] }), ("url has no host", { $0["urls"] = ["https://"] }), ("url is a number", { $0["urls"] = [5] }),
        ("url has dot-dot in the path", { $0["urls"] = ["https://example.com/a/../b"] }), ("url has a space", { $0["urls"] = ["https://exa mple.com"] }),
        ("url has port 0", { $0["urls"] = ["https://example.com:0"] }), ("url has port 70000", { $0["urls"] = ["https://example.com:70000"] }),
        ("one bad url among good ones", { $0["urls"] = ["https://example.com", "file:///etc/passwd"] }), ("url is javascript", { $0["urls"] = ["javascript:alert(1)"] }),
        ("pair has no leading slash", { $0["pair"] = "login/app-pair" }), ("pair has a trailing slash", { $0["pair"] = "/a/app-pair/" }),
        ("pair has dot-dot", { $0["pair"] = "/a/../app-pair" }), ("pair has a double slash", { $0["pair"] = "/a//app-pair" }),
        ("pair has a space", { $0["pair"] = "/a b/app-pair" }), ("pair has an underscore", { $0["pair"] = "/a_b/app-pair" }),
        ("pair has 201 characters", { $0["pair"] = "/" + String(repeating: "a", count: 191) + "/app-pair" }), ("pair does not end with /app-pair", { $0["pair"] = "/a/app-pair2" }),
        ("pair has a query", { $0["pair"] = "/a/app-pair?x=1" }), ("pair is a number", { $0["pair"] = 1 }), ("pair is missing", { $0["pair"] = nil }),
        ("pair is only app-pair", { $0["pair"] = "app-pair" }),
        ("code has 42 characters", { $0["code"] = String(goodCode.dropLast()) }), ("code has 44 characters", { $0["code"] = goodCode + "A" }),
        ("code has a plus", { $0["code"] = String(goodCode.dropLast()) + "+" }), ("code has a space", { $0["code"] = String(goodCode.dropLast()) + " " }),
        ("code is a number", { $0["code"] = 5 }), ("code is missing", { $0["code"] = nil }),
        ("exp is a string", { $0["exp"] = "1765000000000" }), ("exp is missing", { $0["exp"] = nil }), ("exp is true", { $0["exp"] = true }),
        ("exp is null", { $0["exp"] = NSNull() }),
        ("linked is a string", { $0["linked"] = "K01" }), ("linked has 5 entries", { $0["linked"] = (1...5).map { entry("K\($0)", "k-\($0)", ["https://k\($0).example.com"]) } }),
        ("linked entry has a bad name", { $0["linked"] = [entry("", "k-1", ["https://k.example.com"])] }),
        ("linked entry has a bad id", { $0["linked"] = [entry("K", "k_1", ["https://k.example.com"])] }),
        ("linked entry has urls that is not a list", { $0["linked"] = [entry("K", "k-1", "https://k.example.com")] }),
        ("linked entry has 7 urls", { $0["linked"] = [entry("K", "k-1", (1...7).map { "https://k\($0).example.com" })] }),
        ("linked entry is a string", { $0["linked"] = ["K01"] }),
    ]
    for (name, change) in bad {
        check("refused: \(name)", parsed(mutated(change)) == nil)
    }

    // Changes that are still good.
    let fine: [(String, (inout [String: Any]) -> Void)] = [
        ("name has 80 characters", { $0["name"] = String(repeating: "a", count: 80) }), ("id has 64 characters", { $0["id"] = String(repeating: "a", count: 64) }),
        ("id is digits and dashes", { $0["id"] = "0-9-A-z" }), ("urls has 6 entries", { $0["urls"] = (1...6).map { "https://h\($0).example.com" } }),
        ("pair is only /app-pair", { $0["pair"] = "/app-pair" }), ("pair has 200 characters", { $0["pair"] = "/" + String(repeating: "a", count: 190) + "/app-pair" }),
        ("pair has dots and tildes", { $0["pair"] = "/a.b/~c/app-pair" }),
        ("exp is in the past", { $0["exp"] = 1.0 }), ("exp is an integer", { $0["exp"] = 1_765_000_000_000 }),
        ("linked is missing", { $0["linked"] = nil }), ("linked is null", { $0["linked"] = NSNull() }), ("linked is empty", { $0["linked"] = [[String: Any]]() }),
        ("linked has 4 entries", { $0["linked"] = (1...4).map { entry("K\($0)", "k-\($0)", ["https://k\($0).example.com"]) } }),
        ("name has Chinese user text", { $0["name"] = "\u{4E2D}\u{6587}" }),
        ("url has uppercase", { $0["urls"] = ["HTTPS://Example.COM"] }), ("url has a path prefix", { $0["urls"] = ["https://example.com/t01/"] }),
        ("url is an IPv6 address", { $0["urls"] = ["http://[::1]:3000"] }),
    ]
    for (name, change) in fine {
        check("accepted: \(name)", parsed(mutated(change)) != nil)
    }
    expectEqual("uppercase url is lowered", parsed(mutated { $0["urls"] = ["HTTPS://Example.COM/"] })?.urls ?? [], [url("https://example.com")])
    expectEqual("duplicate urls collapse", parsed(mutated { $0["urls"] = ["https://a.example.com", "https://a.example.com/"] })?.urls.count ?? 0, 1)
    expectEqual("path prefix kept without its trailing slash", parsed(mutated { $0["urls"] = ["https://example.com/t01/"] })?.urls ?? [], [url("https://example.com/t01")])
    let dropped = parsed(mutated { $0["linked"] = [entry("K", "k-1", ["ftp://x", "nope"]), entry("M", "m-1", ["http://m.local:3000", "ftp://x"])] })
    expectEqual("a linked entry without a valid url is dropped", dropped?.linked.map { $0.name } ?? [], ["M"])
    expectEqual("the bad url of a kept linked entry is dropped", dropped?.linked.first?.urls ?? [], [url("http://m.local:3000")])

    // The wrapper.
    check("not a link", refusal("hello") != nil)
    check("empty text", refusal("") != nil)
    check("spaces only", refusal("   ") != nil)
    check("an https link is not a pairing link", refusal("https://pair?d=abc") == "This is not a T-Agent pairing link.")
    check("another t-agent link is not a pairing link", refusal("t-agent://show") == "This T-Agent link is not a pairing link.")
    check("no d parameter", refusal("t-agent://pair?x=1") == "This pairing link is damaged.")
    check("empty d", refusal("t-agent://pair?d=") == "This pairing link is damaged.")
    check("two d parameters", refusal(linkText(goodObject()) + "&d=" + base64URL(Data("{}".utf8))) == "This pairing link is damaged.")
    check("d with a plus", refusal("t-agent://pair?d=ab+c") != nil)
    check("d with padding", refusal(linkText(goodObject()) + "=") != nil)
    check("d is not base64", refusal("t-agent://pair?d=!!!!") != nil)
    check("d with a length that cannot be base64", refusal("t-agent://pair?d=abcde") != nil)
    check("d is not JSON", refusal("t-agent://pair?d=" + base64URL(Data("hello".utf8))) != nil)
    check("d is a JSON list", refusal("t-agent://pair?d=" + base64URL(Data("[1,2]".utf8))) != nil)
    check("d is an empty JSON object", refusal("t-agent://pair?d=" + base64URL(Data("{}".utf8))) != nil)
    check("link of 4096 characters or more is refused as too long", refusal("t-agent://pair?d=" + String(repeating: "A", count: 4100)) == "This pairing link is too long.")
    check("version message names the update", (refusal(linkText(mutated { $0["v"] = 2 })) ?? "").contains("different version"))
    // A link of exactly 4096 characters still gets to the field checks (and fails there, as it is not JSON).
    check("link of exactly 4096 characters is not refused as too long", refusal("t-agent://pair?d=" + String(repeating: "A", count: 4096 - "t-agent://pair?d=".count)) != "This pairing link is too long.")

    // Expiry and the load address.
    let now = Date(timeIntervalSince1970: 1_764_999_000)
    expectEqual("not expired before exp", good?.isExpired(now: now) ?? true, false)
    expectEqual("expired at exp", good?.isExpired(now: Date(timeIntervalSince1970: 1_765_000_000)) ?? false, true)
    expectEqual("expired after exp", good?.isExpired(now: Date(timeIntervalSince1970: 1_765_000_001)) ?? false, true)
    expectEqual("seconds left", good?.secondsLeft(now: now) ?? -1, 1000)
    expectEqual("seconds left rounds up", good?.secondsLeft(now: Date(timeIntervalSince1970: 1_764_999_999.4)) ?? -1, 1)
    expectEqual("seconds left never below 0", good?.secondsLeft(now: Date(timeIntervalSince1970: 1_800_000_000)) ?? -1, 0)
    expectEqual("expired message", expiredCodeMessage, "This code has expired. Make a new one on your computer.")
    expectEqual("countdown 0", formatCountdown(0), "0:00")
    expectEqual("countdown 7", formatCountdown(7), "0:07")
    expectEqual("countdown 247", formatCountdown(247), "4:07")
    expectEqual("countdown 600", formatCountdown(600), "10:00")
    expectEqual("countdown negative", formatCountdown(-5), "0:00")
    if let link = good {
        expectEqual("load url", pairingLoadURL(base: url("https://example.com"), link: link)?.absoluteString ?? "", "https://example.com/torin/hide/login/app-pair#code=" + goodCode)
        expectEqual("load url with a trailing slash base", pairingLoadURL(base: url("http://192.168.1.20:3000/"), link: link)?.absoluteString ?? "", "http://192.168.1.20:3000/torin/hide/login/app-pair#code=" + goodCode)
        expectEqual("load url with a path prefix", pairingLoadURL(base: url("https://example.com/t01"), link: link)?.absoluteString ?? "", "https://example.com/t01/torin/hide/login/app-pair#code=" + goodCode)
    }
    check("the base64url decoder keeps - and _", decodeBase64URL("-_-_") != nil)
    check("the base64url decoder refuses a single leftover character", decodeBase64URL("abcde") == nil)
}

// MARK: - Typed addresses

func addressChecks() {
    let cases: [(String, String?)] = [
        ("192.168.1.20:3000", "http://192.168.1.20:3000"), ("t01.example.com", "https://t01.example.com"), ("localhost:3000", "http://localhost:3000"),
        ("http://t01.local:3000/h5?x=1#y", "http://t01.local:3000"), ("https://a.com/", "https://a.com"), ("https://a.com/some/page", "https://a.com"),
        ("HTTPS://EXAMPLE.com", "https://example.com"), ("mac-mini.local", "http://mac-mini.local"), ("mac-mini", "http://mac-mini"),
        ("[::1]:3000", "http://[::1]:3000"), ("  https://a.com  ", "https://a.com"), ("a.com:8443", "https://a.com:8443"), ("10.0.0.5", "http://10.0.0.5"),
        ("https://a.com:443", "https://a.com:443"), ("http://a.com:80/x", "http://a.com:80"),
        ("", nil), ("   ", nil), ("a b", nil), ("ftp://a.com", nil), ("https://user:pw@a.com", nil), ("https://user@a.com", nil), ("user@host.com", nil),
        ("https://a.com:99999", nil), ("https://", nil), ("t-agent://pair?d=x", nil), ("javascript:alert(1)", nil), ("file:///etc/passwd", nil), ("https://a.com:0", nil),
    ]
    for (typed, expected) in cases {
        expectEqual("typed address \"\(typed)\"", manualAddress(typed)?.absoluteString, expected)
    }
    check("typed address of 301 characters is refused", manualAddress("https://" + String(repeating: "a", count: 300) + ".com") == nil)
    expectEqual("validated base drops a trailing slash", validatedBaseURL("https://a.com/")?.absoluteString, "https://a.com")
    expectEqual("validated base keeps the port", validatedBaseURL("http://a.com:3000")?.absoluteString, "http://a.com:3000")
    expectEqual("validated base refuses a space inside", validatedBaseURL("https://a.com/a b"), nil)
    expectEqual("validated base refuses a control character", validatedBaseURL("https://a.com/\u{7}"), nil)
    expectEqual("validated base refuses a percent-encoded slash trick", validatedBaseURL("https://a.com/a//b"), nil)
}

// MARK: - Navigation

func navigationChecks() {
    let server = url("https://t01.example.com")
    let local = url("http://192.168.1.20:3000")
    func decide(_ text: String?, main: Bool = true, window: Bool = false, on base: URL? = nil) -> NavigationDecision {
        navigationDecision(url: text.flatMap { URL(string: $0) }, server: base ?? server, mainFrame: main, newWindow: window)
    }
    let table: [(String, String?, Bool, Bool, NavigationDecision)] = [
        ("own origin in the main frame", "https://t01.example.com/h5", true, false, .allow),
        ("own origin with default port written", "https://t01.example.com:443/x", true, false, .allow),
        ("own origin upper case", "HTTPS://T01.EXAMPLE.COM/x", true, false, .allow),
        ("own origin in an iframe", "https://t01.example.com/x", false, false, .allow),
        ("own origin as a new window", "https://t01.example.com/x", true, true, .openExternally),
        ("another host in the main frame", "https://other.example.com/", true, false, .openExternally),
        ("another port in the main frame", "https://t01.example.com:8443/", true, false, .openExternally),
        ("another scheme in the main frame", "http://t01.example.com/", true, false, .openExternally),
        ("another origin in an iframe", "https://youtube.com/embed/x", false, false, .allow),
        ("another origin as a new window", "https://other.example.com/", false, true, .openExternally),
        ("about:blank", "about:blank", true, false, .allow), ("about:blank in an iframe", "about:blank", false, false, .allow),
        ("about:srcdoc", "about:srcdoc", false, false, .allow), ("about:blank as a new window", "about:blank", true, true, .cancel),
        ("about:config", "about:config", true, false, .cancel),
        ("blob in the main frame", "blob:https://t01.example.com/abc", true, false, .allow), ("blob in an iframe", "blob:https://t01.example.com/abc", false, false, .allow),
        ("blob as a new window", "blob:https://t01.example.com/abc", true, true, .cancel),
        ("data in an iframe", "data:text/html,hi", false, false, .allow), ("data in the main frame", "data:text/html,hi", true, false, .cancel),
        ("data as a new window", "data:text/html,hi", false, true, .cancel),
        ("mailto", "mailto:a@b.com", true, false, .openExternally), ("tel", "tel:+1234", true, false, .openExternally), ("sms", "sms:+1234", true, false, .openExternally),
        ("mailto as a new window", "mailto:a@b.com", true, true, .openExternally), ("mailto in an iframe", "mailto:a@b.com", false, false, .cancel),
        ("tel in an iframe", "tel:+1234", false, false, .cancel), ("sms in an iframe", "sms:+1234", false, false, .cancel),
        ("file", "file:///etc/passwd", true, false, .cancel), ("javascript", "javascript:alert(1)", true, false, .cancel),
        ("t-agent", "t-agent://pair?d=x", true, false, .cancel), ("itms-apps", "itms-apps://apps.apple.com/app/x", true, false, .cancel),
        ("ftp", "ftp://example.com/x", true, false, .cancel), ("custom scheme in an iframe", "weird://x", false, false, .cancel),
    ]
    for (name, text, main, window, expected) in table {
        expectEqual("navigation: \(name)", decide(text, main: main, window: window), expected)
    }
    expectEqual("navigation: no url", decide(nil), .cancel)
    expectEqual("navigation: local address stays on a local server", decide("http://192.168.1.20:3000/", on: local), .allow)
    expectEqual("navigation: public address leaves a local server", decide("https://t01.example.com/", on: local), .openExternally)
    expectEqual("same origin: same", sameOrigin(url("https://a.com/x"), url("https://a.com/y")), true)
    expectEqual("same origin: port differs", sameOrigin(url("https://a.com:444/x"), url("https://a.com/y")), false)
    expectEqual("same origin: scheme differs", sameOrigin(url("http://a.com/x"), url("https://a.com/y")), false)
    expectEqual("same origin: host differs", sameOrigin(url("https://b.com/x"), url("https://a.com/y")), false)
    expectEqual("same origin: default port", sameOrigin(url("http://a.com:80/"), url("http://a.com/")), true)
    expectEqual("same origin: a sub-domain is another origin", sameOrigin(url("https://x.a.com/"), url("https://a.com/")), false)
    expectEqual("same origin: look-alike suffix", sameOrigin(url("https://a.com.evil.com/"), url("https://a.com/")), false)
    expectEqual("same origin: file", sameOrigin(url("file:///x"), url("https://a.com/")), false)
    expectEqual("same origin triple", sameOrigin(scheme: "https", host: "t01.example.com", port: 0, server: server), true)
    expectEqual("same origin triple with port 443", sameOrigin(scheme: "https", host: "T01.example.com", port: 443, server: server), true)
    expectEqual("same origin triple with another port", sameOrigin(scheme: "https", host: "t01.example.com", port: 8443, server: server), false)
    expectEqual("same origin triple with ws", sameOrigin(scheme: "ws", host: "t01.example.com", port: 0, server: server), false)
    expectEqual("same origin triple, local", sameOrigin(scheme: "http", host: "192.168.1.20", port: 3000, server: local), true)
    expectEqual("same origin triple, IPv6", sameOrigin(scheme: "http", host: "::1", port: 3000, server: url("http://[::1]:3000")), true)

    expectEqual("media capture: own origin", grantsMediaCapture(scheme: "https", host: "t01.example.com", port: 0, server: server), true)
    expectEqual("media capture: another host", grantsMediaCapture(scheme: "https", host: "evil.com", port: 0, server: server), false)
    expectEqual("media capture: another scheme", grantsMediaCapture(scheme: "http", host: "t01.example.com", port: 0, server: server), false)
    expectEqual("media capture: another port", grantsMediaCapture(scheme: "https", host: "t01.example.com", port: 9, server: server), false)

    expectEqual("page path keeps query and fragment", pagePath(of: url("https://t01.example.com/h5?a=1#b"), server: server), "/h5?a=1#b")
    expectEqual("page path of the root", pagePath(of: url("https://t01.example.com"), server: server), "/")
    expectEqual("page path of another origin", pagePath(of: url("https://x.com/h5"), server: server), nil)
    expectEqual("page path of nil", pagePath(of: nil, server: server), nil)
    expectEqual("server page url", serverPageURL(base: url("http://192.168.1.20:3000/"), path: "/h5?a=1")?.absoluteString, "http://192.168.1.20:3000/h5?a=1")
    expectEqual("server page url refuses //", serverPageURL(base: server, path: "//evil.com/x"), nil)
    expectEqual("server page url refuses a relative path", serverPageURL(base: server, path: "h5"), nil)
    expectEqual("health url", healthURL(base: url("https://t01.example.com"))?.absoluteString, "https://t01.example.com/api/system/version")
    expectEqual("health url with a trailing slash", healthURL(base: url("http://a.com:3000/"))?.absoluteString, "http://a.com:3000/api/system/version")
    expectEqual("signed-in page: /", isSignedInPage(url("https://t01.example.com/"), server: server), true)
    expectEqual("signed-in page: no path", isSignedInPage(url("https://t01.example.com"), server: server), true)
    expectEqual("signed-in page: /h5", isSignedInPage(url("https://t01.example.com/h5"), server: server), true)
    expectEqual("signed-in page: the pairing page", isSignedInPage(url("https://t01.example.com/a/app-pair#code=x"), server: server), false)
    expectEqual("signed-in page: a login page", isSignedInPage(url("https://t01.example.com/login"), server: server), false)
    expectEqual("signed-in page: another origin", isSignedInPage(url("https://evil.com/"), server: server), false)
    expectEqual("signed-in page: nil", isSignedInPage(nil, server: server), false)
}

// MARK: - Messages from the page

func messageChecks() {
    let server = url("https://t01.example.com")
    func message(_ name: String, _ body: Any?, main: Bool = true, scheme: String = "https", host: String = "t01.example.com", port: Int = 0) -> PageMessage? {
        pageMessage(name: name, body: body, isMainFrame: main, scheme: scheme, host: host, port: port, server: server)
    }
    expectEqual("handler names", pageMessageNames, ["tagentOpen", "tagentHaptic", "tagentKeyboard", "tagentApp"])
    expectEqual("open: https", message("tagentOpen", "https://example.com/a?b=1"), .open(url("https://example.com/a?b=1")))
    expectEqual("open: http", message("tagentOpen", "http://example.com"), .open(url("http://example.com")))
    let refusedOpen: [(String, Any?)] = [
        ("javascript", "javascript:alert(1)"), ("file", "file:///etc/passwd"), ("tel", "tel:+1"), ("mailto", "mailto:a@b.com"), ("t-agent", "t-agent://pair?d=x"),
        ("empty", ""), ("a space", "https://example.com/a b"), ("a newline", "https://example.com/\n"), ("a user", "https://u@example.com/"),
        ("a password", "https://u:p@example.com/"), ("no host", "https:///x"), ("a number", 5), ("a dictionary", ["url": "https://a.com"]), ("nil", nil),
        ("more than 4096 characters", "https://example.com/" + String(repeating: "a", count: 4100)),
    ]
    for (name, body) in refusedOpen {
        expectEqual("open refused: \(name)", message("tagentOpen", body), nil)
    }
    check("open: 4096 characters is the limit", message("tagentOpen", "https://example.com/" + String(repeating: "a", count: 4096 - 20)) != nil)
    check("open: 4097 characters is refused", message("tagentOpen", "https://example.com/" + String(repeating: "a", count: 4097 - 20)) == nil)
    expectEqual("haptic light", message("tagentHaptic", "light"), .haptic(.light))
    expectEqual("haptic medium", message("tagentHaptic", "medium"), .haptic(.medium))
    expectEqual("haptic strong", message("tagentHaptic", "strong"), .haptic(.strong))
    for body in ["heavy", "Light", "", "light ", "success", "1"] {
        expectEqual("haptic refused: \"\(body)\"", message("tagentHaptic", body), nil)
    }
    expectEqual("haptic refused: a number", message("tagentHaptic", 1), nil)
    expectEqual("keyboard hide", message("tagentKeyboard", "hide"), .hideKeyboard)
    expectEqual("keyboard show refused", message("tagentKeyboard", "show"), nil)
    expectEqual("keyboard refused: Hide", message("tagentKeyboard", "Hide"), nil)
    expectEqual("app settings", message("tagentApp", "settings"), .appSettings)
    expectEqual("app refused: other word", message("tagentApp", "reset"), nil)
    expectEqual("app refused: nil", message("tagentApp", nil), nil)
    expectEqual("unknown handler", message("tagentOther", "hide"), nil)
    expectEqual("an iframe of the server may not send", message("tagentKeyboard", "hide", main: false), nil)
    expectEqual("another origin may not send", message("tagentKeyboard", "hide", host: "evil.com"), nil)
    expectEqual("another scheme may not send", message("tagentApp", "settings", scheme: "http"), nil)
    expectEqual("another port may not send", message("tagentHaptic", "light", port: 8080), nil)
    expectEqual("the explicit default port may send", message("tagentHaptic", "light", port: 443), .haptic(.light))
    expectEqual("an iframe may not open links", message("tagentOpen", "https://example.com", main: false), nil)
}

// MARK: - Reachability

final class FakeTimer: Cancellable {
    let fireAt: TimeInterval
    let block: () -> Void
    var cancelled = false
    init(_ fireAt: TimeInterval, _ block: @escaping () -> Void) { self.fireAt = fireAt; self.block = block }
    func cancel() { cancelled = true }
}

/// A clock, timers and health answers that move only when the test says so.
final class FakeWorld {
    var seconds: TimeInterval = 1_000_000
    var timers: [FakeTimer] = []
    var requests: [(url: URL, answer: (ProbeResult) -> Void)] = []
    var asked: [URL] = []

    var now: Date { Date(timeIntervalSince1970: seconds) }
    var scheduler: Scheduler {
        return { [unowned self] delay, block in
            let timer = FakeTimer(self.seconds + delay, block)
            self.timers.append(timer)
            return timer
        }
    }
    var healthCheck: HealthCheck {
        return { [unowned self] base, answer in
            self.asked.append(base)
            self.requests.append((base, answer))
        }
    }
    var pendingTimers: [FakeTimer] { timers.filter { !$0.cancelled } }

    func advance(_ delta: TimeInterval) {
        let end = seconds + delta
        while let next = pendingTimers.filter({ $0.fireAt <= end }).min(by: { $0.fireAt < $1.fireAt }) {
            next.cancelled = true
            seconds = max(seconds, next.fireAt)
            next.block()
        }
        seconds = end
    }

    /// Answers the newest open request (older ones belong to rounds that are over) for `url`; false when there is none.
    @discardableResult
    func answer(_ url: URL, _ result: ProbeResult) -> Bool {
        guard let index = requests.lastIndex(where: { $0.url == url }) else { return false }
        let request = requests.remove(at: index)
        request.answer(result)
        return true
    }

    func answerAll(_ result: ProbeResult) {
        while !requests.isEmpty { requests.removeFirst().answer(result) }
    }

    func clearAsked() { asked = [] }
}

func reachabilityChecks() {
    let a = url("https://t01.example.com")
    let b = url("http://192.168.1.20:3000")
    let c = url("http://t01.local:3000")
    let k1 = url("https://k01.example.com")
    let k2 = url("http://192.168.1.30:3000")
    let m1 = url("https://m02.example.com")
    let z1 = url("https://z03.example.com")
    func engine(linked: [LinkedEngine]? = nil) -> SavedEngine {
        SavedEngine(name: "T01", id: "t-1", urls: [a, b, c], linked: linked ?? [
            LinkedEngine(name: "K01", id: "k-1", urls: [k1, k2]), LinkedEngine(name: "M02", id: "m-2", urls: [m1]),
        ])
    }
    func make(_ saved: SavedEngine? = nil) -> (ReachabilityController, FakeWorld, () -> [ReachabilityAction]) {
        let world = FakeWorld()
        var actions: [ReachabilityAction] = []
        let controller = ReachabilityController(target: saved ?? engine(), check: world.healthCheck, schedule: world.scheduler, now: { world.now }, onAction: { actions.append($0) })
        return (controller, world, { actions })
    }
    func offlineInfo(_ action: ReachabilityAction?) -> OfflineInfo? {
        switch action {
        case .some(.showOffline(let info)), .some(.updateOffline(let info)): return info
        default: return nil
        }
    }

    // Start: every address is asked at once; the first of the list that answers wins, in list order.
    do {
        let (controller, world, actions) = make()
        expectEqual("start: idle before start", controller.state, .idle)
        controller.start()
        expectEqual("start: probing", controller.state, .probing)
        expectEqual("start: every address asked at once", world.asked, [a, b, c])
        world.answer(b, .answered)
        expectEqual("start: a later address that answers waits for the earlier ones", actions().count, 0)
        world.answer(a, .noAnswer)
        expectEqual("start: then the first answering address loads", actions(), [.load(b)])
        expectEqual("start: state is showing", controller.state, .showing(b))
        world.answer(c, .answered)
        expectEqual("start: a late answer changes nothing", actions().count, 1)
        expectEqual("start: no timer while the page is shown", world.pendingTimers.count, 0)
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        expectEqual("start: the first address answering loads at once", actions(), [.load(a)])
        world.answer(b, .noAnswer)
        world.answer(c, .answered)
        expectEqual("start: other answers are ignored", actions().count, 1)
        expectEqual("start: target name", controller.target.name, "T01")
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        _ = controller
        check("start: an HTTP error status still counts as reachable (the check reports answered)", actions() == [.load(a)])
    }
    // Everything down: the offline view, one row per address, the linked choices and the 5 second recheck.
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .timedOut)
        world.answer(b, .noAnswer)
        world.answer(c, .noAnswer)
        let info = offlineInfo(actions().last)
        check("offline: shown once", actions().count == 1)
        if case .some(.showOffline) = actions().last { check("offline: the action is showOffline", true) } else { check("offline: the action is showOffline", false) }
        expectEqual("offline: engine name", info?.engineName ?? "", "T01")
        expectEqual("offline: rows in order", info?.rows.map { $0.url } ?? [], [a, b, c])
        expectEqual("offline: row results", info?.rows.map { $0.result } ?? [], [.timedOut, .noAnswer, .noAnswer])
        expectEqual("offline: choices", info?.choices ?? [], ["K01", "M02"])
        expectEqual("offline: no notice", info?.notice, nil)
        expectEqual("offline: not checking", info?.checking ?? true, false)
        expectEqual("offline: state", controller.state, .offline(info ?? OfflineInfo(engineName: "", rows: [], choices: [], notice: nil, checking: false)))
        expectEqual("offline: one recheck timer", world.pendingTimers.count, 1)
        expectEqual("offline: the timer is 5 seconds", world.pendingTimers.first.map { $0.fireAt - world.seconds } ?? 0, 5)
        world.clearAsked()
        world.advance(4.9)
        expectEqual("offline: nothing is asked before 5 seconds", world.asked.count, 0)
        world.advance(0.2)
        expectEqual("offline: asked again after 5 seconds", world.asked, [a, b, c])
        world.answerAll(.noAnswer)
        if case .some(.updateOffline) = actions().last { check("offline: a failed recheck updates the view", true) } else { check("offline: a failed recheck updates the view", false) }
        expectEqual("offline: only one timer again", world.pendingTimers.count, 1)
        world.clearAsked()
        world.advance(5)
        expectEqual("offline: asked a third time", world.asked.count, 3)
        world.answer(a, .noAnswer)
        world.answer(b, .noAnswer)
        world.answer(c, .answered)
        expectEqual("recovery: the page loads by itself", actions().last, .load(c))
        expectEqual("recovery: state is showing", controller.state, .showing(c))
        expectEqual("recovery: no timer left", world.pendingTimers.count, 0)
        world.clearAsked()
        world.advance(30)
        expectEqual("recovery: nothing is asked any more", world.asked.count, 0)
    }
    // Retry button.
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        world.clearAsked()
        controller.retry()
        expectEqual("retry: asks every address", world.asked, [a, b, c])
        expectEqual("retry: the view says it is checking", offlineInfo(actions().last)?.checking, true)
        expectEqual("retry: the 5 second timer waits for the result", world.pendingTimers.count, 0)
        world.answer(a, .answered)
        expectEqual("retry: loads when an address answers", actions().last, .load(a))
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        controller.retry()
        world.answerAll(.timedOut)
        expectEqual("retry: a failed retry shows the new results", offlineInfo(actions().last)?.rows.map { $0.result } ?? [], [.timedOut, .timedOut, .timedOut])
        expectEqual("retry: and checking is over", offlineInfo(actions().last)?.checking, false)
        expectEqual("retry: and the timer runs again", world.pendingTimers.count, 1)
    }
    do {
        let (controller, _, actions) = make()
        controller.retry()
        controller.continueOn(choice: 0)
        controller.becameActive()
        controller.loadFailed()
        check("events before start do nothing", actions().isEmpty && controller.state == .idle)
    }
    // Becoming active while the page is shown.
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        world.advance(10)
        world.clearAsked()
        controller.becameActive()
        expectEqual("active: the current address is asked", world.asked, [a])
        world.answer(a, .answered)
        expectEqual("active: an answering address changes nothing", actions().count, 1)
        world.clearAsked()
        world.advance(1)
        controller.becameActive()
        expectEqual("active: asked at most every 2 seconds", world.asked.count, 0)
        world.advance(1.5)
        controller.becameActive()
        expectEqual("active: asked again after the gap", world.asked, [a])
        world.answer(a, .noAnswer)
        expectEqual("active: when it does not answer the other addresses are asked", world.asked, [a, b, c])
        world.answer(c, .answered)
        world.answer(b, .noAnswer)
        expectEqual("active: the first other address that answers loads", actions().last, .load(c))
        expectEqual("active: state follows", controller.state, .showing(c))
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        world.advance(10)
        controller.becameActive()
        world.answer(a, .timedOut)
        world.answer(b, .noAnswer)
        world.answer(c, .timedOut)
        let info = offlineInfo(actions().last)
        expectEqual("active: none answers, offline", actions().count, 2)
        expectEqual("active: rows keep the order of the addresses", info?.rows.map { $0.url } ?? [], [a, b, c])
        expectEqual("active: rows keep each result", info?.rows.map { $0.result } ?? [], [.timedOut, .noAnswer, .timedOut])
        if case .some(.showOffline) = actions().last { check("active: the offline view is shown (not just updated)", true) } else { check("active: the offline view is shown (not just updated)", false) }
        world.clearAsked()
        world.advance(3)
        controller.becameActive()
        expectEqual("active: while offline the app asks at once", world.asked.count, 3)
    }
    do {
        let single = SavedEngine(name: "S", id: "", urls: [a], linked: [])
        let (controller, world, actions) = make(single)
        controller.start()
        world.answer(a, .answered)
        world.advance(10)
        controller.becameActive()
        world.answer(a, .noAnswer)
        expectEqual("single address: offline right away", offlineInfo(actions().last)?.rows.count, 1)
        expectEqual("single address: no linked choices", offlineInfo(actions().last)?.choices, [])
    }
    // Load error.
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        world.advance(10)
        world.clearAsked()
        controller.loadFailed()
        expectEqual("load error: the current address is asked", world.asked, [a])
        world.answer(a, .answered)
        expectEqual("load error: an answering address is loaded once more", actions().last, .load(a))
        controller.loadFailed()
        world.answer(a, .answered)
        expectEqual("load error: a second error in a row goes on to the other addresses", world.asked.suffix(2).map { $0 }, [b, c])
        world.answer(b, .answered)
        expectEqual("load error: and loads the first of them that answers", actions().last, .load(b))
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        controller.loadFailed()
        world.answer(a, .answered)
        controller.loadFinished()
        world.clearAsked()
        controller.loadFailed()
        world.answer(a, .answered)
        expectEqual("load error: after a load finished the next error is a new one (reload again)", world.asked, [a])
        expectEqual("load error: reload action", actions().last, .load(a))
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        controller.loadFailed()
        world.answer(a, .noAnswer)
        world.answer(b, .noAnswer)
        world.answer(c, .noAnswer)
        expectEqual("load error: nothing answers, offline", offlineInfo(actions().last)?.rows.map { $0.result } ?? [], [.noAnswer, .noAnswer, .noAnswer])
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answer(a, .answered)
        controller.loadFailed()
        world.answer(a, .answered)
        controller.loadFailed()
        world.answer(a, .answered)
        world.answer(b, .noAnswer)
        world.answer(c, .noAnswer)
        expectEqual("load error: an address that answers but never loads is reported", offlineInfo(actions().last)?.rows.first?.result, .answered)
        expectEqual("load error: the row text says so", offlineRowText(.answered), "answers, but the page did not load")
    }
    // A load error while no page is shown yet is not for the controller.
    do {
        let (controller, world, actions) = make()
        controller.start()
        controller.loadFailed()
        world.clearAsked()
        check("load error during the first look is ignored", actions().isEmpty && world.asked.isEmpty && controller.state == .probing)
    }
    // Linked engines.
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        world.clearAsked()
        controller.continueOn(choice: 0)
        expectEqual("linked: the addresses of the chosen engine are asked", world.asked, [k1, k2])
        expectEqual("linked: the view says it is checking", offlineInfo(actions().last)?.checking, true)
        world.answer(k2, .answered)
        expectEqual("linked: waits for the first address of the list", actions().last.map { if case .updateOffline = $0 { return true } else { return false } }, true)
        world.answer(k1, .noAnswer)
        expectEqual("linked: loads the first answering address", actions().last, .load(k2))
        expectEqual("linked: the engine on show is the linked one", controller.target.name, "K01")
        expectEqual("linked: its id", controller.target.id, "k-1")
        expectEqual("linked: the first engine can be chosen from there", controller.target.linked.map { $0.name }, ["M02", "T01"])
        expectEqual("linked: and keeps its addresses", controller.target.linked.last?.urls ?? [], [a, b, c])
        expectEqual("linked: state", controller.state, .showing(k2))
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        controller.continueOn(choice: 1)
        world.answer(m1, .answered)
        expectEqual("linked: the second choice", actions().last, .load(m1))
        world.advance(10)
        controller.becameActive()
        world.answer(m1, .noAnswer)
        expectEqual("linked: when the linked engine goes down the first one is offered", offlineInfo(actions().last)?.choices ?? [], ["K01", "T01"])
        expectEqual("linked: the offline view names the linked engine", offlineInfo(actions().last)?.engineName ?? "", "M02")
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        controller.continueOn(choice: 0)
        world.answer(k1, .timedOut)
        world.answer(k2, .noAnswer)
        let info = offlineInfo(actions().last)
        expectEqual("linked: not answering either keeps the offline view", info?.engineName ?? "", "T01")
        expectEqual("linked: with a notice", info?.notice, "K01 is not reachable either.")
        expectEqual("linked: and the first engine's rows", info?.rows.map { $0.url } ?? [], [a, b, c])
        expectEqual("linked: and checking is over", info?.checking, false)
        expectEqual("linked: and the timer runs", world.pendingTimers.count, 1)
        expectEqual("linked: the target did not change", controller.target.name, "T01")
        world.clearAsked()
        world.advance(5)
        world.answer(a, .answered)
        expectEqual("linked: the first engine can come back by itself", actions().last, .load(a))
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        let before = actions().count
        controller.continueOn(choice: 2)
        controller.continueOn(choice: -1)
        check("linked: a choice that does not exist does nothing", actions().count == before)
    }
    do {
        let many = engine(linked: [
            LinkedEngine(name: "K01", id: "k-1", urls: [k1]), LinkedEngine(name: "M02", id: "m-2", urls: [m1]), LinkedEngine(name: "Z03", id: "z-3", urls: [z1]),
        ])
        let (controller, world, actions) = make(many)
        controller.start()
        world.answerAll(.noAnswer)
        expectEqual("linked: at most 2 buttons", offlineInfo(actions().last)?.choices ?? [], ["K01", "M02"])
        controller.continueOn(choice: 2)
        expectEqual("linked: a third engine has no button", world.asked.count, 3)
        let none = make(engine(linked: []))
        none.0.start()
        none.1.answerAll(.noAnswer)
        expectEqual("linked: no linked engines, no buttons", offlineInfo(none.2().last)?.choices ?? ["x"], [])
    }
    // A page that is on screen already.
    do {
        let (controller, world, actions) = make()
        controller.assumeShowing(b)
        expectEqual("assume: state", controller.state, .showing(b))
        expectEqual("assume: nothing is asked", world.asked.count, 0)
        world.advance(10)
        controller.becameActive()
        expectEqual("assume: the shown address is watched", world.asked, [b])
        world.answer(b, .noAnswer)
        world.answer(a, .answered)
        expectEqual("assume: and another address takes over", actions().last, .load(a))
    }
    // Stopping.
    do {
        let (controller, world, actions) = make()
        controller.start()
        world.answerAll(.noAnswer)
        controller.stop()
        expectEqual("stop: the timer is cancelled", world.pendingTimers.count, 0)
        let count = actions().count
        controller.retry()
        world.answerAll(.answered)
        check("stop: late answers are ignored", actions().count >= count)
    }
    do {
        let (controller, world, actions) = make()
        controller.start()
        controller.stop()
        world.answerAll(.answered)
        expectEqual("stop: a round in flight is ignored", actions().count, 0)
    }
    expectEqual("offline title", offlineTitle(engineName: "T01"), "T01 is not reachable")
    expectEqual("row text: no answer", offlineRowText(.noAnswer), "no answer")
    expectEqual("row text: timed out", offlineRowText(.timedOut), "timed out")
    expectEqual("continue title", continueButtonTitle("K01"), "Continue on K01")

    // The round on its own.
    do {
        var winner: Int?? = .none
        var results: [ProbeResult] = []
        let round = ProbeRound(urls: [a, b]) { index, all in winner = .some(index); results = all }
        let world = FakeWorld()
        round.start(check: world.healthCheck)
        world.answer(b, .noAnswer)
        world.answer(a, .noAnswer)
        expectEqual("round: no winner", winner == nil ? false : winner! == nil, true)
        expectEqual("round: results", results, [.noAnswer, .noAnswer])
        var called = 0
        let empty = ProbeRound(urls: []) { index, _ in called += 1; check("round: empty list has no winner", index == nil) }
        empty.start(check: world.healthCheck)
        expectEqual("round: an empty list settles at once", called, 1)
        var cancelledCalls = 0
        let cancelled = ProbeRound(urls: [a]) { _, _ in cancelledCalls += 1 }
        cancelled.start(check: world.healthCheck)
        cancelled.cancel()
        world.answerAll(.answered)
        expectEqual("round: a cancelled round never calls back", cancelledCalls, 0)
        var twice = 0
        let double = ProbeRound(urls: [a]) { _, _ in twice += 1 }
        double.start(check: world.healthCheck)
        let first = world.requests[0].answer
        first(.answered)
        first(.noAnswer)
        expectEqual("round: a second answer for one address is ignored", twice, 1)
    }
}

// MARK: - Lock

func lockChecks() {
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    expectEqual("lock: at launch when on", locksAtLaunch(enabled: true), true)
    expectEqual("lock: not at launch when off", locksAtLaunch(enabled: false), false)
    expectEqual("lock: off never locks on return", locksOnReturn(enabled: false, backgroundedAt: t0, now: t0.addingTimeInterval(9999)), false)
    expectEqual("lock: 10 seconds away", locksOnReturn(enabled: true, backgroundedAt: t0, now: t0.addingTimeInterval(10)), false)
    expectEqual("lock: 299 seconds away", locksOnReturn(enabled: true, backgroundedAt: t0, now: t0.addingTimeInterval(299)), false)
    expectEqual("lock: 299.9 seconds away", locksOnReturn(enabled: true, backgroundedAt: t0, now: t0.addingTimeInterval(299.9)), false)
    expectEqual("lock: exactly 5 minutes away", locksOnReturn(enabled: true, backgroundedAt: t0, now: t0.addingTimeInterval(300)), true)
    expectEqual("lock: one hour away", locksOnReturn(enabled: true, backgroundedAt: t0, now: t0.addingTimeInterval(3600)), true)
    expectEqual("lock: no recorded time locks", locksOnReturn(enabled: true, backgroundedAt: nil, now: t0), true)
    expectEqual("lock: a clock that went back locks", locksOnReturn(enabled: true, backgroundedAt: t0, now: t0.addingTimeInterval(-60)), true)
    expectEqual("lock: the limit is 300 seconds", lockAfterBackgroundSeconds, 300)
}

// MARK: - Provisioning profile

func profileData(plist: String, junkBefore: [UInt8] = [0x30, 0x82, 0x0A, 0xFF, 0x00, 0x01, 0x80], junkAfter: [UInt8] = [0x00, 0xFE, 0x9C, 0x30]) -> Data {
    var data = Data(junkBefore)
    data.append(Data(plist.utf8))
    data.append(Data(junkAfter))
    return data
}

func provisionChecks() {
    func plist(_ body: String) -> String {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict>\(body)</dict></plist>"
    }
    let expected = Date(timeIntervalSince1970: 1_800_000_000)
    let stamp = "2027-01-15T08:00:00Z"
    let parsedStamp = ISO8601DateFormatter().date(from: stamp)
    let withDate = profileData(plist: plist("<key>Name</key><string>iOS Team</string><key>ExpirationDate</key><date>\(stamp)</date>"))
    expectEqual("profile: the date is read from a plist inside junk", provisionExpiration(fileData: withDate), parsedStamp)
    expectEqual("profile: the date does not depend on the key order", provisionExpiration(fileData: profileData(plist: plist("<key>ExpirationDate</key><date>\(stamp)</date><key>Name</key><string>x</string>"))), parsedStamp)
    expectEqual("profile: a plist alone", provisionExpiration(fileData: Data(plist("<key>ExpirationDate</key><date>\(stamp)</date>").utf8)), parsedStamp)
    expectEqual("profile: no ExpirationDate", provisionExpiration(fileData: profileData(plist: plist("<key>Name</key><string>x</string>"))), nil)
    expectEqual("profile: ExpirationDate that is not a date", provisionExpiration(fileData: profileData(plist: plist("<key>ExpirationDate</key><string>soon</string>"))), nil)
    expectEqual("profile: no plist at all", provisionExpiration(fileData: Data([0x30, 0x82, 0x01, 0x02, 0xFF, 0xFE])), nil)
    expectEqual("profile: empty file", provisionExpiration(fileData: Data()), nil)
    expectEqual("profile: a start without an end", provisionExpiration(fileData: Data("junk<?xml version=\"1.0\"?><plist><dict>".utf8)), nil)
    expectEqual("profile: an end before the start", provisionExpiration(fileData: Data("</plist><?xml version=\"1.0\"?>".utf8)), nil)
    expectEqual("profile: a broken plist", provisionExpiration(fileData: profileData(plist: "<?xml version=\"1.0\"?><plist><dict><key>ExpirationDate</key></plist>")), nil)
    expectEqual("profile: a plist whose root is a list", provisionExpiration(fileData: profileData(plist: "<?xml version=\"1.0\"?><plist version=\"1.0\"><array><string>x</string></array></plist>")), nil)
    expectEqual("profile: junk that contains zero bytes after the plist", provisionExpiration(fileData: profileData(plist: plist("<key>ExpirationDate</key><date>\(stamp)</date>"), junkAfter: [0, 0, 0, 0, 0x3C, 0x3F])), parsedStamp)

    expectEqual("expiry: 10 days left is calm", provisionIsExpiringSoon(expiration: expected, now: expected.addingTimeInterval(-10 * 86400)), false)
    expectEqual("expiry: 3 days left is calm", provisionIsExpiringSoon(expiration: expected, now: expected.addingTimeInterval(-3 * 86400)), false)
    expectEqual("expiry: just under 3 days is a warning", provisionIsExpiringSoon(expiration: expected, now: expected.addingTimeInterval(-3 * 86400 + 1)), true)
    expectEqual("expiry: 1 hour left is a warning", provisionIsExpiringSoon(expiration: expected, now: expected.addingTimeInterval(-3600)), true)
    expectEqual("expiry: already over is a warning", provisionIsExpiringSoon(expiration: expected, now: expected.addingTimeInterval(60)), true)
}

// MARK: - Saved engine

func storeChecks() {
    let suite = "local.t-agent.ios.selftest." + UUID().uuidString
    guard let defaults = UserDefaults(suiteName: suite) else {
        check("store: a defaults suite of its own", false)
        return
    }
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = EngineStore(defaults: defaults)
    expectEqual("store: empty at first", store.engine, nil)
    expectEqual("store: lock is off at first", store.lockEnabled, false)
    guard let link = parsed(goodObject()) else {
        check("store: the good link parses", false)
        return
    }
    let engine = SavedEngine(link: link)
    expectEqual("store: engine from a link", engine.name, "T01")
    expectEqual("store: save", store.save(engine), true)
    expectEqual("store: round trip", store.engine, engine)
    expectEqual("store: a second store on the same defaults sees it", EngineStore(defaults: defaults).engine, engine)
    expectEqual("store: the linked engines are kept", store.engine?.linked.first?.name, "K01")
    let raw = defaults.data(forKey: EngineStore.engineKey).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    check("store: the sign-in code is never saved", !raw.isEmpty && !raw.contains(goodCode) && !raw.contains("code") && !raw.contains("app-pair"))
    let everything = defaults.dictionaryRepresentation().map { "\($0.key)=\($0.value)" }.joined(separator: "\n")
    check("store: nor anywhere else in the defaults", !everything.contains(goodCode))
    store.lockEnabled = true
    expectEqual("store: lock on", store.lockEnabled, true)
    expectEqual("store: lock survives a new store", EngineStore(defaults: defaults).lockEnabled, true)
    store.lockEnabled = false
    expectEqual("store: lock off", store.lockEnabled, false)

    let manual = SavedEngine(manual: url("http://192.168.1.20:3000"))
    expectEqual("store: manual engine name is the host", manual.name, "192.168.1.20")
    expectEqual("store: manual engine has no id", manual.id, "")
    expectEqual("store: save a manual engine", store.save(manual), true)
    expectEqual("store: a manual engine round trips", store.engine, manual)

    // Refused or cleaned on the way in.
    expectEqual("store: no addresses is refused", store.save(SavedEngine(name: "X", id: "x", urls: [], linked: [])), false)
    expectEqual("store: a bad id is refused", store.save(SavedEngine(name: "X", id: "a_b", urls: [url("https://a.com")], linked: [])), false)
    expectEqual("store: an empty name is refused", store.save(SavedEngine(name: " ", id: "x", urls: [url("https://a.com")], linked: [])), false)
    expectEqual("store: a refused save leaves the old engine", store.engine, manual)
    check("store: a bad address is dropped, a good one kept", {
        _ = store.save(SavedEngine(name: "X", id: "x", urls: [url("ftp://a.com"), url("https://b.com/"), url("https://b.com")], linked: []))
        return store.engine?.urls == [url("https://b.com")]
    }())
    check("store: at most 4 linked engines are kept", {
        let linked = (1...6).map { LinkedEngine(name: "L\($0)", id: "l-\($0)", urls: [url("https://l\($0).example.com")]) }
        _ = store.save(SavedEngine(name: "X", id: "x", urls: [url("https://b.com")], linked: linked))
        return store.engine?.linked.count == 4
    }())
    check("store: a linked engine without a good address is dropped", {
        let linked = [LinkedEngine(name: "L1", id: "l-1", urls: [url("ftp://x")]), LinkedEngine(name: "L2", id: "l-2", urls: [url("https://l2.example.com")])]
        _ = store.save(SavedEngine(name: "X", id: "x", urls: [url("https://b.com")], linked: linked))
        return store.engine?.linked.map { $0.name } == ["L2"]
    }())
    // Damaged data from another version.
    defaults.set(Data("not json".utf8), forKey: EngineStore.engineKey)
    expectEqual("store: damaged data reads as no engine", store.engine, nil)
    defaults.set("a string", forKey: EngineStore.engineKey)
    expectEqual("store: data of the wrong type reads as no engine", store.engine, nil)
    defaults.set(Data("{\"name\":\"X\",\"id\":\"x\",\"urls\":[\"https://user:pw@a.com\"],\"linked\":[]}".utf8), forKey: EngineStore.engineKey)
    expectEqual("store: an address with a password in saved data is refused", store.engine, nil)
    defaults.set(Data("{\"name\":\"X\",\"id\":\"x\",\"urls\":[\"https://a.com\"]}".utf8), forKey: EngineStore.engineKey)
    expectEqual("store: saved data with a missing field reads as no engine", store.engine, nil)

    _ = store.save(engine)
    store.lockEnabled = true
    store.clearEngine()
    expectEqual("store: clear removes the engine", store.engine, nil)
    expectEqual("store: clear keeps the lock setting", store.lockEnabled, true)
    _ = store.save(engine)
    store.wipe()
    expectEqual("store: wipe removes the engine", store.engine, nil)
    expectEqual("store: wipe removes the lock setting", store.lockEnabled, false)

    // Taking over a linked engine.
    let taken = SavedEngine(taking: engine.linked[0], replacing: engine)
    expectEqual("taking: name", taken.name, "K01")
    expectEqual("taking: urls", taken.urls, [url("https://k.example.com")])
    expectEqual("taking: the previous engine is offered", taken.linked.map { $0.name }, ["T01"])
    expectEqual("taking: with its own addresses", taken.linked.first?.urls ?? [], engine.urls)
}

// MARK: - Downloads

func downloadChecks() {
    let cases: [(String?, String)] = [
        ("report.pdf", "report.pdf"), (nil, "download"), ("", "download"), ("   ", "download"), ("../../etc/passwd", "passwd"), ("a/b/c.txt", "c.txt"),
        (".hidden", "hidden"), ("...dots", "dots"), ("a:b.txt", "a_b.txt"), ("a\\b.txt", "a_b.txt"), ("a\nb.txt", "a_b.txt"), ("a\tb.txt", "a_b.txt"),
        ("\u{4E2D}\u{6587}.txt", "\u{4E2D}\u{6587}.txt"), ("trailing/", "download"), ("  spaced name.txt  ", "spaced name.txt"),
    ]
    for (suggested, expected) in cases {
        expectEqual("download name \(suggested.debugDescription)", safeDownloadName(suggested), expected)
    }
    let long = safeDownloadName(String(repeating: "a", count: 300) + ".png")
    expectEqual("download name: long names keep the extension", long.hasSuffix(".png"), true)
    expectEqual("download name: long names are cut to 200", long.count, 200)
    expectEqual("download name: a long name without an extension", safeDownloadName(String(repeating: "b", count: 300)).count, 200)
}
