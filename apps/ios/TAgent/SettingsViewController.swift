// T-Agent iPhone app: App settings ("The settings tree" in docs/design/ios-app.md), a grouped table in a navigation controller. Its first level
// lists Account and security, Service settings and About (AppSettings.swift); Account and security and About are pushed tables of the same class:
// - Account and security: the engine (one: the main engine, "Phone apps" in docs/design/settings-sync.md), Connect to another T-Agent, the Face ID
//   lock, sign out;
// - Service settings: closes this sheet and opens the page's own Settings;
// - About: the version, how long the install lasts, Check for updates, Update now.
// The page's Settings button and the Not reachable view open it.
import UIKit

/// What the sheet shows. The app builds it when the sheet opens.
struct SettingsModel {
    var engineName: String
    /// The address in use (nil while none is).
    var engineURL: URL?
    var connected: Bool
    var lockEnabled: Bool
    var version: String
    /// `ExpirationDate` of the provisioning profile, when the app has one.
    var signedUntil: Date?
    /// The App Store or TestFlight page of "Update now" (Info.plist TAgentUpdateURL), when one is set.
    var updateLink: URL?
}

protocol SettingsViewControllerDelegate: AnyObject {
    func settingsDidFinish(_ controller: SettingsViewController)
    func settingsConnectAnother(_ controller: SettingsViewController)
    /// Turn the Face ID lock on or off; `completion(true)` when it is now as asked (turning on checks Face ID first).
    func settings(_ controller: SettingsViewController, setLock enabled: Bool, completion: @escaping (Bool) -> Void)
    func settingsSignOut(_ controller: SettingsViewController)
    /// "Service settings": close the sheet and open the page's own Settings.
    func settingsOpenServiceSettings(_ controller: SettingsViewController)
    /// "Check for updates": the engine's version (nil without an answer).
    func settingsEngineVersion(_ controller: SettingsViewController, completion: @escaping (String?) -> Void)
}

final class SettingsViewController: UITableViewController {
    /// Which table this is.
    enum Screen {
        case root, account, about
    }

    weak var delegate: SettingsViewControllerDelegate?
    private var model: SettingsModel
    private let screen: Screen
    /// The screens pushed from the first level, kept so `update` reaches them.
    private weak var child: SettingsViewController?
    private var check: UpdateCheckResult?
    private var checking = false

    private enum AccountSection: Int, CaseIterable {
        case engines, phone, signOut
    }

    private enum AboutSection: Int, CaseIterable {
        case app, updates
    }

    init(model: SettingsModel, screen: Screen = .root) {
        self.model = model
        self.screen = screen
        super.init(style: .insetGrouped)
        switch screen {
        case .root: title = "Settings"
        case .account: title = AppSettingsItem.account.title
        case .about: title = AppSettingsItem.about.title
        }
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        tableView.backgroundColor = Theme.background
        tableView.separatorColor = Theme.divider
        if screen == .root {
            navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Done", style: .done, target: self, action: #selector(doneTapped))
            navigationItem.rightBarButtonItem?.tintColor = Theme.primary
        }
        let bar = UINavigationBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = Theme.background
        bar.titleTextAttributes = [.foregroundColor: Theme.textHigh]
        navigationItem.standardAppearance = bar
        navigationItem.scrollEdgeAppearance = bar
        navigationController?.navigationBar.tintColor = Theme.primary
        tableView.reloadData()
        if screen == .about { runCheck() }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // The lines of the first level follow what changed below (the lock).
        if screen == .root, let child = child { model = child.model }
        tableView.reloadData()
    }

    /// Replaces what the sheet shows (the page changed engine while the sheet was open).
    func update(_ newModel: SettingsModel) {
        model = newModel
        if isViewLoaded { tableView.reloadData() }
        child?.update(newModel)
    }

    @objc private func doneTapped() {
        delegate?.settingsDidFinish(self)
    }

    // MARK: Rows

