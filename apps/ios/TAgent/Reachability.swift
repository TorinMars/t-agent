// T-Agent iPhone app: is the engine's page reachable, which of its addresses to use, and what to do when none answers.
// The state machine is pure (Foundation only): the health check, the timer and the clock are injected, so the self-test drives it
// with fakes. The real health check and timer are at the end of the file. See apps/ios/README.md.
import Foundation

// MARK: - Injected effects

enum ProbeResult: Equatable {
    /// Any HTTP answer, whatever its status: the server is there.
    case answered
    case noAnswer
    case timedOut
}

/// Asks one server address whether it answers; calls back once, on the main queue in the app.
typealias HealthCheck = (URL, @escaping (ProbeResult) -> Void) -> Void

protocol Cancellable: AnyObject {
    func cancel()
}

typealias Scheduler = (TimeInterval, @escaping () -> Void) -> Cancellable

// MARK: - One round of checks

/// Asks every address at the same time and settles as soon as the answer is known: the first address in the list that answers
/// wins, but only once every address before it has failed (so the order of the list is kept without waiting for the slow ones).
/// `done` gets the index of the winner (nil when none answers) and one result per address (an address that was not waited for reads noAnswer).
final class ProbeRound {
    private let urls: [URL]
    private var results: [ProbeResult?]
    private var done: ((Int?, [ProbeResult]) -> Void)?
    private var settled = false

    init(urls: [URL], done: @escaping (Int?, [ProbeResult]) -> Void) {
        self.urls = urls
        self.results = Array(repeating: nil, count: urls.count)
        self.done = done
    }

    func start(check: HealthCheck) {
        if urls.isEmpty {
            settle(nil)
            return
        }
        for (index, url) in urls.enumerated() {
            check(url) { [weak self] result in self?.receive(index, result) }
        }
    }

    /// Late answers of a round that is over are ignored.
    func cancel() {
        settled = true
        done = nil
    }

    private func receive(_ index: Int, _ result: ProbeResult) {
        guard !settled, index < results.count, results[index] == nil else { return }
        results[index] = result
        for (position, value) in results.enumerated() {
            guard let value = value else { return }
            if value == .answered {
                settle(position)
                return
            }
        }
        settle(nil)
    }

    private func settle(_ winner: Int?) {
        guard !settled else { return }
        settled = true
        let callback = done
        done = nil
        callback?(winner, results.map { $0 ?? .noAnswer })
    }
}

// MARK: - The controller

struct AddressRow: Equatable {
    var url: URL
    var result: ProbeResult
}

struct OfflineInfo: Equatable {
    var engineName: String
    var rows: [AddressRow]
    /// Names of the linked engines offered as buttons (at most 2), in the order of `SavedEngine.linked`.
    var choices: [String]
    /// A line under the rows, for example that a linked engine does not answer either.
    var notice: String?
    /// A check started by the person is running.
    var checking: Bool
}

enum ReachabilityState: Equatable {
    case idle
    case probing
    /// The page of this address is shown.
    case showing(URL)
    case offline(OfflineInfo)
}

enum ReachabilityAction: Equatable {
    /// Load the page at this server address (the caller keeps the page the person was on).
    case load(URL)
    case showOffline(OfflineInfo)
    case updateOffline(OfflineInfo)
}

/// Keeps the page on an address that answers. While the page is shown it checks the address when the app becomes active and
/// after a load error; when it does not answer it takes the first other address that does. When none answers it reports the
/// offline view and asks again every 5 seconds until one does.
final class ReachabilityController {
    static let recheckInterval: TimeInterval = 5
    /// The app becomes active often (a Face ID sheet, the notification centre): check at most this often.
    static let minimumGap: TimeInterval = 2

    private(set) var target: SavedEngine
    private(set) var state: ReachabilityState = .idle

    private let check: HealthCheck
    private let schedule: Scheduler
    private let now: () -> Date
    private let onAction: (ReachabilityAction) -> Void
    private var round: ProbeRound?
    private var timer: Cancellable?
    private var lastCheck: Date?
    private var lastRows: [AddressRow] = []
    private var retriedAfterError = false

    init(target: SavedEngine, check: @escaping HealthCheck, schedule: @escaping Scheduler, now: @escaping () -> Date,
         onAction: @escaping (ReachabilityAction) -> Void) {
        self.target = target
        self.check = check
        self.schedule = schedule
        self.now = now
        self.onAction = onAction
    }

    deinit { stop() }

    // MARK: Events from the app

    /// The first look: the first address of the list that answers is loaded.
    func start() {
        state = .probing
        lastCheck = now()
        probeAll(checking: false)
    }

    /// The page of `url` is already on screen (a sign-in that just worked): watch it from now on without asking first.
    func assumeShowing(_ url: URL) {
        stop()
        retriedAfterError = false
        lastCheck = now()
        state = .showing(url)
    }

    func stop() {
        round?.cancel()
        round = nil
        timer?.cancel()
        timer = nil
    }

    /// The app came to the front.
    func becameActive() {
        switch state {
        case .showing(let current):
            if let last = lastCheck, now().timeIntervalSince(last) < ReachabilityController.minimumGap { return }
            lastCheck = now()
            checkCurrent(current, afterLoadError: false)
        case .offline:
            lastCheck = now()
            probeAll(checking: false)
        case .idle, .probing:
            break
        }
    }

    /// The main frame failed to load.
    func loadFailed() {
        guard case .showing(let current) = state else { return }
        lastCheck = now()
        checkCurrent(current, afterLoadError: true)
    }

    /// The main frame loaded: the next load error is a new one.
    func loadFinished() {
        retriedAfterError = false
    }

