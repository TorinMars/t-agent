// T-Agent iPhone app: the one screen of the window. It shows the page (WebViewController) or the Connect screen, runs the pairing
// flow (find an address that answers, load the sign-in page, save the engine only when the page at "/" loads), presents the App
// settings sheet, signs out, and keeps the Face ID cover over everything while the lock is on.
import UIKit
import WebKit

final class RootViewController: UIViewController, ConnectViewControllerDelegate, WebViewControllerDelegate, SettingsViewControllerDelegate {
    private let store: EngineStore
    private var content: UIViewController?
    private var lockView: LockView?
    private var backgroundedAt: Date?
    private var authenticating = false
    private var round: ProbeRound?
    private var busyView: BusyView?
    private var settingsNav: UINavigationController?
    private var settingsController: SettingsViewController?
    private weak var modalConnect: ConnectViewController?

    init(store: EngineStore) {
        self.store = store
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        showStart()
        if locksAtLaunch(enabled: store.lockEnabled) { showLock(authenticate: true) }
    }

    // MARK: Content

    private func setContent(_ next: UIViewController) {
        let old = content
        old?.willMove(toParent: nil)
        addChild(next)
        next.view.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(next.view, at: 0)
        NSLayoutConstraint.activate([
            next.view.topAnchor.constraint(equalTo: view.topAnchor), next.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            next.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), next.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        next.didMove(toParent: self)
        old?.view.removeFromSuperview()
        old?.removeFromParent()
        content = next
    }

    /// The saved engine's page, or the Connect screen when there is none.
    private func showStart() {
        if let engine = store.engine {
            let page = WebViewController(engine: engine)
            page.delegate = self
            setContent(page)
        } else {
            let connect = ConnectViewController()
            connect.delegate = self
            setContent(connect)
        }
    }

    private func showBusy(_ text: String) {
        busyView?.removeFromSuperview()
        let busy = BusyView(text: text)
        busy.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(busy)
        NSLayoutConstraint.activate([
            busy.topAnchor.constraint(equalTo: view.topAnchor), busy.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            busy.leadingAnchor.constraint(equalTo: view.leadingAnchor), busy.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        busyView = busy
        if let lock = lockView { view.bringSubviewToFront(lock) }
    }

    private func hideBusy() {
        busyView?.removeFromSuperview()
        busyView = nil
    }

    /// An error where the person is looking: on the Connect screen when one is up, else in an alert.
    private func report(_ message: String) {
        if let connect = modalConnect {
            connect.showError(message)
        } else if let connect = content as? ConnectViewController {
            connect.showError(message)
        } else {
            showMessage(title: "Cannot connect", message: message)
        }
    }

    // MARK: Links and pairing

    /// A `t-agent://pair?...` link from another app (a scene URL context), handled like a scan.
    func handleIncoming(_ url: URL) {
        guard url.scheme?.lowercased() == "t-agent" else { return }
        switch parsePairingLink(url.absoluteString) {
        case .failure(let error): report(error.message)
        case .success(let link): begin(link)
        }
    }

    private func begin(_ link: PairingLink) {
        guard !link.isExpired(now: Date()) else {
            report(expiredCodeMessage)
            return
        }
        showBusy("Connecting to \(link.name)")
        round?.cancel()
        // The first address of the link that answers; the one-time code goes to that address only.
        let next = ProbeRound(urls: link.urls) { [weak self] winner, _ in
            guard let self = self else { return }
            self.round = nil
            self.hideBusy()
            guard let winner = winner, let load = pairingLoadURL(base: link.urls[winner], link: link) else {
                self.report("No address of \(link.name) answers. Check that this iPhone can reach your computer, on the same network or by its remote address.")
                return
            }
            // A code that ran out while the addresses were tried does not go to the server.
            if link.isExpired(now: Date()) {
                self.report(expiredCodeMessage)
                return
            }
            self.startSignIn(engine: SavedEngine(link: link), url: load)
        }
        round = next
        next.start(check: liveHealthCheck)
    }

    /// Loads a sign-in page; the saved engine (if any) stays until the page at "/" has loaded.
    private func startSignIn(engine: SavedEngine, url: URL) {
        // Dismissing the first presented screen takes the ones above it along (the settings sheet, a Connect screen on top of it).
        presentedViewController?.dismiss(animated: false)
        settingsNav = nil
        settingsController = nil
        modalConnect = nil
        let page = WebViewController(engine: engine, startURL: url, pending: true)
        page.delegate = self
        setContent(page)
    }

    // MARK: ConnectViewControllerDelegate

    func connect(_ controller: ConnectViewController, didReceive link: PairingLink) {
        begin(link)
    }

    func connect(_ controller: ConnectViewController, didReach address: URL) {
        guard let root = serverPageURL(base: address, path: "/") else { return }
        startSignIn(engine: SavedEngine(manual: address), url: root)
    }

    func connectDidClose(_ controller: ConnectViewController) {
        controller.dismiss(animated: true)
    }

    // MARK: WebViewControllerDelegate

    func webViewController(_ controller: WebViewController, didSignInTo engine: SavedEngine) {
        store.save(engine)
    }

    func webViewController(_ controller: WebViewController, pairingFailed message: String) {
        showStart()
        report(message)
    }

    func webViewControllerPairingCancelled(_ controller: WebViewController) {
        showStart()
    }

    func webViewControllerRequestsSettings(_ controller: WebViewController) {
        presentSettings()
    }

    // MARK: Settings

    private func settingsModel() -> SettingsModel {
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "dev"
        let link = updateLink(Bundle.main.object(forInfoDictionaryKey: updateURLKey))
        var expiry: Date?
        if let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"), let data = try? Data(contentsOf: URL(fileURLWithPath: path)) {
            expiry = provisionExpiration(fileData: data)
        }
        if let page = content as? WebViewController {
            let status = page.status
            return SettingsModel(engineName: status.engine.name, engineURL: status.address, connected: status.connected,
                                 lockEnabled: store.lockEnabled, version: version, signedUntil: expiry, updateLink: link)
        }
        let saved = store.engine
        return SettingsModel(engineName: saved?.name ?? "No engine", engineURL: nil, connected: false,
                             lockEnabled: store.lockEnabled, version: version, signedUntil: expiry, updateLink: link)
    }

    private func presentSettings() {
        guard settingsNav == nil, lockView == nil else { return }
        let settings = SettingsViewController(model: settingsModel())
        settings.delegate = self
        let nav = UINavigationController(rootViewController: settings)
        nav.overrideUserInterfaceStyle = .dark
        nav.view.backgroundColor = Theme.background
        settingsNav = nav
        settingsController = settings
        topPresenter.present(nav, animated: true)
    }

    func settingsDidFinish(_ controller: SettingsViewController) {
        settingsNav = nil
        settingsController = nil
        controller.dismiss(animated: true)
    }

    func settingsConnectAnother(_ controller: SettingsViewController) {
        let connect = ConnectViewController()
        connect.showsClose = true
        connect.delegate = self
        connect.modalPresentationStyle = .fullScreen
        modalConnect = connect
        controller.present(connect, animated: true)
    }

    func settings(_ controller: SettingsViewController, setLock enabled: Bool, completion: @escaping (Bool) -> Void) {
        guard enabled else {
            store.lockEnabled = false
            completion(true)
            return
        }
        // Turning the lock on asks once, so a lock that cannot be opened is never switched on.
        LockAuthenticator.evaluate(reason: "Turn on the lock for T-Agent") { [weak self, weak controller] result in
            switch result {
            case .success:
                self?.store.lockEnabled = true
                completion(true)
            case .failed:
                completion(false)
            case .unavailable:
                completion(false)
                controller?.showMessage(title: "Cannot turn on the lock", message: "Set a passcode on this iPhone first (Settings \u{203A} Face ID & Passcode).")
            }
        }
    }

    func settingsOpenServiceSettings(_ controller: SettingsViewController) {
        settingsNav = nil
        settingsController = nil
        controller.dismiss(animated: true) { [weak self] in
            guard let self = self else { return }
            if (self.content as? WebViewController)?.openServiceSettings() != true {
                self.showMessage(title: "Service settings", message: "They open in the page once your engine is reachable.")
            }
        }
    }

    func settingsEngineVersion(_ controller: SettingsViewController, completion: @escaping (String?) -> Void) {
        guard let page = content as? WebViewController else {
            completion(nil)
            return
        }
        page.engineVersion(completion)
    }

    func settingsSignOut(_ controller: SettingsViewController) {
        showBusy("Signing out")
        store.wipe()
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: Date(timeIntervalSince1970: 0)) { [weak self] in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.settingsNav = nil
                self.settingsController = nil
                self.modalConnect = nil
                self.presentedViewController?.dismiss(animated: false)
                self.hideBusy()
                self.showStart()
            }
        }
    }

