// T-Agent iPhone app: colours, fonts and the few shared views of the native screens (Connect, Scan, Offline, Settings, Lock).
// Dark only, on an 8 pt grid; the colours follow the page's dark theme so the native screens and the page look like one app.
import UIKit

extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
    }
}

enum Theme {
    static let background = UIColor(hex: 0x121212)
    static let surface = UIColor(hex: 0x1E1E1E)
    static let primary = UIColor(hex: 0x90CAF9)
    static let onPrimary = UIColor(hex: 0x0D1B2A)
    static let textHigh = UIColor(white: 1, alpha: 0.87)
    static let textMedium = UIColor(white: 1, alpha: 0.60)
    static let divider = UIColor(white: 1, alpha: 0.12)
    static let error = UIColor(hex: 0xEF9A9A)
    static let warning = UIColor(hex: 0xFFB74D)

    static let cornerRadius: CGFloat = 8
    static let buttonHeight: CGFloat = 48
    static let touchTarget: CGFloat = 44

    static func label(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular, color: UIColor = Theme.textHigh, lines: Int = 0,
                      alignment: NSTextAlignment = .center) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = UIFont.systemFont(ofSize: size, weight: weight)
        label.textColor = color
        label.numberOfLines = lines
        label.textAlignment = alignment
        label.adjustsFontForContentSizeCategory = false
        return label
    }

    /// The app mark: a rounded square with a white "T", the same on the Connect and Lock screens.
    static func appMark(size: CGFloat = 72) -> UIView {
        let box = UIView()
        box.translatesAutoresizingMaskIntoConstraints = false
        box.backgroundColor = UIColor(hex: 0x1E2230)
        box.layer.cornerRadius = size * 0.225
        box.layer.borderWidth = 1
        box.layer.borderColor = Theme.divider.cgColor
        box.isAccessibilityElement = false
        let letter = Theme.label("T", size: size * 0.56, weight: .heavy, color: .white)
        letter.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(letter)
        NSLayoutConstraint.activate([
            box.widthAnchor.constraint(equalToConstant: size), box.heightAnchor.constraint(equalToConstant: size),
            letter.centerXAnchor.constraint(equalTo: box.centerXAnchor), letter.centerYAnchor.constraint(equalTo: box.centerYAnchor),
        ])
        return box
    }
}

/// A button in one of the three Material looks: contained (filled), outlined, text. 48 pt high (44 pt for the text look), 8 pt corners.
final class ActionButton: UIButton {
    enum Style {
        case contained, outlined, text
    }

    private let style: Style
    private let tint: UIColor

    init(style: Style, title: String, color: UIColor = Theme.primary) {
        self.style = style
        self.tint = color
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        titleLabel?.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        layer.cornerRadius = Theme.cornerRadius
        setTitle(title, for: .normal)
        switch style {
        case .contained:
            backgroundColor = color
            setTitleColor(Theme.onPrimary, for: .normal)
            setTitleColor(Theme.onPrimary.withAlphaComponent(0.4), for: .disabled)
        case .outlined:
            layer.borderWidth = 1
            layer.borderColor = color.withAlphaComponent(0.6).cgColor
            setTitleColor(color, for: .normal)
            setTitleColor(color.withAlphaComponent(0.4), for: .disabled)
        case .text:
            setTitleColor(color, for: .normal)
            setTitleColor(color.withAlphaComponent(0.4), for: .disabled)
        }
        titleLabel?.numberOfLines = 1
        titleLabel?.adjustsFontSizeToFitWidth = true
        titleLabel?.minimumScaleFactor = 0.8
        heightAnchor.constraint(greaterThanOrEqualToConstant: style == .text ? Theme.touchTarget : Theme.buttonHeight).isActive = true
    }

    required init?(coder: NSCoder) { nil }

    override var isHighlighted: Bool {
        didSet { alpha = isHighlighted ? 0.7 : 1 }
    }

    override var isEnabled: Bool {
        didSet {
            if style == .contained { backgroundColor = isEnabled ? tint : tint.withAlphaComponent(0.3) }
            if style == .outlined { layer.borderColor = tint.withAlphaComponent(isEnabled ? 0.6 : 0.25).cgColor }
        }
    }
}

/// A full-screen "doing something" cover: a spinner and a line of text.
final class BusyView: UIView {
    private let spinner = UIActivityIndicatorView(style: .large)
    private let message = Theme.label("", size: 16, color: Theme.textMedium)

    init(text: String) {
        super.init(frame: .zero)
        backgroundColor = Theme.background
        spinner.color = Theme.primary
        spinner.translatesAutoresizingMaskIntoConstraints = false
        message.translatesAutoresizingMaskIntoConstraints = false
        message.text = text
        addSubview(spinner)
        addSubview(message)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: centerXAnchor), spinner.centerYAnchor.constraint(equalTo: centerYAnchor, constant: -16),
            message.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 16),
            message.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 24), message.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -24),
        ])
        spinner.startAnimating()
        isAccessibilityElement = false
        accessibilityViewIsModal = true
    }

    required init?(coder: NSCoder) { nil }

    func setText(_ text: String) { message.text = text }
}

extension UIViewController {
    /// The view controller to present on: the top of what is presented already.
    var topPresenter: UIViewController {
        var top: UIViewController = self
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    func showMessage(title: String, message: String?) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        topPresenter.present(alert, animated: true)
    }
}
