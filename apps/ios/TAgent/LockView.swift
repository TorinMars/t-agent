// T-Agent iPhone app: the cover that hides the page while the Face ID lock is on, and the check itself (LocalAuthentication).
import UIKit
import LocalAuthentication

enum AuthResult: Equatable {
    case success
    /// The person cancelled or the check did not pass.
    case failed
    /// This iPhone cannot check (no passcode set, or the check is not allowed).
    case unavailable
}

enum LockAuthenticator {
    /// Face ID, with the passcode as the fallback (`.deviceOwnerAuthentication`). The completion runs on the main queue.
    static func evaluate(reason: String, completion: @escaping (AuthResult) -> Void) {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            completion(.unavailable)
            return
        }
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            DispatchQueue.main.async { completion(ok ? .success : .failed) }
        }
    }
}

/// Covers the whole window. After a failed or cancelled check it stays and offers "Unlock".
final class LockView: UIView {
    var onUnlock: (() -> Void)?
    private let button = ActionButton(style: .contained, title: "Unlock")

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        accessibilityViewIsModal = true
        let mark = Theme.appMark()
        let title = Theme.label("T-Agent is locked", size: 20, weight: .semibold)
        button.addTarget(self, action: #selector(unlockTapped), for: .touchUpInside)
        button.isHidden = true
        let stack = UIStackView(arrangedSubviews: [mark, title, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: centerXAnchor), stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            button.widthAnchor.constraint(equalToConstant: 200),
        ])
    }

    required init?(coder: NSCoder) { nil }

    func setUnlockVisible(_ visible: Bool) {
        button.isHidden = !visible
    }

    @objc private func unlockTapped() {
        onUnlock?()
    }
}
