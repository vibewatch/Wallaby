import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// "Share → Wallaby" from any app: saves the shared link or PDF and gets out of the way.
final class ShareViewController: UIViewController {
    private let model = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        model.close = { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        let host = UIHostingController(rootView: ShareView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.view.backgroundColor = .clear
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        Task { await model.save(providers) }
    }
}

@MainActor
@Observable
final class ShareModel {
    enum Outcome: Equatable {
        case saving(String?)
        case saved(id: String, title: String, existing: Bool, tags: [String])
        /// No connection: the link waits on the phone, and the app sends it when back online.
        case kept(String)
        case problem(String, String)
    }

    var outcome = Outcome.saving(nil)
    var close: (() -> Void)?
    /// Tags picked on the card, the reader's tags to pick from, and whether the card was touched (it then stays open).
    var chosen: [String] = []
    var allTags: [String] = []
    /// App Lock is on: the sheet confirms the save and shows nothing of the library.
    let locked = LockFlag.on
    var typed = ""
    var held = false
    var savingTags = false
    /// The shared link, which can also be followed by its site's feed, and what following said.
    var link: String?
    var followed: String?
    var following = false
    private var client: ShareClient?

    func save(_ providers: [NSItemProvider]) async {
        guard let stored = ConnectionStore.load() else {
            outcome = .problem("Not connected yet", "Open Wallaby and connect it to your instance first, then share again.")
            return
        }
        let client = ShareClient(connection: stored)
        self.client = client
        if !locked { Task { allTags = (try? await client.tags()) ?? [] } }
        do {
            if let pdf = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) }) {
                outcome = .saving("PDF document")
                let (name, data) = try await ShareModel.loadPDF(pdf)
                show(try await client.upload(name: name, data: data))
            } else if let link = await ShareModel.loadLink(providers) {
                self.link = link
                outcome = .saving(URL(string: link)?.host)
                show(try await client.save(url: link))
            } else {
                outcome = .problem("No link to save", "There is no web address in what was shared.")
            }
        } catch where SavedOffline.isOffline(error) && link != nil {
            SavedOffline.add(url: link!, owner: stored.owner)
            outcome = .kept(link!)
            Task {
                try? await Task.sleep(for: .seconds(6))
                if case .kept = outcome, !held { close?() }
            }
        } catch {
            outcome = .problem("Couldn’t save", error.localizedDescription)
        }
    }

    private func show(_ saved: ShareClient.Saved) {
        outcome = .saved(id: saved.id, title: saved.title, existing: !saved.created, tags: saved.tags)
        Task {
            try? await Task.sleep(for: .seconds(6))
            if case .saved = outcome, !held { close?() }
        }
    }

    /// Up to six of the reader's tags not on the article or picked yet, matching what is typed.
    var suggestions: [String] {
        let existing: [String]
        switch outcome {
        case let .saved(_, _, _, tags): existing = tags
        case .kept: existing = []
        default: return []
        }
        let taken = Set((existing + chosen).map { $0.lowercased() })
        let needle = typed.trimmingCharacters(in: .whitespaces).lowercased()
        return Array(allTags.filter { !taken.contains($0.lowercased()) && (needle.isEmpty || $0.lowercased().contains(needle)) }.prefix(6))
    }

    func add(_ label: String) {
        held = true
        let tidy = label.replacingOccurrences(of: ",", with: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if !tidy.isEmpty, !chosen.contains(where: { $0.lowercased() == tidy.lowercased() }) { chosen.append(tidy) }
    }

    func remove(_ label: String) {
        held = true
        chosen.removeAll { $0.lowercased() == label.lowercased() }
    }

    /// Follows the shared page's site; says plainly when it has no feed.
    func follow() {
        guard let link, let client else { return }
        held = true
        following = true
        Task {
            do {
                switch try await client.follow(url: link) {
                case let .new(title): followed = "Following \(title). New posts arrive in your library."
                case let .existing(title): followed = "You already follow \(title)."
                }
            } catch let failure as ShareClient.Failure where failure.code == "feed_not_found" {
                followed = "This site has no RSS or Atom feed to follow."
            } catch let failure as ShareClient.Failure where failure.code == "feed_unavailable" {
                followed = "The site’s feed couldn’t be reached. Try again later."
            } catch {
                followed = error.localizedDescription
            }
            following = false
        }
    }

    /// Saves the picked tags, added to any the article has, then closes.
    func finish() {
        // Kept offline: the tags wait with the link.
        if case let .kept(url) = outcome {
            if !chosen.isEmpty, let owner = client?.connection.owner { SavedOffline.add(url: url, tags: chosen, owner: owner) }
            close?()
            return
        }
        guard case let .saved(id, _, _, existing) = outcome, !chosen.isEmpty, let client else { close?(); return }
        savingTags = true
        Task {
            do {
                try await client.setTags(id: id, tags: existing + chosen)
                close?()
            } catch {
                savingTags = false
                outcome = .problem("Couldn’t save the tags", "The article is saved; add tags from the app. \(error.localizedDescription)")
            }
        }
    }

    private static func loadPDF(_ provider: NSItemProvider) async throws -> (String, Data) {
        let name = provider.suggestedName.map { $0.hasSuffix(".pdf") ? $0 : $0 + ".pdf" } ?? "document.pdf"
        // As a file, so its size is known before it is read: a share extension has little memory.
        let data: Data = try await withCheckedThrowingContinuation { done in
            _ = provider.loadFileRepresentation(for: .pdf, openInPlace: false) { url, _, error in
                guard let url else { return done.resume(throwing: error ?? ShareClient.Failure(message: "The PDF could not be read.")) }
                let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                guard size <= ShareClient.maxPdfBytes else { return done.resume(throwing: ShareClient.Failure(message: "PDFs up to 25 MB can be saved.")) }
                do { done.resume(returning: try Data(contentsOf: url)) } catch { done.resume(throwing: error) }
            }
        }
        guard data.count <= ShareClient.maxPdfBytes else { throw ShareClient.Failure(message: "PDFs up to 25 MB can be saved.") }
        return (name, data)
    }

    private static func loadLink(_ providers: [NSItemProvider]) async -> String? {
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            if let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, url.scheme == "http" || url.scheme == "https" {
                return url.absoluteString
            }
        }
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            if let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String, let link = firstLink(in: text) {
                return link
            }
        }
        return nil
    }

    static func firstLink(in text: String) -> String? {
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let range = NSRange(text.startIndex..., in: text)
        return detector?.matches(in: text, range: range).compactMap(\.url).first { $0.scheme == "http" || $0.scheme == "https" }?.absoluteString
    }
}

