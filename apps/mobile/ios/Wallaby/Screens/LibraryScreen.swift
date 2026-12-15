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
    /// Undoes what a notice reports, offered beside that notice only.
    @State private var undo: Undo?
    @State private var editMode: EditMode = .inactive
    @State private var selection = Set<String>()
    @State private var taggingMany: [Entry]?
    @State private var deletingMany: [Entry]?

    /// The library list with its view picker and filter chips.
    private var list: some View {
        List(selection: $selection) {
            if let state, state.offline {
                Label("Offline: showing articles kept on this phone.", systemImage: "icloud.slash")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            if let waiting = state?.waiting, !waiting.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Label("\(waiting.count) links saved on this phone, sent when you're back online", systemImage: "icloud.and.arrow.up")
                        .font(.callout.weight(.medium))
                    ForEach(waiting.prefix(3), id: \.self) { Text($0).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    if waiting.count > 3 { Text("and \(waiting.count - 3) more").font(.caption).foregroundStyle(.secondary) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("waiting-links")
            }
            if let stuck = state?.stuck {
                VStack(alignment: .leading, spacing: 4) {
                    Label("A change can't be sent", systemImage: "exclamationmark.arrow.triangle.2.circlepath")
                        .font(.callout.weight(.medium))
                        .foregroundStyle(.red)
                        .accessibilityAddTraits(.isHeader)
                    Text("Your instance keeps failing on a \(stuck.kind): \(stuck.reason.trimmingCharacters(in: CharacterSet(charactersIn: "."))). Changes made after it wait until it's sent or dropped.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    HStack {
                        Button("Try again") { model?.refresh() }
                        Button("Drop this change", role: .destructive) { model?.discardStuck() }
                    }
                    .buttonStyle(.borderless)
                }
                .accessibilityIdentifier("stuck-change")
            }
            if let refused = state?.refused, !refused.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Label("\(refused.count) links saved offline couldn't be saved", systemImage: "exclamationmark.triangle")
                            .font(.callout.weight(.medium))
                            .foregroundStyle(.red)
                        Spacer()
                        Button("Dismiss") { model?.dismissRefused() }
                            .buttonStyle(.borderless)
                    }
                    ForEach(refused, id: \.url) { link in
                        Text(link.url).font(.caption).lineLimit(1)
                        Text(link.reason).font(.caption).foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("refused-links")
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
                    .tag(entry.id)
                    .contextMenu { actions(for: entry) }
                    .swipeActions(edge: .trailing) {
                        Button { change(entry, archived: !entry.archived) } label: {
                            Label(entry.archived ? "Mark unread" : "Archive", systemImage: entry.archived ? "tray.and.arrow.up" : "archivebox")
                        }
                        .tint(.green)
                    }
                    .swipeActions(edge: .leading) {
                        Button { change(entry, starred: !entry.starred) } label: {
                            Label(entry.starred ? "Remove star" : "Star", systemImage: entry.starred ? "star.slash" : "star")
                        }
                        .tint(.yellow)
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
                } else if !state.loading && state.items.isEmpty && !state.query.isEmpty {
                    EmptyStateView(icon: "magnifyingglass", title: "Nothing found", message: "No saved article matches “\(state.query)”. Try fewer or different words.")
                } else if !state.loading && state.items.isEmpty {
                    emptyView(state.view)
                }
            }
        }
        .listStyle(.plain)
        .environment(\.editMode, $editMode)
        .onChange(of: state?.view) { stopSelecting() }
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
    }

    var body: some View {
        presentingSheets(list.toolbar { toolbarContent })
        .overlay(alignment: .bottom) {
            if let notice {
                HStack(spacing: 14) {
                    Text(notice).accessibilityAddTraits(.isStaticText)
                    if let undo, undo.notice == notice {
                        Button("Undo") { self.notice = nil; self.undo = nil; undo.run() }
                            .fontWeight(.semibold)
                    }
                }
                .padding(12)
                .background(Capsule().fill(.regularMaterial))
                .padding(.bottom, 12)
                .task(id: notice) {
                    try? await Task.sleep(for: .seconds(undo?.notice == notice ? 6 : 3))
                    if !Task.isCancelled { self.notice = nil; self.undo = nil }
                }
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
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
            if selecting {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { stopSelecting() }
                }
                ToolbarItem(placement: .principal) {
                    Text("\(selection.count) selected").font(.headline)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Select All") { selection = Set(state?.items.map(\.id) ?? []) }
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    let inArchive = state?.view == .archive
                    let allStarred = !picked.isEmpty && picked.allSatisfy(\.starred)
                    Button { changeSelected(archive: true) } label: { Label(inArchive ? "Mark unread" : "Archive", systemImage: inArchive ? "tray.and.arrow.up" : "archivebox") }
                        .accessibilityIdentifier("select-archive")
                        .disabled(selection.isEmpty)
                    Spacer()
                    Button { changeSelected(archive: false) } label: { Label(allStarred ? "Remove star" : "Star", systemImage: allStarred ? "star.slash" : "star") }
                        .accessibilityIdentifier("select-star")
                        .disabled(selection.isEmpty)
                    Spacer()
                    Button { taggingMany = picked } label: { Label("Tag", systemImage: "tag") }
                        .accessibilityIdentifier("select-tag")
                        .disabled(selection.isEmpty)
                    Spacer()
                    Button { queueSelected() } label: { Label("Add to listen queue", systemImage: "text.badge.plus") }
                        .accessibilityIdentifier("select-queue")
                        .disabled(selection.isEmpty)
                    Spacer()
                    Button(role: .destructive) { deletingMany = picked } label: { Label("Delete", systemImage: "trash") }
                        .accessibilityIdentifier("select-delete")
                        .disabled(selection.isEmpty)
                }
            } else {
            ToolbarItemGroup(placement: .topBarLeading) {
                Button { asking = true } label: { Label("Ask your library", systemImage: "sparkles") }
                Button { filtering = true } label: { Label("Filter by tag", systemImage: state?.tag == nil ? "tag" : "tag.fill") }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { path.append(.queue) } label: { Label("Listen queue", systemImage: "list.bullet.below.rectangle") }
                Button { adding = true } label: { Label("Save a link", systemImage: "plus") }
                Menu {
                    Button { withAnimation { editMode = .active } } label: { Label("Select articles", systemImage: "checkmark.circle") }
                    Button { path.append(.passage) } label: { Label("Add a book passage", systemImage: "camera.viewfinder") }
                    Button { path.append(.settings) } label: { Label("Settings", systemImage: "gearshape") }
                    Button(role: .destructive) { confirmDisconnect = true } label: { Label("Disconnect", systemImage: "rectangle.portrait.and.arrow.right") }
                } label: { Label("More", systemImage: "ellipsis.circle") }
            }
            }
    }

    /// Saving a link, tags, asking, filtering, and the confirmations, on the library.
    private func presentingSheets(_ content: some View) -> some View {
        content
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
        .sheet(isPresented: Binding(get: { taggingMany != nil }, set: { if !$0 { taggingMany = nil } })) {
            if let entries = taggingMany {
                TagEditorSheet(graph: graph, title: String(localized: "\(entries.count) articles").capitalized, current: []) { tags in tagSelected(entries, tags) }
            }
        }
        .confirmationDialog(deletingMany.map { String(localized: "Delete \($0.count) articles?") } ?? "", isPresented: Binding(get: { deletingMany != nil }, set: { if !$0 { deletingMany = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) { if let entries = deletingMany { deleteSelected(entries) } }
        } message: {
            Text("They are removed from your library with their highlights and notes. This can’t be undone.")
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
            let unsent = Int(graph.library.unsentChanges())
            Text((unsent > 0 ? String(localized: "\(unsent) changes made offline haven't reached your instance yet and will be lost.") + " " : "") + String(localized: "The token and the articles kept on this phone are removed from it."))
        }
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
        Button { change(entry, archived: !entry.archived) } label: { Label(entry.archived ? "Mark unread" : "Archive", systemImage: "archivebox") }
        Button { tagging = entry } label: { Label(entry.tags.isEmpty ? "Add tags" : "Tags", systemImage: "tag") }
        Button { selection = [entry.id]; withAnimation { editMode = .active } } label: { Label("Select several", systemImage: "checkmark.circle") }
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

    /// Archives, stars or marks unread, with an undo since the row may leave the view.
    private func change(_ entry: Entry, archived: Bool? = nil, starred: Bool? = nil, undoable: Bool = true) {
        Task {
            do {
                let updated = try await graph.library.update(entry: entry, archived: archived.map { KotlinBoolean(bool: $0) }, starred: starred.map { KotlinBoolean(bool: $0) }, tags: nil)
                model?.replace(entry: updated)
                guard undoable else { model?.refresh(); return }
                let said = archived == true ? "Archived" : archived == false ? "Marked unread" : (starred == true ? "Starred" : "Star removed")
                undo = Undo(notice: said) {
                    change(updated, archived: archived.map { _ in entry.archived }, starred: starred.map { _ in entry.starred }, undoable: false)
                }
                notice = said
            } catch {
                notice = error.message
            }
        }
    }

    private var selecting: Bool { editMode.isEditing }

    /// What each view says when it has nothing to show, as on Android.
    @ViewBuilder
    private func emptyView(_ view: LibraryView) -> some View {
        if view == .starred {
            EmptyStateView(icon: "star", title: "Nothing starred yet", message: "Star the articles worth coming back to and they’ll gather here.")
        } else if view == .archive {
            EmptyStateView(icon: "archivebox", title: "Nothing archived", message: "Articles you finish move here. Swipe a row left to archive it.")
        } else if view == .all {
            EmptyStateView(icon: "books.vertical", title: "Your library is empty", message: "Everything you save, read or not, appears here.", action: "Save a link") { adding = true }
        } else {
            EmptyStateView(icon: "tray", title: "All caught up", message: "Share a link to Wallaby from any app, or save one here, and it waits for you in Unread.", action: "Save a link") { adding = true }
        }
    }

    /// The selected articles, in the order listed.
    private var picked: [Entry] { state?.items.filter { selection.contains($0.id) } ?? [] }

    private func stopSelecting() {
        withAnimation { editMode = .inactive }
        selection = []
    }

    /// Archives (or stars) the selected articles together, with one undo for all of them.
    private func changeSelected(archive: Bool) {
        let entries = picked
        let on = archive ? state?.view != .archive : !entries.allSatisfy(\.starred)
        let changing = entries.filter { (archive ? $0.archived : $0.starred) != on }
        stopSelecting()
        guard !changing.isEmpty else { return }
        Task {
            do {
                let updated = try await update(changing, archive: archive, to: on)
                updated.forEach { model?.replace(entry: $0) }
                let count = updated.count
                let said = archive
                    ? (on ? String(localized: "Archived \(count) articles") : String(localized: "Marked \(count) articles unread"))
                    : (on ? String(localized: "Starred \(count) articles") : String(localized: "Removed the star from \(count) articles"))
                undo = Undo(notice: said) {
                    Task {
                        do {
                            let restored = try await update(updated, archive: archive, to: !on)
                            restored.forEach { model?.replace(entry: $0) }
                            model?.refresh()
                        } catch {
                            notice = error.message
                        }
                    }
                }
                notice = said
            } catch {
                notice = error.message
            }
        }
    }

    private func update(_ entries: [Entry], archive: Bool, to on: Bool) async throws -> [Entry] {
        let value = KotlinBoolean(bool: on)
        return try await graph.library.updateAll(entries: entries, archived: archive ? value : nil, starred: archive ? nil : value)
    }

    private func tagSelected(_ entries: [Entry], _ tags: [String]) {
        taggingMany = nil
        stopSelecting()
        guard !tags.isEmpty else { return }
        Task {
            do {
                let updated = try await graph.library.tagAll(entries: entries, tags: tags)
                updated.forEach { model?.replace(entry: $0) }
                notice = String(localized: "Tagged \(updated.count) articles") + " " + tags.map { "#\($0)" }.joined(separator: " ")
            } catch {
                notice = error.message
            }
        }
    }

    private func queueSelected() {
        let entries = picked
        stopSelecting()
        Task {
            do {
                graph.listen.setQueue(items: try await graph.library.enqueueAll(entries: entries))
                notice = String(localized: "Added \(entries.count) articles to the listen queue")
            } catch {
                notice = error.message
            }
        }
    }

    private func deleteSelected(_ entries: [Entry]) {
        deletingMany = nil
        stopSelecting()
        Task {
            do {
                try await graph.library.deleteAll(ids: entries.map(\.id))
                entries.forEach { model?.remove(id: $0.id) }
                notice = String(localized: "Deleted \(entries.count) articles")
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
    @ScaledMetric(relativeTo: .largeTitle) private var iconSize: CGFloat = 44

    var body: some View {
        Button(action: onPlay) {
            HStack(spacing: 16) {
                Image(systemName: "play.circle.fill").font(.system(size: iconSize)).foregroundStyle(Color.accentColor)
                VStack(alignment: .leading, spacing: 4) {
                    Text("TODAY’S BRIEFING").font(.caption.bold()).foregroundStyle(.secondary)
                    Text("\(Int(briefing.minutes)) min on \(briefing.entries.count) recent saves").font(.headline)
                }
                Spacer()
            }
            .padding()
            .background(RoundedRectangle(cornerRadius: 20).fill(Color.accentColor.opacity(0.12)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Play today’s briefing, \(Int(briefing.minutes)) minutes")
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

/// An undo offered beside the notice that reports what it undoes.
private struct Undo {
    let notice: String
    let run: () -> Void
}
