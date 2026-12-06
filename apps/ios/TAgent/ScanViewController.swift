// T-Agent iPhone app: scans the pairing QR code that the computer page shows. Full-screen camera (AVCaptureSession with a QR
// metadata output), a square frame, a bottom card with what was found and a live countdown of the one-time code.
// Everything the camera reads is untrusted: it goes through `parsePairingLink` and an invalid code only shows its reason.
import UIKit
import AVFoundation

protocol ScanViewControllerDelegate: AnyObject {
    /// The person confirmed a valid code ("Connect and sign in").
    func scan(_ controller: ScanViewController, didConfirm link: PairingLink)
    func scanDidClose(_ controller: ScanViewController)
}

/// The dimmed screen with a clear square and four primary-coloured corners.
private final class ScanOverlayView: UIView {
    static let side: CGFloat = 248
    var hole = CGRect.zero {
        didSet { setNeedsDisplay() }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { nil }

    override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        context.setFillColor(UIColor(white: 0, alpha: 0.55).cgColor)
        context.fill(bounds)
        context.setBlendMode(.clear)
        UIBezierPath(roundedRect: hole, cornerRadius: 12).fill()
        context.setBlendMode(.normal)
        let corner: CGFloat = 32
        let path = UIBezierPath()
        let r = hole.insetBy(dx: -2, dy: -2)
        path.move(to: CGPoint(x: r.minX, y: r.minY + corner)); path.addLine(to: CGPoint(x: r.minX, y: r.minY)); path.addLine(to: CGPoint(x: r.minX + corner, y: r.minY))
        path.move(to: CGPoint(x: r.maxX - corner, y: r.minY)); path.addLine(to: CGPoint(x: r.maxX, y: r.minY)); path.addLine(to: CGPoint(x: r.maxX, y: r.minY + corner))
        path.move(to: CGPoint(x: r.maxX, y: r.maxY - corner)); path.addLine(to: CGPoint(x: r.maxX, y: r.maxY)); path.addLine(to: CGPoint(x: r.maxX - corner, y: r.maxY))
        path.move(to: CGPoint(x: r.minX + corner, y: r.maxY)); path.addLine(to: CGPoint(x: r.minX, y: r.maxY)); path.addLine(to: CGPoint(x: r.minX, y: r.maxY - corner))
        path.lineWidth = 4
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        Theme.primary.setStroke()
        path.stroke()
    }
}

