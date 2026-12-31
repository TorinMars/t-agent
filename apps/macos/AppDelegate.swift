// T-Agent.app: the application delegate. It wires the monitor, the main window, the menu bar item, the main menu, the
// t-agent:// links and the preferences together. The logic it calls is in the other files and covered by --self-test;
// this file is checked by a person running the app (docs/design/mac-app.md "Self-test"). See main.swift.
import AppKit
import WebKit

// MARK: - Preferences

protocol AppPreferences: AnyObject {
    /// "Start T-Agent when the app opens" (default on).
    var startServiceOnLaunch: Bool { get set }
    /// Hidden: lets Safari's Web Inspector attach to the page (`defaults write local.t-agent.app WebInspector -bool true`).
    var webInspector: Bool { get }
    /// Hidden: the data home when the app cannot see TAGENT_HOME (`defaults write local.t-agent.app DataHome <path>`).
    var dataHome: String? { get }
    /// "Screenshot Tools" (default on).
    var screenshotTools: Bool { get set }
    /// The shortcut preset of the screenshot tools (SnipPreset).
    var screenshotPreset: String? { get set }
    /// The recorded shortcuts (snipEncodeShortcuts), used when the preset is "custom".
    var screenshotKeys: String? { get set }
    /// The folder the last screenshot was saved in.
    var screenshotFolder: String? { get set }
}

final class UserDefaultsPreferences: AppPreferences {
    let defaults: UserDefaults

    init(_ defaults: UserDefaults = .standard) {
        self.defaults = defaults
        defaults.register(defaults: ["StartServiceOnLaunch": true, "WebInspector": false, "ScreenshotTools": true])
    }

    var startServiceOnLaunch: Bool {
        get { defaults.bool(forKey: "StartServiceOnLaunch") }
        set { defaults.set(newValue, forKey: "StartServiceOnLaunch") }
    }

    var webInspector: Bool {
        #if DEBUG
        return true
        #else
        return defaults.bool(forKey: "WebInspector")
        #endif
    }

    var dataHome: String? { defaults.string(forKey: "DataHome") }

    var screenshotTools: Bool {
        get { defaults.bool(forKey: "ScreenshotTools") }
        set { defaults.set(newValue, forKey: "ScreenshotTools") }
    }

    var screenshotPreset: String? {
        get { defaults.string(forKey: "ScreenshotPreset") }
        set { defaults.set(newValue, forKey: "ScreenshotPreset") }
    }
    var screenshotKeys: String? {
        get { defaults.string(forKey: "ScreenshotKeys") }
        set { defaults.set(newValue, forKey: "ScreenshotKeys") }
    }

    var screenshotFolder: String? {
        get { defaults.string(forKey: "ScreenshotFolder") }
        set { defaults.set(newValue, forKey: "ScreenshotFolder") }
    }
}

final class MemoryPreferences: AppPreferences {
    var startServiceOnLaunch = true
    var webInspector = false
    var dataHome: String?
    var screenshotTools = true
    var screenshotPreset: String?
    var screenshotKeys: String?
    var screenshotFolder: String?
}

// MARK: - App delegate

final class AppDelegate: NSObject, NSApplicationDelegate, MainMenuActions, NSMenuItemValidation {
    let services: AppServices
    let preferences: AppPreferences
    let monitor: ServiceMonitor
    private(set) var window: MainWindowController?
    private var statusMenu: StatusMenuController?
    private var snipTools: SnipTools?
    private var inputLink: InputLink?
    /// A page path from a t-agent://open link, loaded when the page shows.
    private(set) var pendingPath: String?
    /// Another linked engine while this Mac's server is down (Failover.swift).
    private(set) var failover = FailoverState()
    /// The person stopped the server from the app: no linked engine is opened for that.
    private var stoppedByPerson = false

