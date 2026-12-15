import Foundation
import MetricKit
import OSLog
import UIKit
import WallabyCore

/// iOS's side of the shared diagnostics: the unified log, the last crash or hang MetricKit reports, and "Copy diagnostics".
final class AppDiagnostics: NSObject, MXMetricManagerSubscriber {
    static let shared = AppDiagnostics()
    private static let lastExitKey = "diagnostics.lastExit"

    func install() {
        let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Wallaby", category: "app")
        Diagnostics.shared.sink = { level, line in
            // Lines name events, statuses and request ids, never article text or the token.
            switch level {
            case "error": logger.error("\(line, privacy: .public)")
            case "warn": logger.warning("\(line, privacy: .public)")
            default: logger.info("\(line, privacy: .public)")
            }
            return KotlinUnit()
        }
        MXMetricManager.shared.add(self)
        Diagnostics.shared.info(event: "app.started", detail: "version=\(Self.version) ios=\(ProcessInfo.processInfo.operatingSystemVersionString)")
    }

    /// MetricKit hands over crashes and hangs at a later launch; the newest is kept for a report.
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            let crash = payload.crashDiagnostics?.last.map { crash in
                ["crash", crash.exceptionType.map { "exception \($0)" }, crash.signal.map { "signal \($0)" }, crash.terminationReason]
                    .compactMap { $0 }.joined(separator: " ")
            }
            let hang = payload.hangDiagnostics?.last.map { "hang of \($0.hangDuration.converted(to: .seconds).value) s" }
            guard let what = crash ?? hang else { continue }
            UserDefaults.standard.set("\(payload.timeStampEnd.ISO8601Format()) \(what)", forKey: Self.lastExitKey)
        }
    }

    /// What "Copy diagnostics" puts on the clipboard: versions, sync, the last crash, recent log lines. No article text, no token.
    func report(graph: WallabyGraph) async -> String {
        let system = "iOS \(ProcessInfo.processInfo.operatingSystemVersionString), \(Self.machine)"
        let lastExit = UserDefaults.standard.string(forKey: Self.lastExitKey)
        do {
            return try await graph.diagnosticsReport(app: Self.version, system: system, lastExit: lastExit)
        } catch {
            return "Diagnostics could not be gathered: \(error.localizedDescription)"
        }
    }

    private static var version: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "?") (\(info?["CFBundleVersion"] as? String ?? "?"))"
    }

    private static var machine: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { bytes in String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
