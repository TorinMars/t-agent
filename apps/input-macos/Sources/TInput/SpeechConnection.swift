import Foundation
import TInputKit

/// The WebSocket to the speech provider. Everything runs on the main queue.
final class SpeechConnection: NSObject, SpeechSocket, URLSessionWebSocketDelegate {
    var recognizer: SpeechRecognizer?
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?

    func open(_ url: URL) {
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
        let task = session.webSocketTask(with: url)
        self.session = session
        self.task = task
        task.resume()
        receive()
    }

    private func receive() {
        task?.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self, self.task != nil else { return }
                switch result {
                case .success(.string(let text)):
                    self.recognizer?.received(text)
                    self.receive()
                case .success:
                    self.receive()
                case .failure:
                    self.recognizer?.socketClosed()
                }
            }
        }
    }

    func send(text: String) { task?.send(.string(text)) { _ in } }

    func send(data: Data) { task?.send(.data(data)) { _ in } }

    func close() {
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        // The session holds its delegate until it is invalidated.
        session?.finishTasksAndInvalidate()
        session = nil
        // The recognizer holds this socket; without this neither would be freed.
        recognizer = nil
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        recognizer?.opened()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // The error's text would carry the signed address, so it is not logged.
        if error != nil, self.task != nil { recognizer?.socketFailed() }
    }
}

/// Asks the T-Agent of this Mac for a short-lived speech token.
enum EngineClient {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        // Straight to this computer, never through a proxy of the system.
        configuration.connectionProxyDictionary = [:]
        return URLSession(configuration: configuration)
    }()

    static func speechToken(_ done: @escaping (TokenAnswer) -> Void) {
        let file = EngineAccess.file(environment: ProcessInfo.processInfo.environment,
                                     home: FileManager.default.homeDirectoryForCurrentUser)
        guard let data = try? Data(contentsOf: file), let access = EngineAccess(data: data),
              let url = URL(string: "http://127.0.0.1:\(access.port)/api/input/speech-token") else {
            return done(.problem(.notConnected))
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue(access.token, forHTTPHeaderField: "x-ta-input-token")
        request.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        session.dataTask(with: request) { data, response, _ in
            let answer = TokenAnswer.of(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data)
            DispatchQueue.main.async { done(answer) }
        }.resume()
    }
}
