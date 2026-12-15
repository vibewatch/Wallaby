import SwiftUI
import WallabyCore

/// One saved article, in the web reader or as plain paragraphs (for highlights and translations).
/// Listening goes through the app-wide session, so it carries on after leaving the article; while
/// this article is read aloud, the spoken sentence is found and followed on the page.
struct ReaderScreen: View {
    let graph: WallabyGraph
    let entryId: String
    let startParagraph: Int?
    @Binding var path: [Route]
    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var colorScheme

    @State private var entry: Entry?
    @State private var error: String?
    @State private var style = AppModel.shared.settings.readerStyle
    @State private var progress = 0.0
    @State private var archivedAtEnd = false
    @State private var textMode = false
    @State private var paragraphs: [String]?
    @State private var annotations: [Annotation] = []
    @State private var translation: Translation?
    @State private var translating = false
    /// Asking after a translation being made: stops when the reader leaves the article.
    @State private var translationTask: Task<Void, Never>?
    @State private var following = true
    /// Read further on another device than the copy kept here: the place to move to, unless the reader has scrolled.
    @State private var jumpTo: Double?
    @State private var scrollTarget: Int?
    @State private var typography = false
    @State private var studio = false
    @State private var highlightsOpen = false
    @State private var editing: Annotation?
    @State private var tagging = false
    @State private var noteText = ""
    @State private var unsynced: [String] = []
    @State private var confirmDelete = false
    @State private var notice: String?
    @State private var started = false
    /// The page and the paragraphs as last made, so drawing the screen again (as the place or the
    /// voice moves) doesn't make the whole article again.
    @State private var document = Remembered<DocumentInputs, String>()
    @State private var shownParagraphs = Remembered<ParagraphInputs, [TextParagraph]>()

    private var listen: ListenState? { app.listen }
    /// Read through [AppModel.listeningEntry], so that while another article plays this screen
    /// doesn't read [listen] and isn't drawn again for every sentence.
    private var listeningHere: Bool { app.listeningEntry == entryId }