final class ScanViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    weak var delegate: ScanViewControllerDelegate?

    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "local.t-agent.ios.camera")
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var device: AVCaptureDevice?
    private var configured = false
    private let overlay = ScanOverlayView()
    private let captionLabel = Theme.label("Point at the code on your computer", size: 16, weight: .medium, color: .white)
    private let errorLabel = Theme.label("", size: 14, color: Theme.error)
    private let closeButton = UIButton(type: .system)
    private let torchButton = UIButton(type: .system)
    private let deniedView = UIView()

    // The card for a valid code.
    private let card = UIView()
    private let cardTitle = Theme.label("", size: 18, weight: .semibold, alignment: .left)
    private let cardAddresses = Theme.label("", size: 14, color: Theme.textMedium, alignment: .left)
    private let cardCountdown = Theme.label("", size: 14, color: Theme.textMedium, alignment: .left)
    private let confirmButton = ActionButton(style: .contained, title: "Connect and sign in")
    private var found: PairingLink?
    private var countdown: Timer?
    private var lastRejected: String?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    deinit {
        countdown?.invalidate()
        let session = self.session
        sessionQueue.async { if session.isRunning { session.stopRunning() } }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        overlay.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(overlay)

        for label in [captionLabel, errorLabel] {
            label.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(label)
        }
        errorLabel.isHidden = true

        configureIconButton(closeButton, symbol: "xmark", label: "Close", action: #selector(closeTapped))
        configureIconButton(torchButton, symbol: "bolt.fill", label: "Torch", action: #selector(torchTapped))
        torchButton.isHidden = true

        buildCard()
        buildDeniedView()

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            overlay.topAnchor.constraint(equalTo: view.topAnchor), overlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            overlay.leadingAnchor.constraint(equalTo: view.leadingAnchor), overlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            closeButton.topAnchor.constraint(equalTo: guide.topAnchor, constant: 8), closeButton.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -8),
            torchButton.topAnchor.constraint(equalTo: guide.topAnchor, constant: 8), torchButton.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 8),
            captionLabel.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 24), captionLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -24),
            captionLabel.bottomAnchor.constraint(equalTo: view.centerYAnchor, constant: -ScanOverlayView.side / 2 - 24),
            errorLabel.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 24), errorLabel.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -24),
            errorLabel.topAnchor.constraint(equalTo: view.centerYAnchor, constant: ScanOverlayView.side / 2 + 20),
        ])
        prepareCamera()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
        updatePreviewOrientation()
        let side = min(ScanOverlayView.side, min(view.bounds.width, view.bounds.height) - 48)
        overlay.hole = CGRect(x: (view.bounds.width - side) / 2, y: (view.bounds.height - side) / 2, width: side, height: side)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        let session = self.session
        sessionQueue.async { if self.configured && !session.isRunning { session.startRunning() } }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let session = self.session
        sessionQueue.async { if session.isRunning { session.stopRunning() } }
        setTorch(false)
    }

    // MARK: Layout

    private func configureIconButton(_ button: UIButton, symbol: String, label: String, action: Selector) {
        button.translatesAutoresizingMaskIntoConstraints = false
        button.setImage(UIImage(systemName: symbol), for: .normal)
        button.tintColor = .white
        button.backgroundColor = UIColor(white: 0, alpha: 0.4)
        button.layer.cornerRadius = Theme.touchTarget / 2
        button.accessibilityLabel = label
        button.addTarget(self, action: action, for: .touchUpInside)
        view.addSubview(button)
        NSLayoutConstraint.activate([
            button.widthAnchor.constraint(equalToConstant: Theme.touchTarget), button.heightAnchor.constraint(equalToConstant: Theme.touchTarget),
        ])
    }

    private func buildCard() {
        card.translatesAutoresizingMaskIntoConstraints = false
        card.backgroundColor = Theme.surface
        card.layer.cornerRadius = Theme.cornerRadius
        card.isHidden = true
        confirmButton.addTarget(self, action: #selector(confirmTapped), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [cardTitle, cardAddresses, cardCountdown, confirmButton])
        stack.axis = .vertical
        stack.spacing = 8
        stack.setCustomSpacing(16, after: cardCountdown)
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        view.addSubview(card)
        let guide = view.safeAreaLayoutGuide
        let narrow = card.widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -32)
        narrow.priority = .defaultHigh
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 16), stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16), stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
            card.centerXAnchor.constraint(equalTo: guide.centerXAnchor), card.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
            card.widthAnchor.constraint(lessThanOrEqualToConstant: 480), narrow,
        ])
    }

    private func buildDeniedView() {
        deniedView.translatesAutoresizingMaskIntoConstraints = false
        deniedView.backgroundColor = Theme.background
        deniedView.isHidden = true
        let text = Theme.label("", size: 16, color: Theme.textHigh)
        text.tag = 1
        let settings = ActionButton(style: .contained, title: "Open Settings")
        settings.addTarget(self, action: #selector(openSettingsTapped), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [text, settings])
        stack.axis = .vertical
        stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        deniedView.addSubview(stack)
        view.insertSubview(deniedView, belowSubview: closeButton)
        NSLayoutConstraint.activate([
            deniedView.topAnchor.constraint(equalTo: view.topAnchor), deniedView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            deniedView.leadingAnchor.constraint(equalTo: view.leadingAnchor), deniedView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: deniedView.centerYAnchor), stack.leadingAnchor.constraint(equalTo: deniedView.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: deniedView.trailingAnchor, constant: -32),
        ])
    }

    private func showDenied(_ message: String, offerSettings: Bool) {
        if let text = deniedView.viewWithTag(1) as? UILabel { text.text = message }
        deniedView.subviews.first.flatMap { $0 as? UIStackView }?.arrangedSubviews.last?.isHidden = !offerSettings
        deniedView.isHidden = false
        captionLabel.isHidden = true
        overlay.isHidden = true
        torchButton.isHidden = true
    }

    // MARK: Camera

    private func prepareCamera() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configureSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if granted { self.configureSession() } else { self.showDeniedCamera() }
                }
            }
        default:
            showDeniedCamera()
        }
    }

    private func showDeniedCamera() {
        showDenied("The camera is off for T-Agent. Turn it on in Settings to scan the code, or type the address instead.", offerSettings: true)
    }

    private func configureSession() {
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera) else {
            showDenied("This device has no camera. Type the address instead.", offerSettings: false)
            return
        }
        device = camera
        let output = AVCaptureMetadataOutput()
        guard session.canAddInput(input), session.canAddOutput(output) else {
            showDenied("The camera cannot be used now. Type the address instead.", offerSettings: false)
            return
        }
        session.addInput(input)
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        if output.availableMetadataObjectTypes.contains(.qr) { output.metadataObjectTypes = [.qr] }
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.insertSublayer(layer, at: 0)
        previewLayer = layer
        torchButton.isHidden = !camera.hasTorch
        updatePreviewOrientation()
        let session = self.session
        sessionQueue.async {
            self.configured = true
            if !session.isRunning { session.startRunning() }
        }
    }

    private func updatePreviewOrientation() {
        guard let connection = previewLayer?.connection, connection.isVideoOrientationSupported,
              let orientation = view.window?.windowScene?.interfaceOrientation else { return }
        switch orientation {
        case .landscapeLeft: connection.videoOrientation = .landscapeLeft
        case .landscapeRight: connection.videoOrientation = .landscapeRight
        case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
        default: connection.videoOrientation = .portrait
        }
    }

    private func setTorch(_ on: Bool) {
        guard let camera = device, camera.hasTorch, (try? camera.lockForConfiguration()) != nil else { return }
        camera.torchMode = on ? .on : .off
        camera.unlockForConfiguration()
        torchButton.tintColor = on ? Theme.primary : .white
    }

    // MARK: Codes

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard found == nil else { return }
        for object in metadataObjects {
            guard let code = object as? AVMetadataMachineReadableCodeObject, code.type == .qr, let text = code.stringValue else { continue }
            handle(text)
            return
        }
    }

    private func handle(_ text: String) {
        switch parsePairingLink(text) {
        case .failure(let error):
            // The camera sees the same code many times a second: show a reason once, keep scanning.
            if lastRejected != text { lastRejected = text; showError(error.message) }
        case .success(let link):
            if link.isExpired(now: Date()) {
                if lastRejected != text { lastRejected = text; showError(expiredCodeMessage) }
                return
            }
            lastRejected = nil
            errorLabel.isHidden = true
            show(link)
        }
    }

    private func showError(_ message: String) {
        errorLabel.text = message
        errorLabel.isHidden = false
        UIAccessibility.post(notification: .announcement, argument: message)
    }

    private func show(_ link: PairingLink) {
        found = link
        cardTitle.text = "Found \(link.name)"
        cardAddresses.text = "Addresses: \(link.urls.count)"
        updateCountdown()
        card.isHidden = false
        captionLabel.isHidden = true
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        countdown?.invalidate()
        countdown = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.updateCountdown() }
    }

    private func updateCountdown() {
        guard let link = found else { return }
        let left = link.secondsLeft(now: Date())
        if left <= 0 {
            // The code ran out while the card was up: back to scanning.
            countdown?.invalidate()
            countdown = nil
            found = nil
            card.isHidden = true
            captionLabel.isHidden = false
            showError(expiredCodeMessage)
            return
        }
        cardCountdown.text = "Sign-in code works once, for \(formatCountdown(left)) more"
    }

    // MARK: Actions

    @objc private func closeTapped() {
        delegate?.scanDidClose(self)
    }

    @objc private func torchTapped() {
        guard let camera = device else { return }
        setTorch(camera.torchMode != .on)
    }

    @objc private func confirmTapped() {
        guard let link = found, !link.isExpired(now: Date()) else { return }
        delegate?.scan(self, didConfirm: link)
    }

    @objc private func openSettingsTapped() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }
}
