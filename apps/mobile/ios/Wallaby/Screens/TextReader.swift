import SwiftUI
import UIKit
import WallabyCore

/// The article as plain paragraphs: for highlighting (select words, then Highlight), for reading
/// a translation under each paragraph, and for following the voice word by word.
struct TextReader: View {
    let paragraphs: [TextParagraph]
    let style: ReaderStyle
    let narration: NarrationState?
    let following: Bool
    @Binding var scrollTarget: Int?
    let onHighlight: (Int, NSRange) -> Void
    @State private var selection: (paragraph: Int, range: NSRange)?
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// How far Dynamic Type scales body text, applied to the reader's own size for translations.
    @ScaledMetric(relativeTo: .body) private var textScale: CGFloat = 1

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CGFloat(style.fontSize)) {
                    ForEach(paragraphs, id: \.index) { paragraph in
                        let index = Int(paragraph.index)
                        let spoken = narration.flatMap { Int($0.paragraph) == index ? $0 : nil }
                        VStack(alignment: .leading, spacing: 6) {
                            ReadParagraph(paragraph: paragraph, style: style, sentence: spoken?.sentence?.nsRange, spoken: spoken == nil ? nil : app.spoken) { range in
                                if range.length > 0 {
                                    selection = (paragraph: index, range: range)
                                } else if selection?.paragraph == index {
                                    selection = nil
                                }
                            }
                            if let translation = paragraph.translation {
                                Text(translation)
                                    .font(.system(size: CGFloat(style.fontSize) * 0.9 * textScale))
                                    .foregroundStyle(.secondary)
                                    .accessibilityLabel("Translation: \(translation)")
                            }
                        }
                        .id(index)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 24)
                .padding(.bottom, 120)
            }
            .onChange(of: narration?.paragraph) { _, now in
                guard following, let now else { return }
                if reduceMotion {
                    proxy.scrollTo(Int(now), anchor: .top)
                } else {
                    withAnimation { proxy.scrollTo(Int(now), anchor: .top) }
                }
            }
            .onChange(of: scrollTarget, initial: true) { _, target in
                guard let target else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { withAnimation { proxy.scrollTo(target, anchor: .top) } }
                scrollTarget = nil
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if let selection {
                Button {
                    onHighlight(selection.paragraph, selection.range)
                    self.selection = nil
                } label: {
                    Label("Highlight", systemImage: "highlighter")
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(Capsule().fill(Color.accentColor))
                        .foregroundStyle(.white)
                }
                .padding(20)
                .padding(.bottom, 100)
            }
        }
    }
}

/// A paragraph, with the word being spoken marked when it is the one read: only this view reads
/// [Spoken.word], so only the paragraph being read is drawn again as the voice moves on.
private struct ReadParagraph: View {
    let paragraph: TextParagraph
    let style: ReaderStyle
    let sentence: NSRange?
    let spoken: Spoken?
    let onSelect: (NSRange) -> Void

    var body: some View {
        ParagraphText(paragraph: paragraph, style: style, sentence: sentence, word: spoken?.word?.nsRange, onSelect: onSelect)
    }
}

