// T-Agent iPhone app: the T-Agent page in a WKWebView, edge to edge, with the native parts around it: the Offline view, the
// failover between the engine's addresses (ReachabilityController), the four script message handlers of the page, downloads,
// JavaScript dialogs and camera/microphone permission for the server's own origin only. The rules (what stays, what opens in
// Safari, who may send messages) are the pure functions of URLPolicy.swift.
import UIKit
import WebKit

protocol WebViewControllerDelegate: AnyObject {
    /// A pairing or typed-address load reached the signed-in page: the app saves the engine now.
    func webViewController(_ controller: WebViewController, didSignInTo engine: SavedEngine)
    func webViewController(_ controller: WebViewController, pairingFailed message: String)
    func webViewControllerPairingCancelled(_ controller: WebViewController)
    func webViewControllerRequestsSettings(_ controller: WebViewController)
}

/// WKUserContentController retains its handlers, so the web view would keep its controller alive: handlers go through this weak hop.
private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) { self.target = target }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    weak var delegate: WebViewControllerDelegate?

    private(set) var engine: SavedEngine
    /// While true the page is a pairing or sign-in page and the engine is not saved yet.
    private(set) var pending: Bool
    private let startURL: URL?
    private let webView: WKWebView
    private let offlineView = OfflineView()
    private let connectingView: BusyView
    private let cancelButton = ActionButton(style: .outlined, title: "Cancel sign-in", color: Theme.textHigh)
    private var controller: ReachabilityController?
    /// The server address whose origin the page belongs to (the one loaded last).
    private var serverBase: URL
    private var lastPath = "/"
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var observer: NSObjectProtocol?
    private var generators: [HapticStyle: UIImpactFeedbackGenerator] = [:]

    /// `startURL` is the page to open first (the sign-in page of a pairing, or the root of a typed address) with `pending` true; without it
    /// the engine's first answering address is found and its page loaded.
    init(engine: SavedEngine, startURL: URL? = nil, pending: Bool = false) {
        self.engine = engine
        self.startURL = startURL
        self.pending = pending
        self.serverBase = engine.urls.first ?? URL(fileURLWithPath: "/")
        self.connectingView = BusyView(text: "Connecting to \(engine.name)")

        let configuration = WKWebViewConfiguration()
        // The page detects a phone by "Mobile/15E148": keep it. The system builds the rest of the user agent (no customUserAgent).
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "dev"
        // T-AgentSettings/1: this app has its own Settings with "Service settings" ("The settings tree" in docs/design/ios-app.md), so the page's
        // Settings button opens them (h5.js openSettings).
        configuration.applicationNameForUserAgent = "Mobile/15E148 T-AgentiOS/\(version) T-AgentSettings/1"
        configuration.allowsInlineMediaPlayback = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.websiteDataStore = WKWebsiteDataStore.default()
        self.webView = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
        if let base = startURL.flatMap({ origin(string: $0) }) { serverBase = base }
        for name in pageMessageNames {
            webView.configuration.userContentController.add(WeakScriptHandler(self), name: name)
        }
    }

    required init?(coder: NSCoder) { nil }

    deinit {
        for name in pageMessageNames { webView.configuration.userContentController.removeScriptMessageHandler(forName: name) }
        if let observer = observer { NotificationCenter.default.removeObserver(observer) }
        controller?.stop()
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    // MARK: Lifecycle

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background

        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        // The page lays itself out with env(safe-area-inset-*): the web view fills the whole screen and adds no insets of its own.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = Theme.background
        webView.scrollView.backgroundColor = Theme.background
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        view.addSubview(webView)

        for overlay in [offlineView, connectingView] as [UIView] {
            overlay.translatesAutoresizingMaskIntoConstraints = false
            overlay.isHidden = true
            view.addSubview(overlay)
        }
        cancelButton.isHidden = true
        view.addSubview(cancelButton)
        cancelButton.backgroundColor = Theme.surface

        let guide = view.safeAreaLayoutGuide
        var constraints = [
            cancelButton.centerXAnchor.constraint(equalTo: view.centerXAnchor), cancelButton.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
            cancelButton.widthAnchor.constraint(equalToConstant: 180),
        ]
        for pinned in [webView, offlineView, connectingView] as [UIView] {
            constraints += [pinned.topAnchor.constraint(equalTo: view.topAnchor), pinned.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                            pinned.leadingAnchor.constraint(equalTo: view.leadingAnchor), pinned.trailingAnchor.constraint(equalTo: view.trailingAnchor)]
        }
        NSLayoutConstraint.activate(constraints)

        cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        offlineView.onTryAgain = { [weak self] in self?.controller?.retry() }
        offlineView.onSettings = { [weak self] in
            guard let self = self else { return }
            self.delegate?.webViewControllerRequestsSettings(self)
        }
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.controller?.becameActive()
        }

        if let start = startURL {
            cancelButton.isHidden = !pending
            webView.load(URLRequest(url: start))
            if !pending { startWatching(at: serverBase) }
        } else {
            connectingView.isHidden = false
            makeController().start()
        }
    }

    // MARK: Status for the settings sheet

    var status: (engine: SavedEngine, address: URL?, connected: Bool) {
        let target = controller?.target ?? engine
        if case .showing(let url)? = controller?.state { return (target, url, true) }
        return (target, nil, false)
    }

    // MARK: App settings

    /// "Service settings": opens the page's own Settings in place (serviceSettingsScript), or loads `/?settings=service` when the page cannot.
    /// False while no address of the engine answers (the page cannot show them then).
    @discardableResult
    func openServiceSettings() -> Bool {
        guard case .showing(let base)? = controller?.state else { return false }
        guard let current = webView.url, sameOrigin(current, base) else {
            if let url = serverPageURL(base: base, path: serviceSettingsPath) { webView.load(URLRequest(url: url)) }
            return true
        }
        webView.evaluateJavaScript(serviceSettingsScript) { [weak self] answer, _ in
            guard let self = self, !serviceSettingsOpened(answer), let url = serverPageURL(base: base, path: serviceSettingsPath) else { return }
            self.webView.load(URLRequest(url: url))
        }
        return true
    }

    /// "Check for updates": the engine's version, asked by the page itself (its login), or nil.
    func engineVersion(_ completion: @escaping (String?) -> Void) {
        guard case .showing(let base)? = controller?.state, let current = webView.url, sameOrigin(current, base) else {
            completion(nil)
            return
        }
        webView.callAsyncJavaScript(engineVersionScript, arguments: [:], in: nil, in: .page) { result in
            if case .success(let value) = result, let version = value as? String, versionNumbers(version) != nil {
                completion(version)
            } else {
                completion(nil)
            }
        }
    }

    // MARK: Reachability

    private func makeController() -> ReachabilityController {
        let made = ReachabilityController(target: engine, check: liveHealthCheck, schedule: dispatchScheduler, now: { Date() }) { [weak self] action in
            DispatchQueue.main.async { self?.handle(action) }
        }
        controller = made
        return made
    }

    /// After a sign-in the page is on screen already: watch its address from now on.
    private func startWatching(at base: URL) {
        let made = makeController()
        made.assumeShowing(base)
    }

    private func handle(_ action: ReachabilityAction) {
        switch action {
        case .load(let url):
            offlineView.isHidden = true
            connectingView.isHidden = true
            if let target = controller?.target { engine = target }
            let old = serverBase
            serverBase = url
            let path = pagePath(of: webView.url, server: old) ?? lastPath
            webView.load(URLRequest(url: serverPageURL(base: url, path: path) ?? serverPageURL(base: url, path: "/") ?? url))
        case .showOffline(let info):
            connectingView.isHidden = true
            offlineView.configure(info)
            offlineView.isHidden = false
            view.endEditing(true)
            UIAccessibility.post(notification: .screenChanged, argument: offlineView)
        case .updateOffline(let info):
            offlineView.configure(info)
        }
    }

    // MARK: Actions

    @objc private func cancelTapped() {
        webView.stopLoading()
        delegate?.webViewControllerPairingCancelled(self)
    }

    private func openOutside(_ url: URL) {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }

    private func haptic(_ style: HapticStyle) {
        let generator: UIImpactFeedbackGenerator
        if let existing = generators[style] {
            generator = existing
        } else {
            switch style {
            case .light: generator = UIImpactFeedbackGenerator(style: .light)
            case .medium: generator = UIImpactFeedbackGenerator(style: .medium)
            case .strong: generator = UIImpactFeedbackGenerator(style: .heavy)
            }
            generators[style] = generator
        }
        generator.impactOccurred()
        generator.prepare()
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard let parsed = pageMessage(name: message.name, body: message.body, isMainFrame: message.frameInfo.isMainFrame,
                                       scheme: origin.protocol, host: origin.host, port: origin.port, server: serverBase) else { return }
        switch parsed {
        case .open(let url): openOutside(url)
        case .haptic(let style): haptic(style)
        case .hideKeyboard: webView.endEditing(true)
        case .appSettings: delegate?.webViewControllerRequestsSettings(self)
        }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        let decision = navigationDecision(url: url, server: serverBase, mainFrame: navigationAction.targetFrame?.isMainFrame ?? true,
                                          newWindow: navigationAction.targetFrame == nil)
        switch decision {
        case .allow:
            decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
        case .openExternally:
            if let url = url { openOutside(url) }
            decisionHandler(.cancel)
        case .cancel:
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
        if navigationResponse.isForMainFrame && (!navigationResponse.canShowMIMEType || disposition.hasPrefix("attachment")) {
            decisionHandler(.download)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        controller?.loadFinished()
        if let path = pagePath(of: webView.url, server: serverBase) { lastPath = path }
        guard pending, isSignedInPage(webView.url, server: serverBase) else { return }
        // The sign-in worked: from here the engine is the one the app keeps.
        pending = false
        cancelButton.isHidden = true
        startWatching(at: serverBase)
        delegate?.webViewController(self, didSignInTo: engine)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadDidFail(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadDidFail(error)
    }

    private func loadDidFail(_ error: Error) {
        let nsError = error as NSError
        // A cancelled load (another load replaced it) and a load that became a download are not failures.
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 { return }
        if pending {
            delegate?.webViewController(self, pairingFailed: "The sign-in page did not open. Make a new code on your computer and try again.")
        } else {
            controller?.loadFailed()
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // The page process was ended by the system (memory): bring the page back.
        if webView.url != nil {
            webView.reload()
        } else if let url = serverPageURL(base: serverBase, path: lastPath) {
            webView.load(URLRequest(url: url))
        }
    }

    // MARK: WKUIDelegate

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        // target=_blank and window.open never open a second web view: web links go to Safari.
        let url = navigationAction.request.url
        if navigationDecision(url: url, server: serverBase, mainFrame: true, newWindow: true) == .openExternally, let url = url { openOutside(url) }
        return nil
    }

    @available(iOS 15.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let allowed = grantsMediaCapture(scheme: origin.protocol, host: origin.host, port: origin.port, server: serverBase)
        decisionHandler(allowed ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard view.window != nil else { completionHandler(); return }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        topPresenter.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard view.window != nil else { completionHandler(false); return }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        topPresenter.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        guard view.window != nil else { completionHandler(nil); return }
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text ?? "") })
        topPresenter.present(alert, animated: true)
    }

    // MARK: WKDownloadDelegate

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        // A folder of its own in the temporary directory: nothing of the person's is touched, and the share sheet decides where the file goes.
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("download-" + UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            completionHandler(nil)
            return
        }
        let destination = folder.appendingPathComponent(safeDownloadName(suggestedFilename))
        downloads[ObjectIdentifier(download)] = destination
        completionHandler(destination)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        guard view.window != nil else {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            return
        }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 1, width: 1, height: 1)
        topPresenter.present(sheet, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        showMessage(title: "Download failed", message: error.localizedDescription)
    }
}

/// The origin (scheme://host[:port]) of an address, as a URL.
private func origin(string url: URL) -> URL? {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), let scheme = parts.scheme, let host = parts.percentEncodedHost else { return nil }
    var root = URLComponents()
    root.scheme = scheme
    root.percentEncodedHost = host
    root.port = parts.port
    return root.url
}
