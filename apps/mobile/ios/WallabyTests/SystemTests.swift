import CarPlay
import CoreSpotlight
import MediaPlayer
import UIKit
import UserNotifications
import XCTest
import WallabyCore
@testable import Wallaby

/// What the system shows and does for Wallaby outside its screens: Now Playing on the lock screen,
/// and the background refresh that keeps articles for offline.
@MainActor
final class SystemTests: XCTestCase {
    private func state(_ status: NarrationStatus, paragraph: Int32 = 2, speed: Float = 1.5) -> ListenState {
        let narration = NarrationState(
            status: status, paragraph: paragraph, paragraphCount: 5, text: "The moon pulls on the oceans.",
            sentence: nil, voice: NarrationVoice.heart, speed: speed, message: nil, errorCode: nil,
            chineseVoice: NarrationVoice.entries.first { $0.language == "zh" }!, language: "en", download: nil
        )
        let track = Track.Article(entryId: "e1", title: "How tides work", site: "tides.example", imageUrl: nil, resumeParagraph: nil, queueItemId: nil)
        return ListenState(track: track, narration: narration, queue: [], sleep: SleepTimer.Off.shared, sleepEndsAt: nil, notice: nil, skipped: [])
    }

    func testNowPlayingShowsTheArticleParagraphAndSpeed() throws {
        let nowPlaying = NowPlaying(app: AppModel.shared)
        let center = MPNowPlayingInfoCenter.default()

        nowPlaying.update(state(.playing))
        let info = try XCTUnwrap(center.nowPlayingInfo)
        XCTAssertEqual(info[MPMediaItemPropertyTitle] as? String, "How tides work")
        XCTAssertEqual(info[MPMediaItemPropertyArtist] as? String, "tides.example · Paragraph 3 of 5")
        XCTAssertEqual(info[MPNowPlayingInfoPropertyPlaybackRate] as? Double, 1.5)
        XCTAssertEqual(info[MPNowPlayingInfoPropertyChapterNumber] as? Int, 2)
        XCTAssertEqual(info[MPNowPlayingInfoPropertyChapterCount] as? Int, 5)
        XCTAssertEqual(center.playbackState, .playing)

        nowPlaying.update(state(.paused))
        // The system drops a rate of 0 from the info it keeps; either way, the track doesn't advance.
        let pausedInfo = try XCTUnwrap(center.nowPlayingInfo, "A paused track stays on the lock screen")
        XCTAssertEqual(pausedInfo[MPNowPlayingInfoPropertyPlaybackRate] as? Double ?? 0, 0, "A paused track does not advance")
        XCTAssertEqual(center.playbackState, .paused)

        nowPlaying.update(state(.idle))
        XCTAssertNil(center.nowPlayingInfo, "Nothing shows on the lock screen once listening stops")
        XCTAssertEqual(center.playbackState, .stopped)
    }

    /// Needs the seeded test instance (see LiveServerTests); skipped without it.
    func testSpotlightIndexesKeptArticlesWithTheirTextAndHighlights() {
        let article = SearchableArticle(id: "e1", title: "Why bees dance", site: "example.com", text: "Bees dance to show where flowers are.", highlights: ["show where flowers are — remember this"], tags: ["bees"])
        let item = Spotlight.item(article)
        XCTAssertEqual(item.uniqueIdentifier, "e1")
        XCTAssertEqual(item.domainIdentifier, Spotlight.domain)
        XCTAssertEqual(item.attributeSet.title, "Why bees dance")
        XCTAssertEqual(item.attributeSet.contentDescription, "example.com · Bees dance to show where flowers are.")
        XCTAssertTrue(item.attributeSet.textContent?.contains("remember this") == true)
        XCTAssertEqual(item.attributeSet.keywords?.first, "bees")

        let opened = NSUserActivity(activityType: CSSearchableItemActionType)
        opened.userInfo = [CSSearchableItemActivityIdentifier: "e1"]
        XCTAssertEqual(Spotlight.entryId(of: opened), "e1")
        XCTAssertNil(Spotlight.entryId(of: NSUserActivity(activityType: "other")))
    }