    /// "Try again".
    func retry() {
        guard case .offline = state else { return }
        probeAll(checking: true)
    }

    /// "Continue on <name>": the first answering address of that linked engine (choice 0 or 1).
    func continueOn(choice index: Int) {
        guard case .offline(let info) = state, index >= 0, index < info.choices.count, index < target.linked.count else { return }
        let linked = target.linked[index]
        timer?.cancel()
        timer = nil
        var busy = info
        busy.checking = true
        busy.notice = nil
        state = .offline(busy)
        onAction(.updateOffline(busy))
        startRound(linked.urls) { [weak self] winner, _ in
            guard let self = self else { return }
            if let winner = winner {
                self.target = SavedEngine(taking: linked, replacing: self.target)
                self.show(linked.urls[winner])
            } else {
                self.goOffline(rows: self.lastRows, notice: "\(linked.name) is not reachable either.")
            }
        }
    }

    // MARK: Steps

    private func startRound(_ urls: [URL], done: @escaping (Int?, [ProbeResult]) -> Void) {
        round?.cancel()
        let next = ProbeRound(urls: urls, done: done)
        round = next
        next.start(check: check)
    }

    private func probeAll(checking: Bool) {
        timer?.cancel()
        timer = nil
        if checking, case .offline(var info) = state {
            info.checking = true
            state = .offline(info)
            onAction(.updateOffline(info))
        }
        let urls = target.urls
        startRound(urls) { [weak self] winner, results in
            guard let self = self else { return }
            if let winner = winner {
                self.show(urls[winner])
            } else {
                self.goOffline(rows: ReachabilityController.rows(urls, results), notice: nil)
            }
        }
    }

    /// Checks the address on show; when it does not answer (or answered and still failed to load twice) the other addresses are tried.
    private func checkCurrent(_ current: URL, afterLoadError: Bool) {
        startRound([current]) { [weak self] winner, results in
            guard let self = self else { return }
            if winner != nil {
                guard afterLoadError else { return }
                if !self.retriedAfterError {
                    // It answers, so the error may have been a hiccup: load once more. A second error in a row goes on to the other addresses.
                    self.retriedAfterError = true
                    self.onAction(.load(current))
                    return
                }
            }
            self.tryOthers(than: current, currentResult: results.first ?? .noAnswer)
        }
    }

    private func tryOthers(than current: URL, currentResult: ProbeResult) {
        let all = target.urls
        let others = all.filter { $0 != current }
        guard !others.isEmpty else {
            goOffline(rows: ReachabilityController.rows([current], [currentResult]), notice: nil)
            return
        }
        startRound(others) { [weak self] winner, results in
            guard let self = self else { return }
            if let winner = winner {
                self.show(others[winner])
                return
            }
            var byURL: [URL: ProbeResult] = [current: currentResult]
            for (url, result) in zip(others, results) { byURL[url] = result }
            self.goOffline(rows: all.map { AddressRow(url: $0, result: byURL[$0] ?? .noAnswer) }, notice: nil)
        }
    }

    private func show(_ url: URL) {
        timer?.cancel()
        timer = nil
        retriedAfterError = false
        state = .showing(url)
        onAction(.load(url))
    }

    private func goOffline(rows: [AddressRow], notice: String?) {
        lastRows = rows
        let info = OfflineInfo(engineName: target.name, rows: rows, choices: target.linked.prefix(2).map { $0.name }, notice: notice, checking: false)
        var wasOffline = false
        if case .offline = state { wasOffline = true }
        state = .offline(info)
        onAction(wasOffline ? .updateOffline(info) : .showOffline(info))
        timer?.cancel()
        timer = schedule(ReachabilityController.recheckInterval) { [weak self] in
            guard let self = self, case .offline = self.state else { return }
            self.timer = nil
            self.probeAll(checking: false)
        }
    }

    private static func rows(_ urls: [URL], _ results: [ProbeResult]) -> [AddressRow] {
        zip(urls, results).map { AddressRow(url: $0, result: $1) }
    }
}

// MARK: - Text of the offline view

func offlineTitle(engineName: String) -> String { "\(engineName) is not reachable" }

func offlineRowText(_ result: ProbeResult) -> String {
    switch result {
    case .answered: return "answers, but the page did not load"
    case .noAnswer: return "no answer"
    case .timedOut: return "timed out"
    }
}

func continueButtonTitle(_ name: String) -> String { "Continue on \(name)" }

// MARK: - The real health check and timer

private let healthSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 3
    configuration.timeoutIntervalForResource = 4
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.waitsForConnectivity = false
    configuration.urlCache = nil
    return URLSession(configuration: configuration)
}()

/// `GET <base>/api/system/version` with a 3 second timeout and no cookies; any HTTP response counts as an answer.
func liveHealthCheck(_ base: URL, _ done: @escaping (ProbeResult) -> Void) {
    guard let url = healthURL(base: base) else {
        DispatchQueue.main.async { done(.noAnswer) }
        return
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 3)
    request.httpShouldHandleCookies = false
    healthSession.dataTask(with: request) { _, response, error in
        let result: ProbeResult
        if response is HTTPURLResponse {
            result = .answered
        } else if (error as? URLError)?.code == .timedOut {
            result = .timedOut
        } else {
            result = .noAnswer
        }
        DispatchQueue.main.async { done(result) }
    }.resume()
}

final class DispatchTimer: Cancellable {
    private var item: DispatchWorkItem?

    init(delay: TimeInterval, block: @escaping () -> Void) {
        let work = DispatchWorkItem(block: block)
        item = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func cancel() {
        item?.cancel()
        item = nil
    }
}

func dispatchScheduler(_ delay: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
    DispatchTimer(delay: delay, block: block)
}
