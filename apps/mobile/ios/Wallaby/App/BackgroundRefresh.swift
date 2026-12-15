import BackgroundTasks
import UserNotifications
import WallabyCore

/// Keeps the offline library fresh and announces the daily briefing while the app is closed. The
/// hourly app refresh is kept light (send changes, look for the briefing); keeping articles, their
/// speech and images offline is heavier, so it is a processing task iOS runs while the phone charges
/// on a network, and never in Low Power Mode.
enum BackgroundRefresh {
    static let identifier = "com.vibewatch.wallaby.refresh"
    static let keepOfflineIdentifier = "com.vibewatch.wallaby.keep-offline"
    /// The offline prefetch under way, to stop when iOS ends background time.
    @MainActor private static var running: Cancellable?

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            schedule()
            run(task) { await refresh() }
        }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: keepOfflineIdentifier, using: nil) { task in
            run(task) { await keepOffline() }
        }
    }

    /// Runs [work] for [task], finishing it when the work is done or iOS ends its time.
    private static func run(_ task: BGTask, _ work: @escaping @MainActor () async -> Void) {
        Task { @MainActor in
            var completed = false
            func complete(_ success: Bool) {
                guard !completed else { return }
                completed = true
                task.setTaskCompleted(success: success)
            }
            let job = Task { @MainActor in await work() }
            // Out of time: stop the Kotlin work too (Swift cancellation doesn't reach it) and
            // finish now, so iOS keeps giving Wallaby background time.
            task.expirationHandler = {
                Task { @MainActor in
                    job.cancel()
                    running?.cancel()
                    complete(false)
                }
            }
            await job.value
            complete(!job.isCancelled)
        }
    }

    /// About hourly, and soon after the briefing's time when that comes first. iOS decides when it
    /// actually runs, so the notification can come later than the briefing.
    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        let hourly = Date(timeIntervalSinceNow: 60 * 60)
        request.earliestBeginDate = min(hourly, nextBriefingCheck() ?? hourly)
        try? BGTaskScheduler.shared.submit(request)
        scheduleKeepingOffline()
    }

    /// Keeping articles offline waits for power and a network; iOS picks the moment (usually overnight).
    /// A request already waiting is left alone: submitting it again (every hourly refresh, every time
    /// the app goes to the background) would push its earliest start back each time, so it might never run.
    static func scheduleKeepingOffline() {
        guard AppModel.shared.settings.offlineEnabled else { return }
        BGTaskScheduler.shared.getPendingTaskRequests { pending in
            if pending.contains(where: { $0.identifier == BackgroundRefresh.keepOfflineIdentifier }) { return }
            let request = BGProcessingTaskRequest(identifier: BackgroundRefresh.keepOfflineIdentifier)
            request.requiresNetworkConnectivity = true
            request.requiresExternalPower = true
            request.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
            try? BGTaskScheduler.shared.submit(request)
        }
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
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: keepOfflineIdentifier)
    }

    /// The hourly refresh: changes made offline go out, and the briefing is looked for.
    @MainActor
    static func refresh() async {
        let app = AppModel.shared
        guard let graph = app.graph else { return }
        await app.handOverSavedOffline()
        _ = try? await graph.library.sync()
        // Today's briefing is settled and was announced (or needn't be): nothing to ask until tomorrow.
        if BriefingNotices.shared.nothingToAsk(kept: graph.store.briefing(), today: Self.today(), handled: app.settings.notifiedBriefing, notifying: app.settings.briefingNotifications) { return }
        if let preferences = try? await graph.loadPreferences() {
            app.settings.briefingTime = preferences.briefing.enabled ? preferences.briefing.time : nil
        }
        await announceBriefing(graph: graph, settings: app.settings)
    }

    /// Keeps unread and starred articles offline, with their speech and (on a network that isn't
    /// costly) images and voice; not in Low Power Mode, when the reader asked the phone to save energy.
    @MainActor
    static func keepOffline() async {
        let app = AppModel.shared
        guard let graph = app.graph, app.settings.offlineEnabled, !ProcessInfo.processInfo.isLowPowerModeEnabled else { return }
        guard !Task.isCancelled else { return }
        await app.handOverSavedOffline()
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            running = graph.prefetch(voice: app.settings.voice ?? NarrationVoice.heart.id, unread: Int32(app.settings.offlineUnread), withVoice: true, fetchVoices: !NetworkCost.shared.isCostly) { _ in
                Spotlight.reindex(graph)
                done.resume()
            }
        }
        running = nil
        scheduleKeepingOffline()
    }

    /// The phone's date, `YYYY-MM-DD`, as briefings are dated.
    static func today() -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: Date())
    }

    /// Says once that today's briefing is ready, or why there is none (see `BriefingNotices`); returns
    /// the notification it posted.
    @MainActor @discardableResult
    static func announceBriefing(graph: WallabyGraph, settings: AppSettings) async -> UNNotificationRequest? {
        // Kept offline for the Continue listening widget, which says how today's briefing is doing.
        let latest = try? await graph.library.latestBriefing()
        graph.widgetFeed.refresh()
        guard settings.briefingNotifications, let briefing = latest else { return nil }
        let date = Self.today()
        let found = BriefingNotices.shared.of(briefing: briefing, today: date, notified: settings.notifiedBriefing)
        // Settled without a notice (nothing new today) counts as handled too, so the next checks rest.
        if found != nil || BriefingNotices.shared.settled(briefing: briefing, today: date) { settings.notifiedBriefing = briefing.id }
        guard let notice = found else { return nil }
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
