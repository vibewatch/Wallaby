import BackgroundTasks
import UserNotifications
import WallabyCore

/// Keeps the offline library fresh and announces the daily briefing while the app is closed.
enum BackgroundRefresh {
    static let identifier = "com.vibewatch.wallaby.refresh"
    /// The offline prefetch under way, to stop when iOS ends background time.
    @MainActor private static var running: Cancellable?

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            Task { @MainActor in
                var completed = false
                func complete(_ success: Bool) {
                    guard !completed else { return }
                    completed = true
                    task.setTaskCompleted(success: success)
                }
                let work = Task { @MainActor in await refresh() }
                // Out of time: stop the Kotlin work too (Swift cancellation doesn't reach it) and
                // finish now, so iOS keeps giving Wallaby background time.
                task.expirationHandler = {
                    Task { @MainActor in
                        work.cancel()
                        running?.cancel()
                        complete(false)
                    }
                }
                await work.value
                complete(!work.isCancelled)
            }
        }
    }

    /// About hourly, and soon after the briefing's time when that comes first. iOS decides when it
    /// actually runs, so the notification can come later than the briefing.
    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        let hourly = Date(timeIntervalSinceNow: 60 * 60)
        request.earliestBeginDate = min(hourly, nextBriefingCheck() ?? hourly)
        try? BGTaskScheduler.shared.submit(request)
    }

    /// Ten minutes after the next briefing time, from the settings kept on the phone.
    static func nextBriefingCheck(now: Date = Date()) -> Date? {
        guard let time = AppModel.shared.settings.briefingTime else { return nil }
        let parts = time.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { return nil }
        return Calendar.current.nextDate(after: now, matching: DateComponents(hour: parts[0], minute: parts[1]), matchingPolicy: .nextTime)
            .map { $0.addingTimeInterval(10 * 60) }
    }

    /// Notifications for the briefing are asked for when it is turned on, not at first launch.
    static func requestNotifications() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    static func cancel() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    }

    @MainActor
    static func refresh() async {
        let app = AppModel.shared
        guard let graph = app.graph else { return }
        await app.handOverSavedOffline()
        _ = try? await graph.library.sync()
        if let preferences = try? await graph.loadPreferences() {
            app.settings.briefingTime = preferences.briefing.enabled ? preferences.briefing.time : nil
        }
        await announceBriefing(graph: graph, settings: app.settings)
        guard app.settings.offlineEnabled else { return }
        guard !Task.isCancelled else { return }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            running = graph.prefetch(voice: app.settings.voice ?? NarrationVoice.heart.id, unread: Int32(app.settings.offlineUnread), withVoice: true, fetchVoices: !NetworkCost.shared.isCostly) { _ in
                Spotlight.reindex(graph)
                done.resume()
            }
        }
        running = nil
    }

    /// Says once that today's briefing is ready, or why there is none (see `BriefingNotices`); returns
    /// the notification it posted.
    @MainActor @discardableResult
    static func announceBriefing(graph: WallabyGraph, settings: AppSettings) async -> UNNotificationRequest? {
        // Kept offline for the Continue listening widget, which says how today's briefing is doing.
        let latest = try? await graph.library.latestBriefing()
        graph.widgetFeed.refresh()
        guard settings.briefingNotifications, let briefing = latest else { return nil }
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        guard let notice = BriefingNotices.shared.of(briefing: briefing, today: formatter.string(from: Date()), notified: settings.notifiedBriefing) else { return nil }
        settings.notifiedBriefing = briefing.id
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        // A ready briefing starts playing when tapped; a note about a missing one just opens the app.
        content.userInfo = ["briefing": notice.playable]
        let request = UNNotificationRequest(identifier: "briefing-\(briefing.id)", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
        return request
    }
}
