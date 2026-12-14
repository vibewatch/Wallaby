import AppIntents

/// The widget's play and pause button. As an audio playback intent it runs in the app's process,
/// which plays through the same session as Now Playing and the lock screen.
struct ToggleListeningIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Play or pause listening"
    static let description = IntentDescription("Plays what is up next in Wallaby, or pauses it.")

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
        AppModel.shared.toggleFromWidget()
        #endif
        return .result()
    }
}
