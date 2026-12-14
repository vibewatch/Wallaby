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
        case saved(id: String, title: String, existing: Bool)
        case problem(String, String)
    }

    var outcome = Outcome.saving(nil)
    var close: (() -> Void)?

    func save(_ providers: [NSItemProvider]) async {
        guard let stored = ConnectionStore.load() else {
            outcome = .problem("Not connected yet", "Open Wallaby and connect it to your instance first, then share again.")
            return
        }
        let client = ShareClient(connection: stored)
        do {
            if let pdf = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) }) {
                outcome = .saving("PDF document")
                let (name, data) = try await ShareModel.loadPDF(pdf)
                show(try await client.upload(name: name, data: data))
            } else if let link = await ShareModel.loadLink(providers) {
                outcome = .saving(URL(string: link)?.host)
                show(try await client.save(url: link))
            } else {
                outcome = .problem("No link to save", "There is no web address in what was shared.")
            }
        } catch {
            outcome = .problem("Couldn’t save", error.localizedDescription)
        }
    }

    private func show(_ saved: ShareClient.Saved) {
        outcome = .saved(id: saved.id, title: saved.title, existing: !saved.created)
        Task {
            try? await Task.sleep(for: .seconds(5))
            if case .saved = outcome { close?() }
        }
    }

    private static func loadPDF(_ provider: NSItemProvider) async throws -> (String, Data) {
        let name = provider.suggestedName.map { $0.hasSuffix(".pdf") ? $0 : $0 + ".pdf" } ?? "document.pdf"
        let data: Data = try await withCheckedThrowingContinuation { done in
            _ = provider.loadDataRepresentation(for: .pdf) { data, error in
                if let data { done.resume(returning: data) } else { done.resume(throwing: error ?? ShareClient.Failure(message: "The PDF could not be read.")) }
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
    let model: ShareModel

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
                case let .saved(_, title, existing):
                    Label(existing ? "Already in your library" : "Saved", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    Text(title).font(.system(.title3, design: .serif)).lineLimit(3)
                case let .problem(title, message):
                    Label(title, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red)
                    Text(message).foregroundStyle(.secondary)
                }
                Button("Done") { model.close?() }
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
