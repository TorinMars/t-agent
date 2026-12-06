// T-Agent iPhone app: when the Face ID lock covers the page. Pure rule (Foundation only), covered by the self-test.
import Foundation

/// How long the app may stay in the background before it asks for Face ID again.
let lockAfterBackgroundSeconds: TimeInterval = 300

/// The cover is up at launch whenever the lock is on.
func locksAtLaunch(enabled: Bool) -> Bool { enabled }

/// The cover stays up when the app returns after five minutes or more in the background (a missing time, from a clock that went
/// back or an app that never recorded one, locks as well: the safe side).
func locksOnReturn(enabled: Bool, backgroundedAt: Date?, now: Date) -> Bool {
    guard enabled else { return false }
    guard let since = backgroundedAt else { return true }
    let away = now.timeIntervalSince(since)
    return away < 0 || away >= lockAfterBackgroundSeconds
}