    var body: some View {
        content
            .navigationTitle(entry?.site ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .safeAreaInset(edge: .bottom) { bottomBar }
            .overlay(alignment: .top) { progressBar }
            .overlay(alignment: .bottom) { noticeView }
            .sheet(isPresented: $typography) { TypographySheet(style: $style) }
            .sheet(isPresented: $studio) {
                StudioSheet(graph: graph, entryId: entryId, title: entry?.displayTitle ?? "") { source in
                    studio = false
                    if source.entryId == entryId {
                        textMode = true
                        scrollTarget = source.paragraph.map { Int(truncating: $0) }
                    } else {
                        path.append(.entry(source.entryId, paragraph: source.paragraph.map { Int(truncating: $0) }))
                    }
                }
            }
            .sheet(isPresented: $highlightsOpen) { highlightsSheet }
            .sheet(isPresented: $tagging) {
                if let entry {
                    TagEditorSheet(graph: graph, title: entry.displayTitle, current: entry.tags) { tags in retag(entry, tags) }
                }
            }
            .alert(String(localized: "\(unsynced.count) highlights made offline couldn’t be saved"), isPresented: Binding(get: { !unsynced.isEmpty }, set: { if !$0 { unsynced = [] } })) {
                Button("Copy the words") { UIPasteboard.general.string = unsynced.map { "“\($0)”" }.joined(separator: "\n\n") }
                Button("OK", role: .cancel) {}
            } message: {
                Text("The article’s text changed before they could be sent.")
            }
            .confirmationDialog("Delete this article?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { delete() }
            } message: {
                Text("Its saved copy and notes are removed. This cannot be undone.")
            }
            .onChange(of: style) { _, now in app.settings.readerStyle = now }
            .task { await load() }
            .task(id: textMode) { await loadText() }
            .task {
                // Save the reading position at most every half minute while reading (each save wakes
                // the radio), and once more on leaving.
                var saved = -1.0
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(30))
                    if entry != nil && progress > saved + 0.02 { saved = progress; graph.saveProgress(entryId: entryId, fraction: progress) }
                }
            }
            .onDisappear {
                translationTask?.cancel()
                translationTask = nil
                guard entry != nil else { return }
                graph.saveProgress(entryId: entryId, fraction: progress)
                app.libraryModel?.progressed(id: entryId, fraction: progress)
            }
            .onChange(of: progress > 0.97) { _, atEnd in
                // Read to the end with Archive articles read to the end on: archived once, saying so.
                guard atEnd, !archivedAtEnd, app.settings.archiveRead, let entry, !entry.archived else { return }
                archivedAtEnd = true
                change(entry, archived: true)
            }
    }

    @ViewBuilder
    private var content: some View {
        if let entry {
            if textMode {
                if let paragraphs {
                    TextReader(
                        paragraphs: shownParagraphs.value(for: ParagraphInputs(texts: paragraphs, annotations: annotations, translation: translation)) {
                            ArticleText.shared.paragraphs(texts: paragraphs, annotations: annotations, translation: translation?.paragraphs)
                        },
                        style: style,
                        narration: listeningHere ? listen?.narration : nil,
                        following: following,
                        scrollTarget: $scrollTarget,
                        onHighlight: highlight
                    )
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else {
                ArticleWebView(
                    html: document.value(for: DocumentInputs(entry: entry, dark: colorScheme == .dark, style: style)) {
                        ReaderDocumentKt.readerDocument(entry: entry, dark: colorScheme == .dark, style: style)
                    },
                    baseURL: URL(string: graph.connection.baseUrl + "/"),
                    initialProgress: entry.readingProgress,
                    jumpTo: jumpTo,
                    follow: listeningHere && following ? listen.flatMap { ArticleText.shared.findableSentence(text: $0.narration.text, sentence: $0.narration.sentence) } : nil,
                    onProgress: { progress = $0 },
                    onManualScroll: { if listeningHere { following = false } }
                )
                .ignoresSafeArea(edges: .bottom)
            }
        } else if let error {
            EmptyStateView(icon: "exclamationmark.triangle", title: "This article didn’t open", message: error, action: "Back to the library") { path.removeLast() }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if let entry {
                if !listeningHere {
                    if let resume = entry.listenParagraph?.intValue, resume > 0 {
                        Menu {
                            Button("Continue from paragraph \(resume + 1)") { listen(from: resume) }
                            Button("Start from the beginning") { listen(from: 0) }
                        } label: { Label("Listen", systemImage: "headphones") }
                    } else {
                        Button { listen(from: 0) } label: { Label("Listen", systemImage: "headphones") }
                    }
                }
                Button { studio = true } label: { Label("Studio: summary and questions", systemImage: "sparkles") }
                Button { textMode.toggle() } label: {
                    Label(textMode ? "Show the page" : "Show as text, to highlight", systemImage: textMode ? "doc.richtext" : "text.alignleft")
                }
                Menu {
                    if let next { Button { archiveAndNext(entry, next) } label: { Label("Archive and next", systemImage: "arrow.right") } }
                    Button { typography = true } label: { Label("Text settings", systemImage: "textformat.size") }
                    Button { tagging = true } label: { Label(entry.tags.isEmpty ? "Add tags" : "Tags", systemImage: "tag") }
                    Button { openHighlights() } label: { Label("Highlights", systemImage: "highlighter") }
                    Button { translation == nil ? translate() : (translation = nil) } label: {
                        Label(translating ? "Translating…" : translation != nil ? "Hide translation" : "Translate (from \(StudioCredits.shared.translation(characters: entry.readingTime * 1200)) credits)", systemImage: "character.book.closed")
                    }
                    .disabled(translating)
                    Button { enqueue(entry) } label: { Label("Add to listen queue", systemImage: "text.badge.plus") }
                    if let url = URL(string: entry.url) { ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") } }
                    Button { openInBrowser(entry.url) } label: { Label("Open original", systemImage: "safari") }
                    Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                } label: { Label("More", systemImage: "ellipsis.circle") }
            }
        }
    }

    @ViewBuilder
    private var bottomBar: some View {
        if listeningHere, let listen {
            ListenPanel(state: listen, session: graph.listen, onFollow: following ? nil : { following = true })
        } else if let entry {
            VStack(spacing: 8) {
                if progress > 0.92, let next {
                    // At the end of the article: archive it and go straight on to the next in the list.
                    Button { archiveAndNext(entry, next) } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.archived ? "Next" : "Archive and next").font(.subheadline.weight(.semibold))
                                Text(next.displayTitle).font(.subheadline).lineLimit(1)
                            }
                            Spacer(minLength: 8)
                            Image(systemName: "arrow.right")
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 16).fill(Color.accentColor.opacity(0.18)))
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 24)
                    .accessibilityIdentifier("archive-next")
                }
                HStack(spacing: 28) {
                    Button { change(entry, starred: !entry.starred) } label: {
                        Image(systemName: entry.starred ? "star.fill" : "star").frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(entry.starred ? "Remove star" : "Star")
                    Button { change(entry, archived: !entry.archived) } label: {
                        Label(entry.archived ? "Mark unread" : progress > 0.92 ? "Done, archive" : "Archive", systemImage: "archivebox")
                            .frame(minHeight: 44)
                    }
                    Button { openInBrowser(entry.url) } label: { Image(systemName: "safari").frame(width: 44, height: 44) }
                        .accessibilityLabel("Open original")
                }
                .padding(.horizontal, 20)
                .background(Capsule().fill(.regularMaterial))
                .padding(.bottom, 8)
            }
        }
    }

    /// The article listed after this one in the library it was opened from, to go on to.
    private var next: Entry? {
        guard path.count == 1 else { return nil }
        return app.libraryModel?.after(id: entryId)
    }

    /// Archives the article and opens [next] in its place.
    private func archiveAndNext(_ current: Entry, _ next: Entry) {
        Task {
            do {
                let updated = try await graph.library.update(entry: current, archived: KotlinBoolean(bool: true), starred: nil, tags: nil)
                app.libraryModel?.replace(entry: updated)
                path = [.entry(next.id)]
            } catch {
                notice = error.message
            }
        }
    }

    private var progressBar: some View {
        ProgressView(value: entry == nil ? 0 : progress)
            .progressViewStyle(.linear)
            .accessibilityLabel("Read \(Int(progress * 100)) percent")
            .opacity(textMode ? 0 : 1)
    }

    @ViewBuilder
    private var noticeView: some View {
        if let notice {
            Text(notice)
                .padding(12)
                .background(Capsule().fill(.regularMaterial))
                .padding(.bottom, 120)
                .task(id: notice) { try? await Task.sleep(for: .seconds(3)); self.notice = nil }
        }
    }

    private var highlightsSheet: some View {
        NavigationStack {
            List {
                if annotations.isEmpty {
                    Text("Switch to the text view and select words to highlight them. Highlights show on the web too.")
                        .foregroundStyle(.secondary)
                }
                ForEach(annotations, id: \.id) { annotation in
                    HStack(alignment: .top) {
                        Button {
                            highlightsOpen = false
                            textMode = true
                            scrollTarget = annotation.anchors.first.map { Int($0.paragraph) }
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("“\(annotation.quote)”").font(.system(.body, design: .serif)).lineLimit(3)
                                if let note = annotation.note { Text(note).font(.callout).foregroundStyle(.secondary) }
                                if annotation.detached { Text("Not found in the article's current text").font(.caption).foregroundStyle(.secondary) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        // Borderless, so the row's two buttons are tapped separately.
                        .buttonStyle(.borderless)
                        .foregroundStyle(.primary)
                        Button { noteText = annotation.note ?? ""; editing = annotation } label: {
                            Image(systemName: annotation.note == nil ? "square.and.pencil" : "pencil")
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(annotation.note == nil ? "Add a note" : "Edit the note")
                    }
                    .swipeActions {
                        Button(role: .destructive) { removeHighlight(annotation) } label: { Label("Remove highlight", systemImage: "trash") }
                    }
                }
            }
            .navigationTitle("Highlights")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { highlightsOpen = false } } }
            // On the sheet: an alert from the reader underneath would not show while the sheet is up.
            .alert("Note", isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
                TextField("Your note", text: $noteText, axis: .vertical)
                Button("Save") { if let editing { saveNote(editing, noteText) } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(editing.map { "“\($0.quote)”" } ?? "")
            }
        }
        .presentationDetents([.medium, .large])
    }

    // Actions

    private func load() async {
        guard !started else { return }
        started = true
        if startParagraph != nil { textMode = true; scrollTarget = startParagraph }
        // A kept copy shows at once; the instance's copy replaces it when it answers, keeping the place.
        if let kept = graph.library.keptEntry(id: entryId) {
            entry = kept
            progress = kept.readingProgress
        }
        do {
            let loaded = try await graph.library.entry(id: entryId)
            if entry == nil {
                progress = loaded.readingProgress
            } else if loaded.readingProgress > progress + 0.02, loaded.readingProgress < 0.98 {
                progress = loaded.readingProgress
                jumpTo = loaded.readingProgress
            }
            entry = loaded
        } catch {
            if entry == nil { self.error = error.message }
        }
        if entry != nil { graph.backend.usage(event: UsageEvent(kind: "opened", entryId: entryId, value: nil)) }
    }

    private func loadText() async {
        guard textMode, paragraphs == nil else { return }
        do {
            paragraphs = try await graph.library.paragraphs(id: entryId)
        } catch {
            notice = error.message
            textMode = false
            return
        }
        annotations = (try? await graph.library.annotations(entryId: entryId)) ?? []
        let refused = graph.library.unsyncedHighlights(entryId: entryId)
        if !refused.isEmpty {
            graph.library.dismissUnsyncedHighlights(entryId: entryId)
            unsynced = refused
        }
    }

    private func listen(from paragraph: Int) {
        guard let entry else { return }
        following = true
        app.play(Track.Article(entryId: entry.id, title: entry.displayTitle, site: entry.site, imageUrl: entry.previewImage, resumeParagraph: entry.listenParagraph, queueItemId: nil), from: paragraph)
    }

    private func change(_ current: Entry, archived: Bool? = nil, starred: Bool? = nil) {
        Task {
            do {
                entry = try await graph.library.update(entry: current, archived: archived.map { KotlinBoolean(bool: $0) }, starred: starred.map { KotlinBoolean(bool: $0) }, tags: nil)
                notice = archived == true ? "Archived. Nicely done." : archived == false ? "Marked unread" : starred == true ? "Starred" : "Star removed"
            } catch {
                notice = error.message
            }
        }
    }

    private func enqueue(_ entry: Entry) {
        Task {
            do {
                graph.listen.setQueue(items: try await graph.library.enqueue(entry: entry, next: false))
                notice = "Added to the listen queue"
            } catch {
                notice = error.message
            }
        }
    }

    private func delete() {
        Task {
            do {
                try await graph.library.delete(id: entryId)
                path.removeLast()
            } catch {
                notice = error.message
            }
        }
    }

    private func translate() {
        translating = true
        translationTask?.cancel()
        translationTask = Task {
            defer { translating = false }
            do {
                let language: String?
                if let known = graph.preferences.value as? Preferences { language = known.translationLanguage } else { language = try await graph.loadPreferences()?.translationLanguage }
                var artifact = try await graph.api.requestArtifact(kind: "translation", entryId: entryId, notebookId: nil, language: language, regenerate: false)
                // Soon at first, then less often: a long translation needn't be asked about every two seconds.
                var wait = 2.0
                while artifact.pending {
                    try await Task.sleep(for: .seconds(wait))
                    wait = min(wait * 1.5, 15)
                    artifact = try await graph.api.artifact(id: artifact.id)
                }
                guard let made = Translation.Companion.shared.of(artifact: artifact) else {
                    notice = artifact.error ?? "The translation could not be made."
                    return
                }
                translation = made
                textMode = true
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                notice = error.wallaby?.code == "plan_required" ? "Translations come with Wallaby Plus. See Plans on the web." : error.message
            }
        }
    }

    private func highlight(_ paragraph: Int, _ range: NSRange) {
        guard let paragraphs, range.length > 0,
              let selection = ArticleText.shared.selection(texts: paragraphs, index: Int32(paragraph), range: KotlinIntRange(start: Int32(range.location), endInclusive: Int32(range.location + range.length - 1)))
        else { return }
        Task {
            do {
                let annotation = try await graph.library.highlight(entryId: entryId, selection: selection, note: nil)
                annotations.append(annotation)
                notice = annotation.id.hasPrefix("local-") ? "Highlighted. It’s saved to Wallaby when you’re back online." : "Highlighted"
            } catch {
                notice = error.message
            }
        }
    }

    private func openHighlights() {
        highlightsOpen = true
        Task { if let fresh = try? await graph.library.annotations(entryId: entryId) { annotations = fresh } }
    }

    private func removeHighlight(_ annotation: Annotation) {
        Task {
            do {
                try await graph.library.deleteAnnotation(annotation: annotation)
                annotations.removeAll { $0.id == annotation.id }
            } catch {
                notice = error.message
            }
        }
    }

    private func retag(_ current: Entry, _ tags: [String]) {
        Task {
            do {
                entry = try await graph.library.setTags(entry: current, tags: tags)
                notice = tags.isEmpty ? "Tags removed" : "Tagged " + tags.map { "#\($0)" }.joined(separator: " ")
            } catch {
                notice = error.message
            }
        }
    }

    private func saveNote(_ annotation: Annotation, _ note: String) {
        Task {
            do {
                let edited = try await graph.library.editNote(annotation: annotation, note: note)
                annotations = annotations.map { $0.id == annotation.id ? edited : $0 }
            } catch {
                notice = error.message
            }
        }
    }
}

/// The last value made from inputs equal to these, kept between drawings of a view.
final class Remembered<Inputs: Equatable, Value> {
    private var inputs: Inputs?
    private var kept: Value?

    func value(for inputs: Inputs, make: () -> Value) -> Value {
        if let kept, self.inputs == inputs { return kept }
        let made = make()
        self.inputs = inputs
        kept = made
        return made
    }
}

/// What the article's page is made from: the entry as loaded (the same object until it is loaded again), the colours and the style.
struct DocumentInputs: Equatable {
    let entry: Entry
    let dark: Bool
    let style: ReaderStyle

    static func == (a: DocumentInputs, b: DocumentInputs) -> Bool { a.entry === b.entry && a.dark == b.dark && a.style == b.style }
}

/// What the plain paragraphs are made from.
struct ParagraphInputs: Equatable {
    let texts: [String]
    let annotations: [Annotation]
    let translation: Translation?

    static func == (a: ParagraphInputs, b: ParagraphInputs) -> Bool { a.texts == b.texts && a.annotations == b.annotations && a.translation === b.translation }
}
