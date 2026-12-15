import SwiftUI
import UserNotifications
import WallabyCore

enum Route: Hashable {
    case entry(String, paragraph: Int? = nil)
    case queue
    case settings
    case feeds
    case passage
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
                    // Once added, the book opens in place of the form.
                    case .passage: PassageScreen(graph: graph) { bookId in path.removeLast(); path.append(.entry(bookId)) }
                    }
                }
        }
        .safeAreaInset(edge: .bottom) { BottomBars(graph: graph, path: $path) }
        .onChange(of: app.requestedEntry, initial: true) { _, id in
            guard let id else { return }
            app.requestedEntry = nil
            path.append(.entry(id))
        }
        .onChange(of: app.requestedPassage, initial: true) { _, requested in
            guard requested else { return }
            app.requestedPassage = false
            if path.last != .passage { path.append(.passage) }
        }
    }

}

/// The copied-link offer and the mini player. Their own view, as the listening session changes with
/// every sentence: only these are drawn again then, not the navigation stack above them.
private struct BottomBars: View {
    let graph: WallabyGraph
    @Binding var path: [Route]
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: 8) {
            if app.copiedLinkOffered { CopiedLinkOffer() }
            if let listen = app.listen, listen.active, !readingPlayingArticle(listen) {
                MiniPlayer(state: listen, session: graph.listen) {
                    if let article = listen.track as? Track.Article { path.append(.entry(article.entryId)) } else { path.append(.queue) }
                }
            }
        }
    }

    private func readingPlayingArticle(_ listen: ListenState) -> Bool {
        guard case let .entry(id, _)? = path.last, let article = listen.track as? Track.Article else { return false }
        return article.entryId == id
    }
}

extension AppModel {
    /// Starts listening.
    func play(_ track: Track, from: Int? = nil) {
        guard let graph else { return }
        graph.listen.play(track: track, from: from.map { KotlinInt(int: Int32($0)) })
    }

    /// Today's briefing, from its notification or the library's card.
    func playBriefing() {
        guard let graph else { return }
        Task {
            guard let briefing = try? await graph.library.latestBriefing(), briefing.status == "ready", let artifact = briefing.artifactId else { return }
            play(Track.Overview(artifactId: artifact, title: "Today’s briefing", queueItemId: nil))
        }
    }
}

/// "Save the link you copied?" over the library: the paste button hands the link over without the
/// system asking, as the reader chose to paste it.
struct CopiedLinkOffer: View {
    @Environment(AppModel.self) private var app
    @State private var said: String?

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(said ?? "Save the link you copied?").font(.subheadline.weight(.semibold))
                if said == nil { Text("It isn't in your library yet.").font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            if said == nil {
                Button("Not now") { app.copiedLinkOffered = false }.buttonStyle(.borderless)
                PasteButton(payloadType: URL.self) { urls in
                    Task { @MainActor in
                        said = await app.saveCopied(urls)
                        app.copiedLinkOffered = true
                        try? await Task.sleep(for: .seconds(2))
                        app.copiedLinkOffered = false
                        said = nil
                    }
                }
                .labelStyle(.titleOnly)
                .buttonBorderShape(.capsule)
            }
        }
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        .padding(.horizontal, 12)
        .accessibilityIdentifier("copied-link")
    }
}
