import PhotosUI
import SwiftUI
import WallabyCore

/// Adds a passage from a paper book: photograph the page (or pick a photo) and the phone reads its
/// text, or type it; then name the book. Each book is one article in the library and each passage a
/// highlight on it, so book quotes come back in review and go to Obsidian with the rest.
struct PassageScreen: View {
    let graph: WallabyGraph
    /// Called with the book's id once the passage is added.
    let onAdded: (String) -> Void
    @State private var title = ""
    @State private var author = ""
    @State private var page = ""
    @State private var passage = ""
    @State private var note = ""
    @State private var books: [Book] = []
    @State private var photo: PhotosPickerItem?
    @State private var photographing = false
    @State private var reading = false
    @State private var adding = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { photographing = true } label: { Label("Photograph the page", systemImage: "camera") }
                }
                PhotosPicker(selection: $photo, matching: .images) { Label("Choose a photo", systemImage: "photo.on.rectangle") }
                TextField(reading ? "Reading the photo…" : "Passage", text: $passage, axis: .vertical)
                    .lineLimit(4...)
                    .accessibilityIdentifier("passage")
            } footer: {
                Text("Keep just the lines you want: the photo's whole page is read.")
            }
            Section("Book") {
                TextField("Title", text: $title).accessibilityIdentifier("book-title")
                // The books passages went to lately, to add to the same one again.
                let suggestions = books.filter { title.isEmpty || ($0.title.localizedCaseInsensitiveContains(title) && $0.title != title) }.prefix(3)
                ForEach(Array(suggestions), id: \.id) { book in
                    Button { title = book.title; author = book.author } label: {
                        Label(book.author.isEmpty ? book.title : "\(book.title) · \(book.author)", systemImage: "book.closed")
                    }
                }
                TextField("Author", text: $author)
                TextField("Page", text: $page).keyboardType(.numberPad)
            }
            Section("Note") {
                TextField("Why it matters", text: $note, axis: .vertical).lineLimit(2...)
            }
            if let error {
                Text(error).foregroundStyle(.red)
            }
            Button(adding ? "Adding…" : "Add passage", action: add)
                .disabled(adding || reading || title.trimmingCharacters(in: .whitespaces).isEmpty || passage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .navigationTitle("Book passage")
        .task { books = (try? await graph.api.books()) ?? [] }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task {
                guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
                    error = TextScan.Failure.unreadable.localizedDescription
                    return
                }
                await read(image)
            }
        }
        .fullScreenCover(isPresented: $photographing) {
            CameraPicker { image in
                photographing = false
                if let image { Task { await read(image) } }
            }
            .ignoresSafeArea()
        }
    }

    private func read(_ image: UIImage) async {
        reading = true
        error = nil
        defer { reading = false }
        do {
            let text = try await TextScan.read(image)
            if text.isEmpty { error = "No text was found in the photo." }
            else { passage = passage.isEmpty ? text : passage + "\n\n" + text }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func add() {
        adding = true
        error = nil
        Task {
            defer { adding = false }
            do {
                let added = try await graph.api.addPassage(title: title, author: author, passage: passage, note: note, page: Int32(page).map { KotlinInt(value: $0) })
                onAdded(added.book.id)
            } catch {
                self.error = error.message
            }
        }
    }
}

/// The camera, for one photo of a page.
private struct CameraPicker: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}
