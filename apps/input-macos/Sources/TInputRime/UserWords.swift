import CRime
import Foundation

/// The learned words as librime keeps them (rime_ice.userdb), for "Learned words" in docs/design/input.md. Every call closes all sessions (they are made
/// again at the next key), so only call it while nothing is composed, on the main thread, after the deployment. The files it makes hold words and are
/// removed again; nothing is logged.
extension RimeLibrary {
    private static var dictionary: String { "rime_ice" }

    public enum WordsError: Error {
        case unavailable
    }

    private func levers() throws -> RimeLeversApi {
        guard let module = api.find_module("levers"), let custom = module.pointee.get_api?() else { throw WordsError.unavailable }
        return UnsafeRawPointer(custom).assumingMemoryBound(to: RimeLeversApi.self).pointee
    }

    private func closeSessions() throws {
        guard !isDeploying else { throw WordsError.unavailable }
        api.cleanup_all_sessions()
    }

    /// librime's snapshot of the dictionary ("code <Tab> word <Tab> c=N d=N t=N" lines); "" while nothing was learned.
    public func userWordsSnapshot() throws -> String {
        let tools = try levers()
        try closeSessions()
        var buffer = [CChar](repeating: 0, count: 4096)
        api.get_user_data_sync_dir(&buffer, buffer.count - 1)
        let file = URL(fileURLWithPath: String(cString: buffer)).appendingPathComponent("\(Self.dictionary).userdb.txt")
        let files = FileManager.default
        try? files.removeItem(at: file)
        guard files.fileExists(atPath: userData.appendingPathComponent("\(Self.dictionary).userdb").path) else { return "" }
        defer { try? files.removeItem(at: file) }
        guard tools.backup_user_dict(Self.dictionary) != 0 else { throw WordsError.unavailable }
        return try String(contentsOf: file, encoding: .utf8)
    }

    /// Merges "word <Tab> code <Tab> count" lines into the dictionary; a negative count deletes the word.
    public func writeUserWords(_ lines: String) throws {
        if lines.isEmpty { return }
        let tools = try levers()
        try closeSessions()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("t-input-words-\(UUID().uuidString).tsv")
        guard FileManager.default.createFile(atPath: file.path, contents: Data(lines.utf8), attributes: [.posixPermissions: 0o600]) else {
            throw WordsError.unavailable
        }
        defer { try? FileManager.default.removeItem(at: file) }
        guard tools.import_user_dict(Self.dictionary, file.path) >= 0 else { throw WordsError.unavailable }
    }

    /// Removes everything learned on this Mac.
    public func clearUserWords() throws {
        try closeSessions()
        let files = FileManager.default
        let database = userData.appendingPathComponent("\(Self.dictionary).userdb")
        if files.fileExists(atPath: database.path) { try files.removeItem(at: database) }
        try? files.removeItem(at: userData.appendingPathComponent("sync"))
    }
}
