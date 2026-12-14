import SwiftUI
import UserNotifications
import WallabyCore

enum Route: Hashable {
    case entry(String, paragraph: Int? = nil)
    case queue
    case settings
    case feeds
}

/// The library and what opens from it, with the mini player along the bottom while listening.
struct MainView: View {
    let graph: WallabyGraph
    @Environment(AppModel.self) private var app
    @State private var path: [Route] = []

    var body: some View {
        @Bindable var app = app
        NavigationStack(path: $path) {
            LibraryScreen(graph: graph, path: $path)
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case let .entry(id, paragraph): ReaderScreen(graph: graph, entryId: id, startParagraph: paragraph, path: $path)
                    case .queue: QueueScreen(graph: graph)
                    case .settings: SettingsScreen(graph: graph)
                    case .feeds: FeedsScreen(graph: graph)
                    }
                }
        }
        .safeAreaInset(edge: .bottom) {
            if let listen = app.listen, listen.active, !readingPlayingArticle(listen) {
                MiniPlayer(state: listen, session: graph.listen) {
                    if let article = listen.track as? Track.Article { path.append(.entry(article.entryId)) } else { path.append(.queue) }
                }
            }
        }
        .onChange(of: app.requestedEntry, initial: true) { _, id in
            guard let id else { return }
            app.requestedEntry = nil
            path.append(.entry(id))
        }
    }

    private func readingPlayingArticle(_ listen: ListenState) -> Bool {
        guard case let .entry(id, _)? = path.last, let article = listen.track as? Track.Article else { return false }
        return article.entryId == id
    }
}

extension AppModel {
    /// Starts listening, asking once for notifications (the daily briefing) the first time.
    func play(_ track: Track, from: Int? = nil) {
        guard let graph else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        graph.listen.play(track: track, from: from.map { KotlinInt(int: Int32($0)) })
    }

    /// Today's briefing, from its notification or the library's card.
    func playBriefing() {
        guard let graph else { return }
        Task {
            guard let briefing = try? await graph.api.latestBriefing(), briefing.status == "ready", let artifact = briefing.artifactId else { return }
            play(Track.Overview(artifactId: artifact, title: "Today’s briefing", queueItemId: nil))
        }
    }
}