/// One paragraph in a read-only text view, for its native selection.
struct ParagraphText: UIViewRepresentable {
    let paragraph: TextParagraph
    let style: ReaderStyle
    let sentence: NSRange?
    let word: NSRange?
    let onSelect: (NSRange) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onSelect: onSelect) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.delegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.onSelect = onSelect
        // The reader is drawn again as the voice moves from sentence to sentence; only a paragraph
        // whose own marks changed is styled and laid out again.
        let inputs = Inputs(paragraph: paragraph, style: style, sentence: sentence, word: word, size: view.traitCollection.preferredContentSizeCategory)
        guard context.coordinator.inputs != inputs else { return }
        context.coordinator.inputs = inputs
        view.attributedText = attributed()
    }

    /// What the styled text is made from: the paragraph (the same object until the article's
    /// paragraphs are made again), the style, the marks, and the Dynamic Type size.
    struct Inputs: Equatable {
        let paragraph: TextParagraph
        let style: ReaderStyle
        let sentence: NSRange?
        let word: NSRange?
        let size: UIContentSizeCategory

        static func == (a: Inputs, b: Inputs) -> Bool {
            a.paragraph === b.paragraph && a.style == b.style && a.sentence == b.sentence && a.word == b.word && a.size == b.size
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? uiView.window?.bounds.width ?? 390
        let coordinator = context.coordinator
        // Laying the text out is the costly part: a paragraph whose text and width are unchanged keeps its size.
        if let measured = coordinator.measured, measured.width == width, measured.inputs == coordinator.inputs { return measured.size }
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let fitted = CGSize(width: width, height: ceil(size.height))
        coordinator.measured = Measured(width: width, inputs: coordinator.inputs, size: fitted)
        return fitted
    }

    /// The size last worked out, for the width and the inputs it was worked out for.
    struct Measured {
        let width: CGFloat
        let inputs: Inputs?
        let size: CGSize
    }

    private func attributed() -> NSAttributedString {
        let size = CGFloat(style.fontSize)
        var font = UIFont.systemFont(ofSize: size)
        if style.serif, let serif = font.fontDescriptor.withDesign(.serif) { font = UIFont(descriptor: serif, size: size) }
        let layout = NSMutableParagraphStyle()
        layout.lineHeightMultiple = CGFloat(style.lineHeight) / 1.2
        let text = NSMutableAttributedString(string: paragraph.text, attributes: [
            .font: UIFontMetrics(forTextStyle: .body).scaledFont(for: font),
            .foregroundColor: UIColor.label,
            .paragraphStyle: layout,
            .kern: CGFloat(style.letterSpacing) * size,
        ])
        let length = text.length
        func clamp(_ range: NSRange) -> NSRange? {
            let start = max(0, min(range.location, length))
            let end = max(start, min(range.location + range.length, length))
            return end > start ? NSRange(location: start, length: end - start) : nil
        }
        for highlight in paragraph.highlights {
            if let range = clamp(highlight.range.nsRange) { text.addAttribute(.backgroundColor, value: UIColor.systemYellow.withAlphaComponent(0.4), range: range) }
        }
        if let sentence, let range = clamp(sentence) { text.addAttribute(.backgroundColor, value: UIColor.tintColor.withAlphaComponent(0.12), range: range) }
        if let word, let range = clamp(word) { text.addAttribute(.backgroundColor, value: UIColor.tintColor.withAlphaComponent(0.35), range: range) }
        return text
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var onSelect: (NSRange) -> Void
        var inputs: Inputs?
        var measured: Measured?

        init(onSelect: @escaping (NSRange) -> Void) { self.onSelect = onSelect }

        func textViewDidChangeSelection(_ textView: UITextView) {
            onSelect(textView.selectedRange)
        }
    }
}

/// Size, typeface, spacing and tint, kept on this phone.
struct TypographySheet: View {
    @Binding var style: ReaderStyle

    var body: some View {
        NavigationStack {
            Form {
                Section("Text size") {
                    Stepper("\(style.fontSize) points", value: Binding(get: { Int(style.fontSize) }, set: { update(fontSize: Int32($0)) }),
                            in: Int(ReaderStyle.Companion.shared.sizes.first)...Int(ReaderStyle.Companion.shared.sizes.last))
                }
                Section("Typeface") {
                    Picker("Typeface", selection: Binding(get: { style.serif }, set: { update(serif: $0) })) {
                        Text("Serif").tag(true)
                        Text("Sans serif").tag(false)
                    }
                    .pickerStyle(.segmented)
                }
                Section("Line spacing") {
                    Picker("Line spacing", selection: Binding(get: { style.lineHeight }, set: { update(lineHeight: $0) })) {
                        ForEach(Array(zip(["Compact", "Comfortable", "Airy", "Widest"], ReaderStyle.Companion.shared.lineHeights)), id: \.0) { label, value in
                            Text(label).tag(value.floatValue)
                        }
                    }
                    .pickerStyle(.segmented)
                }
                Section("Letter spacing") {
                    Picker("Letter spacing", selection: Binding(get: { style.letterSpacing }, set: { update(letterSpacing: $0) })) {
                        ForEach(Array(zip(["Normal", "Wide", "Wider", "Widest"], ReaderStyle.Companion.shared.letterSpacings)), id: \.0) { label, value in
                            Text(label).tag(value.floatValue)
                        }
                    }
                    .pickerStyle(.segmented)
                }
                Section("Background tint") {
                    Picker("Background tint", selection: Binding(get: { style.tint }, set: { update(tint: $0) })) {
                        ForEach(ReaderTint.entries, id: \.self) { tint in Text(tint.label).tag(tint) }
                    }
                    .pickerStyle(.segmented)
                }
            }
            .navigationTitle("Text settings")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }

    private func update(fontSize: Int32? = nil, serif: Bool? = nil, lineHeight: Float? = nil, letterSpacing: Float? = nil, tint: ReaderTint? = nil) {
        style = ReaderStyle(
            fontSize: fontSize ?? style.fontSize,
            serif: serif ?? style.serif,
            lineHeight: lineHeight ?? style.lineHeight,
            letterSpacing: letterSpacing ?? style.letterSpacing,
            tint: tint ?? style.tint
        )
    }
}
