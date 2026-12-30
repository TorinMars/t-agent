import Foundation

/// The learned words of this computer: librime's dictionary with this app's own record of when each word was used or deleted (`ledger`, [WordBook]).
public struct WordsRecord {
    public let ledger: URL

    public init(ledger: URL) { self.ledger = ledger }

    /// Takes `incoming` into the dictionary after noting what librime holds now (`snapshot`), and answers the whole record. It is saved only when the
    /// dictionary was written (`write`), so a failure is done again the next time.
    public func merge(_ incoming: [Word], now: Int64, snapshot: () throws -> String, write: (String) throws -> Void) throws -> [Word] {
        let files = FileManager.default
        let baseline = !files.fileExists(atPath: ledger.path)
        var words = baseline ? WordLedger() : WordBook.index(try WordBook.parse(String(contentsOf: ledger, encoding: .utf8)))
        let held = WordBook.parseRime(try snapshot())
        WordBook.observe(&words, held, now: now, baseline: baseline)
        WordBook.merge(&words, incoming)
        try write(WordBook.plan(words, held))
        try files.createDirectory(at: ledger.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try Data(WordBook.format(words.values).utf8).write(to: ledger, options: .atomic)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: ledger.path)
        return Array(words.values)
    }
}
