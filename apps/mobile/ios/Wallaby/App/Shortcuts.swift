import AppIntents
import UIKit
import WallabyCore

/// Wallaby in Siri, Shortcuts, Spotlight and the Action button: listening, highlighting what is being
/// read (handy with AirPods: "Highlight this in Wallaby"), and saving a link. The phrases work without
/// setting anything up.
struct WallabyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ContinueListeningIntent(), phrases: ["Continue listening in \(.applicationName)", "Play my \(.applicationName) queue"], shortTitle: "Continue listening", systemImageName: "headphones")
        AppShortcut(intent: HighlightListeningIntent(), phrases: ["Highlight this in \(.applicationName)", "Highlight what \(.applicationName) is reading"], shortTitle: "Highlight sentence", systemImageName: "highlighter")
        AppShortcut(intent: PlayBriefingIntent(), phrases: ["Play today's briefing in \(.applicationName)", "Play my \(.applicationName) briefing"], shortTitle: "Today's briefing", systemImageName: "sun.max")
        AppShortcut(intent: SaveLinkIntent(), phrases: ["Save a link to \(.applicationName)", "Save the copied link to \(.applicationName)"], shortTitle: "Save link", systemImageName: "tray.and.arrow.down")
        AppShortcut(intent: AddPassageIntent(), phrases: ["Add a book passage to \(.applicationName)", "Scan a page into \(.applicationName)"], shortTitle: "Book passage", systemImageName: "camera.viewfinder")
    }
}

/// Resumes, or plays what is up next; already playing, it carries on.
struct ContinueListeningIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Continue listening"
    static let description = IntentDescription("Resumes the article you were listening to, or plays what is up next in your queue.")

    @MainActor
    func perform() async throws -> some IntentResult {
        let app = AppModel.shared
        guard let graph = app.graph else { throw WallabyIntentError.notConnected }
        let status = graph.listen.state.narration.status
        if status != .playing && status != .preparing { app.toggleFromWidget() }
        return .result()
    }
}

struct PlayBriefingIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Play today's briefing"
    static let description = IntentDescription("Plays today's audio briefing of your recent saves, when it is ready.")

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let graph = AppModel.shared.graph else { throw WallabyIntentError.notConnected }
        guard let briefing = try? await graph.library.latestBriefing(), briefing.status == "ready", let artifact = briefing.artifactId else {
            return .result(dialog: "Today's briefing isn't ready yet.")
        }
        AppModel.shared.play(Track.Overview(artifactId: artifact, title: "Today’s briefing", queueItemId: nil))
        return .result(dialog: "Playing today's briefing.")
    }
}

/// Opens the form for a passage from a paper book, ready to photograph the page.
struct AddPassageIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a book passage"
    static let description = IntentDescription("Opens Wallaby to photograph a page of a book and keep a passage from it.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        guard AppModel.shared.graph != nil else { throw WallabyIntentError.notConnected }
        AppModel.shared.requestedPassage = true
        return .result()
    }
}

/// Keeps the sentence being read aloud as a highlight, without looking at the phone.
struct HighlightListeningIntent: AppIntent {
    static let title: LocalizedStringResource = "Highlight sentence"
    static let description = IntentDescription("Saves the sentence Wallaby is reading aloud as a highlight on the article.")

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let quote = try await AppModel.shared.highlightListening() else {
            return .result(dialog: "Wallaby isn't reading an article right now.")
        }
        // With App Lock on, Siri doesn't read the article's words to whoever holds the phone.
        return .result(dialog: AppModel.shared.settings.appLock ? "Highlighted." : "Highlighted: \(quote)")
    }
}

struct SaveLinkIntent: AppIntent {
    static let title: LocalizedStringResource = "Save link"
    static let description = IntentDescription("Saves a link to your Wallaby library; without one, the link you copied.")

    @Parameter(title: "Link")
    var url: URL?

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let graph = AppModel.shared.graph else { throw WallabyIntentError.notConnected }
        // With App Lock on, the shortcut neither reads the pasteboard nor says what was saved: it may
        // be run by someone else holding the phone.
        let locked = AppModel.shared.settings.appLock
        if locked && url == nil { return .result(dialog: "Open Wallaby to save the link you copied.") }
        guard let link = url ?? UIPasteboard.general.url ?? UIPasteboard.general.string.flatMap(URL.init(string:)), link.scheme == "https" || link.scheme == "http" else {
            return .result(dialog: "There's no link to save.")
        }
        guard let saved = try await graph.library.save(url: link.absoluteString, tags: []) else {
            return .result(dialog: "Saved on this phone. It goes to your library when you're back online.")
        }
        if locked { return .result(dialog: "Saved to Wallaby.") }
        return .result(dialog: saved.created ? "Saved “\(saved.entry.displayTitle)”." : "“\(saved.entry.displayTitle)” is already in your library.")
    }
}

enum WallabyIntentError: Error, CustomLocalizedStringResourceConvertible {
    case notConnected

    var localizedStringResource: LocalizedStringResource { "Open Wallaby and connect to your instance first." }
}

extension AppModel {
    /// Keeps the sentence being read as a highlight; its words, or nil when no article is being read.
    @MainActor
    func highlightListening() async throws -> String? {
        guard let graph else { throw WallabyIntentError.notConnected }
        let highlight = try await graph.library.highlightListening(state: graph.listen.state)
        if highlight != nil { UINotificationFeedbackGenerator().notificationOccurred(.success) }
        return highlight?.quote
    }
}
