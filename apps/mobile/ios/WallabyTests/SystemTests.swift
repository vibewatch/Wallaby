import CoreSpotlight
import MediaPlayer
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
            sentence: nil, word: nil, voice: NarrationVoice.heart, speed: speed, message: nil, errorCode: nil,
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

    func testBackgroundRefreshKeepsTheLibraryForOffline() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_E2E_URL"], let token = environment["WALLABY_E2E_TOKEN"] else {
            throw XCTSkip("No test instance: set TEST_RUNNER_WALLABY_E2E_URL and TEST_RUNNER_WALLABY_E2E_TOKEN")
        }
        let app = AppModel.shared
        app.connect(Connection(baseUrl: address, token: token))
        defer { app.disconnect() }
        app.settings.offlineEnabled = true
        let graph = try XCTUnwrap(app.graph)
        let ids = try await graph.api.entries(view: .unread, query: "", page: 1, perPage: 30, tag: nil, site: nil).items.map(\.id)
        XCTAssertEqual(ids.count, 3)
        XCTAssertFalse(ids.contains { graph.library.isOffline(id: $0) }, "Nothing is kept before the refresh")

        await BackgroundRefresh.refresh()

        for id in ids { XCTAssertTrue(graph.library.isOffline(id: id), "\(id) is kept for offline") }
        // Plans are kept under the voice preference they were asked for: the English voice, then the Chinese one.
        let voice = NarrationVoice.Companion.shared.preference(id: app.settings.voice)
        XCTAssertNotNil(graph.store.plan(entryId: ids[0], voice: voice), "Its speech plan is kept too, so it can be heard offline")
    }
}
