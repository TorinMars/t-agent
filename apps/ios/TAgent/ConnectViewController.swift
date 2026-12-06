// T-Agent iPhone app: the Connect screen (first launch, and "Connect to another T-Agent"): scan the code on the computer, or type
// the address the browser uses. A pasted `t-agent://pair?...` link in the address field works like a scan.
import UIKit

protocol ConnectViewControllerDelegate: AnyObject {
    /// A valid, unexpired pairing link (scanned or pasted).
    func connect(_ controller: ConnectViewController, didReceive link: PairingLink)
    /// An address that answered the health check.
    func connect(_ controller: ConnectViewController, didReach address: URL)
    func connectDidClose(_ controller: ConnectViewController)
}

final class ConnectViewController: UIViewController, UITextFieldDelegate, ScanViewControllerDelegate {
    weak var delegate: ConnectViewControllerDelegate?
    /// True when the screen is on top of an engine that is saved already: it gets a Close button.
    var showsClose = false

    private let scroll = UIScrollView()
    private let field = UITextField()
    private let errorLabel = Theme.label("", size: 14, color: Theme.error)
    private let connectButton = ActionButton(style: .outlined, title: "Connect")
    private let scanButton = ActionButton(style: .contained, title: "Scan the code")
    private var round: ProbeRound?
    private var pendingScan: ScanViewController?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background

        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.alwaysBounceVertical = true
        scroll.keyboardDismissMode = .interactive
        view.addSubview(scroll)

