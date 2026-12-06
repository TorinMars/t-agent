// T-Agent iPhone app: the native view shown when no address of the engine answers: one line per address with what happened,
// "Try again", "Continue on <linked engine>" and "App settings". The page behind it loads by itself when an address answers
// again (ReachabilityController rechecks every 5 seconds).
import UIKit

final class OfflineView: UIView {
    var onTryAgain: (() -> Void)?
    var onContinue: ((Int) -> Void)?
    var onSettings: (() -> Void)?

    private let scroll = UIScrollView()
    private let stack = UIStackView()
    private let titleLabel = Theme.label("", size: 22, weight: .semibold)
    private let hintLabel = Theme.label("The app keeps looking and opens the page when an address answers.", size: 14, color: Theme.textMedium)
    private let card = UIView()
    private let rows = UIStackView()
    private let noticeLabel = Theme.label("", size: 14, color: Theme.warning)
    private let buttons = UIStackView()
    private var continueButtons: [ActionButton] = []
    private let retryButton = ActionButton(style: .contained, title: "Try again")
    private let settingsButton = ActionButton(style: .text, title: "App settings")

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        accessibilityViewIsModal = true

        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.alwaysBounceVertical = false
        addSubview(scroll)

        stack.axis = .vertical
        stack.spacing = 16
        stack.alignment = .fill
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)

        let icon = Theme.label("!", size: 32, weight: .bold, color: Theme.warning)
        icon.translatesAutoresizingMaskIntoConstraints = false
        let iconBox = UIView()
        iconBox.translatesAutoresizingMaskIntoConstraints = false
        iconBox.layer.cornerRadius = 32
        iconBox.layer.borderWidth = 2
        iconBox.layer.borderColor = Theme.warning.cgColor
        iconBox.addSubview(icon)
        let iconRow = UIView()
        iconRow.addSubview(iconBox)
        NSLayoutConstraint.activate([
            iconBox.widthAnchor.constraint(equalToConstant: 64), iconBox.heightAnchor.constraint(equalToConstant: 64),
            iconBox.centerXAnchor.constraint(equalTo: iconRow.centerXAnchor), iconBox.topAnchor.constraint(equalTo: iconRow.topAnchor),
            iconBox.bottomAnchor.constraint(equalTo: iconRow.bottomAnchor),
            icon.centerXAnchor.constraint(equalTo: iconBox.centerXAnchor), icon.centerYAnchor.constraint(equalTo: iconBox.centerYAnchor),
        ])

        card.backgroundColor = Theme.surface
        card.layer.cornerRadius = Theme.cornerRadius
        rows.axis = .vertical
        rows.spacing = 0
        rows.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(rows)
        NSLayoutConstraint.activate([
            rows.topAnchor.constraint(equalTo: card.topAnchor), rows.bottomAnchor.constraint(equalTo: card.bottomAnchor),
            rows.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16), rows.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
        ])

        buttons.axis = .vertical
        buttons.spacing = 12
        retryButton.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)
        settingsButton.addTarget(self, action: #selector(settingsTapped), for: .touchUpInside)
        buttons.addArrangedSubview(retryButton)

        for view in [iconRow, titleLabel, hintLabel, card, noticeLabel, buttons, settingsButton] { stack.addArrangedSubview(view) }
        stack.setCustomSpacing(24, after: hintLabel)
        stack.setCustomSpacing(24, after: noticeLabel)

        let guide = safeAreaLayoutGuide
        let width = stack.widthAnchor.constraint(lessThanOrEqualToConstant: 440)
        width.priority = .required
        let fill = stack.widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -48)
        fill.priority = .defaultHigh
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: topAnchor), scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            // No sideways scrolling: the content is as wide as the scroll view, and the stack is centred in it.
            scroll.contentLayoutGuide.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            stack.centerXAnchor.constraint(equalTo: scroll.contentLayoutGuide.centerXAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 48),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            width, fill,
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
        ])
    }

    required init?(coder: NSCoder) { nil }

    func configure(_ info: OfflineInfo) {
        titleLabel.text = offlineTitle(engineName: info.engineName)
        noticeLabel.text = info.notice
        noticeLabel.isHidden = info.notice == nil

        rows.arrangedSubviews.forEach { rows.removeArrangedSubview($0); $0.removeFromSuperview() }
        for (index, row) in info.rows.enumerated() {
            rows.addArrangedSubview(makeRow(address: row.url.absoluteString, result: row.result, separator: index > 0))
        }

        retryButton.setTitle(info.checking ? "Checking..." : "Try again", for: .normal)
        retryButton.isEnabled = !info.checking

        // At most two "Continue on" buttons, one per linked engine, placed under "Try again".
        continueButtons.forEach { buttons.removeArrangedSubview($0); $0.removeFromSuperview() }
        continueButtons = []
        for (index, name) in info.choices.prefix(2).enumerated() {
            let button = ActionButton(style: .outlined, title: continueButtonTitle(name))
            button.tag = index
            button.isEnabled = !info.checking
            button.addTarget(self, action: #selector(continueTapped(_:)), for: .touchUpInside)
            buttons.addArrangedSubview(button)
            continueButtons.append(button)
        }
    }

    private func makeRow(address: String, result: ProbeResult, separator: Bool) -> UIView {
        let row = UIView()
        let name = Theme.label(address, size: 15, color: Theme.textHigh, lines: 2, alignment: .left)
        let state = Theme.label(offlineRowText(result), size: 14, color: result == .answered ? Theme.warning : Theme.error, lines: 1, alignment: .right)
        name.translatesAutoresizingMaskIntoConstraints = false
        state.translatesAutoresizingMaskIntoConstraints = false
        name.lineBreakMode = .byTruncatingMiddle
        state.setContentCompressionResistancePriority(.required, for: .horizontal)
        state.setContentHuggingPriority(.required, for: .horizontal)
        row.addSubview(name)
        row.addSubview(state)
        var constraints = [
            name.leadingAnchor.constraint(equalTo: row.leadingAnchor), name.topAnchor.constraint(equalTo: row.topAnchor, constant: 12),
            name.bottomAnchor.constraint(equalTo: row.bottomAnchor, constant: -12),
            state.leadingAnchor.constraint(equalTo: name.trailingAnchor, constant: 12), state.trailingAnchor.constraint(equalTo: row.trailingAnchor),
            state.centerYAnchor.constraint(equalTo: row.centerYAnchor),
            row.heightAnchor.constraint(greaterThanOrEqualToConstant: Theme.touchTarget),
        ]
        if separator {
            let line = UIView()
            line.backgroundColor = Theme.divider
            line.translatesAutoresizingMaskIntoConstraints = false
            row.addSubview(line)
            constraints += [line.topAnchor.constraint(equalTo: row.topAnchor), line.leadingAnchor.constraint(equalTo: row.leadingAnchor),
                            line.trailingAnchor.constraint(equalTo: row.trailingAnchor), line.heightAnchor.constraint(equalToConstant: 1)]
        }
        NSLayoutConstraint.activate(constraints)
        row.isAccessibilityElement = true
        row.accessibilityLabel = "\(address), \(offlineRowText(result))"
        return row
    }

    @objc private func retryTapped() { onTryAgain?() }
    @objc private func settingsTapped() { onSettings?() }
    @objc private func continueTapped(_ sender: UIButton) { onContinue?(sender.tag) }
}
