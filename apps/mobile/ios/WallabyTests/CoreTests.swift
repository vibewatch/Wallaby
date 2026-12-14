import XCTest
import WallabyCore
@testable import Wallaby

/// The shared Kotlin core as Swift sees it.
final class CoreTests: XCTestCase {
    func testConnectionLinkFromSettingsQRCode() throws {
        let link = try XCTUnwrap(try AddressesKt.connectionLink(link: "wallaby://connect?url=https%3A%2F%2Fread.example.com%2F&token=wb_abc"))
        XCTAssertEqual(link.address, "https://read.example.com")
        XCTAssertEqual(link.token, "wb_abc")
        XCTAssertNil(try AddressesKt.connectionLink(link: "https://read.example.com"))
    }

    func testInvalidAddressThrowsInsteadOfCrashing() {
        XCTAssertThrowsError(try AddressesKt.instanceAddress(input: "not an address"))
        XCTAssertEqual(try AddressesKt.instanceAddress(input: "read.example.com/"), "https://read.example.com")
    }

    func testReaderDocumentKeepsScriptsOut() {
        let entry = Entry(
            id: "e1", url: "https://example.com/a", title: "A tidy article", summary: nil, domain: "example.com",
            readingTime: 3, previewImage: nil, archived: false, starred: false, tags: ["notes"], readingProgress: 0,
            extractionFailed: false, createdAt: "", content: "<p>Hello <script>alert(1)</script></p>", snapshot: nil,
            authors: [], publishedAt: nil, language: "en", listenParagraph: nil, video: nil
        )
        let html = ReaderDocumentKt.readerDocument(entry: entry, dark: true, style: ClientsKt.defaultReaderStyle())
        XCTAssertTrue(html.contains("A tidy article"))
        XCTAssertTrue(html.contains("Content-Security-Policy"))
        XCTAssertTrue(html.contains("default-src 'none'"), "Nothing runs or loads but images, media and inline styles")
    }

    func testArticleTextSelectionQuotesWithContext() throws {
        let texts = ["The platypus is a mammal.", "It lays eggs."]
        let selection = try XCTUnwrap(ArticleText.shared.selection(texts: texts, index: 0, range: KotlinIntRange(start: 4, endInclusive: 11)))
        XCTAssertEqual(selection.quote, "platypus")
    }

    func testStoredConnectionRoundTrips() {
        ConnectionStore.clear()
        XCTAssertNil(ConnectionStore.load())
        let stored = StoredConnection(baseUrl: "https://read.example.com", token: "wb_test")
        ConnectionStore.save(stored)
        XCTAssertEqual(ConnectionStore.load(), stored)
        ConnectionStore.clear()
        XCTAssertNil(ConnectionStore.load())
    }
}

/// The natural voice on ONNX Runtime, from the model bundled in the app.
final class VoiceTests: XCTestCase {
    func testBundledVoiceSpeaksAndTimesEveryToken() throws {
        XCTAssertNotNil(VoiceModel.url(), "The voice model is bundled")
        let model = VoiceModel.load()
        let ids: [Int64] = [0, 50, 83, 54, 156, 57, 135, 0]
        let input = KotlinLongArray(size: Int32(ids.count))
        for (index, id) in ids.enumerated() { input.set(index: Int32(index), value: id) }
        let synthesis = try model.synthesize(inputIds: input, voice: 0, speed: 1)
        XCTAssertGreaterThan(synthesis.samples.size, 12_000, "At least half a second of audio")
        XCTAssertEqual(synthesis.durations.size, Int32(ids.count), "One duration per token")
        var peak: Float = 0
        for index in 0..<synthesis.samples.size { peak = max(peak, abs(synthesis.samples.get(index: index))) }
        XCTAssertGreaterThan(peak, 0.05, "Not silence")
    }

    func testMissingModelFailsWithAReason() {
        let engine = VoiceEngine(model: Data())
        XCTAssertNil(engine.run(inputIds: Data(count: 8), tokenCount: 1, voice: 0, speed: 1))
        XCTAssertNotNil(engine.lastError)
    }
}