        let mark = Theme.appMark()
        let title = Theme.label("Connect to your T-Agent", size: 24, weight: .semibold)
        let body = Theme.label("The app opens the same page as your browser. It connects to the computer that runs T-Agent.", size: 16, color: Theme.textMedium)
        scanButton.addTarget(self, action: #selector(scanTapped), for: .touchUpInside)
        let scanCaption = Theme.label("On your computer: Settings \u{203A} Info \u{203A} iPhone app", size: 13, color: Theme.textMedium)

        field.translatesAutoresizingMaskIntoConstraints = false
        field.keyboardType = .URL
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
        field.returnKeyType = .go
        field.clearButtonMode = .whileEditing
        field.textColor = Theme.textHigh
        field.tintColor = Theme.primary
        field.font = UIFont.systemFont(ofSize: 16)
        field.backgroundColor = Theme.surface
        field.layer.cornerRadius = Theme.cornerRadius
        field.layer.borderWidth = 1
        field.layer.borderColor = Theme.divider.cgColor
        field.attributedPlaceholder = NSAttributedString(string: "192.168.1.20:3000", attributes: [.foregroundColor: Theme.textMedium.withAlphaComponent(0.6)])
        field.accessibilityLabel = "Address"
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        field.leftViewMode = .always
        field.delegate = self
        field.addTarget(self, action: #selector(fieldChanged), for: .editingChanged)
        field.heightAnchor.constraint(equalToConstant: Theme.buttonHeight).isActive = true

        let fieldLabel = Theme.label("Address", size: 13, weight: .medium, color: Theme.textMedium, alignment: .left)
        let hint = Theme.label("A local network or remote address, the one your browser uses.", size: 13, color: Theme.textMedium, alignment: .left)
        connectButton.addTarget(self, action: #selector(connectTapped), for: .touchUpInside)
        errorLabel.isHidden = true
        errorLabel.accessibilityTraits = .staticText
        let footer = Theme.label("You sign in once. The login stays in the app.", size: 13, color: Theme.textMedium)

        // The mark is a fixed-size view: centre it in a row of its own.
        let markRow = UIView()
        markRow.translatesAutoresizingMaskIntoConstraints = false
        markRow.addSubview(mark)
        NSLayoutConstraint.activate([
            mark.centerXAnchor.constraint(equalTo: markRow.centerXAnchor), mark.topAnchor.constraint(equalTo: markRow.topAnchor), mark.bottomAnchor.constraint(equalTo: markRow.bottomAnchor),
        ])

        let stack = UIStackView(arrangedSubviews: [markRow, title, body, scanButton, scanCaption, makeDivider(), fieldLabel, field, hint, connectButton, errorLabel, footer])
        stack.axis = .vertical
        stack.alignment = .fill
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.setCustomSpacing(24, after: markRow)
        stack.setCustomSpacing(8, after: title)
        stack.setCustomSpacing(24, after: body)
        stack.setCustomSpacing(16, after: field)
        stack.setCustomSpacing(16, after: hint)
        stack.setCustomSpacing(24, after: errorLabel)
        scroll.addSubview(stack)

        let guide = view.safeAreaLayoutGuide
        let fill = stack.widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -48)
        fill.priority = .defaultHigh
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 56),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -32),
            // No sideways scrolling: the content is as wide as the scroll view, and the stack is centred in it.
            scroll.contentLayoutGuide.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            stack.centerXAnchor.constraint(equalTo: scroll.contentLayoutGuide.centerXAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 440), fill,
        ])

        if showsClose {
            let close = UIButton(type: .system)
            close.translatesAutoresizingMaskIntoConstraints = false
            close.setImage(UIImage(systemName: "xmark"), for: .normal)
            close.tintColor = Theme.textHigh
            close.accessibilityLabel = "Close"
            close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
            view.addSubview(close)
            NSLayoutConstraint.activate([
                close.topAnchor.constraint(equalTo: guide.topAnchor, constant: 8), close.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -8),
                close.widthAnchor.constraint(equalToConstant: Theme.touchTarget), close.heightAnchor.constraint(equalToConstant: Theme.touchTarget),
            ])
        }
        let tap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
        tap.cancelsTouchesInView = false
        scroll.addGestureRecognizer(tap)
    }

    deinit { round?.cancel() }

    private func makeDivider() -> UIView {
        let left = UIView(), right = UIView()
        for line in [left, right] {
            line.backgroundColor = Theme.divider
            line.translatesAutoresizingMaskIntoConstraints = false
            line.heightAnchor.constraint(equalToConstant: 1).isActive = true
        }
        let or = Theme.label("or", size: 13, color: Theme.textMedium)
        let row = UIStackView(arrangedSubviews: [left, or, right])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 12
        left.widthAnchor.constraint(equalTo: right.widthAnchor).isActive = true
        let holder = UIView()
        holder.translatesAutoresizingMaskIntoConstraints = false
        row.translatesAutoresizingMaskIntoConstraints = false
        holder.addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: holder.topAnchor, constant: 8), row.bottomAnchor.constraint(equalTo: holder.bottomAnchor, constant: -8),
            row.leadingAnchor.constraint(equalTo: holder.leadingAnchor), row.trailingAnchor.constraint(equalTo: holder.trailingAnchor),
        ])
        return holder
    }

    // MARK: Public

    /// A line in the error colour under the Connect button (also used by the app when a sign-in could not start).
    func showError(_ message: String) {
        setBusy(false)
        errorLabel.text = message
        errorLabel.isHidden = false
        UIAccessibility.post(notification: .announcement, argument: message)
    }

    // MARK: Actions

    @objc private func dismissKeyboard() { view.endEditing(true) }

    @objc private func closeTapped() { delegate?.connectDidClose(self) }

    @objc private func fieldChanged() {
        errorLabel.isHidden = true
    }

    @objc private func scanTapped() {
        view.endEditing(true)
        errorLabel.isHidden = true
        let scan = ScanViewController()
        scan.delegate = self
        scan.modalPresentationStyle = .fullScreen
        pendingScan = scan
        present(scan, animated: true)
    }

    @objc private func connectTapped() {
        view.endEditing(true)
        let typed = (field.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if typed.isEmpty {
            showError("Type the address your browser uses, or scan the code.")
            return
        }
        // A pasted pairing link works like a scan.
        if typed.lowercased().hasPrefix("t-agent:") {
            switch parsePairingLink(typed) {
            case .failure(let error):
                showError(error.message)
            case .success(let link):
                if link.isExpired(now: Date()) { showError(expiredCodeMessage) } else { delegate?.connect(self, didReceive: link) }
            }
            return
        }
        guard let address = manualAddress(typed) else {
            showError("That does not look like an address. Example: 192.168.1.20:3000")
            return
        }
        errorLabel.isHidden = true
        setBusy(true)
        let next = ProbeRound(urls: [address]) { [weak self] winner, _ in
            guard let self = self else { return }
            self.round = nil
            if winner != nil {
                self.setBusy(false)
                self.delegate?.connect(self, didReach: address)
            } else {
                self.showError("No answer from \(address.host ?? address.absoluteString). Check the address, and that this iPhone can reach it.")
            }
        }
        round?.cancel()
        round = next
        next.start(check: liveHealthCheck)
    }

    private func setBusy(_ busy: Bool) {
        connectButton.isEnabled = !busy
        connectButton.setTitle(busy ? "Looking for T-Agent..." : "Connect", for: .normal)
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        connectTapped()
        return true
    }

    // MARK: ScanViewControllerDelegate

    func scan(_ controller: ScanViewController, didConfirm link: PairingLink) {
        pendingScan = nil
        controller.dismiss(animated: true) { [weak self] in
            guard let self = self else { return }
            self.delegate?.connect(self, didReceive: link)
        }
    }

    func scanDidClose(_ controller: ScanViewController) {
        pendingScan = nil
        controller.dismiss(animated: true)
    }
}
