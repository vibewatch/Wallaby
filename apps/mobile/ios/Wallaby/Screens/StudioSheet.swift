import SwiftUI
import WallabyCore

/// Studio for one article: its summary, questions answered from it with citations, and audio overviews.
struct StudioSheet: View {
    let graph: WallabyGraph
    let entryId: String
    let title: String
    let onCitation: (CitedSource) -> Void
    @State private var tab = 0
    @State private var status: AiStatus?
    @State private var question = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Studio", selection: $tab) {
                    Text("Summary").tag(0)
                    Text("Ask").tag(1)
                    Text("Audio overview").tag(2)
                }
                .pickerStyle(.segmented)
                .padding()
                switch tab {
                case 0: SummaryTab(graph: graph, entryId: entryId, status: status) { asked in question = asked; tab = 1 }
                case 1: AskTab(graph: graph, target: AskTarget.Article(entryId: entryId), status: status, draft: $question, onCitation: onCitation)
                default: OverviewTab(graph: graph, entryId: entryId, title: title, status: status)
                }
                Spacer(minLength: 0)
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .task { status = try? await graph.api.aiStatus() }
    }
}

/// Questions about the whole library, or the articles with [tag], answered with citations to the
/// paragraphs they come from; [onCitation] opens the cited article there.
struct LibraryAskSheet: View {
    let graph: WallabyGraph
    let tag: String?
    let offline: Bool
    let onCitation: (CitedSource) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var status: AiStatus?
    @State private var question = ""
    /// Bumped to start a new conversation once the old one is cleared.
    @State private var conversation = 0

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 0) {
                Text([tag.map { "Articles tagged #\($0)" } ?? "Everything you’ve saved", status.map { "\($0.credits.left) credits left" }].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal)
                    .padding(.bottom, 8)
                if offline {
                    Text("Questions are answered by your Wallaby instance, which can’t be reached right now. Try again when you’re back online.")
                        .padding(24)
                    Spacer()
                } else {
                    AskTab(graph: graph, target: AskTarget.Library(tag: tag), status: status, draft: $question, onCitation: onCitation)
                        .id(conversation)
                }
            }
            .navigationTitle("Ask your library")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if !offline {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Clear") {
                            Task {
                                if (try? await graph.api.clearThread(target: AskTarget.Library(tag: tag))) != nil { conversation += 1 }
                            }
                        }
                    }
                }
            }
        }
        .task { if !offline { status = try? await graph.api.aiStatus() } }
    }
}

/// Explains a feature this reader's plan or instance does not offer; nil when it is available.
struct PlanNotice: View {
    let feature: String
    let status: AiStatus?
    let baseUrl: String

    static func needed(_ feature: String, _ status: AiStatus?) -> Bool {
        guard let access = status?.features[feature] else { return false }
        return !(access.included && access.available)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if status?.features[feature]?.available == false {
                Text("This isn’t set up on your Wallaby instance yet. Its administrator can turn it on in the web app’s settings.")
                    .accessibilityIdentifier("studio-unavailable")
            } else {
                Text("This comes with Wallaby Plus. Plans are chosen on the web; the app picks up the change straight away.")
                Button("See plans on the web") { openInBrowser(baseUrl + "/plans") }.buttonStyle(.bordered)
            }
        }
        .padding(24)
    }
}

private struct SummaryTab: View {
    let graph: WallabyGraph
    let entryId: String
    let status: AiStatus?
    let onQuestion: (String) -> Void
    @State private var summary: Summary?
    @State private var error: String?
    @State private var loading = false