    func testCarPlayListsTheBriefingAndQueueAndPlaysWhatIsChosen() {
        let ready = Briefing(id: "b1", date: "2026-12-14", status: "ready", reason: nil, minutes: 9, notebookId: nil, artifactId: "a1", entries: [], createdAt: "")
        XCTAssertEqual(CarPlayLists.briefingItems(ready).map(\.track.title), ["Today’s briefing"])
        let making = Briefing(id: "b1", date: "2026-12-14", status: "pending", reason: nil, minutes: 0, notebookId: nil, artifactId: nil, entries: [], createdAt: "")
        XCTAssertTrue(CarPlayLists.briefingItems(making).isEmpty)

        var played: Track?
        let article = Track.Article(entryId: "e1", title: "Why bees dance", site: "example.com", imageUrl: nil, resumeParagraph: nil, queueItemId: nil)
        let list = CarPlayLists.queue([CarPlayLists.Playable(article)]) { played = $0 }
        XCTAssertEqual(list.title, "Listen queue")
        let row = list.sections[0].items[0] as! CPListItem
        XCTAssertEqual(row.text, "Why bees dance")
        XCTAssertEqual(row.detailText, "example.com")
        let done = expectation(description: "the row says it was handled")
        row.handler?(row) { done.fulfill() }
        wait(for: [done], timeout: 1)
        XCTAssertEqual((played as? Track.Article)?.entryId, "e1")
        XCTAssertEqual(CarPlayLists.unread([]).emptyViewTitleVariants, ["Nothing unread."])
    }

    func testTheLiveActivityShowsTheArticleProgressAndSleepTimer() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let playing = LiveListening.state(of: state(.playing, paragraph: 2), uptime: 100, now: now)
        XCTAssertEqual(playing, ListeningAttributes.ContentState(title: "How tides work", site: "tides.example", progress: 0.4, playing: true, sleepEndsAt: nil))
        XCTAssertEqual(LiveListening.state(of: state(.paused), uptime: 100, now: now)?.playing, false)
        XCTAssertNil(LiveListening.state(of: state(.idle), uptime: 100, now: now))
        XCTAssertNil(LiveListening.state(of: state(.finished), uptime: 100, now: now))

