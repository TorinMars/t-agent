import Foundation
import TInputKit

/// The word store through the T-Agent of this Mac (routes/input.js, /api/input/words): loopback with the token of this run. Each call blocks: never on the
/// main thread. Nothing of a word is logged.
struct EngineWords: WordRemote {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 60
        // Straight to this computer, never through a proxy of the system.
        configuration.connectionProxyDictionary = [:]
        return URLSession(configuration: configuration)
    }()

    private func call(_ method: String, _ path: String, _ body: [String: Any]? = nil) throws -> Data {
        let file = EngineAccess.file(environment: ProcessInfo.processInfo.environment, home: FileManager.default.homeDirectoryForCurrentUser)
        guard let data = try? Data(contentsOf: file), let access = EngineAccess(data: data),
              let url = URL(string: "http://127.0.0.1:\(access.port)/api/input/words\(path)") else { throw WordFault("NOT_RUNNING") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(access.token, forHTTPHeaderField: "x-ta-input-token")
        request.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let done = DispatchSemaphore(value: 0)
        var answer: (Int, Data?) = (0, nil)
        Self.session.dataTask(with: request) { data, response, _ in
            answer = ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
            done.signal()
        }.resume()
        done.wait()
        let (status, received) = answer
        if status == 200, let received { return received }
        let code = received.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["error"] as? String
        if status == 0 { throw WordFault("OFFLINE") }
        throw WordFault(code ?? "UNAVAILABLE")
    }

    private func json(_ data: Data) throws -> [String: Any] {
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { throw WordFault("FAILED") }
        return json
    }

    func list() throws -> WordListing {
        guard let listing = WordListing(data: try call("GET", "")) else { throw WordFault("FAILED") }
        return listing
    }

    func register(_ device: String, name: String) throws -> Int {
        guard let epoch = try json(call("PUT", "/devices/\(device)", ["name": name, "platform": "mac"]))["epoch"] as? Int else { throw WordFault("FAILED") }
        return epoch
    }

    func get(_ device: String) throws -> String {
        guard let words = try json(call("GET", "/devices/\(device)/snapshot"))["words"] as? String else { throw WordFault("FAILED") }
        return words
    }

    func put(_ device: String, epoch: Int, words: String) throws {
        _ = try call("PUT", "/devices/\(device)/snapshot", ["epoch": epoch, "words": words])
    }

    func remove(_ device: String) throws { _ = try call("DELETE", "/devices/\(device)") }

    func removeAll() throws { _ = try call("DELETE", "") }
}
