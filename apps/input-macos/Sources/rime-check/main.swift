// Spike S1 and a check of the shipped data: loads librime, deploys into a new
// user folder, types fixed test strings and prints what comes back.
//
//   rime-check <assembled data folder> <new user folder> [log folder]
//
// Only the fixed test strings below are ever typed.

import Foundation
import TInputKit
import TInputRime

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count >= 2 else {
    print("usage: rime-check <assembled data folder> <new user folder> [log folder]")
    exit(2)
}
let data = URL(fileURLWithPath: arguments[0])
let user = URL(fileURLWithPath: arguments[1])
let logs = arguments.count > 2 ? arguments[2] : ""

try RimeLibrary.installPatches(from: data.appendingPathComponent("user"), into: user)
// With a log folder, log everything, to see whether typed text is written there.
let rime = try RimeLibrary(sharedData: data.appendingPathComponent("shared"), userData: user,
                           logDirectory: logs, minimumLogLevel: logs.isEmpty ? 2 : 0)
print("librime \(rime.version)")
let started = Date()
rime.startDeployment()
rime.waitForDeployment()
print(String(format: "deployment %.1f s", Date().timeIntervalSince(started)))

let session = rime.makeSession()
print("schema \(session.schema)")

var failed = false
func check(_ what: String, _ ok: Bool) {
    print("\(ok ? "ok  " : "FAIL") \(what)")
    if !ok { failed = true }
}

func type(_ text: String) -> Composition? {
    session.clear()
    for scalar in text.unicodeScalars { _ = session.processKey(Int32(scalar.value), mask: 0) }
    return session.composition()
}

func show(_ input: String, _ composition: Composition?) {
    let list = composition?.candidates.map { $0.text + $0.comment }.joined(separator: " | ") ?? "-"
    print("     \(input) -> \(composition?.preedit ?? "-"): \(list)")
}

check("schema is rime_ice", session.schema == "rime_ice")

let nihao = type("nihao")
show("nihao", nihao)
check("nihao offers \u{4F60}\u{597D} first", nihao?.candidates.first?.text == "\u{4F60}\u{597D}")
check("5 candidates a page", nihao?.candidates.count == 5)
check("space commits \u{4F60}\u{597D}", session.processKey(0x20, mask: 0) && session.takeCommit() == "\u{4F60}\u{597D}")

let shi = type("shi")
_ = session.processKey(0x3d, mask: 0)  // =
let second = session.composition()
check("= goes to the next page", shi?.page == 0 && second?.page == 1)
_ = session.processKey(0x2d, mask: 0)  // -
check("- goes back", session.composition()?.page == 0)

// The date candidate comes from a Lua translator of rime-ice.
let date = type("rq")
show("rq", date)
let year = String(Calendar.current.component(.year, from: Date()))
check("librime-lua runs (rq offers today's date)", date?.candidates.contains { $0.text.hasPrefix(year) } ?? false)

let hello = type("hello")
show("hello", hello)
check("English words are offered", hello?.candidates.contains { $0.text.lowercased() == "hello" } ?? false)

_ = type("nihao")
check("raw input is kept", session.rawInput == "nihao")
session.clear()
check("clear ends composing", session.composition() == nil)

check("comma gives a Chinese comma", session.processKey(0x2c, mask: 0) && session.takeCommit() == "\u{FF0C}")

// The learned words ("Learned words" in docs/design/input.md), with made-up test words only. T_INPUT_WORDS_IN names a word file to import
// (one exported on the phone), T_INPUT_WORDS_OUT a file to export to.
func learned() {
    let record = WordsRecord(ledger: user.appendingPathComponent("words/ledger.tsv"))
    var now: Int64 = 100
    func merge(_ incoming: [Word]) -> [Word] {
        now += 10
        do {
            return try record.merge(incoming, now: now, snapshot: { try rime.userWordsSnapshot() }, write: { try rime.writeUserWords($0) })
        } catch {
            check("the learned words can be read and written (\(error))", false)
            return []
        }
    }
    func offers(_ input: String, _ text: String) -> Bool { type(input)?.candidates.contains { $0.text == text } ?? false }

    _ = type("nihao")
    _ = session.processKey(0x20, mask: 0)
    _ = session.takeCommit()
    let first = merge([])
    check("a committed word is read from librime", first.contains { $0.text == "\u{4F60}\u{597D}" && $0.code == "ni hao" })
    check("a session works again after the dictionary was closed", type("nihao")?.candidates.first?.text == "\u{4F60}\u{597D}")
    session.clear()

    // A made-up word no dictionary has.
    let made = "\u{6D4B}\u{8BD5}\u{8BCD}\u{7532}\u{4E59}"
    check("the made-up word is not offered before", !offers("ceshicijiayi", made))
    session.clear()
    let file = WordBook.format([Word(code: "ce shi ci jia yi", text: made, count: 6, used: 1000, removed: 0)])
    let imported = try? WordBook.parse(file)
    _ = merge(imported ?? [])
    check("an imported word is offered", offers("ceshicijiayi", made))
    session.clear()
    let once = merge(imported ?? [])
    let twice = merge(imported ?? [])
    check("importing the same file twice changes nothing", WordBook.format(once) == WordBook.format(twice))

    let exported = WordBook.format(twice, onlyAlive: true)
    check("the export reads back", (try? WordBook.parse(exported))?.contains { $0.text == made && $0.count == 6 } ?? false)

    // A deletion from another device, later than the use.
    _ = merge([Word(code: "ce shi ci jia yi", text: made, count: 1, used: 0, removed: 5000)])
    check("a deletion from another device removes the word", !offers("ceshicijiayi", made))
    session.clear()
    check("an older file does not bring a deleted word back", !merge(imported ?? []).contains { $0.text == made && $0.alive })

    do {
        try rime.clearUserWords()
        try FileManager.default.removeItem(at: record.ledger)
        check("after clearing, nothing is learned", try rime.userWordsSnapshot().isEmpty)
    } catch { check("the learned words can be cleared (\(error))", false) }

    let environment = ProcessInfo.processInfo.environment
    if let path = environment["T_INPUT_WORDS_IN"] {
        let words = (try? WordBook.parse(String(contentsOfFile: path, encoding: .utf8))) ?? []
        _ = merge(words)
        check("the \(words.count) words of the given file are offered", !words.isEmpty && words.allSatisfy { offers($0.code.replacingOccurrences(of: " ", with: ""), $0.text) })
        session.clear()
    }
    if let path = environment["T_INPUT_WORDS_OUT"] {
        _ = merge(imported ?? [])
        _ = merge([Word(code: "ce shi ci jia yi", text: made, count: 6, used: 9000, removed: 0)])
        let text = WordBook.format(merge([]).filter { $0.text == made }, onlyAlive: true)
        check("a word file is written", (try? text.write(toFile: path, atomically: true, encoding: .utf8)) != nil)
    }
}
learned()

rime.shutdown()
exit(failed ? 1 : 0)
