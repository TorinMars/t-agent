import AppKit
import Carbon.HIToolbox
import TInputKit

/// A replaced bundle takes over at the next login, or when the person presses Restart in the notice: apps that are open lose
/// an input method that was restarted, so the apps that used this process are quit first and opened again by the new one
/// ("Updating" in docs/design/input.md). Nothing restarts without that click. Of an app only the bundle identifier is kept,
/// never typed text.
final class SelfUpdate {
    private static let shownKey = "updateNoticeShown"
    private static let planKey = "restartPlan"

    private let running = Bundle.main.object(forInfoDictionaryKey: UpdateRules.hashKey) as? String
    private let notice = UpdateNotice()
    /// The apps whose text fields used this process. In memory only.
    private var used: Set<String> = []
    private enum State { case idle, offer([RestartRules.App], byItself: Bool), quitting, later([String]), failed }
    private var state = State.idle { didSet { watch() } }
    private var looking: Timer?
    private var watching: Timer?

    /// The hash of a newer copy on disk. Read each time: Bundle.main keeps the Info.plist of the running copy.
    private var newVersion: String? {
        let plist = Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let disk = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any] else { return nil }
        return UpdateRules.waiting(running: running, disk: disk, bundleIdentifier: Bundle.main.bundleIdentifier)
    }

    var waiting: Bool { newVersion != nil }

    static var menuTitle: String { NSLocalizedString("Restart to use the new version…", comment: "input menu") }

    func start() {
        resume()
        let timer = Timer(timeInterval: 30, repeats: true) { [weak self] _ in self?.look() }
        timer.tolerance = 10
        RunLoop.main.add(timer, forMode: .common)
        looking = timer
    }

    /// A text field of this app was used.
    func use(_ bundleIdentifier: String?) {
        if let bundleIdentifier { used.insert(bundleIdentifier) }
    }

    /// The new version is noticed: the notice comes by itself once.
    private func look() {
        guard case .idle = state,
              RestartRules.appearsByItself(waiting: newVersion, shown: UserDefaults.standard.string(forKey: Self.shownKey)) else { return }
        state = .offer(apps(), byItself: true)
    }

    /// The menu item: the same notice, asked for.
    func open() {
        // Not from inside the menu's action.
        RunLoop.main.perform(inModes: [.default]) { [self] in
            if case .quitting = state { return }
            state = .offer(apps(), byItself: false)
        }
    }

    /// Composing, voice input, a password field or a dialog of T-Input: the notice waits out of sight.
    func refresh() {
        if case .idle = state { return notice.close() }
        let free = RestartRules.Screen(composing: AppContext.shared.composing, voice: AppContext.shared.voice.showing,
                                       secure: IsSecureEventInputEnabled(), dialog: NSApp.modalWindow != nil).free
        let content: UpdateNotice.Content
        switch state {
        case .idle: return
        case .offer(let listed, let byItself):
            // The list may have changed while it waited or was shown.
            let now = apps()
            if now != listed { return state = .offer(now, byItself: byItself) }
            content = .offer(listed.map(\.name))
            if free && byItself, let version = newVersion { UserDefaults.standard.set(version, forKey: Self.shownKey) }
        case .quitting: content = .working
        case .later(let names): content = .reopenLater(names)
        case .failed: content = .failed
        }
        guard free else { return notice.hide() }
        notice.show(content) { [weak self] button in self?.pressed(button) }
    }

    /// While there is something to show, what is on screen is looked at often: a password field sends no event.
    private func watch() {
        if case .idle = state {
            watching?.invalidate()
            watching = nil
        } else if watching == nil {
            let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.refresh() }
            RunLoop.main.add(timer, forMode: .common)
            watching = timer
        }
        refresh()
    }

    private func pressed(_ button: Int) {
        if case .offer(let listed, _) = state, button == 1 { return restart(listed) }
        // Later, or OK: the menu item stays.
        state = .idle
    }

    private func apps() -> [RestartRules.App] {
        let running = NSWorkspace.shared.runningApplications.compactMap { app -> RestartRules.App? in
            guard let id = app.bundleIdentifier, let path = app.bundleURL?.path else { return nil }
            let kind: RestartRules.Kind = app.activationPolicy == .regular ? .regular : app.activationPolicy == .accessory ? .menuBar : .background
            return RestartRules.App(bundleIdentifier: id, name: app.localizedName ?? id, kind: kind, path: path)
        }
        return RestartRules.needingRestart(used: used, running: running, own: Bundle.main.bundleIdentifier ?? "")
    }

    // MARK: - The restart

    private func restart(_ listed: [RestartRules.App]) {
        AppContext.shared.voice.cancel()
        AppContext.shared.active?.commitForRestart()
        state = .quitting
        // The normal quit only: an app may ask about unsaved work and stay.
        for app in listed { NSRunningApplication.runningApplications(withBundleIdentifier: app.bundleIdentifier).forEach { _ = $0.terminate() } }
        let asked = listed.map(\.bundleIdentifier)
        let start = ProcessInfo.processInfo.systemUptime
        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] timer in
            let still = Set(asked.filter { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).allSatisfy(\.isTerminated) })
            guard let left = RestartRules.leftRunning(asked: asked, running: still, waited: ProcessInfo.processInfo.systemUptime - start) else { return }
            timer.invalidate()
            self?.end(asked: asked, left: left)
        }
        RunLoop.main.add(timer, forMode: .common)
    }

    private func end(asked: [String], left: [String]) {
        let plan = RestartRules.Plan(reopen: asked.filter { !left.contains($0) }, later: left, saved: Date().timeIntervalSince1970)
        UserDefaults.standard.set(plan.stored, forKey: Self.planKey)
        UserDefaults.standard.synchronize()
        guard DetachedStart.open(Bundle.main.bundlePath, after: getpid()) else {
            // This process stays, so the apps can be opened again at once.
            UserDefaults.standard.removeObject(forKey: Self.planKey)
            plan.reopen.forEach { open(app: $0) }
            state = .failed
            return
        }
        AppContext.shared.active?.commitForRestart()
        NSApp.terminate(nil)
    }

    /// In the new process: opens what the old one quit, and names what it could not quit. The plan is removed first.
    private func resume() {
        let stored = UserDefaults.standard.object(forKey: Self.planKey)
        UserDefaults.standard.removeObject(forKey: Self.planKey)
        guard let plan = RestartRules.Plan.read(stored, now: Date().timeIntervalSince1970) else { return }
        // A moment for the input method's connection to be there.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [self] in
            let running = Set(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier))
            plan.toOpen(running: running).forEach { open(app: $0) }
            if !plan.later.isEmpty { state = .later(plan.later.map(name)) }
        }
    }

    private func open(app bundleIdentifier: String) {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier) else { return }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { [weak self] _, error in
            guard error != nil else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                var names: [String] = []
                if case .later(let shown) = self.state { names = shown }
                self.state = .later(names + [self.name(bundleIdentifier)])
            }
        }
    }

    private func name(_ bundleIdentifier: String) -> String {
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier).first, let name = app.localizedName { return name }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier) else { return bundleIdentifier }
        return FileManager.default.displayName(atPath: url.path)
    }
}
