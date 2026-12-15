import AppIntents
import SwiftUI
import WidgetKit

/// The Continue listening widget: what plays next and how far it was heard, a play and pause
/// button, what is left in the queue, and today's briefing. It shows what the app wrote into the
/// App Group and sends no requests.
@main
struct WallabyWidgets: WidgetBundle {
    var body: some Widget {
        ContinueListeningWidget()
        ListeningLiveActivity()
    }
}

struct ListenEntry: TimelineEntry {
    let date: Date
    let widget: ListenWidgetSnapshot
}

struct ListenProvider: TimelineProvider {
    func placeholder(in context: Context) -> ListenEntry {
        ListenEntry(date: .now, widget: ListenWidgetSnapshot(connected: true, title: "How tides work", detail: "example.com · 25% heard", progress: 0.25, playing: false, canPlay: true, queue: "2 more in your queue", briefing: nil))
    }

    func getSnapshot(in context: Context, completion: @escaping (ListenEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : ListenEntry(date: .now, widget: WidgetShared.load()))
    }

    /// The app reloads the timeline whenever what it shows changes.
    func getTimeline(in context: Context, completion: @escaping (Timeline<ListenEntry>) -> Void) {
        completion(Timeline(entries: [ListenEntry(date: .now, widget: WidgetShared.load())], policy: .never))
    }
}

struct ContinueListeningWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetShared.kind, provider: ListenProvider()) { entry in
            ContinueListeningView(widget: entry.widget)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Continue listening")
        .description("Carry on listening, see what is left in your queue, and whether today’s briefing is ready.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct ContinueListeningView: View {
    let widget: ListenWidgetSnapshot
    @Environment(\.widgetFamily) private var family
    @ScaledMetric(relativeTo: .title) private var playSize: CGFloat = 36

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Continue listening")
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(widget.title)
                        .font(.headline)
                        .lineLimit(family == .systemSmall ? 3 : 2)
                    if !widget.detail.isEmpty {
                        Text(widget.detail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                if widget.canPlay {
                    Button(intent: ToggleListeningIntent()) {
                        Image(systemName: widget.playing ? "pause.circle.fill" : "play.circle.fill")
                            .font(.system(size: playSize))
                            .accessibilityLabel(widget.playing ? "Pause" : "Play")
                    }
                    .buttonStyle(.plain)
                }
            }
            if widget.progress > 0 {
                ProgressView(value: widget.progress)
            }
            Spacer(minLength: 0)
            if widget.connected {
                if !widget.queue.isEmpty {
                    Text(widget.queue).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                if let briefing = widget.briefing, family != .systemSmall {
                    Text(briefing).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
    }
}