    override func numberOfSections(in tableView: UITableView) -> Int {
        switch screen {
        case .root: return 1
        case .account: return AccountSection.allCases.count
        case .about: return AboutSection.allCases.count
        }
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        switch screen {
        case .root:
            return AppSettingsItem.allCases.count
        case .account:
            switch AccountSection(rawValue: section) {
            case .engines?: return 2
            case .phone?: return 1
            case .signOut?: return 1
            case nil: return 0
            }
        case .about:
            switch AboutSection(rawValue: section) {
            case .app?: return model.signedUntil == nil ? 1 : 2
            case .updates?: return 2
            case nil: return 0
            }
        }
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch screen {
        case .root: return nil
        case .account:
            switch AccountSection(rawValue: section) {
            case .engines?: return "ENGINE"
            case .phone?: return "THIS IPHONE"
            default: return nil
            }
        case .about:
            switch AboutSection(rawValue: section) {
            case .app?: return "APP"
            case .updates?: return "UPDATES"
            case nil: return nil
            }
        }
    }

    override func tableView(_ tableView: UITableView, willDisplayHeaderView view: UIView, forSection section: Int) {
        (view as? UITableViewHeaderFooterView)?.textLabel?.textColor = Theme.textMedium
    }

    private func cell(style: UITableViewCell.CellStyle, title: String, detail: String? = nil, titleColor: UIColor = Theme.textHigh) -> UITableViewCell {
        let cell = UITableViewCell(style: style, reuseIdentifier: nil)
        cell.backgroundColor = Theme.surface
        cell.textLabel?.text = title
        cell.textLabel?.textColor = titleColor
        cell.textLabel?.font = UIFont.systemFont(ofSize: 16)
        cell.textLabel?.numberOfLines = 0
        cell.detailTextLabel?.text = detail
        cell.detailTextLabel?.textColor = Theme.textMedium
        cell.detailTextLabel?.font = UIFont.systemFont(ofSize: 13)
        cell.detailTextLabel?.numberOfLines = 0
        cell.selectionStyle = .none
        let selected = UIView()
        selected.backgroundColor = UIColor(white: 1, alpha: 0.08)
        cell.selectedBackgroundView = selected
        return cell
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        switch screen {
        case .root: return rootCell(indexPath)
        case .account: return accountCell(indexPath)
        case .about: return aboutCell(indexPath)
        }
    }

    /// The first level: each item with the one line that says its state.
    private func rootCell(_ indexPath: IndexPath) -> UITableViewCell {
        guard let item = AppSettingsItem(rawValue: indexPath.row) else { return UITableViewCell() }
        let detail: String
        let symbol: String
        switch item {
        case .account:
            detail = model.engineName + (model.lockEnabled ? " \u{00B7} locked with Face ID" : "")
            symbol = "person.crop.circle"
        case .service:
            detail = "The settings of T-Agent itself: terminals, tasks, translation, linked engines and more"
            symbol = "slider.horizontal.3"
        case .about:
            detail = "Version \(model.version)"
            symbol = "info.circle"
        }
        let row = cell(style: .subtitle, title: item.title, detail: detail)
        row.imageView?.image = UIImage(systemName: symbol)
        row.imageView?.tintColor = Theme.textMedium
        row.accessoryType = .disclosureIndicator
        row.selectionStyle = .default
        return row
    }

