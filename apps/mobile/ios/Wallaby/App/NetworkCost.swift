import Foundation
import Network

/// Whether the network in use costs money (cellular, a phone's hotspot, Low Data Mode), so the
/// Chinese voice (127 MB) is only fetched for offline listening on Wi-Fi, as on Android.
final class NetworkCost: @unchecked Sendable {
    static let shared = NetworkCost()

    private let monitor = NWPathMonitor()
    private let lock = NSLock()
    // Until the first report arrives, assume the network costs money.
    private var costly = true

    private init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            lock.lock()
            costly = path.status != .satisfied || path.isExpensive || path.isConstrained
            lock.unlock()
        }
        monitor.start(queue: DispatchQueue(label: "com.vibewatch.wallaby.network-cost"))
    }

    var isCostly: Bool {
        lock.lock()
        defer { lock.unlock() }
        return costly
    }
}