        // The sleep timer ends on the session's clock (uptime): ten minutes from now.
        let base = state(.playing)
        let sleeping = ListenState(track: base.track, narration: base.narration, queue: [], sleep: SleepTimer.Off.shared, sleepEndsAt: KotlinLong(value: 700_000), notice: nil, skipped: [])
        XCTAssertEqual(LiveListening.state(of: sleeping, uptime: 100, now: now)?.sleepEndsAt, now.addingTimeInterval(600))
    }

    func testTextScanReadsAPhotographedPage() async throws {
        // A page as the camera might see it: dark text on paper, a word broken across lines.
        let size = CGSize(width: 1200, height: 500)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let page = UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor(red: 0.98, green: 0.96, blue: 0.93, alpha: 1).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let ink: [NSAttributedString.Key: Any] = [.font: UIFont(name: "Georgia", size: 56) ?? .systemFont(ofSize: 56), .foregroundColor: UIColor(white: 0.12, alpha: 1)]
            for (line, text) in ["The sea has always chal-", "lenged the minds and", "imaginations of men."].enumerated() {
                (text as NSString).draw(at: CGPoint(x: 60, y: 80 + CGFloat(line) * 110), withAttributes: ink)
            }
        }
        let read = try await TextScan.read(page)
        XCTAssertTrue(read.contains("sea has always") && read.contains("imaginations of men"), read)
        XCTAssertLessThan(try XCTUnwrap(read.range(of: "sea has always")).lowerBound, try XCTUnwrap(read.range(of: "imaginations")).lowerBound, "top to bottom")
    }

    /// The background check finds today's briefing, seeded as skipped since the instance has no Studio,
    /// and says why: once for that briefing, and not at all with the notification turned off.
    func testBackgroundRefreshAnnouncesWhyThereIsNoBriefingToday() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_E2E_URL"], let token = environment["WALLABY_E2E_TOKEN"] else {
            throw XCTSkip("No test instance: set TEST_RUNNER_WALLABY_E2E_URL and TEST_RUNNER_WALLABY_E2E_TOKEN")
        }
        let app = AppModel.shared
        app.connect(Connection(baseUrl: address, token: token, account: nil))
        defer { app.disconnect() }
        let graph = try XCTUnwrap(app.graph)
        let briefing = try await graph.api.latestBriefing()
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        guard briefing?.date == formatter.string(from: Date()) else { throw XCTSkip("The seeded briefing is for another day here") }
        let settings = app.settings
        settings.notifiedBriefing = nil
        defer { settings.briefingNotifications = true; settings.notifiedBriefing = nil }

        settings.briefingNotifications = false
        let off = await BackgroundRefresh.announceBriefing(graph: graph, settings: settings)
        XCTAssertNil(off, "Nothing is posted with the notification turned off")

        settings.briefingNotifications = true
        let announced = await BackgroundRefresh.announceBriefing(graph: graph, settings: settings)
        let request = try XCTUnwrap(announced, "The briefing is announced")
        XCTAssertEqual(request.content.title, "No briefing today")
        XCTAssertEqual(request.content.body, "Studio isn’t set up on your Wallaby instance.")
        XCTAssertEqual(request.content.userInfo["briefing"] as? Bool, false, "Tapping it opens the app without playing")
        XCTAssertNil(request.trigger, "It shows at once")
        let again = await BackgroundRefresh.announceBriefing(graph: graph, settings: settings)
        XCTAssertNil(again, "Each briefing is announced once")
    }

    /// The widget's play button, run as the system runs it, in the app: it starts what is up next in
    /// the queue through the app's listening session, and pauses it when tapped again.
    func testTheWidgetsPlayButtonStartsAndPausesWhatIsUpNext() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_E2E_URL"], let token = environment["WALLABY_E2E_TOKEN"] else {
            throw XCTSkip("No test instance: set TEST_RUNNER_WALLABY_E2E_URL and TEST_RUNNER_WALLABY_E2E_TOKEN")
        }
        let app = AppModel.shared
        app.connect(Connection(baseUrl: address, token: token, account: nil))
        defer { app.disconnect() }
        let graph = try XCTUnwrap(app.graph)
        let listed = try await graph.api.entries(view: .unread, query: "", page: 1, perPage: 30, tag: nil, site: nil, order: .newest, length: nil).items
        let bread = try XCTUnwrap(listed.first { $0.title == "A short history of bread" })
        let queue = try await graph.library.enqueue(entry: bread, next: true)
        graph.listen.setQueue(items: queue)
        defer {
            graph.listen.stop()
            if let added = queue.first(where: { $0.entry?.id == bread.id }) {
                Task { @MainActor in _ = try? await graph.library.dequeue(item: added) }
            }
        }

        // Up next is the last article heard if unfinished (an earlier test may have left one), otherwise bread.
        let expected = try XCTUnwrap(ListenWidgets.shared.upNext(last: graph.store.lastListen(), queue: queue)?.track.key)
        _ = try await ToggleListeningIntent().perform()
        try await waitUntil("what is up next starts") {
            let state = graph.listen.state
            return state.track?.key == expected && [NarrationStatus.preparing, NarrationStatus.playing].contains(state.narration.status)
        }
        _ = try await ToggleListeningIntent().perform()
        try await waitUntil("it pauses") { graph.listen.state.narration.status == .paused }
    }

    private func waitUntil(_ what: String, timeout: TimeInterval = 60, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { XCTFail("Timed out waiting until \(what)"); return }
            try await Task.sleep(for: .milliseconds(200))
        }
    }

    func testBackgroundRefreshKeepsTheLibraryForOffline() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_E2E_URL"], let token = environment["WALLABY_E2E_TOKEN"] else {
            throw XCTSkip("No test instance: set TEST_RUNNER_WALLABY_E2E_URL and TEST_RUNNER_WALLABY_E2E_TOKEN")
        }
        let app = AppModel.shared
        app.connect(Connection(baseUrl: address, token: token, account: nil))
        defer { app.disconnect() }
        app.settings.offlineEnabled = true
        let graph = try XCTUnwrap(app.graph)
        let ids = try await graph.api.entries(view: .unread, query: "", page: 1, perPage: 30, tag: nil, site: nil, order: .newest, length: nil).items.map(\.id)
        XCTAssertEqual(ids.count, 3)
        XCTAssertFalse(ids.contains { graph.library.isOffline(id: $0) }, "Nothing is kept before the refresh")

        await BackgroundRefresh.refresh()
        await BackgroundRefresh.keepOffline()

        for id in ids { XCTAssertTrue(graph.library.isOffline(id: id), "\(id) is kept for offline") }
        // Plans are kept under the voice preference they were asked for: the English voice, then the Chinese one.
        let voice = NarrationVoice.Companion.shared.preference(id: app.settings.voice)
        XCTAssertNotNil(graph.store.plan(entryId: ids[0], voice: voice), "Its speech plan is kept too, so it can be heard offline")
    }
}
