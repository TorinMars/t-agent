// T-Agent iPhone app: how long the install stays valid. A build signed with a free Apple ID stops opening after 7 days; the
// provisioning profile inside the app (`embedded.mobileprovision`) says when. Pure functions (Foundation only), covered by the self-test.
import Foundation

/// The `ExpirationDate` of the property list inside a provisioning profile. The file is a signed message (binary) with an XML
/// property list in it, so the list is found by its markers and parsed on its own. nil when the file has no readable list.
func provisionExpiration(fileData: Data) -> Date? {
    guard let start = fileData.range(of: Data("<?xml".utf8)), let end = fileData.range(of: Data("</plist>".utf8), options: [], in: start.lowerBound..<fileData.endIndex) else { return nil }
    let plist = fileData.subdata(in: start.lowerBound..<end.upperBound)
    guard let object = try? PropertyListSerialization.propertyList(from: plist, options: [], format: nil), let dictionary = object as? [String: Any] else { return nil }
    return dictionary["ExpirationDate"] as? Date
}

/// The row of the settings sheet is shown in the warning colour when the install ends in less than 3 days (or has ended).
func provisionIsExpiringSoon(expiration: Date, now: Date) -> Bool {
    expiration.timeIntervalSince(now) < 3 * 24 * 3600
}
