import AVFoundation
import TInputKit

/// The microphone as 16 kHz mono 16-bit PCM in blocks of 100 ms, delivered on the main queue.
final class VoiceRecorder {
    private static let block = SpeechRecognizer.sampleRate / 10 * 2
    private let engine = AVAudioEngine()
    private var converter: AVAudioConverter?
    private var pending = Data()
    private var stopped = false
    private let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(SpeechRecognizer.sampleRate),
                                       channels: 1, interleaved: true)!

    /// `onBlock` gets a block and its level from 0 to 1.
    func start(_ onBlock: @escaping (Data, Float) -> Void) -> Bool {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        // No microphone: installing a tap on such a format would stop the process.
        guard format.sampleRate > 0, format.channelCount > 0, let converter = AVAudioConverter(from: format, to: output) else { return false }
        self.converter = converter
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            guard let data = self?.convert(buffer) else { return }
            DispatchQueue.main.async { self?.collect(data, onBlock) }
        }
        do {
            try engine.start()
            return true
        } catch {
            input.removeTap(onBus: 0)
            return false
        }
    }

    /// The rest that is shorter than a block.
    func stop() -> Data {
        guard !stopped else { return Data() }
        stopped = true
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        defer { pending = Data() }
        return pending
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
        guard let converter else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * output.sampleRate / buffer.format.sampleRate) + 32
        guard let converted = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else { return nil }
        var given = false
        converter.convert(to: converted, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        guard converted.frameLength > 0, let samples = converted.int16ChannelData else { return nil }
        return Data(bytes: samples[0], count: Int(converted.frameLength) * 2)
    }

    private func collect(_ data: Data, _ onBlock: (Data, Float) -> Void) {
        guard !stopped else { return }
        pending.append(data)
        while pending.count >= Self.block {
            let block = pending.prefix(Self.block)
            pending.removeFirst(Self.block)
            onBlock(Data(block), Self.level(Data(block)))
        }
    }

    private static func level(_ data: Data) -> Float {
        let square: Float = data.withUnsafeBytes { raw in
            raw.bindMemory(to: Int16.self).reduce(0) { $0 + Float($1) * Float($1) }
        }
        return min(1, (square / Float(data.count / 2)).squareRoot() / 4000)
    }
}