    var body: some View {
        if PlanNotice.needed("summary", status) {
            PlanNotice(feature: "summary", status: status, baseUrl: graph.connection.baseUrl)
        } else {
            List {
                if loading {
                    Label("Summarizing… (\(StudioCredits.shared.SUMMARY) credits, once)", systemImage: "hourglass")
                } else if let error {
                    Text(error).foregroundStyle(.red)
                    Button("Try again") { Task { await load() } }
                } else if let summary {
                    Text(summary.tldr)
                    Section("Key points") { ForEach(summary.keyPoints, id: \.self) { Text($0) } }
                    if !summary.questions.isEmpty {
                        Section("Ask next") { ForEach(summary.questions, id: \.self) { asked in Button(asked) { onQuestion(asked) } } }
                    }
                }
            }
            .task { if summary == nil { await load() } }
        }
    }

    private func load() async {
        loading = true
        error = nil
        defer { loading = false }
        do {
            var artifact = try await graph.api.summary(entryId: entryId)
            // Soon at first, then less often: each question wakes the radio.
            var wait = 1.5
            while artifact.pending {
                try await Task.sleep(for: .seconds(wait))
                wait = min(wait * 1.5, 10)
                artifact = try await graph.api.artifact(id: artifact.id)
            }
            if let made = Summary.Companion.shared.of(artifact: artifact) { summary = made } else { error = artifact.error ?? "The summary could not be made." }
        } catch {
            self.error = error.message
        }
    }
}

/// Questions about an article (or the library), answered as they are written, with numbered sources.
struct AskTab: View {
    let graph: WallabyGraph
    let target: AskTarget
    let status: AiStatus?
    @Binding var draft: String
    let onCitation: (CitedSource) -> Void
    @State private var messages: [ThreadMessage] = []
    @State private var threadId: String?
    @State private var streaming: String?
    @State private var error: String?

    private var feature: String { target is AskTarget.Library ? "library_ask" : "ask" }

    var body: some View {
        if PlanNotice.needed(feature, status) {
            PlanNotice(feature: feature, status: status, baseUrl: graph.connection.baseUrl)
        } else {
            VStack(spacing: 0) {
                ScrollViewReader { proxy in
                    List {
                        ForEach(Array(messages.enumerated()), id: \.offset) { _, message in
                            VStack(alignment: message.role == "user" ? .trailing : .leading, spacing: 6) {
                                Text(message.content)
                                    .padding(10)
                                    .background(RoundedRectangle(cornerRadius: 14).fill(message.role == "user" ? Color.accentColor.opacity(0.15) : Color(.secondarySystemBackground)))
                                ForEach(message.sources, id: \.n) { source in
                                    Button { onCitation(source) } label: {
                                        Label("[\(source.n)] \(source.title)\(source.paragraph.map { ", paragraph \($0.intValue + 1)" } ?? "")", systemImage: "quote.opening")
                                            .font(.caption)
                                    }
                                    .accessibilityHint("Opens the cited passage")
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: message.role == "user" ? .trailing : .leading)
                            .listRowSeparator(.hidden)
                        }
                        if let streaming {
                            Text(streaming.isEmpty ? "Thinking…" : streaming)
                                .padding(10)
                                .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemBackground)))
                                .listRowSeparator(.hidden)
                                .id("streaming")
                                .accessibilityAddTraits(.updatesFrequently)
                        }
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                    .listStyle(.plain)
                    .onChange(of: streaming) { _, _ in proxy.scrollTo("streaming", anchor: .bottom) }
                }
                HStack {
                    TextField("Ask about this (\(StudioCredits.shared.ASK) credits)", text: $draft, axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                    Button { send() } label: { Image(systemName: "arrow.up.circle.fill").font(.title) }
                        .disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty || streaming != nil)
                        .accessibilityLabel("Send question")
                }
                .padding()
            }
            .task {
                guard let thread = try? await graph.api.thread(target: target) else { return }
                messages = thread.messages
                threadId = thread.threadId
            }
        }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        error = nil
        messages.append(ThreadMessage(id: "", role: "user", content: text, sources: [], createdAt: ""))
        streaming = ""
        Task {
            // The answer streams in on the network's thread, a few characters at a time: they are
            // gathered and shown at most ten times a second, not laid out again for every piece.
            let pieces = StreamedPieces()
            do {
                let answer = try await graph.api.ask(target: target, question: text, threadId: threadId) { delta in
                    guard pieces.add(delta) else { return }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                        let text = pieces.take()
                        if !text.isEmpty, streaming != nil { streaming = (streaming ?? "") + text }
                    }
                }
                threadId = answer.first as? String
                if let message = answer.second { messages.append(message) }
            } catch {
                self.error = error.wallaby?.code == "credits_exhausted" ? "This month’s Studio credits are used up." : error.message
            }
            // Answered or failed: a showing still planned must not add to the next question's.
            pieces.close()
            streaming = nil
        }
    }
}

