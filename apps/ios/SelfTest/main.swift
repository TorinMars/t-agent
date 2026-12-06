// T-Agent iPhone app: the self-test. It compiles on a Mac together with the pure files of apps/ios/TAgent (the ones that import
// only Foundation) and runs the checks of Checks.swift: pairing links, addresses, navigation, page messages, the reachability
// state machine, the lock rule, provisioning profiles and the saved engine. No network, no window, no real defaults domain.
//
//   swiftc -Onone -swift-version 5 <pure files> apps/ios/SelfTest/*.swift -o selftest && ./selftest
//
// Prints one `ok` or `FAIL` line per check and `N passed, M failed`; exits 0 only when all passed.
import Foundation

runAllChecks()
print("\(passedChecks) passed, \(failedChecks) failed")
exit(failedChecks == 0 ? 0 : 1)
