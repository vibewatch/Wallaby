import SwiftUI
import WallabyCore

/// Saved articles by view, with search, paging, today's briefing, and actions on a long press.
struct LibraryScreen: View {
    let graph: WallabyGraph
    @Binding var path: [Route]
    @Environment(AppModel.self) private var app
    @State private var model: LibraryModel?
    @State private var state: LibraryState?
    @State private var watching: Watching?
    @State private var query = ""
    @State private var briefing: Briefing?
    @State private var adding = false
    @State private var newLink = ""
    @State private var confirmDisconnect = false
    @State private var notice: String?
    @State private var tagging: Entry?
    @State private var filtering = false
    @State private var asking = false
    @State private var review: [ReviewItem] = []

    var body: some View {
        List {
            if let state, state.offline {
                Label("Offline: showing articles kept on this phone.", systemImage: "icloud.slash")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            if let waiting = state?.waiting, !waiting.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Label(waiting.count == 1 ? "1 link saved on this phone, sent when you're back online" : "\(waiting.count) links saved on this phone, sent when you're back online", systemImage: "icloud.and.arrow.up")
                        .font(.callout.weight(.medium))
                    ForEach(waiting.prefix(3), id: \.self) { Text($0).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    if waiting.count > 3 { Text("and \(waiting.count - 3) more").font(.caption).foregroundStyle(.secondary) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("waiting-links")
            }
            if let state, query.isEmpty {
                RefineRow(order: state.order, length: state.length, onOrder: { model?.order(order: $0) }, onLength: { model?.filterLength(length: $0) })
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                    .listRowSeparator(.hidden)
            }
            if let reading = state?.reading, !reading.isEmpty {
                ContinueReadingRow(entries: reading) { path.append(.entry($0.id)) }
                    .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                    .listRowSeparator(.hidden)
            }
            if let briefing, state?.view == .unread, query.isEmpty {
                BriefingCard(briefing: briefing) { app.playBriefing() }
                    .listRowSeparator(.hidden)
            }
            if !review.isEmpty, state?.view == .unread, query.isEmpty, state?.tag == nil, state?.site == nil {
                ReviewCard(items: review) { item in
                    path.append(.entry(item.entry.id, paragraph: item.paragraph.map { Int(truncating: $0) }))
                } onAnswer: { item, result in
                    answer(item, result)
                }
                .listRowSeparator(.hidden)
            }
            if let state {
                ForEach(state.items, id: \.id) { entry in
                    NavigationLink(value: Route.entry(entry.id)) {
                        ArticleRow(entry: entry, baseUrl: graph.connection.baseUrl, offline: graph.library.isOffline(id: entry.id))
                    }
                    .contextMenu { actions(for: entry) }
                    .swipeActions(edge: .trailing) {
                        Button { change(entry, archived: !entry.archived) } label: {
                            Label(entry.archived ? "Unread" : "Archive", systemImage: entry.archived ? "tray.and.arrow.up" : "archivebox")
                        }
                        .tint(.green)
                    }
                    .swipeActions(edge: .leading) {
                        Button { enqueue(entry, next: false) } label: { Label("Queue", systemImage: "text.badge.plus") }
                            .tint(.indigo)
                    }
                    .onAppear { if entry.id == state.items.last?.id { model?.loadMore() } }
                }
                if state.loading && !state.refreshing {
                    HStack { Spacer(); ProgressView(); Spacer() }
                        .listRowSeparator(.hidden)
                }
                if let error = state.error, state.items.isEmpty {
                    EmptyStateView(icon: "exclamationmark.triangle", title: "Couldn’t load your library", message: error, action: "Try again") { model?.refresh() }
                } else if !state.loading && state.items.isEmpty, let length = state.length {
                    EmptyStateView(icon: "timer", title: "Nothing \(length.label.lowercased()) here", message: "Try another length, or show every one.", action: "Show every length") { model?.filterLength(length: nil) }
                } else if !state.loading && state.items.isEmpty, let site = state.site {
                    EmptyStateView(icon: "globe", title: "Nothing from \(site) here", message: "Try another view, or show every site.", action: "Show every site") { model?.filterSite(site: nil) }
                } else if !state.loading && state.items.isEmpty, let tag = state.tag {
                    EmptyStateView(icon: "tag", title: "Nothing tagged #\(tag.label) here", message: "Try another view, or show all articles.", action: "Show all articles") { model?.filter(tag: nil) }
                } else if !state.loading && state.items.isEmpty {
                    EmptyStateView(icon: "tray", title: query.isEmpty ? "Nothing here yet" : "No matches", message: query.isEmpty ? "Share a link to Wallaby from any app, or save one here." : "Try other words.")
                }
            }
        }
        .listStyle(.plain)
        .navigationTitle(state?.view.label ?? "Unread")
        // Inline: a large title would sit under the view picker's bar and show only as a blur.
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search your library")
        .onSubmit(of: .search) { model?.search(query: query) }
        .onChange(of: query) { _, now in if now.isEmpty { model?.search(query: "") } }
        .refreshable { model?.refresh() }
        .safeAreaInset(edge: .top) {
            Picker("View", selection: Binding(get: { state?.view ?? .unread }, set: { model?.select(view: $0) })) {
                ForEach(LibraryView.entries, id: \.self) { view in Text(view.label).tag(view) }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            .padding(.bottom, 4)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if state?.tag != nil || state?.site != nil {
                    HStack {
                        if let site = state?.site {
                            Button { model?.filterSite(site: nil) } label: {
                                Label(site, systemImage: "xmark").labelStyle(.titleAndIcon)
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .accessibilityLabel("Showing \(site). Show every site")
                        }
                        if let tag = state?.tag {
                            Button { model?.filter(tag: nil) } label: {
                                Label("#\(tag.label)", systemImage: "xmark").labelStyle(.titleAndIcon)
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .accessibilityLabel("Showing #\(tag.label). Show all articles")
                        }
                        Spacer()
                    }
                    .padding(.horizontal)
                    .padding(.bottom, 6)
                }
            }
            .background(.bar)
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarLeading) {
                Button { asking = true } label: { Label("Ask your library", systemImage: "sparkles") }
                Button { filtering = true } label: { Label("Filter by tag", systemImage: state?.tag == nil ? "tag" : "tag.fill") }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { path.append(.queue) } label: { Label("Listen queue", systemImage: "list.bullet.below.rectangle") }
                Button { adding = true } label: { Label("Save a link", systemImage: "plus") }
                Menu {
                    Button { path.append(.passage) } label: { Label("Add a book passage", systemImage: "camera.viewfinder") }
                    Button { path.append(.settings) } label: { Label("Settings", systemImage: "gearshape") }
                    Button(role: .destructive) { confirmDisconnect = true } label: { Label("Disconnect", systemImage: "rectangle.portrait.and.arrow.right") }
                } label: { Label("More", systemImage: "ellipsis.circle") }
            }
        }
        .alert("Save a link", isPresented: $adding) {
            TextField("https://", text: $newLink).keyboardType(.URL).textInputAutocapitalization(.never)
            Button("Save") { save(newLink) }
            Button("Cancel", role: .cancel) { newLink = "" }
        }
        .sheet(isPresented: Binding(get: { tagging != nil }, set: { if !$0 { tagging = nil } })) {
            if let entry = tagging {
                TagEditorSheet(graph: graph, title: entry.displayTitle, current: entry.tags) { tags in retag(entry, tags) }
            }
        }
        .sheet(isPresented: $asking) {
            LibraryAskSheet(graph: graph, tag: state?.tag?.label, offline: state?.offline ?? false) { source in
                asking = false
                path.append(.entry(source.entryId, paragraph: source.paragraph.map { Int(truncating: $0) }))
            }
        }
        .sheet(isPresented: $filtering) {
            TagFilterSheet(graph: graph, selected: state?.tag) { tag in model?.filter(tag: tag) }
        }
        .confirmationDialog("Disconnect from \(URL(string: graph.connection.baseUrl)?.host ?? "this instance")?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button("Disconnect", role: .destructive) { app.disconnect() }
        } message: {
            Text("The token and the articles kept on this phone are removed from it.")
        }
        .overlay(alignment: .bottom) {
            if let notice {
                Text(notice)
                    .padding(12)
                    .background(Capsule().fill(.regularMaterial))
                    .padding(.bottom, 12)
                    .task(id: notice) { try? await Task.sleep(for: .seconds(3)); self.notice = nil }
                    .accessibilityAddTraits(.isStaticText)
            }
        }
        .task {
            guard model == nil else { return }
            let settings = app.settings
            let created = graph.libraryModel(savedOrder: { settings.order(of: $0) }, saveOrder: { settings.setOrder($1, of: $0) })
            model = created
            app.libraryModel = created
            watching = graph.watchLibrary(model: created) { state = $0 }
            let latest = try? await graph.library.latestBriefing()
            graph.widgetFeed.refresh()
            briefing = latest.flatMap { $0.status == "ready" && $0.artifactId != nil ? $0 : nil }
        }
        .task(id: state?.offline) { review = (try? await graph.library.review().items) ?? review }
        .onDisappear { }
    }

    private func answer(_ item: ReviewItem, _ result: ReviewResult) {
        review.removeAll { $0.annotation.id == item.annotation.id }
        Task {
            do {
                try await graph.library.answerReview(item: item, result: result)
            } catch {
                review.insert(item, at: 0)
                notice = error.message
            }
        }
    }

    @ViewBuilder
    private func actions(for entry: Entry) -> some View {
        Button { app.play(Track.Article(entryId: entry.id, title: entry.displayTitle, site: entry.site, imageUrl: entry.previewImage, resumeParagraph: entry.listenParagraph, queueItemId: nil)) } label: {
            Label("Listen now", systemImage: "headphones")
        }
        Button { enqueue(entry, next: false) } label: { Label("Add to listen queue", systemImage: "text.badge.plus") }
        Button { enqueue(entry, next: true) } label: { Label("Play next", systemImage: "text.line.first.and.arrowtriangle.forward") }
        Button { change(entry, starred: !entry.starred) } label: { Label(entry.starred ? "Remove star" : "Star", systemImage: entry.starred ? "star.slash" : "star") }
        Button { change(entry, archived: !entry.archived) } label: { Label(entry.archived ? "Move to Unread" : "Archive", systemImage: "archivebox") }
        Button { tagging = entry } label: { Label(entry.tags.isEmpty ? "Add tags" : "Tags", systemImage: "tag") }
        if let domain = entry.domain {
            Button { model?.filterSite(site: domain) } label: { Label("More from \(domain.replacingOccurrences(of: "www.", with: ""))", systemImage: "globe") }
        }
        ShareLink(item: URL(string: entry.url) ?? URL(string: "about:blank")!) { Label("Share", systemImage: "square.and.arrow.up") }
    }

    private func retag(_ entry: Entry, _ tags: [String]) {
        Task {
            do {
                let updated = try await graph.library.setTags(entry: entry, tags: tags)
                model?.replace(entry: updated)
                notice = updated.tags.isEmpty ? "Tags removed" : "Tagged " + updated.tags.map { "#\($0)" }.joined(separator: " ")
            } catch {
                notice = error.message
            }
        }
    }

    private func change(_ entry: Entry, archived: Bool? = nil, starred: Bool? = nil) {
        Task {
            do {
                let updated = try await graph.library.update(entry: entry, archived: archived.map { KotlinBoolean(bool: $0) }, starred: starred.map { KotlinBoolean(bool: $0) }, tags: nil)
                if archived != nil { model?.remove(id: entry.id) } else { model?.replace(entry: updated) }
                notice = archived == true ? "Archived" : archived == false ? "Moved to Unread" : (starred == true ? "Starred" : "Star removed")
            } catch {
                notice = error.message
            }
        }
    }

    private func enqueue(_ entry: Entry, next: Bool) {
        Task {
            do {
                let queue = try await graph.library.enqueue(entry: entry, next: next)
                graph.listen.setQueue(items: queue)
                notice = next ? "Plays next" : "Added to the listen queue"
            } catch {
                notice = error.message
            }
        }
    }

    private func save(_ link: String) {
        newLink = ""
        guard let url = WallabyCore.AddressesKt.sharedLink(text: link) else { notice = "That isn’t a web address."; return }
        Task {
            do {
                let saved = try await graph.library.save(url: url, tags: [])
                model?.refresh()
                notice = saved == nil ? "Saved on this phone: it goes to your library when you're back online." : "Saved"
            } catch {
                notice = error.message
            }
        }
    }
}

struct ArticleRow: View {
    let entry: Entry
    let baseUrl: String
    let offline: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    SiteMark(site: entry.site)
                    Text(entry.site).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    if let label = entry.readingLabel { Text("· \(label)").font(.caption).foregroundStyle(.secondary) }
                    if entry.starred { Image(systemName: "star.fill").font(.caption).foregroundStyle(.yellow).accessibilityLabel("Starred") }
                    if offline { Image(systemName: "arrow.down.circle.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Saved for offline") }
                }
                Text(entry.displayTitle).font(.system(.headline, design: .serif)).lineLimit(3)
                if let summary = entry.summary, !summary.isEmpty {
                    Text(summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
                if entry.readingProgress > 0.02 && entry.readingProgress < 0.98 {
                    ProgressView(value: entry.readingProgress)
                        .accessibilityLabel("Read \(Int(entry.readingProgress * 100)) percent")
                }
            }
            Spacer(minLength: 0)
            if let url = ImageAddress.url(base: baseUrl, image: entry.previewImage) {
                AsyncImage(url: url) { image in image.resizable().scaledToFill() } placeholder: { Color(.secondarySystemBackground) }
                    .frame(width: 72, height: 72)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

struct BriefingCard: View {
    let briefing: Briefing
    let onPlay: () -> Void

    var body: some View {
        Button(action: onPlay) {
            HStack(spacing: 16) {
                Image(systemName: "play.circle.fill").font(.system(size: 44)).foregroundStyle(Color.accentColor)
                VStack(alignment: .leading, spacing: 4) {
                    Text("TODAY’S BRIEFING").font(.caption.bold()).foregroundStyle(.secondary)
                    Text("\(briefing.minutes) min on \(briefing.entries.count) recent saves").font(.headline)
                }
                Spacer()
            }
            .padding()
            .background(RoundedRectangle(cornerRadius: 20).fill(Color.accentColor.opacity(0.12)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Play today’s briefing, \(briefing.minutes) minutes")
    }
}

/// Articles started and not finished, on any device: one tap goes back to where they were left.
private struct ContinueReadingRow: View {
    let entries: [Entry]
    let open: (Entry) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Continue reading").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(entries, id: \.id) { entry in
                        Button { open(entry) } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(entry.displayTitle).font(.subheadline.weight(.semibold)).lineLimit(2, reservesSpace: true).multilineTextAlignment(.leading)
                                if let domain = entry.domain { Text(domain).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                                ProgressView(value: entry.readingProgress)
                            }
                            .padding(12)
                            .frame(width: 220, alignment: .leading)
                            .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemBackground)))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Continue \(entry.displayTitle), \(Int(entry.readingProgress * 100)) percent read")
                    }
                }
                .padding(.horizontal)
            }
        }
        .accessibilityIdentifier("continue-reading")
    }
}

/// The list's order, and reading-time chips: something short for five minutes, or a long read.
private struct RefineRow: View {
    let order: LibraryOrder
    let length: ReadingLength?
    let onOrder: (LibraryOrder) -> Void
    let onLength: (ReadingLength?) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Menu {
                    ForEach(LibraryOrder.entries, id: \.self) { choice in
                        Button { onOrder(choice) } label: {
                            if choice == order { Label(choice.label, systemImage: "checkmark") } else { Text(choice.label) }
                        }
                    }
                } label: {
                    Label(order.label, systemImage: "arrow.up.arrow.down")
                        .font(.subheadline)
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(Capsule().strokeBorder(.secondary.opacity(0.4)))
                }
                .accessibilityLabel("Order: \(order.label)")
                ForEach(ReadingLength.entries, id: \.self) { choice in
                    let selected = length == choice
                    Button { onLength(selected ? nil : choice) } label: {
                        Text(choice.label)
                            .font(.subheadline)
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(Capsule().fill(selected ? Color.accentColor.opacity(0.2) : Color.clear))
                            .background(Capsule().strokeBorder(.secondary.opacity(0.4)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.horizontal)
        }
    }
}
