import Foundation

// The learned words as a file and how two sets of them become one ("Learned words" in docs/design/input.md). The Android keyboard has the same rules
// (core/WordBook.kt); both replay test-support/input-words.json.

/// One word. `used` and `removed` are times in seconds; the word is there while `used` is later than `removed`.
public struct Word: Equatable {
    public var code: String
    public var text: String
    public var count: Int
    public var used: Int64
    public var removed: Int64

    public init(code: String, text: String, count: Int, used: Int64, removed: Int64) {
        self.code = code
        self.text = text
        self.count = count
        self.used = used
        self.removed = removed
    }

    public var alive: Bool { used > removed }
    public var key: String { code + "\t" + text }
}

/// One line of librime's snapshot: a negative `commits` marks a deleted word.
public struct RimeWord: Equatable {
    public let code: String
    public let text: String
    public let commits: Int

    public init(code: String, text: String, commits: Int) {
        self.code = code
        self.text = text
        self.commits = commits
    }
}

public enum WordFileProblem: String, Error {
    case notAWordFile = "NOT_A_WORD_FILE"
    case newer = "NEWER"
    case tooLarge = "TOO_LARGE"
}

public typealias WordLedger = [String: Word]

public enum WordBook {
    public static let maxBytes = 8 * 1024 * 1024
    private static let header = "# T-Input learned words\n#@format\tt-input-words\n#@version\t1\n"
    private static let maxText = 200
    private static let maxCode = 400

    /// Lines of a text, split at line feeds only (a `\r\n` is one Character in Swift).
    private static func lines(_ content: String) -> [String] {
        var lines = content.utf8.split(separator: 10, omittingEmptySubsequences: false).map { line -> String in
            String(decoding: line.last == 13 ? line.dropLast() : line, as: UTF8.self)
        }
        if let first = lines.first, first.hasPrefix("\u{FEFF}") { lines[0] = String(first.dropFirst()) }
        return lines
    }

    private static func fields(_ line: String) -> [String] {
        line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
    }

    /// The words of a file or snapshot; lines that are no word are skipped.
    public static func parse(_ content: String) throws -> [Word] {
        if content.utf8.count > maxBytes { throw WordFileProblem.tooLarge }
        let all = lines(content)
        guard all.count >= 3, all[0] == "# T-Input learned words", all[1] == "#@format\tt-input-words", all[2].hasPrefix("#@version\t") else {
            throw WordFileProblem.notAWordFile
        }
        guard all[2] == "#@version\t1" else { throw WordFileProblem.newer }
        return all.dropFirst(3).compactMap { line in
            let parts = fields(line)
            guard !line.hasPrefix("#"), parts.count == 5 else { return nil }
            let code = parts[0], text = parts[1]
            guard !code.trimmingCharacters(in: .whitespaces).isEmpty, !text.isEmpty, code.utf16.count <= maxCode, text.utf16.count <= maxText,
                  let count = Int32(parts[2]), let used = Int64(parts[3]), let removed = Int64(parts[4]),
                  count >= 1, used >= 0, removed >= 0 else { return nil }
            return Word(code: code, text: text, count: Int(count), used: used, removed: removed)
        }
    }

    private static func ordered<S: Sequence>(_ words: S) -> [Word] where S.Element == Word {
        words.sorted { $0.code == $1.code ? $0.text.utf16.lexicographicallyPrecedes($1.text.utf16) : $0.code.utf16.lexicographicallyPrecedes($1.code.utf16) }
    }

    /// The file of `words`; with `onlyAlive` the deleted ones are left out (an export).
    public static func format<S: Sequence>(_ words: S, onlyAlive: Bool = false) -> String where S.Element == Word {
        var out = header
        for word in ordered(words) where !onlyAlive || word.alive {
            out += "\(word.code)\t\(word.text)\t\(word.count)\t\(word.used)\t\(word.removed)\n"
        }
        return out
    }

    /// librime's snapshot: "code <Tab> word <Tab> c=N d=N t=N".
    public static func parseRime(_ content: String) -> [RimeWord] {
        lines(content).compactMap { line in
            let parts = fields(line)
            guard !line.hasPrefix("#"), parts.count >= 3,
                  let value = parts[2].split(separator: " ").first(where: { $0.hasPrefix("c=") }), let commits = Int32(value.dropFirst(2)) else { return nil }
            let code = parts[0].trimmingCharacters(in: .whitespaces)
            return code.isEmpty || parts[1].isEmpty ? nil : RimeWord(code: code, text: parts[1], commits: Int(commits))
        }
    }

    public static func index(_ words: [Word]) -> WordLedger {
        var ledger = WordLedger()
        merge(&ledger, words)
        return ledger
    }

    /// Brings `ledger` up to what librime now holds. `baseline`: there was no record yet, so nothing says when these words were used.
    public static func observe(_ ledger: inout WordLedger, _ rime: [RimeWord], now: Int64, baseline: Bool) {
        for found in rime where found.commits != 0 {
            let key = found.code + "\t" + found.text
            let count = abs(found.commits)
            guard var word = ledger[key] else {
                ledger[key] = found.commits > 0
                    ? Word(code: found.code, text: found.text, count: count, used: baseline ? 1 : now, removed: 0)
                    : Word(code: found.code, text: found.text, count: count, used: 0, removed: baseline ? 1 : now)
                continue
            }
            if found.commits > 0 {
                guard count > word.count else { continue }
                word.count = count
                word.used = word.alive ? max(now, word.used) : max(now, word.removed + 1)
            } else {
                guard word.alive else { continue }
                word.count = max(word.count, count)
                word.removed = max(now, word.used)
            }
            ledger[key] = word
        }
    }

    /// The larger count and the later times of each word: nothing is lost, the order does not matter, and twice changes nothing.
    public static func merge(_ ledger: inout WordLedger, _ incoming: [Word]) {
        for word in incoming {
            guard var old = ledger[word.key] else {
                ledger[word.key] = word
                continue
            }
            old.count = max(old.count, word.count)
            old.used = max(old.used, word.used)
            old.removed = max(old.removed, word.removed)
            ledger[word.key] = old
        }
    }

    /// What librime must be told so that it holds what `ledger` says: "word <Tab> code <Tab> count" lines, a negative count deleting the word.
    public static func plan(_ ledger: WordLedger, _ rime: [RimeWord]) -> String {
        var held: [String: Int] = [:]
        for word in rime { held[word.code + "\t" + word.text] = word.commits }
        var out = ""
        for word in ordered(ledger.values) {
            let commits = held[word.key]
            let write = word.alive ? commits.map { $0 < word.count } ?? true : (commits ?? 0) > 0
            if write { out += "\(word.text)\t\(word.code)\t\(word.alive ? word.count : -word.count)\n" }
        }
        return out
    }
}
