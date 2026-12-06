// T-Agent iPhone app: the engine the app is paired with and the settings of this iPhone, kept in UserDefaults (injected, so the
// self-test uses a suite of its own). The one-time sign-in code is never part of what is saved; the login itself lives in the web
// view's cookies. Pure code (Foundation only), covered by the self-test.
import Foundation

struct SavedEngine: Codable, Equatable {
    var name: String
    /// The engine's instance id; empty when the person typed the address by hand.
    var id: String
    /// The addresses in the order to try them.
    var urls: [URL]
    var linked: [LinkedEngine]

    init(name: String, id: String, urls: [URL], linked: [LinkedEngine]) {
        self.name = name
        self.id = id
        self.urls = urls
        self.linked = linked
    }

    init(link: PairingLink) {
        self.init(name: link.name, id: link.id, urls: link.urls, linked: link.linked)
    }

    /// An engine the person typed the address of; its name is the host until the page says more.
    init(manual url: URL) {
        self.init(name: String((url.host ?? url.absoluteString).prefix(80)), id: "", urls: [url], linked: [])
    }

    /// A linked engine taken as the one to use for now; the engine it replaces stays reachable as a linked one.
    init(taking linkedEngine: LinkedEngine, replacing previous: SavedEngine) {
        var others = previous.linked.filter { $0.id != linkedEngine.id || $0.name != linkedEngine.name }
        others.append(LinkedEngine(name: previous.name, id: previous.id, urls: previous.urls))
        self.init(name: linkedEngine.name, id: linkedEngine.id, urls: linkedEngine.urls, linked: others)
    }

    /// The same engine with everything checked again (what was saved may be from another version or damaged); nil when nothing usable is left.
    func sanitized() -> SavedEngine? {
        guard let cleanTitle = cleanName(name) else { return nil }
        guard id.isEmpty || isValidEngineId(id) else { return nil }
        let good = SavedEngine.cleanURLs(urls, limit: 6)
        guard !good.isEmpty else { return nil }
        var others: [LinkedEngine] = []
        for entry in linked.prefix(4) {
            guard let linkedName = cleanName(entry.name), isValidEngineId(entry.id) else { continue }
            let linkedUrls = SavedEngine.cleanURLs(entry.urls, limit: 6)
            if !linkedUrls.isEmpty { others.append(LinkedEngine(name: linkedName, id: entry.id, urls: linkedUrls)) }
        }
        return SavedEngine(name: cleanTitle, id: id, urls: good, linked: others)
    }

    private static func cleanURLs(_ urls: [URL], limit: Int) -> [URL] {
        var good: [URL] = []
        for url in urls {
            if let clean = validatedBaseURL(url.absoluteString), !good.contains(clean) { good.append(clean) }
            if good.count == limit { break }
        }
        return good
    }
}

final class EngineStore {
    static let engineKey = "tagent.engine.v1"
    static let lockKey = "tagent.lock.enabled"

    private let defaults: UserDefaults

    init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    var engine: SavedEngine? {
        guard let data = defaults.data(forKey: EngineStore.engineKey), let saved = try? JSONDecoder().decode(SavedEngine.self, from: data) else { return nil }
        return saved.sanitized()
    }

    @discardableResult
    func save(_ engine: SavedEngine) -> Bool {
        guard let clean = engine.sanitized(), let data = try? JSONEncoder().encode(clean) else { return false }
        defaults.set(data, forKey: EngineStore.engineKey)
        return true
    }

    func clearEngine() {
        defaults.removeObject(forKey: EngineStore.engineKey)
    }

    var lockEnabled: Bool {
        get { defaults.bool(forKey: EngineStore.lockKey) }
        set { defaults.set(newValue, forKey: EngineStore.lockKey) }
    }

    /// Sign out: the engine and the lock setting go.
    func wipe() {
        clearEngine()
        defaults.removeObject(forKey: EngineStore.lockKey)
    }
}
