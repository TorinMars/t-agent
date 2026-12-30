import Foundation

// One round of word sync ("Learned words" in docs/design/input.md, the store in docs/design/input-t-agent.md). The Android keyboard has the same rules
// (core/WordSync.kt). The caller gives the network and the dictionary.

/// A device as T-Agent lists it.
public struct WordDevice: Equatable {
    public let id: String
    public let name: String
    public let platform: String
    public let hash: String?
    public let words: Int

    public init(id: String, name: String, platform: String, hash: String?, words: Int) {
        self.id = id
        self.name = name
        self.platform = platform
        self.hash = hash
        self.words = words
    }
}

public struct WordListing: Equatable {
    public let epoch: Int
    public let devices: [WordDevice]
    public let removed: [String]

    public init(epoch: Int, devices: [WordDevice], removed: [String]) {
        self.epoch = epoch
        self.devices = devices
        self.removed = removed
    }

    public init?(data: Data) {
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let epoch = json["epoch"] as? Int,
              let list = json["devices"] as? [[String: Any]], let removed = json["removed"] as? [String] else { return nil }
        self.epoch = epoch
        self.removed = removed
        devices = list.compactMap { device in
            guard let id = device["id"] as? String else { return nil }
            return WordDevice(id: id, name: device["name"] as? String ?? "", platform: device["platform"] as? String ?? "",
                              hash: device["hash"] as? String, words: device["words"] as? Int ?? 0)
        }
    }
}

/// Why T-Agent did not do it: the code of its answer, or NOT_RUNNING, OFFLINE or FAILED.
public struct WordFault: Error, Equatable {
    public let code: String
    public init(_ code: String) { self.code = code }
}

public protocol WordRemote {
    func list() throws -> WordListing
    /// Registers this device; the answer is the epoch.
    func register(_ device: String, name: String) throws -> Int
    func get(_ device: String) throws -> String
    func put(_ device: String, epoch: Int, words: String) throws
    func remove(_ device: String) throws
    func removeAll() throws
}

/// What this device remembers of the sync: its id, the epoch of the store it joined, the other snapshots it has merged and the last round.
public struct SyncState: Equatable, Codable {
    public var device: String
    public var epoch: Int?
    public var seen: [String: String]
    public var last: Double

    public init(device: String, epoch: Int? = nil, seen: [String: String] = [:], last: Double = 0) {
        self.device = device
        self.epoch = epoch
        self.seen = seen
        self.last = last
    }
}

public enum SyncOff: Equatable {
    case deleted
    case removed
}

public enum SyncOutcome: Equatable {
    case done
    /// The words on T-Agent were deleted, or this device removed: sync turns itself off.
    case off(SyncOff)
    case failed(String)
}

public enum WordSync {
    public static let typed = 100
    public static let interval = 6.0 * 60 * 60

    /// Whether a round is due without the person asking.
    public static func due(now: Double, last: Double, typed count: Int) -> Bool { count >= typed || now - last >= interval }

    /// `merge` takes the other devices' words into the dictionary and answers this device's snapshot; `hash` is the SHA-256 (hex) of a text.
    public static func round(state: SyncState, name: String, remote: WordRemote, now: Double, hash: (String) -> String,
                             merge: ([Word]) throws -> String) -> (SyncState, SyncOutcome) {
        do {
            let listing = try remote.list()
            var epoch = state.epoch
            var seen = state.seen
            if let known = epoch, listing.epoch > known { return (state, .off(.deleted)) }
            // Another store (the main engine changed): join it again.
            if let known = epoch, listing.epoch < known { epoch = nil }
            if epoch != nil, listing.removed.contains(state.device) { return (state, .off(.removed)) }
            var mine = listing.devices.first { $0.id == state.device }
            var joined: Int
            if let known = epoch, mine != nil {
                joined = known
            } else {
                joined = try remote.register(state.device, name: name)
                seen = [:]
                mine = nil
            }
            var incoming: [Word] = []
            var merged: [String: String] = [:]
            for other in listing.devices where other.id != state.device {
                guard let digest = other.hash else { continue }
                if seen[other.id] == digest {
                    merged[other.id] = digest
                    continue
                }
                let content = try remote.get(other.id)
                // A newer version's file: looked at again next time.
                guard let words = try? WordBook.parse(content) else { continue }
                incoming.append(contentsOf: words)
                merged[other.id] = digest
            }
            let snapshot = try merge(incoming)
            if mine?.hash != hash(snapshot) { try remote.put(state.device, epoch: joined, words: snapshot) }
            return (SyncState(device: state.device, epoch: joined, seen: merged, last: now), .done)
        } catch let fault as WordFault {
            switch fault.code {
            case "INPUT_WORDS_DELETED": return (state, .off(.deleted))
            case "INPUT_WORDS_DEVICE_REMOVED": return (state, .off(.removed))
            default: return (state, .failed(fault.code))
            }
        } catch {
            return (state, .failed("FAILED"))
        }
    }
}
