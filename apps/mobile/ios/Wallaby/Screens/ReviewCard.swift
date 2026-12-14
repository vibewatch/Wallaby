import SwiftUI
import WallabyCore

/// "Today's review": a few old highlights to mark remembered, or to see again soon.
struct ReviewCard: View {
    let items: [ReviewItem]
    let onOpen: (ReviewItem) -> Void
    let onAnswer: (ReviewItem, ReviewResult) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("TODAY’S REVIEW").font(.caption.bold()).foregroundStyle(.secondary)
                Text("\(items.count) \(items.count == 1 ? "highlight" : "highlights") from your reading").font(.headline)
            }
            .accessibilityElement(children: .combine)
            ForEach(items, id: \.annotation.id) { item in
                Divider()
                VStack(alignment: .leading, spacing: 8) {
                    Button { onOpen(item) } label: {
                        HStack(alignment: .top, spacing: 10) {
                            RoundedRectangle(cornerRadius: 2).fill(Color.yellow).frame(width: 3)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.annotation.quote).font(.system(.body, design: .serif)).lineLimit(6).multilineTextAlignment(.leading)
                                if let note = item.annotation.note { Text(note).font(.callout).foregroundStyle(.secondary) }
                                Text([item.entry.title, item.entry.domain?.replacingOccurrences(of: "www.", with: "")].compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(Color.accentColor).lineLimit(1)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the article at the highlight")
                    HStack {
                        Spacer()
                        Button { onAnswer(item, .again) } label: { Label("See again", systemImage: "arrow.counterclockwise") }
                            .accessibilityLabel("See again soon")
                        Button { onAnswer(item, .remembered) } label: { Label("Remembered", systemImage: "checkmark") }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
        .padding()
        .background(RoundedRectangle(cornerRadius: 20).fill(Color(.secondarySystemBackground)))
    }
}
