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

    func testTheOwnItemShowsOnlyWhileSelectedAndWithoutTheApp() {
        var merge = MergeState()
        XCTAssertFalse(merge.ownItemVisible)
        merge.selected = true
        XCTAssertTrue(merge.ownItemVisible)
        XCTAssertTrue(merge.shown(by: 10))
        XCTAssertFalse(merge.ownItemVisible)
        XCTAssertFalse(merge.shown(by: 10))
        XCTAssertTrue(merge.shown(by: 11))
        merge.exited(10)
        XCTAssertFalse(merge.ownItemVisible, "the late end of an earlier app changes nothing")
        merge.exited(11)
        XCTAssertTrue(merge.ownItemVisible)
        merge.selected = false
        XCTAssertFalse(merge.ownItemVisible)
    }

    func testOnlyAPlainLeftClickOfTheOwnItemSwitches() {
        XCTAssertTrue(ItemClick.switchesMode(leftButton: true, control: false, option: false, command: false))
        XCTAssertFalse(ItemClick.switchesMode(leftButton: false, control: false, option: false, command: false))
        XCTAssertFalse(ItemClick.switchesMode(leftButton: true, control: true, option: false, command: false))
        XCTAssertFalse(ItemClick.switchesMode(leftButton: true, control: false, option: true, command: false))
        XCTAssertFalse(ItemClick.switchesMode(leftButton: true, control: false, option: false, command: true))
    }
}
