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

rime.shutdown()
exit(failed ? 1 : 0)
