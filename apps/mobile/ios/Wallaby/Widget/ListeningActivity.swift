import ActivityKit
import Foundation

/// The Live Activity while Wallaby reads aloud: on the lock screen and in the Dynamic Island. The app
/// starts and updates it; the widget extension draws it.
struct ListeningAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var title: String
        var site: String
        /// How far through the article, from 0 to 1, by paragraph.
        var progress: Double
        var playing: Bool
        /// When a timed sleep ends.
        var sleepEndsAt: Date?
    }
}
