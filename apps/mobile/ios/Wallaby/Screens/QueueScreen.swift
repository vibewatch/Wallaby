import SwiftUI
import UserNotifications
import WallabyCore

/// The listen queue, shared with the web app: play it, reorder it, add unread articles.
struct QueueScreen: View {
    let graph: WallabyGraph
    @Environment(AppModel.self) private var app
    @State private var confirmClear = false
    @State private var notice: String?
    @State private var busy = false

    private var queue: [QueueItem] { app.listen?.queue ?? [] }

    var body: some View {
        List {
            if queue.isEmpty {
                EmptyStateView(icon: "list.bullet.below.rectangle", title: "Nothing queued",
                               message: "Long-press an article and choose Add to listen queue, or add your unread articles, and they play one after another.",
                               action: "Add unread articles") { addUnread() }
                    .listRowSeparator(.hidden)
            } else {
                Button { app.graph?.listen.playQueue(item: nil) } label: { Label("Play all", systemImage: "play.fill") }
                ForEach(queue, id: \.id) { item in
                    Button {
                        PlaybackStarter.request()
                        graph.listen.playQueue(item: item)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(title(item)).lineLimit(2)
                                Text(subtitle(item)).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if app.listen?.track?.queueItemId == item.id { Image(systemName: "speaker.wave.2.fill").accessibilityLabel("Playing") }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Plays from here")
                }
                .onMove(perform: move)
                .onDelete(perform: remove)
            }
        }
        .navigationTitle("Listen queue")
        .toolbar {
            if !queue.isEmpty {
                ToolbarItem(placement: .topBarTrailing) { EditButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button { addUnread() } label: { Label("Add unread articles", systemImage: "text.badge.plus") }
                        Button(role: .destructive) { confirmClear = true } label: { Label("Clear the queue", systemImage: "trash") }
                    } label: { Label("More", systemImage: "ellipsis.circle") }
                }
            }
        }
        .confirmationDialog("Clear the listen queue?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Clear", role: .destructive) { change { try await graph.api.clearQueue(); return [] } }
        }
        .overlay(alignment: .bottom) {
            if let notice {
                Text(notice).padding(12).background(Capsule().fill(.regularMaterial)).padding(.bottom, 24)
                    .task(id: notice) { try? await Task.sleep(for: .seconds(3)); self.notice = nil }
            }
        }
        .disabled(busy)
        .refreshable { try? await graph.listen.refreshQueue() }
        .task { try? await graph.listen.refreshQueue() }
    }

    private func title(_ item: QueueItem) -> String {
        item.entry?.displayTitle ?? item.artifact?.title ?? "Audio overview"
    }

    private func subtitle(_ item: QueueItem) -> String {
        if let entry = item.entry { return [entry.site, entry.readingLabel].compactMap { $0 }.joined(separator: " · ") }
        return "Audio overview"
    }

    private func change(_ update: @escaping () async throws -> [QueueItem]) {
        busy = true
        Task {
            defer { busy = false }
            do { graph.listen.setQueue(items: try await update()) } catch { notice = error.message }
        }
    }

    private func addUnread() {
        change {
            let result = try await graph.api.enqueueUnread(tag: nil, limit: 20)
            let added = result.first?.intValue ?? 0
            notice = added == 0 ? "No unread articles to add" : "Added \(added) articles"
            return result.second as? [QueueItem] ?? []
        }
    }

    private func move(from source: IndexSet, to destination: Int) {
        guard let from = source.first else { return }
        let item = queue[from]
        let index = destination > from ? destination - 1 : destination
        change { try await graph.api.moveQueueItem(id: item.id, index: Int32(index)) }
    }

    private func remove(at offsets: IndexSet) {
        let items = offsets.map { queue[$0] }
        change {
            var latest = queue
            for item in items { latest = try await graph.library.dequeue(item: item) }
            return latest
        }
    }
}

/// Asks once for notifications before the first listen, for the daily briefing.
enum PlaybackStarter {
    static func request() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }
}
