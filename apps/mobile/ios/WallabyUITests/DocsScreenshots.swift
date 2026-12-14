import XCTest

/// Takes the iOS screenshots in docs/images/ios/ from the instance `apps/web/scripts/docs/seed.ts`
/// builds. The `ios-screenshots` workflow starts that instance and passes
/// `TEST_RUNNER_WALLABY_DOCS_URL`, `TEST_RUNNER_WALLABY_DOCS_TOKEN`, and
/// `TEST_RUNNER_WALLABY_DOCS_SCREENSHOTS` (a directory on the Mac; the simulator writes to it
/// directly). Without them this test is skipped.
final class DocsScreenshots: XCTestCase {
    private var app: XCUIApplication!
    private var output: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_DOCS_URL"], let token = environment["WALLABY_DOCS_TOKEN"],
              let directory = environment["WALLABY_DOCS_SCREENSHOTS"] else {
            throw XCTSkip("No docs instance: set TEST_RUNNER_WALLABY_DOCS_URL, _TOKEN, and _SCREENSHOTS")
        }
        output = URL(fileURLWithPath: directory, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        app = XCUIApplication()
        // Not offering to save a link the simulator may have on its pasteboard (shared with the Mac).
        app.launchArguments = ["-WallabyUITestReset", "-copied.offer", "NO"]
        app.launch()
        let field = app.textFields["address"]
        XCTAssertTrue(field.waitForExistence(timeout: 90))
        shot("connect")
        field.tap()
        field.typeText(address)
        app.buttons["API token"].tap()
        app.secureTextFields["token"].tap()
        app.secureTextFields["token"].typeText(token)
        app.buttons["connect"].tap()
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 10) {
            notNow.tap()
            XCTAssertTrue(notNow.waitForNonExistence(timeout: 10))
        }
        let skip = app.buttons["intro-skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 60))
        skip.tap()
        XCTAssertTrue(app.staticTexts["Why phone batteries wear out"].waitForExistence(timeout: 60), "The library lists the seeded articles")
    }

    func testScreenshots() throws {
        sleep(3) // Let the thumbnails load.
        shot("library")

        openArticle("Why phone batteries wear out")
        XCTAssertTrue(element("article").waitForExistence(timeout: 30))
        waitForPage(showing: "A lithium-ion battery")
        shot("reader")

        // Listening, past the first paragraph so a word is highlighted mid-sentence.
        app.buttons["Listen"].firstMatch.tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        if springboard.buttons["Allow"].waitForExistence(timeout: 5) { springboard.buttons["Allow"].tap() }
        let fromStart = app.buttons["Start from the beginning"]
        if fromStart.waitForExistence(timeout: 5) { fromStart.tap() }
        let status = app.staticTexts["listen-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30), "The listen panel opens")
        wait(for: status, matching: "Paragraph [2-7] of 7", timeout: 240)
        sleep(2)
        shot("listen")
        app.buttons["Stop listening"].firstMatch.tap()

        // Studio: the summary the seed made, then the audio overview.
        app.buttons["Studio: summary and questions"].tap()
        XCTAssertTrue(app.staticTexts["Key points"].waitForExistence(timeout: 60), "The summary shows")
        sleep(1)
        shot("studio")
        app.buttons["Audio overview"].tap()
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 60), "The seeded audio overview is listed")
        sleep(1)
        shot("audio-overview")
        app.swipeDown(velocity: .fast)
        sleep(2)

        // The seeded Chinese translation, under each paragraph.
        app.buttons["More"].tap()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Translate'")).firstMatch.tap()
        XCTAssertTrue(containing("锂离子").waitForExistence(timeout: 90), "The translation shows")
        sleep(2)
        shot("translation")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // A Chinese article.
        openArticle("城市里的茶馆")
        XCTAssertTrue(element("article").waitForExistence(timeout: 30))
        waitForPage(showing: "在成都")
        shot("reader-chinese")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["Listen queue"].tap()
        XCTAssertTrue(app.navigationBars["Listen queue"].waitForExistence(timeout: 15))
        sleep(2)
        shot("queue")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["More"].tap()
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.switches["auto-archive"].waitForExistence(timeout: 30))
        sleep(1)
        shot("settings")
    }

    /// Saves the screen to the output directory, and attaches it to the result bundle too.
    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        do {
            try screenshot.pngRepresentation.write(to: output.appendingPathComponent("\(name).png"))
        } catch {
            XCTFail("Could not save \(name).png: \(error)")
        }
    }

    /// The article page exists before the web view has drawn it; wait for its text to show.
    private func waitForPage(showing text: String) {
        XCTAssertTrue(containing(text).waitForExistence(timeout: 60), "The article page shows “\(text)”")
        sleep(3)
    }

    private func openArticle(_ title: String) {
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The library lists “\(title)”")
        row.tap()
    }

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func containing(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch
    }

    private func wait(for element: XCUIElement, matching pattern: String, timeout: TimeInterval) {
        let reached = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label MATCHES %@", pattern), object: element)
        XCTAssertEqual(XCTWaiter().wait(for: [reached], timeout: timeout), .completed, "Expected “\(pattern)”, saw “\(element.label)”")
    }
}