    // MARK: Lock

    func appDidEnterBackground() {
        backgroundedAt = Date()
        // Cover the page before the system takes the picture for the app switcher.
        if store.lockEnabled && lockView == nil { showLock(authenticate: false) }
    }

    func appWillEnterForeground() {
        guard store.lockEnabled else {
            removeLock()
            return
        }
        if locksOnReturn(enabled: true, backgroundedAt: backgroundedAt, now: Date()) {
            if lockView == nil { showLock(authenticate: true) } else { authenticate() }
        } else {
            removeLock()
        }
    }

    private func showLock(authenticate start: Bool) {
        guard lockView == nil else { return }
        let lock = LockView()
        lock.translatesAutoresizingMaskIntoConstraints = false
        lock.onUnlock = { [weak self] in self?.authenticate() }
        view.addSubview(lock)
        NSLayoutConstraint.activate([
            lock.topAnchor.constraint(equalTo: view.topAnchor), lock.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            lock.leadingAnchor.constraint(equalTo: view.leadingAnchor), lock.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        lockView = lock
        lock.setUnlockVisible(!start)
        view.endEditing(true)
        if start { authenticate() }
    }

    private func removeLock() {
        lockView?.removeFromSuperview()
        lockView = nil
    }

    private func authenticate() {
        guard !authenticating, lockView != nil else { return }
        authenticating = true
        lockView?.setUnlockVisible(false)
        LockAuthenticator.evaluate(reason: "Unlock T-Agent") { [weak self] result in
            guard let self = self else { return }
            self.authenticating = false
            switch result {
            case .success, .unavailable:
                // Nothing to check with (no passcode on this iPhone): there is nothing to guard either.
                self.removeLock()
            case .failed:
                self.lockView?.setUnlockVisible(true)
            }
        }
    }
}