    init(services: AppServices, preferences: AppPreferences) {
        self.services = services
        self.preferences = preferences
        monitor = ServiceMonitor(services: services, autoStart: { [weak preferences] in preferences?.startServiceOnLaunch ?? false })
        super.init()
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Registered before launch finishes, so the link that launched the app is not lost.
        NSAppleEventManager.shared().setEventHandler(self, andSelector: #selector(handleGetURL(_:withReplyEvent:)),
                                                     forEventClass: AEEventClass(kInternetEventClass), andEventID: AEEventID(kAEGetURL))
        let menu = buildMainMenu(target: self)
        NSApp.mainMenu = menu
        NSApp.windowsMenu = menu.items.last?.submenu
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let window = MainWindowController(version: appVersion(), sourceHash: appSourceHash(), dataStore: .default(), autosave: true, inspectable: preferences.webInspector,
                                          inputSources: .system,
                                          server: { [weak self] in self?.failover.shown?.url ?? self?.monitor.config.url ?? AppConfig.defaultURL },
                                          openExternal: services.openURL)
        window.onLoadFailed = { [weak self] in self?.monitor.send(.checkNow) }
        window.placeholder.startButton.target = self
        window.placeholder.startButton.action = #selector(startFromPlaceholder(_:))
        window.placeholder.retryButton.target = self
        window.placeholder.retryButton.action = #selector(retryFromPlaceholder(_:))
        self.window = window
        snipTools = SnipTools(preferences: preferences, reopen: reopenInstalledApp)
        statusMenu = StatusMenuController(entries: { [weak self] in
            guard let self = self else { return [] }
            return statusMenuEntries(self.monitor.state, config: self.monitor.config, autoStart: self.preferences.startServiceOnLaunch,
                                     screenshot: self.snipTools.map { snipMenuEntries($0.controller.menuState) } ?? [],
                                     input: inputMenuEntries(self.inputLink?.state))
        }, perform: { [weak self] command in self?.perform(command) },
           toggle: { [weak self] in self?.inputLink?.toggleCommand })
        let inputLink = InputLink(transport: liveInputTransport())
        self.inputLink = inputLink
        inputLink.onChange = { [weak self] in self?.showStatusItem() }
        inputLink.start()
        monitor.onChange = { [weak self] in self?.stateChanged() }
        monitor.onEffect = { [weak self] effect in self?.handle(effect) }
        window.showPlaceholder(placeholderContent(monitor.state, config: monitor.config))
        showStatusItem()
        monitor.start()
        window.showWindow()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.showWindow()
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    // MARK: Monitor

    private func stateChanged() {
        if failover.shown == nil { window?.updatePlaceholder(placeholderContent(monitor.state, config: monitor.config)) }
        showStatusItem()
        // A server that stays down: the linked addresses are tried again now and then (stepFailover keeps the pace).
        if monitor.state.phase == .notRunning && failover.shown == nil { failoverStep(.homeDown(byPerson: stoppedByPerson, now: services.now())) }
    }

    private func showStatusItem() {
        statusMenu?.show(inputLink?.mark ?? .app, status: statusLine(monitor.state, config: monitor.config))
    }

    // MARK: Another engine while this one is down

    private func failoverStep(_ event: FailoverEvent) {
        let effects = stepFailover(&failover, event, hasLinked: !monitor.config.linked.isEmpty)
        for effect in effects {
            switch effect {
            case .probe: probeLinked(failoverCandidates(monitor.config.linked))
            case .showLinked:
                window?.showPage(path: nil) // `server` names the linked engine now
            case .showHome:
                let path = pendingPath ?? window?.lastPath
                pendingPath = nil
                window?.showPage(path: path)
            case .showPlaceholder:
                window?.showPlaceholder(placeholderContent(monitor.state, config: monitor.config))
                monitor.send(.checkNow)
            case .stay: break
            }
        }
        window?.titleNote = failoverTitleNote(failover)
    }

    /// Tries the addresses one after another (the same health check as this Mac's server); the first that answers wins.
    private func probeLinked(_ candidates: [FailoverTarget]) {
        guard let first = candidates.first else { failoverStep(.probed(nil)); return }
        services.health(first.url) { [weak self] result in
            guard let self = self else { return }
            if case .up = result { self.failoverStep(.probed(first)) } else { self.probeLinked(Array(candidates.dropFirst())) }
        }
    }

    private func handle(_ effect: MonitorEffect) {
        switch effect {
        case .showPage:
            stoppedByPerson = false
            failoverStep(.homeUp)
        case .showPlaceholder:
            if failover.shown != nil { break } // the linked engine stays in the window
            window?.showPlaceholder(placeholderContent(monitor.state, config: monitor.config))
            failoverStep(.homeDown(byPerson: stoppedByPerson, now: services.now()))
        case .explain(let action):
            if case .manual(let message) = services.command(action, config: monitor.config) { explain(message) }
        case .commandFailed(let action, let output):
            showAlert("Could not \(action.rawValue) T-Agent", output)
        case .check, .run:
            break
        }
    }

    // MARK: Links

    @objc func handleGetURL(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        guard let text = event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue else { return }
        guard let link = parseDeepLink(text) else {
            NSLog("T-Agent: ignored a link that is not a T-Agent page link")
            return
        }
        open(link)
    }

    func open(_ link: DeepLink) {
        if case .open(let path) = link {
            if let window = window, window.showingPage, monitor.state.phase == .running {
                window.load(path: path)
            } else {
                pendingPath = path
                monitor.send(.checkNow)
            }
        }
        window?.showWindow()
    }

    // MARK: Menu bar item

    private func perform(_ command: MenuCommand) {
        switch command {
        case .none: break
        case .openWindow: window?.showWindow()
        case .openInBrowser: openInBrowser(nil)
        case .copyAddress(let url): services.copyText(url)
        case .openAddress(let url): if let target = URL(string: url) { services.openURL(target) }
        case .service(let action): request(action)
        case .toggleAutoStart: toggleAutoStart(nil)
        case .snip(let command): snipTools?.controller.perform(command)
        case .input(let command): inputLink?.send(command)
        case .quit: NSApp.terminate(nil)
        }
    }

    /// Stop and Restart ask first: browsers, phones and linked devices use the same service.
    private func request(_ action: ServiceAction) {
        if action != .start && monitor.config.supervisor.controllable {
            let alert = NSAlert()
            alert.messageText = action == .stop ? "Stop T-Agent?" : "Restart T-Agent?"
            alert.informativeText = action == .stop
                ? "This stops the T-Agent web service. Browsers, phones and linked devices that use it lose it until it is started again."
                : "This restarts the T-Agent web service. Open pages in the app and in browsers reconnect when it is back."
            alert.addButton(withTitle: action == .stop ? "Stop" : "Restart")
            alert.addButton(withTitle: "Cancel")
            NSApp.activate(ignoringOtherApps: true)
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        if action == .stop { stoppedByPerson = true }
        if action == .start { stoppedByPerson = false }
        monitor.send(.request(action))
    }

    private func explain(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Start T-Agent in Terminal"
        alert.informativeText = message
        alert.addButton(withTitle: "Copy Command")
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn {
            services.copyText(manualStartCommand(installDir: monitor.config.installDir, pm2Name: monitor.config.pm2Name))
        }
    }

    private func showAlert(_ title: String, _ text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    @objc func startFromPlaceholder(_ sender: Any?) { request(.start) }

    @objc func retryFromPlaceholder(_ sender: Any?) { monitor.send(.checkNow) }

    // MARK: Main menu actions

    @objc func showAbout(_ sender: Any?) {
        NSApp.activate(ignoringOtherApps: true)
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: "T-Agent",
            .applicationVersion: appVersion(),
            .credits: NSAttributedString(string: "A window for the T-Agent web service. Quitting the app leaves the service running."),
        ])
    }

    @objc func showMainWindow(_ sender: Any?) { window?.showWindow() }

    @objc func openInBrowser(_ sender: Any?) {
        services.openURL(window?.currentPageURL ?? monitor.config.url)
    }

    @objc func toggleAutoStart(_ sender: Any?) { preferences.startServiceOnLaunch.toggle() }

    @objc func reloadPage(_ sender: Any?) { window?.reload() }

    @objc func returnToThisMac(_ sender: Any?) { failoverStep(.returnHome) }

    @objc func goBack(_ sender: Any?) { window?.webView.goBack() }

    @objc func goForward(_ sender: Any?) { window?.webView.goForward() }

    @objc func zoomIn(_ sender: Any?) { window?.zoom(by: 1.1) }

    @objc func zoomOut(_ sender: Any?) { window?.zoom(by: 1 / 1.1) }

    @objc func actualSize(_ sender: Any?) { window?.zoom(by: nil) }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        let showing = window?.showingPage ?? false
        switch menuItem.action {
        case #selector(goBack(_:)): return showing && (window?.webView.canGoBack ?? false)
        case #selector(goForward(_:)): return showing && (window?.webView.canGoForward ?? false)
        case #selector(zoomIn(_:)), #selector(zoomOut(_:)), #selector(actualSize(_:)): return showing
        case #selector(returnToThisMac(_:)): return failover.shown != nil
        case #selector(toggleAutoStart(_:)):
            menuItem.state = preferences.startServiceOnLaunch ? .on : .off
            return true
        default: return true
        }
    }
}

// MARK: - Real services

/// The services of a running app: the real environment, files, network, processes, timers, browser and pasteboard.
func liveServices(preferences: AppPreferences) -> AppServices {
    AppServices(environment: ProcessInfo.processInfo.environment, home: NSHomeDirectory(), uid: getuid(),
                readFile: { FileManager.default.contents(atPath: $0) },
                defaultsDataHome: { [weak preferences] in preferences?.dataHome },
                health: urlSessionHealthCheck(), runner: foundationProcessRunner(), schedule: dispatchScheduler(), now: Date.init,
                openURL: { NSWorkspace.shared.open($0) },
                copyText: { text in
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text, forType: .string)
                })
}
