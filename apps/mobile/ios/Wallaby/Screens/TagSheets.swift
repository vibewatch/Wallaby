import SwiftUI
import WallabyCore

/// Edits an article's tags; [onSave] gets the new list.
struct TagEditorSheet: View {
    let graph: WallabyGraph
    let title: String
    let current: [String]
    let onSave: ([String]) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: [String]
    @State private var all: [LibraryTag] = []
    @State private var typed = ""

    init(graph: WallabyGraph, title: String, current: [String], onSave: @escaping ([String]) -> Void) {
        self.graph = graph
        self.title = title
        self.current = current
        self.onSave = onSave
        _chosen = State(initialValue: current)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(title).font(.callout).foregroundStyle(.secondary).lineLimit(2)
                    TagPickerView(
                        chosen: chosen,
                        suggestions: Tags.shared.suggestions(all: all, typed: typed, chosen: chosen, limit: 12).map(\.label),
                        typed: $typed,
                        onAdd: { chosen = Tags.shared.add(chosen: chosen, label: $0) },
                        onRemove: { chosen = Tags.shared.remove(chosen: chosen, label: $0) }
                    )
                }
                .padding()
            }
            .navigationTitle("Tags")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { onSave(chosen); dismiss() }.disabled(chosen == current)
                }
            }
            .task { all = (try? await graph.library.tags()) ?? [] }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Picks the tag the library shows, or all articles.
struct TagFilterSheet: View {
    let graph: WallabyGraph
    let selected: LibraryTag?
    let onSelect: (LibraryTag?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var all: [LibraryTag]?
    @State private var typed = ""

    var body: some View {
        NavigationStack {
            List {
                if let all {
                    if all.isEmpty {
                        Text("No tags yet. Add them from an article’s menu.").foregroundStyle(.secondary)
                    }
                    if selected != nil {
                        Button { onSelect(nil); dismiss() } label: { Label("All articles", systemImage: "xmark.circle") }
                    }
                    ForEach(Tags.shared.suggestions(all: all, typed: typed, chosen: [], limit: Int32(all.count)), id: \.label) { tag in
                        Button { onSelect(tag); dismiss() } label: {
                            HStack {
                                Text("#\(tag.label)").foregroundStyle(.primary)
                                Spacer()
                                if tag.label == selected?.label { Image(systemName: "checkmark") }
                                if tag.entryCount > 0 { Text("\(tag.entryCount)").foregroundStyle(.secondary) }
                            }
                        }
                    }
                } else {
                    ProgressView()
                }
            }
            .searchable(text: $typed, prompt: "Find a tag")
            .navigationTitle("Show articles tagged")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .task { all = (try? await graph.library.tags()) ?? [] }
        }
        .presentationDetents([.medium, .large])
    }
}
