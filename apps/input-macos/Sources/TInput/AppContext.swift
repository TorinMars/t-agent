import AppKit
import TInputKit
import TInputRime

/// What the whole process shares: the engine, the mode, the candidate window, the input menu and the label under the cursor.
final class AppContext {
    static let shared = AppContext()

    let modes = ModeState()
    var fields = FieldReset()
    let panel = CandidatePanel()
    let voice = VoiceInput()
    let update = SelfUpdate()
    private(set) lazy var words = Words()
    private(set) lazy var modeLabel = ModeLabel(modes: modes)
    private(set) lazy var inputMenu = InputMenu(modes: modes)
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
            self?.inputMenu.update()
            self?.modeLabel.refresh(after: 0)
        }
        voice.onShowingChange = { [weak self] in
            self?.modeLabel.refresh()
            self?.update.refresh()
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
        update.start()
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