private struct OverviewTab: View {
    let graph: WallabyGraph
    let entryId: String
    let title: String
    let status: AiStatus?
    @Environment(AppModel.self) private var app
    @State private var overviews: [Artifact] = []
    @State private var error: String?
    @State private var requesting = false

    var body: some View {
        if PlanNotice.needed("audio_overview", status) {
            PlanNotice(feature: "audio_overview", status: status, baseUrl: graph.connection.baseUrl)
        } else {
            List {
                Button {
                    request()
                } label: {
                    Label("Make an audio overview (\(StudioCredits.shared.AUDIO_OVERVIEW) credits)", systemImage: "waveform")
                }
                .disabled(requesting || overviews.contains { $0.pending })
                if let error { Text(error).foregroundStyle(.red) }
                ForEach(overviews, id: \.id) { overview in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(overview.title ?? "Audio overview")
                            Text(overview.pending ? "Writing the conversation…" : overview.ready ? "Ready" : (overview.error ?? "Failed"))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if overview.ready {
                            Button { app.play(Track.Overview(artifactId: overview.id, title: overview.title ?? title, queueItemId: nil)) } label: {
                                Image(systemName: "play.circle.fill").font(.title2)
                            }
                            .accessibilityLabel("Play")
                            Button { queue(overview) } label: { Image(systemName: "text.badge.plus").font(.title3) }
                                .accessibilityLabel("Add to listen queue")
                        }
                    }
                    .buttonStyle(.borderless)
                }
            }
            .task { await refresh() }
            // Asked after only while one is being written, soon at first and then less often.
            .task(id: overviews.contains { $0.pending }) {
                var wait = 3.0
                while !Task.isCancelled, overviews.contains(where: { $0.pending }) {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled else { return }
                    wait = min(wait * 1.5, 20)
                    await refresh()
                }
            }
        }
    }

    private func refresh() async {
        overviews = ((try? await graph.api.artifacts(entryId: entryId, notebookId: nil)) ?? []).filter { $0.kind == "audio_overview" }
    }

    private func request() {
        requesting = true
        Task {
            defer { requesting = false }
            do {
                _ = try await graph.api.requestArtifact(kind: "audio_overview", entryId: entryId, notebookId: nil, language: nil, regenerate: false)
                await refresh()
            } catch {
                self.error = error.message
            }
        }
    }

    private func queue(_ overview: Artifact) {
        Task {
            if let items = try? await graph.library.enqueueOverview(artifactId: overview.id, next: false) { graph.listen.setQueue(items: items) }
        }
    }
}

/// Pieces of an answer arriving on the network's thread, gathered for the main thread to show together.
private final class StreamedPieces: @unchecked Sendable {
    private let lock = NSLock()
    private var waiting = ""
    private var closed = false

    /// Adds [piece]; true when it is the first since the last [take], so one showing should be planned.
    func add(_ piece: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if closed { return false }
        let first = waiting.isEmpty
        waiting += piece
        return first && !piece.isEmpty
    }

    func take() -> String {
        lock.lock(); defer { lock.unlock() }
        let taken = closed ? "" : waiting
        waiting = ""
        return taken
    }

    /// The answer is complete: nothing more is shown from here.
    func close() {
        lock.lock(); defer { lock.unlock() }
        closed = true
        waiting = ""
    }
}
