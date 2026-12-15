import SwiftUI
import WallabyCore

/// What the narration is doing, in words, for the panel and for VoiceOver.
func statusLine(_ state: NarrationState) -> String {
    switch state.status {
    case .preparing:
        if let download = state.download { return "Downloading the Chinese voice (one time)… \(Int(download.floatValue * 100))%" }
        return "Preparing the voice…"
    case .failed: return state.message ?? "The voice stopped."
    case .finished: return "Finished"
    default: return state.paragraphCount > 0 ? "Paragraph \(state.paragraph + 1) of \(state.paragraphCount)" : "Natural voice"
    }
}

private func sleepLabel(_ timer: SleepTimer) -> String {
    if let minutes = timer as? SleepTimer.Minutes { return String(localized: "\(Int(minutes.minutes)) minutes") }
    if timer is SleepTimer.EndOfParagraph { return "End of paragraph" }
    if timer is SleepTimer.EndOfArticle { return "End of article" }
    return "Off"
}

/// The full listening controls, under the article being read aloud.
struct ListenPanel: View {
    let state: ListenState
    let session: ListenSession
    var onFollow: (() -> Void)?
    @Environment(AppModel.self) private var app
    @ScaledMetric(relativeTo: .largeTitle) private var playSize: CGFloat = 52

    private var narration: NarrationState { state.narration }
    private var playing: Bool { narration.status == .playing || narration.status == .preparing }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(statusLine(narration))
                    .font(.subheadline)
                    .foregroundStyle(narration.status == .failed ? .red : .secondary)
                    .accessibilityAddTraits(.updatesFrequently)
                    .accessibilityIdentifier("listen-status")
                Spacer()
                if let onFollow {
                    Button(action: onFollow) { Image(systemName: "location.fill").frame(width: 44, height: 44) }
                        .accessibilityLabel("Follow the voice")
                }
                sleepMenu
                Button { session.stop() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                    .accessibilityLabel("Stop listening")
            }
            if !narration.text.isEmpty {
                SpokenText(text: narration.text, spoken: app.spoken)
            }
            if let notice = state.notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary)
            }
            HStack {
                Menu {
                    // The voices for the language being read (English or Chinese).
                    ForEach(NarrationVoice.entries.filter { $0.language == narration.language }, id: \.self) { voice in
                        Button { app.voiceChanged(voice) } label: {
                            if voice == narration.currentVoice { Label("\(voice.label) · \(voice.accent)", systemImage: "checkmark") } else { Text("\(voice.label) · \(voice.accent)") }
                        }
                    }
                } label: {
                    Label(narration.currentVoice.label, systemImage: "person.wave.2")
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .frame(minHeight: 44)
                }
                .accessibilityLabel("Voice: \(narration.currentVoice.label)")
                Spacer()
                Button { session.previousParagraph() } label: { Image(systemName: "backward.end.fill").frame(width: 44, height: 44) }
                    .accessibilityLabel("Previous paragraph")
                Button { session.toggle() } label: {
                    Image(systemName: playing ? "pause.circle.fill" : "play.circle.fill").font(.system(size: playSize))
                }
                .accessibilityLabel(playing ? "Pause" : "Play")
                Button { session.nextParagraph() } label: { Image(systemName: "forward.end.fill").frame(width: 44, height: 44) }
                    .accessibilityLabel("Next paragraph")
                if state.upNext != nil {
                    Button { session.skipTrack() } label: { Image(systemName: "forward.fill").frame(width: 44, height: 44) }
                        .accessibilityLabel("Skip to the next in the queue")
                }
                Spacer()
                Menu {
                    ForEach(NarratorKt.narrationSpeeds, id: \.self) { speed in
                        Button("\(speed.floatValue.formatted())×") { app.speedChanged(speed.floatValue) }
                    }
                } label: {
                    Text("\(narration.speed.formatted())×").font(.headline).frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("Speed \(narration.speed.formatted()) times")
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 28).fill(.regularMaterial))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    private var sleepMenu: some View {
        Menu {
            Button("Off") { session.setSleepTimer(timer: SleepTimer.Off.shared) }
            ForEach(SleepTimer.Companion.shared.choices, id: \.self) { timer in
                Button(sleepLabel(timer)) { session.setSleepTimer(timer: timer) }
            }
        } label: {
            if let remaining = session.sleepRemaining()?.int64Value {
                Text(Duration.milliseconds(remaining).formatted(.time(pattern: .minuteSecond))).font(.caption.monospacedDigit()).frame(minWidth: 44, minHeight: 44)
            } else {
                Image(systemName: state.sleep is SleepTimer.Off ? "moon" : "moon.fill").frame(width: 44, height: 44)
            }
        }
        .accessibilityLabel("Sleep timer: \(sleepLabel(state.sleep))")
    }

}

/// The paragraph being read, with the word being spoken marked: the only part of the panel that
/// reads [Spoken.word], so only it is drawn again as the voice moves from word to word.
private struct SpokenText: View {
    let text: String
    let spoken: Spoken
    @Environment(AppModel.self) private var app

    var body: some View {
        Text(attributed)
            .font(.system(.body, design: .serif))
            .lineLimit(3)
            .accessibilityHidden(true)
            // The voice follows each word only while a view like this one shows it.
            .onAppear { app.wordsShown(true) }
            .onDisappear { app.wordsShown(false) }
    }

    private var attributed: AttributedString {
        var marked = AttributedString(text)
        if let word = spoken.word, let range = Range(word.nsRange, in: text), let found = Range(range, in: marked) {
            marked[found].backgroundColor = Color.accentColor.opacity(0.3)
        }
        return marked
    }
}

/// The current track along the bottom of the other screens, while listening.
struct MiniPlayer: View {
    let state: ListenState
    let session: ListenSession
    let onOpen: () -> Void

    private var playing: Bool { state.narration.status == .playing || state.narration.status == .preparing }

    var body: some View {
        HStack(spacing: 12) {
            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(state.track?.title ?? "").font(.subheadline.bold()).lineLimit(1)
                    Text(statusLine(state.narration)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        .accessibilityIdentifier("mini-status")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens what is playing")
            Button { session.toggle() } label: {
                Image(systemName: playing ? "pause.fill" : "play.fill").font(.title2).frame(width: 44, height: 44)
            }
            .accessibilityLabel(playing ? "Pause" : "Play")
            Button { session.stop() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                .accessibilityLabel("Stop listening")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.bar)
        .overlay(alignment: .top) {
            if state.narration.paragraphCount > 0 {
                ProgressView(value: Double(state.narration.paragraph) / Double(state.narration.paragraphCount))
                    .accessibilityHidden(true)
            }
        }
    }
}
