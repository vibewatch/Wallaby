import Foundation
import WallabyCore

/// ONNX Runtime running a voice model through the C runner, for the shared narration code:
/// Paradee-8M (English, bundled) or Kokoro v1.1-zh (Chinese, downloaded by the shared code).
final class VoiceEngine: NSObject, OnnxEngine {
    private let engine: OpaquePointer?
    private let lock = NSLock()
    private var error: String?

    var lastError: String? {
        lock.lock(); defer { lock.unlock() }
        return error
    }

    /// [prepared] is true for a model used as it is (Kokoro); Paradee first gets its durations output.
    init(model: Data, prepared: Bool = false) {
        // Two threads for the small English model: a paragraph need only be ready before the one
        // playing ends, and fewer threads keep the work off the performance cores. The much larger
        // Chinese model (prepared) gets up to four, to keep ahead of the voice.
        let threads = Int32(min(prepared ? 4 : 2, max(1, ProcessInfo.processInfo.activeProcessorCount)))
        let size = 512
        var message = [CChar](repeating: 0, count: size)
        if model.isEmpty {
            engine = nil
            error = "The voice is missing from this build."
        } else {
            let graph = prepared ? model : OnnxSpeechModel.Companion.shared.prepare(model: model)
            engine = graph.withUnsafeBytes { raw in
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

    func speak(inputIds: Data, tokenCount: Int32, style: Data, speed: Float) -> OnnxOutput? {
        guard let engine else { return nil }
        var waveform: UnsafeMutablePointer<Float>?
        var durations: UnsafeMutablePointer<Float>?
        var waveformCount = 0
        var durationsCount = 0
        let size = 512
        var message = [CChar](repeating: 0, count: size)
        let status = inputIds.withUnsafeBytes { ids in
            style.withUnsafeBytes { vector in
                paradee_engine_run_style(engine, ids.bindMemory(to: Int64.self).baseAddress, Int(tokenCount),
                                         vector.bindMemory(to: Float.self).baseAddress, speed,
                                         &waveform, &waveformCount, &durations, &durationsCount, &message, size)
            }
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

    /// The loader the shared graph calls off the main thread: the bundled English model for nil,
    /// or the downloaded Chinese model at a path (already checked against its SHA-256).
    nonisolated static func loader() -> (String?) -> OnnxEngine {
        { path in
            guard let path else {
                let data = url().flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) } ?? Data()
                return VoiceEngine(model: data)
            }
            let data = (try? Data(contentsOf: URL(fileURLWithPath: path), options: .mappedIfSafe)) ?? Data()
            return VoiceEngine(model: data, prepared: true)
        }
    }
}
