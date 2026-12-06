// T-Agent iPhone app: the App settings sheet (a grouped table in a navigation controller): the engines, this iPhone (Face ID lock),
// the app (version, how long the install lasts) and sign out. The page has its own Settings; this sheet is only for what the page cannot do.
import UIKit

/// What the sheet shows. The app builds it when the sheet opens.
struct SettingsModel {
    var engineName: String
    /// The address in use (nil while none is).
    var engineURL: URL?
    var connected: Bool
    var linked: [LinkedEngine]
    var lockEnabled: Bool
    var version: String
    /// `ExpirationDate` of the provisioning profile, when the app has one.
    var signedUntil: Date?
}

protocol SettingsViewControllerDelegate: AnyObject {
    func settingsDidFinish(_ controller: SettingsViewController)
    func settingsConnectAnother(_ controller: SettingsViewController)
    /// Turn the Face ID lock on or off; `completion(true)` when it is now as asked (turning on checks Face ID first).
    func settings(_ controller: SettingsViewController, setLock enabled: Bool, completion: @escaping (Bool) -> Void)
    func settingsSignOut(_ controller: SettingsViewController)
}

final class SettingsViewController: UITableViewController {
    weak var delegate: SettingsViewControllerDelegate?
    private var model: SettingsModel

    private enum Section: Int, CaseIterable {
        case engines, phone, app
    }

    init(model: SettingsModel) {
        self.model = model
        super.init(style: .insetGrouped)
        title = "App settings"
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        tableView.backgroundColor = Theme.background
        tableView.separatorColor = Theme.divider
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Done", style: .done, target: self, action: #selector(doneTapped))
        navigationItem.rightBarButtonItem?.tintColor = Theme.primary
        let bar = UINavigationBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = Theme.background
        bar.titleTextAttributes = [.foregroundColor: Theme.textHigh]
        navigationItem.standardAppearance = bar
        navigationItem.scrollEdgeAppearance = bar
        tableView.reloadData()
    }

    /// Replaces what the sheet shows (the page changed engine while the sheet was open).
    func update(_ newModel: SettingsModel) {
        model = newModel
        if isViewLoaded { tableView.reloadData() }
    }

    @objc private func doneTapped() {
        delegate?.settingsDidFinish(self)
    }

    // MARK: Rows

    private var hasSignedUntil: Bool { model.signedUntil != nil }

    override func numberOfSections(in tableView: UITableView) -> Int { Section.allCases.count }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        switch Section(rawValue: section) {
        case .engines?: return 1 + model.linked.count + 1
        case .phone?: return 2
        case .app?: return 1 + (hasSignedUntil ? 1 : 0) + 1
        case nil: return 0
        }
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch Section(rawValue: section) {
        case .engines?: return "ENGINES"
        case .phone?: return "THIS IPHONE"
        case .app?: return "APP"
        case nil: return nil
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
        switch Section(rawValue: indexPath.section) {
        case .engines?:
            if indexPath.row == 0 {
                return cell(style: .subtitle, title: "\(model.engineName) \u{00B7} " + (model.connected ? "connected" : "not reachable"),
                            detail: model.engineURL?.absoluteString ?? "No address answers")
            }
            if indexPath.row <= model.linked.count {
                return cell(style: .subtitle, title: model.linked[indexPath.row - 1].name, detail: "Used when \(model.engineName) is down")
            }
            let row = cell(style: .default, title: "Connect to another T-Agent", titleColor: Theme.primary)
            row.accessoryType = .disclosureIndicator
            row.selectionStyle = .default
            return row
        case .phone?:
            if indexPath.row == 0 {
                let row = cell(style: .default, title: "Lock with Face ID")
                let toggle = UISwitch()
                toggle.isOn = model.lockEnabled
                toggle.onTintColor = Theme.primary
                toggle.accessibilityLabel = "Lock with Face ID"
                toggle.addTarget(self, action: #selector(lockChanged(_:)), for: .valueChanged)
                row.accessoryView = toggle
                return row
            }
            return cell(style: .value1, title: "Vibration, keys and language", detail: "In the page: Settings")
        case .app?:
            if indexPath.row == 0 { return cell(style: .value1, title: "Version", detail: model.version) }
            if let until = model.signedUntil, indexPath.row == 1 {
                let soon = provisionIsExpiringSoon(expiration: until, now: Date())
                let formatter = DateFormatter()
                formatter.dateStyle = .medium
                formatter.timeStyle = .short
                return cell(style: .subtitle, title: "Signed until \(formatter.string(from: until))",
                            detail: "Install it again from T01 before then (free Apple ID: every 7 days).", titleColor: soon ? Theme.warning : Theme.textHigh)
            }
            let row = cell(style: .default, title: "Sign out of this app", titleColor: Theme.error)
            row.textLabel?.textAlignment = .center
            row.selectionStyle = .default
            return row
        case nil:
            return UITableViewCell()
        }
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch Section(rawValue: indexPath.section) {
        case .engines? where indexPath.row == model.linked.count + 1:
            delegate?.settingsConnectAnother(self)
        case .app? where indexPath.row == numberOfRowsInSectionApp - 1:
            confirmSignOut()
        default:
            break
        }
    }

    private var numberOfRowsInSectionApp: Int { 1 + (hasSignedUntil ? 1 : 0) + 1 }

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
}
