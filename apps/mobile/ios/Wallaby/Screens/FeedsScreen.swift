import SwiftUI
import WallabyCore

/// The sites the reader follows by RSS or Atom, with the last check's error, to unfollow. Following
/// is done from the share sheet; importing OPML stays on the web.
struct FeedsScreen: View {
    let graph: WallabyGraph
    @State private var feeds: [Feed]?
    @State private var error: String?
    @State private var confirm: Feed?

    var body: some View {
        List {
            if let error {
                EmptyStateView(icon: "icloud.slash", title: "Couldn’t load your subscriptions", message: error)
            } else if let feeds {
                if feeds.isEmpty {
                    EmptyStateView(icon: "dot.radiowaves.up.forward", title: "No subscriptions yet", message: "Share a page from a blog or news site to Wallaby and choose Follow this site. New posts then arrive in your library.")
                }
                ForEach(feeds, id: \.id) { feed in
                    VStack(alignment: .leading, spacing: 4) {
                        Label(feed.displayTitle, systemImage: "dot.radiowaves.up.forward").lineLimit(1)
                        if let problem = feed.error {
                            Text("Last check failed: \(problem)").font(.caption).foregroundStyle(.red).lineLimit(2)
                        } else {
                            Text(feed.siteUrl ?? feed.url).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    .swipeActions {
                        Button(role: .destructive) { confirm = feed } label: { Label("Unfollow", systemImage: "trash") }
                    }
                    .contextMenu {
                        Button(role: .destructive) { confirm = feed } label: { Label("Unfollow", systemImage: "trash") }
                    }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Subscriptions")
        .confirmationDialog("Unfollow \(confirm?.displayTitle ?? "")?", isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), titleVisibility: .visible) {
            Button("Unfollow", role: .destructive) { if let confirm { unfollow(confirm) } }
        } message: {
            Text("New posts stop arriving. Articles already saved stay in your library.")
        }
        .task {
            do { feeds = try await graph.api.feeds() } catch { self.error = error.message }
        }
    }

    private func unfollow(_ feed: Feed) {
        Task {
            do {
                try await graph.api.unsubscribe(id: feed.id)
                feeds?.removeAll { $0.id == feed.id }
            } catch {
                self.error = error.message
            }
        }
    }
}
