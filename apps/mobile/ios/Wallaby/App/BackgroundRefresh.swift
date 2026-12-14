import BackgroundTasks
import UserNotifications
import WallabyCore

/// Keeps the offline library fresh and announces the daily briefing while the app is closed.
enum BackgroundRefresh {
    static let identifier = "com.vibewatch.wallaby.refresh"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            Task { @MainActor in
                let work = Task { @MainActor in await refresh() }
                task.expirationHandler = { work.cancel() }
                await work.value
                task.setTaskCompleted(success: !work.isCancelled)
            }
        }
    }

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    static func cancel() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    }

    @MainActor
    static func refresh() async {
        let app = AppModel.shared
        guard let graph = app.graph else { return }
        _ = try? await graph.library.sync()
        await announceBriefing(graph: graph, settings: app.settings)
        guard app.settings.offlineEnabled else { return }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            graph.prefetch(voice: app.settings.voice ?? NarrationVoice.heart.id, unread: Int32(app.settings.offlineUnread), withVoice: true, fetchVoices: !NetworkCost.shared.isCostly) { _ in
                done.resume()
            }
        }
    }

    @MainActor
    private static func announceBriefing(graph: WallabyGraph, settings: AppSettings) async {
        guard let briefing = try? await graph.api.latestBriefing(), briefing.status == "ready", briefing.artifactId != nil,
              settings.notifiedBriefing != briefing.id else { return }
        settings.notifiedBriefing = briefing.id
        let content = UNMutableNotificationContent()
        content.title = "Your briefing is ready"
        content.body = "\(briefing.minutes) minutes on \(briefing.entries.count) of your recent saves."
        content.userInfo = ["briefing": true]
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "briefing-\(briefing.id)", content: content, trigger: nil))
    }
}
