import Foundation

/// What the Continue listening widget shows, written by the app (from the shared core's
/// `ListenWidget`, as JSON) into the App Group both share. The widget reads only this.
struct ListenWidgetSnapshot: Codable, Equatable {
    var connected: Bool
    var title: String
    var detail: String
    var progress: Double
    var playing: Bool
    var canPlay: Bool
    var queue: String
    var briefing: String?

    static let disconnected = ListenWidgetSnapshot(connected: false, title: "Open Wallaby to connect", detail: "", progress: 0, playing: false, canPlay: false, queue: "", briefing: nil)
}

enum WidgetShared {
    static let group = "group.com.vibewatch.wallaby"
    static let kind = "ContinueListening"
    private static let key = "listen.widget"

    static var defaults: UserDefaults? { UserDefaults(suiteName: group) }

    /// The snapshot the app wrote last, or "connect" before it wrote one.
    static func load() -> ListenWidgetSnapshot {
        guard let data = defaults?.data(forKey: key), let snapshot = try? JSONDecoder().decode(ListenWidgetSnapshot.self, from: data) else { return .disconnected }
        return snapshot
    }

    /// Keeps [json] for the widget; true when it differs from what was kept.
    @discardableResult
    static func save(json: String) -> Bool {
        let data = Data(json.utf8)
        guard (try? JSONDecoder().decode(ListenWidgetSnapshot.self, from: data)) != nil, defaults?.data(forKey: key) != data else { return false }
        defaults?.set(data, forKey: key)
        return true
    }
}
