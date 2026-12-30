import AppKit
import TInputKit
import TInputRime

/// What the whole process shares: the engine, the mode, the candidate window and the input menu.
final class AppContext {
    static let shared = AppContext()

    let modes = ModeState()
    let panel = CandidatePanel()
    let voice = VoiceInput()
    private(set) lazy var words = Words()
    private(set) lazy var inputMenu = InputMenu(modes: modes)
    private(set) lazy var bubble = ModeBubble(modes: modes)
    private var rime: RimeLibrary?
    /// The controller of the text field being typed in.
    weak var active: TInputController?

    static var sharedData: URL { Bundle.main.resourceURL!.appendingPathComponent("rime/shared") }
    static var patches: URL { Bundle.main.resourceURL!.appendingPathComponent("rime/user") }
    static var userData: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Input/rime")
    }

    /// Loads librime and compiles the dictionaries in the background. Until that is done,
    /// keys type plain Latin letters.
    func start() {
        modes.onChange = { [weak self] _ in
            self?.inputMenu.changed()
            self?.bubble.modeChanged()
        }
        do {
            try RimeLibrary.installPatches(from: Self.patches, into: Self.userData)
            rime = try RimeLibrary(sharedData: Self.sharedData, userData: Self.userData)
            rime?.startDeployment()
            words.start()
        } catch {
            // No engine: the input method still passes every key through.
            NSLog("T-Input: the engine could not start")
        }
        inputMenu.connect()
    }

    func makeEngine() -> InputEngine { rime?.makeSession() ?? NoEngine() }

    var library: RimeLibrary? { rime }

    /// Something is being composed in the field typed in.
    var composing: Bool { active?.composing ?? false }

    func shutdown() { rime?.shutdown() }
}

/// Stands in when librime could not start.
private final class NoEngine: InputEngine {
    let isReady = false
    let rawInput = ""
    func processKey(_ key: Int32, mask: Int32) -> Bool { false }
    func takeCommit() -> String? { nil }
    func composition() -> Composition? { nil }
    func clear() {}
    func selectCandidate(at index: Int) {}
    func changePage(backward: Bool) {}
}