    private func accountCell(_ indexPath: IndexPath) -> UITableViewCell {
        switch AccountSection(rawValue: indexPath.section) {
        case .engines?:
            if indexPath.row == 0 {
                return cell(style: .subtitle, title: "\(model.engineName) \u{00B7} " + (model.connected ? "connected" : "not reachable"),
                            detail: model.engineURL?.absoluteString ?? "No address answers")
            }
            let row = cell(style: .default, title: "Connect to another T-Agent", titleColor: Theme.primary)
            row.accessoryType = .disclosureIndicator
            row.selectionStyle = .default
            return row
        case .phone?:
            let row = cell(style: .subtitle, title: "Lock with Face ID", detail: "Vibration, keys and language are in Service settings.")
            let toggle = UISwitch()
            toggle.isOn = model.lockEnabled
            toggle.onTintColor = Theme.primary
            toggle.accessibilityLabel = "Lock with Face ID"
            toggle.addTarget(self, action: #selector(lockChanged(_:)), for: .valueChanged)
            row.accessoryView = toggle
            return row
        case .signOut?:
            let row = cell(style: .default, title: "Sign out of this app", titleColor: Theme.error)
            row.textLabel?.textAlignment = .center
            row.selectionStyle = .default
            return row
        case nil:
            return UITableViewCell()
        }
    }

    private func aboutCell(_ indexPath: IndexPath) -> UITableViewCell {
        switch AboutSection(rawValue: indexPath.section) {
        case .app?:
            if indexPath.row == 0 { return cell(style: .value1, title: "Version", detail: model.version) }
            guard let until = model.signedUntil else { return UITableViewCell() }
            let soon = provisionIsExpiringSoon(expiration: until, now: Date())
            let formatter = DateFormatter()
            formatter.dateStyle = .medium
            formatter.timeStyle = .short
            return cell(style: .subtitle, title: "Signed until \(formatter.string(from: until))",
                        detail: "Install it again from T01 before then (free Apple ID: every 7 days).", titleColor: soon ? Theme.warning : Theme.textHigh)
        case .updates?:
            if indexPath.row == 0 {
                let detail = checking ? "Checking\u{2026}" : check.map(updateCheckText) ?? "Tap to ask your engine"
                let row = cell(style: .subtitle, title: "Check for updates", detail: detail)
                row.selectionStyle = .default
                if checking {
                    let spinner = UIActivityIndicatorView(style: .medium)
                    spinner.startAnimating()
                    row.accessoryView = spinner
                }
                return row
            }
            let detail = model.updateLink != nil ? "Opens the App Store or TestFlight page of the app" : "How to install a new version"
            let row = cell(style: .subtitle, title: "Update now", detail: detail, titleColor: Theme.primary)
            row.selectionStyle = .default
            return row
        case nil:
            return UITableViewCell()
        }
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch screen {
        case .root:
            switch AppSettingsItem(rawValue: indexPath.row) {
            case .account?: push(.account)
            case .about?: push(.about)
            case .service?: delegate?.settingsOpenServiceSettings(self)
            case nil: break
            }
        case .account:
            switch AccountSection(rawValue: indexPath.section) {
            case .engines? where indexPath.row == 1: delegate?.settingsConnectAnother(self)
            case .signOut?: confirmSignOut()
            default: break
            }
        case .about:
            guard AboutSection(rawValue: indexPath.section) == .updates else { return }
            if indexPath.row == 0 { runCheck() } else { updateNow() }
        }
    }

    private func push(_ next: Screen) {
        let controller = SettingsViewController(model: model, screen: next)
        controller.delegate = delegate
        child = controller
        navigationController?.pushViewController(controller, animated: true)
    }

    // MARK: Actions

    @objc private func lockChanged(_ sender: UISwitch) {
        let wanted = sender.isOn
        delegate?.settings(self, setLock: wanted) { [weak self, weak sender] applied in
            guard let self = self else { return }
            self.model.lockEnabled = applied ? wanted : !wanted
            sender?.setOn(self.model.lockEnabled, animated: true)
        }
    }

    private func confirmSignOut() {
        let alert = UIAlertController(title: "Sign out of this app?", message: "The saved engine and the login are removed from this iPhone. You connect again with a new code.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Sign out", style: .destructive) { [weak self] _ in
            guard let self = self else { return }
            self.delegate?.settingsSignOut(self)
        })
        present(alert, animated: true)
    }

    private func runCheck() {
        guard !checking else { return }
        checking = true
        tableView.reloadData()
        delegate?.settingsEngineVersion(self) { [weak self] version in
            guard let self = self else { return }
            self.checking = false
            self.check = updateCheck(app: self.model.version, engine: version)
            self.tableView.reloadData()
        }
    }

    /// The App Store or TestFlight page when one is set; otherwise how to install from Xcode.
    private func updateNow() {
        if let link = model.updateLink {
            UIApplication.shared.open(link, options: [:], completionHandler: nil)
            return
        }
        var version: String?
        if case .available(let newer)? = check { version = newer }
        showMessage(title: "Update the app", message: updateHowTo(version: version))
    }
}
