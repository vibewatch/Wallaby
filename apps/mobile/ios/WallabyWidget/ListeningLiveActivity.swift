import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// What is being read, how far, play and pause, and the sleep timer, on the lock screen and in the
/// Dynamic Island. The button runs `ToggleListeningIntent` in the app, like the widget's.
struct ListeningLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ListeningAttributes.self) { context in
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.state.title).font(.headline).lineLimit(2)
                    details(context.state).font(.caption).foregroundStyle(.secondary)
                    ProgressView(value: context.state.progress).tint(.accentColor)
                }
                toggle(context.state).font(.title2)
            }
            .padding(16)
            .activityBackgroundTint(Color(.systemBackground).opacity(0.85))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "headphones").font(.title2).foregroundStyle(.tint)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    toggle(context.state).font(.title2)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(context.state.title).font(.headline).lineLimit(1)
                        details(context.state).font(.caption).foregroundStyle(.secondary)
                        ProgressView(value: context.state.progress)
                    }
                }
            } compactLeading: {
                Image(systemName: context.state.playing ? "waveform" : "pause.fill").foregroundStyle(.tint)
            } compactTrailing: {
                Text("\(Int(context.state.progress * 100))%").font(.caption2.monospacedDigit())
            } minimal: {
                Image(systemName: "headphones").foregroundStyle(.tint)
            }
        }
    }

    private func details(_ state: ListeningAttributes.ContentState) -> some View {
        HStack(spacing: 4) {
            if !state.site.isEmpty { Text(state.site) }
            if let ends = state.sleepEndsAt, ends > .now {
                Image(systemName: "moon.zzz")
                Text(timerInterval: Date.now...ends, countsDown: true).monospacedDigit()
            }
        }
    }

    private func toggle(_ state: ListeningAttributes.ContentState) -> some View {
        Button(intent: ToggleListeningIntent()) {
            Image(systemName: state.playing ? "pause.circle.fill" : "play.circle.fill")
        }
        .buttonStyle(.plain)
        .accessibilityLabel(state.playing ? "Pause" : "Play")
    }
}
