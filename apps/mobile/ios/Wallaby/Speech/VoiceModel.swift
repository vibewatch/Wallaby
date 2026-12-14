import Foundation
import WallabyCore

/// ONNX Runtime running Paradee-8M through the C runner, for the shared narration code.
final class VoiceEngine: NSObject, OnnxEngine {
    private let engine: OpaquePointer?
    private let lock = NSLock()
    private var error: String?

    var lastError: String? {
        lock.lock(); defer { lock.unlock() }
        return error
    }

    init(model: Data) {
        let threads = Int32(min(4, max(1, ProcessInfo.processInfo.activeProcessorCount)))
        let size = 512
        var message = [CChar](repeating: 0, count: size)
        if model.isEmpty {
            engine = nil
            error = "The voice is missing from this build."
        } else {
            let prepared = OnnxSpeechModel.Companion.shared.prepare(model: model)
            engine = prepared.withUnsafeBytes { raw in
                paradee_engine_create(raw.baseAddress, raw.count, threads, &message, size)
            }
            error = engine == nil ? VoiceEngine.text(message) : nil
        }
        super.init()
    }

    deinit {
        if let engine { paradee_engine_destroy(engine) }
    }

    func run(inputIds: Data, tokenCount: Int32, voice: Int32, speed: Float) -> OnnxOutput? {
        guard let engine else { return nil }
        var waveform: UnsafeMutablePointer<Float>?
        var durations: UnsafeMutablePointer<Float>?
        var waveformCount = 0
        var durationsCount = 0
        let size = 512
        var message = [CChar](repeating: 0, count: size)
        let status = inputIds.withUnsafeBytes { raw in
            paradee_engine_run(engine, raw.bindMemory(to: Int64.self).baseAddress, Int(tokenCount), Int64(voice), speed,
                               &waveform, &waveformCount, &durations, &durationsCount, &message, size)
        }
        guard status == 0, let waveform, let durations else {
            lock.lock(); error = VoiceEngine.text(message); lock.unlock()
            return nil
        }
        defer {
            paradee_free(waveform)
            paradee_free(durations)
        }
        return OnnxOutput(
            waveform: Data(bytes: waveform, count: waveformCount * MemoryLayout<Float>.size),
            durations: Data(bytes: durations, count: durationsCount * MemoryLayout<Float>.size)
        )
    }

    private static func text(_ characters: [CChar]) -> String {
        characters.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
    }
}

/// The natural voice bundled in the app (`paradee/`, fetched at build time), loaded once on first use.
enum VoiceModel {
    static func url(in bundle: Bundle = .main) -> URL? {
        bundle.url(forResource: "paradee_int8", withExtension: "onnx", subdirectory: "paradee")
    }

    static func load(from bundle: Bundle = .main) -> SpeechModel {
        let data = url(in: bundle).flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) } ?? Data()
        return OnnxSpeechModel(engine: VoiceEngine(model: data))
    }

    /// The loader the shared graph calls off the main thread.
    nonisolated static func loader() -> () -> SpeechModel {
        { VoiceModel.load() }
    }
}
