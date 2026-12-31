import XCTest
@testable import TInputKit

final class RestartRulesTests: XCTestCase {
    private let own = "com.torinmars.inputmethod.TInput"

    private func app(_ id: String, _ name: String, _ kind: RestartRules.Kind = .regular, _ path: String? = nil) -> RestartRules.App {
        RestartRules.App(bundleIdentifier: id, name: name, kind: kind, path: path ?? "/Applications/\(name).app")
    }

    func testOnlyRunningUserAppsThatUsedThisProcess() {
        let running = [
            app("e.editor", "Editor"), app("com.apple.Safari", "Safari"),
            app("com.apple.Notes", "Notes", .regular, "/System/Applications/Notes.app"),
            app("e.unused", "Unused"), app("com.apple.finder", "Finder", .regular, "/System/Library/CoreServices/Finder.app"),
            app("e.agent", "Agent", .regular, "/System/Library/CoreServices/Agent.app"), app(own, "T-Input"),
            app("e.daemon", "Daemon", .background), app("e.menu", "menu tool", .menuBar),
            app("com.apple.extra", "Extra", .menuBar), app("e.helper", "Helper", .menuBar, "/Applications/X.app/Contents/Library/LoginItems/Helper.app"),
            app("e.ime", "Ime", .menuBar, "/Library/Input Methods/Ime.app"), app("e.xpc", "Service", .menuBar, "/Applications/X.xpc"),
            app("e.editor", "Editor"),
        ]
        let used = Set(running.map(\.bundleIdentifier)).subtracting(["e.unused"]).union(["e.gone"])
        XCTAssertEqual(RestartRules.needingRestart(used: used, running: running, own: own).map(\.name),
                       ["Editor", "menu tool", "Notes", "Safari"])
    }

    func testTheNoticeComesOncePerVersionAndNeverOverTyping() {
        XCTAssertTrue(RestartRules.appearsByItself(waiting: "b", shown: nil))
        XCTAssertFalse(RestartRules.appearsByItself(waiting: "b", shown: "b"))
        XCTAssertTrue(RestartRules.appearsByItself(waiting: "c", shown: "b"))
        XCTAssertFalse(RestartRules.appearsByItself(waiting: nil, shown: "b"))
        XCTAssertTrue(RestartRules.Screen().free)
        for screen in [RestartRules.Screen(composing: true), .init(voice: true), .init(secure: true), .init(dialog: true)] {
            XCTAssertFalse(screen.free)
        }
    }

    func testAnAppThatDoesNotEndIsLeftAlone() {
        XCTAssertNil(RestartRules.leftRunning(asked: ["a", "b"], running: ["b", "z"], waited: 1))
        XCTAssertEqual(RestartRules.leftRunning(asked: ["a", "b"], running: ["z"], waited: 1), [])
        XCTAssertEqual(RestartRules.leftRunning(asked: ["a", "b"], running: ["b"], waited: RestartRules.quitTimeout), ["b"])
        XCTAssertEqual(RestartRules.leftRunning(asked: [], running: [], waited: 0), [])
    }

    func testThePlanHoldsOnlyIdentifiersAndAges() {
        let plan = RestartRules.Plan(reopen: ["a", "b"], later: ["c"], saved: 1000)
        XCTAssertEqual(Set(plan.stored.keys), ["reopen", "later", "saved"])
        XCTAssertEqual(RestartRules.Plan.read(plan.stored, now: 1001), plan)
        XCTAssertNil(RestartRules.Plan.read(plan.stored, now: 1000 + RestartRules.planLifetime + 1))
        XCTAssertNil(RestartRules.Plan.read(plan.stored, now: 900))
        XCTAssertNil(RestartRules.Plan.read(nil, now: 1001))
        XCTAssertNil(RestartRules.Plan.read(["reopen": "a"], now: 1001))
        XCTAssertEqual(plan.toOpen(running: ["b"]), ["a"])
    }

    func testTheNewCopyIsOpenedOnlyWhenTheOldProcessHasEnded() {
        // The script waits for $1 before it opens $2.
        let wait = DetachedStart.script.range(of: "while kill -0 \"$1\"")
        let open = DetachedStart.script.range(of: "/usr/bin/open -g \"$2\"")
        XCTAssertNotNil(wait)
        XCTAssertNotNil(open)
        if let wait, let open { XCTAssertLessThan(wait.lowerBound, open.lowerBound) }
    }
}
