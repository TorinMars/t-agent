import XCTest
@testable import TInputKit

final class AgentLinkTests: XCTestCase {
    func testOnlyKnownCommands() {
        XCTAssertEqual(AgentCommand(rawValue: "words.clear"), .clearWords)
        XCTAssertNil(AgentCommand(rawValue: "words.everything"))
        XCTAssertNil(AgentCommand(rawValue: ""))
    }

    func testTheStateCrossesAsItIs() throws {
        let state = AgentState(pid: 7, inUse: true, mode: "English",
                               menu: [MenuNode("Words", children: [MenuNode("Sync now", .syncNow, enabled: false)])])
        let read = try JSONDecoder().decode(AgentState.self, from: Data(state.json().utf8))
        XCTAssertEqual(read, state)
        XCTAssertEqual(read.label, "", "an older T-Agent.app shows nothing beside its icon")
        XCTAssertEqual(read.menu[0].children?[0].command, "words.syncNow")
    }
}
