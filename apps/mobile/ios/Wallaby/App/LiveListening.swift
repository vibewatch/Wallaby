import ActivityKit
import Foundation
import WallabyCore

/// Starts the Live Activity when listening starts, keeps it up to date (only when what it shows
/// changes, not every word), and ends it when listening stops.
@MainActor
final class LiveListening {
    private var activity: Activity<ListeningAttributes>?
    private var shown: ListeningAttributes.ContentState?

    /// What the activity shows for [listen], or nil when nothing is being listened to.
    /// [uptime] is the session's clock now, in seconds, to place the sleep timer's end.
    static func state(of listen: ListenState, uptime: TimeInterval, now: Date = .now) -> ListeningAttributes.ContentState? {
        guard let track = listen.track else { return nil }
        let narration = listen.narration
        guard narration.status == .playing || narration.status == .preparing || narration.status == .paused else { return nil }
        let count = max(Int(narration.paragraphCount), 1)
        // In whole seconds: the two clocks are read a moment apart, and an end a few microseconds
        // different each time would update the activity (another process) on every change.
        let ends = listen.sleepEndsAt.map { Date(timeIntervalSinceReferenceDate: now.addingTimeInterval(Double($0.int64Value) / 1000 - uptime).timeIntervalSinceReferenceDate.rounded()) }
        // Progress in steps of a twentieth, like the widget: not an update for every paragraph.
        let progress = (min(1, Double(narration.paragraph) / Double(count)) * 20).rounded(.down) / 20
        return ListeningAttributes.ContentState(
            title: track.title,
            site: track.subtitle,
            progress: progress,
            playing: narration.status != .paused,
            sleepEndsAt: ends
        )
    }

    func update(_ listen: ListenState) {
        guard let state = Self.state(of: listen, uptime: ProcessInfo.processInfo.systemUptime) else { return end() }
        guard state != shown else { return }
        shown = state
        let content = ActivityContent(state: state, staleDate: nil)
        if let activity {
            Task { await activity.update(content) }
        } else if state.playing, ActivityAuthorizationInfo().areActivitiesEnabled {
            activity = try? Activity.request(attributes: ListeningAttributes(), content: content)
        }
    }

    func end() {
        shown = nil
        guard let activity else { return }
        self.activity = nil
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
}
