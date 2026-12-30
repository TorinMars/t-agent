import CRime
import Foundation
import TInputKit

/// The one librime instance of the process.
public final class RimeLibrary {
    let api: RimeApi
    let userData: URL
    private var strings: [UnsafeMutablePointer<CChar>] = []

    /// `sharedData` is read only; `userData` holds the compiled dictionaries and learned words.
    /// Typed text must never reach a log: errors only, and no log files.
    public init(sharedData: URL, userData: URL, logDirectory: String = "", minimumLogLevel: Int32 = 2) throws {
        try FileManager.default.createDirectory(at: userData, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        api = rime_get_api().pointee
        self.userData = userData
        var traits = RimeTraits()
        traits.data_size = Int32(MemoryLayout<RimeTraits>.size - MemoryLayout<Int32>.size)
        traits.shared_data_dir = keep(sharedData.path)
        traits.user_data_dir = keep(userData.path)
        traits.distribution_name = keep("T-Input")
        traits.distribution_code_name = keep("t-input")
        traits.distribution_version = keep("0.1.0")
        traits.app_name = keep("rime.t-input")
        traits.log_dir = keep(logDirectory)
        traits.min_log_level = minimumLogLevel
        api.setup(&traits)
        api.initialize(&traits)
    }

    private var isShutDown = false

    /// Must be called before the process exits: a session still open when librime's
    /// static objects are destroyed crashes (its plugins are gone by then).
    public func shutdown() {
        guard !isShutDown else { return }
        isShutDown = true
        api.join_maintenance_thread()
        api.cleanup_all_sessions()
        api.finalize()
    }

    deinit {
        shutdown()
        strings.forEach { free($0) }
    }

    private func keep(_ string: String) -> UnsafePointer<CChar> {
        let copy = strdup(string)!
        strings.append(copy)
        return UnsafePointer(copy)
    }

    /// Copies T-Input's *.custom.yaml patches into the user folder, where librime reads them.
    public static func installPatches(from folder: URL, into userData: URL) throws {
        let files = FileManager.default
        try files.createDirectory(at: userData, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for name in try files.contentsOfDirectory(atPath: folder.path) where name.hasSuffix(".custom.yaml") {
            let new = try Data(contentsOf: folder.appendingPathComponent(name))
            let target = userData.appendingPathComponent(name)
            // Unchanged files keep their time, so that nothing is rebuilt for them.
            if (try? Data(contentsOf: target)) != new { try new.write(to: target, options: .atomic) }
        }
    }

    public var version: String { api.get_version().map { String(cString: $0) } ?? "?" }

    /// Compiles the dictionaries in the background where something changed.
    public func startDeployment() { _ = api.start_maintenance(1) }
    public var isDeploying: Bool { api.is_maintenance_mode() != 0 }
    public func waitForDeployment() { api.join_maintenance_thread() }

    public func makeSession() -> RimeSession { RimeSession(library: self) }
}

/// The session of one text field. Created when first used after deployment.
public final class RimeSession: InputEngine {
    private let library: RimeLibrary
    private var id: RimeSessionId = 0
    private var api: RimeApi { library.api }

    fileprivate init(library: RimeLibrary) { self.library = library }

    deinit {
        if id != 0 { _ = api.destroy_session(id) }
    }

    private func session() -> RimeSessionId {
        if id == 0 || api.find_session(id) == 0 { id = api.create_session() }
        return id
    }

    public var isReady: Bool { !library.isDeploying && session() != 0 }

    public var schema: String {
        var buffer = [CChar](repeating: 0, count: 128)
        _ = api.get_current_schema(session(), &buffer, buffer.count)
        return String(cString: buffer)
    }

    public func processKey(_ key: Int32, mask: Int32) -> Bool {
        api.process_key(session(), key, mask) != 0
    }

    public func takeCommit() -> String? {
        var commit = RimeCommit()
        commit.data_size = Int32(MemoryLayout<RimeCommit>.size - MemoryLayout<Int32>.size)
        guard api.get_commit(session(), &commit) != 0 else { return nil }
        defer { _ = api.free_commit(&commit) }
        return commit.text.map { String(cString: $0) }
    }

    public func composition() -> Composition? {
        var context = RimeContext()
        context.data_size = Int32(MemoryLayout<RimeContext>.size - MemoryLayout<Int32>.size)
        guard api.get_context(session(), &context) != 0 else { return nil }
        defer { _ = api.free_context(&context) }
        guard context.composition.length > 0, let text = context.composition.preedit else { return nil }
        let preedit = String(cString: text)
        // librime counts the cursor in UTF-8 bytes, AppKit in UTF-16 units.
        let bytes = Array(preedit.utf8.prefix(Int(context.composition.cursor_pos)))
        let menu = context.menu
        let candidates = (0..<Int(menu.num_candidates)).map { index -> Candidate in
            let item = menu.candidates[index]
            return Candidate(text: String(cString: item.text), comment: item.comment.map { String(cString: $0) } ?? "")
        }
        return Composition(preedit: preedit, cursor: String(decoding: bytes, as: UTF8.self).utf16.count,
                           candidates: candidates, highlighted: Int(menu.highlighted_candidate_index),
                           page: Int(menu.page_no), isLastPage: menu.is_last_page != 0)
    }

    public var rawInput: String {
        api.get_input(session()).map { String(cString: $0) } ?? ""
    }

    public func clear() { api.clear_composition(session()) }

    public func selectCandidate(at index: Int) {
        _ = api.select_candidate_on_current_page(session(), index)
    }

    public func changePage(backward: Bool) {
        _ = api.change_page(session(), backward ? 1 : 0)
    }
}