struct ShareView: View {
    @Bindable var model: ShareModel

    var body: some View {
        VStack {
            Spacer()
            VStack(alignment: .leading, spacing: 16) {
                Label("Wallaby", systemImage: "book.pages").font(.headline)
                switch model.outcome {
                case let .saving(detail):
                    HStack(spacing: 12) {
                        ProgressView()
                        VStack(alignment: .leading) {
                            Text("Saving to your library…")
                            if let detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                case let .saved(_, title, existing, _):
                    if model.locked {
                        Label("Saved", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    } else {
                    Label(existing ? "Already in your library" : "Saved", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    Text(title).font(.system(.title3, design: .serif)).lineLimit(3)
                    TagPickerView(chosen: model.chosen, suggestions: model.suggestions, typed: $model.typed, onAdd: model.add, onRemove: model.remove)
                        .onChange(of: model.typed) { _, _ in model.held = true }
                    }
                    if model.link != nil && !model.locked {
                        if let followed = model.followed {
                            Text(followed).font(.callout).foregroundStyle(.secondary)
                        } else {
                            Button { model.follow() } label: { Label("Follow this site", systemImage: "dot.radiowaves.up.forward") }
                                .disabled(model.following)
                        }
                    }
                case .kept:
                    Label("Saved on this phone", systemImage: "icloud.slash").foregroundStyle(.secondary)
                    Text("It goes to your library when you open Wallaby with a connection.").foregroundStyle(.secondary)
                    if !model.locked {
                    TagPickerView(chosen: model.chosen, suggestions: model.suggestions, typed: $model.typed, onAdd: model.add, onRemove: model.remove)
                        .onChange(of: model.typed) { _, _ in model.held = true }
                    }
                case let .problem(title, message):
                    Label(title, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red)
                    Text(message).foregroundStyle(.secondary)
                }
                Button(model.chosen.isEmpty ? "Done" : "Save tags") { model.finish() }
                    .disabled(model.savingTags)
                    .buttonStyle(.borderedProminent)
                    .frame(maxWidth: .infinity)
            }
            .padding(24)
            .background(RoundedRectangle(cornerRadius: 28).fill(Color(.systemBackground)))
            .padding()
        }
        .background(Color.black.opacity(0.2).ignoresSafeArea())
    }
}
