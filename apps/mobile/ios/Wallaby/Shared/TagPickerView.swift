import SwiftUI

/// Lays out its views in rows, wrapping to the next row like words in a line.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(for: subviews, width: proposal.width ?? .infinity)
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(for: subviews, width: bounds.width) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var indices: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func rows(for subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}

/// Chooses tags: the chosen ones as chips that remove themselves when tapped, a field for a new or
/// existing one (a comma or Return adds it, as on the web), and [suggestions] to tap.
struct TagPickerView: View {
    let chosen: [String]
    let suggestions: [String]
    @Binding var typed: String
    let onAdd: (String) -> Void
    let onRemove: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !chosen.isEmpty {
                FlowLayout {
                    ForEach(chosen, id: \.self) { label in
                        Button { onRemove(label) } label: {
                            Label("#\(label)", systemImage: "xmark").labelStyle(TrailingIconLabelStyle())
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .accessibilityLabel("Remove \(label)")
                    }
                }
            }
            TextField("Add a tag", text: $typed)
                .textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit(addTyped)
                .onChange(of: typed) { _, now in if now.hasSuffix(",") { typed = String(now.dropLast()); addTyped() } }
                .accessibilityIdentifier("tag-field")
            if !suggestions.isEmpty {
                FlowLayout {
                    ForEach(suggestions, id: \.self) { label in
                        Button("#\(label)") { onAdd(label); typed = "" }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                    }
                }
            }
        }
    }

    private func addTyped() {
        let label = typed.trimmingCharacters(in: .whitespaces)
        if !label.isEmpty { onAdd(label) }
        typed = ""
    }
}

private struct TrailingIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.title; configuration.icon.imageScale(.small) }
    }
}
