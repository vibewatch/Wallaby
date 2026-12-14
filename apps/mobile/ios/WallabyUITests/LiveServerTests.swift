import XCTest

/// The app against a real Wallaby instance, seeded by `apps/web/scripts/seed-mobile-e2e.ts`: one
/// reader on Plus with three short English articles. CI starts the server and passes its address
/// and token as `TEST_RUNNER_WALLABY_E2E_URL` and `TEST_RUNNER_WALLABY_E2E_TOKEN`; without them
/// these tests are skipped.
final class LiveServerTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_E2E_URL"], let token = environment["WALLABY_E2E_TOKEN"] else {
            throw XCTSkip("No test instance: set TEST_RUNNER_WALLABY_E2E_URL and TEST_RUNNER_WALLABY_E2E_TOKEN")
        }
        app = XCUIApplication()
        app.launchArguments = ["-WallabyUITestReset"]
        app.launch()
        let field = app.textFields["address"]
        XCTAssertTrue(field.waitForExistence(timeout: 90))
        field.tap()
        field.typeText(address)
        app.secureTextFields["token"].tap()
        app.secureTextFields["token"].typeText(token)
        app.buttons["connect"].tap()
        XCTAssertTrue(app.staticTexts["How tides work"].waitForExistence(timeout: 60), "The library lists the seeded articles")
        // The system offers to keep the token with the passwords; the test doesn't want it to.
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 10) {
            notNow.tap()
            XCTAssertTrue(notNow.waitForNonExistence(timeout: 10))
        }
    }

    /// Reading, the text view with a highlight and its note, listening with the natural voice, the mini player, the queue,
    /// settings saved on the instance, and Studio's notice when the instance has no AI provider.
    func testReadListenQueueSettingsAndStudio() throws {
        // The reader shows the article.
        openArticle("How tides work")
        XCTAssertTrue(element("article").waitForExistence(timeout: 30), "The article page renders")

        // The text view shows the paragraphs from the instance, and switches back.
        app.buttons["Show as text, to highlight"].tap()
        XCTAssertTrue(containing("The moon pulls on the oceans").waitForExistence(timeout: 30), "The text view shows the paragraphs")

        // Selecting a word offers Highlight; the highlight then takes a note, and both reach the instance.
        let paragraph = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "The moon pulls on the oceans")).firstMatch
        paragraph.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.2)).press(forDuration: 1.2)
        let highlight = app.buttons["Highlight"]
        XCTAssertTrue(highlight.waitForExistence(timeout: 15), "Selecting words offers Highlight")
        highlight.tap()
        XCTAssertTrue(highlight.waitForNonExistence(timeout: 15))
        app.buttons["More"].tap()
        app.buttons["Highlights"].tap()
        XCTAssertTrue(app.navigationBars["Highlights"].waitForExistence(timeout: 15))
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "“")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "The highlight is listed")
        row.press(forDuration: 1.2)
        app.buttons["Add a note"].tap()
        let note = app.alerts.textFields.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 15))
        note.typeText("Remember the tides")
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(containing("Remember the tides").waitForExistence(timeout: 15), "The note shows under the highlight")
        app.navigationBars["Highlights"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Highlights"].waitForNonExistence(timeout: 15))

        app.buttons["Show the page"].tap()
        XCTAssertTrue(element("article").waitForExistence(timeout: 30))

        // Listening speaks paragraph after paragraph with the on-device voice.
        app.buttons["Listen"].tap()
        allowNotificationsIfAsked()
        // An earlier attempt may have left progress on the instance; start over if asked.
        let fromStart = app.buttons["Start from the beginning"]
        if fromStart.waitForExistence(timeout: 5) { fromStart.tap() }
        let status = app.staticTexts["listen-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30), "The listen panel opens")
        // Past the first paragraph and still going: the article is long enough to keep playing below.
        wait(for: status, matching: "Paragraph ([2-9]|1[0-2]) of 12", timeout: 240)

        // Away from the article, the mini player keeps it going and pauses and resumes it.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let mini = app.staticTexts["mini-status"]
        XCTAssertTrue(mini.waitForExistence(timeout: 30), "The mini player shows what is playing")
        XCTAssertTrue(app.staticTexts["How tides work"].exists)
        app.buttons["Pause"].tap()
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 15), "Paused")
        app.buttons["Play"].tap()
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 30), "Playing again")
        app.buttons["Stop listening"].tap()
        XCTAssertTrue(mini.waitForNonExistence(timeout: 15), "Stopping hides the mini player")

        // Another article goes into the listen queue from the reader, and shows on the queue screen.
        openArticle("Why bees dance")
        XCTAssertTrue(element("article").waitForExistence(timeout: 30))
        app.buttons["More"].tap()
        app.buttons["Add to listen queue"].tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["Listen queue"].tap()
        XCTAssertTrue(app.navigationBars["Listen queue"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Why bees dance"].waitForExistence(timeout: 30), "The queued article is listed")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Settings are saved on the instance: they come back after leaving and reopening.
        openSettings()
        let autoArchive = app.switches["auto-archive"]
        XCTAssertTrue(autoArchive.waitForExistence(timeout: 30))
        XCTAssertEqual(autoArchive.value as? String, "0")
        // The switch itself, not its label: a tap on the label of a Form toggle does nothing.
        if autoArchive.switches.firstMatch.exists {
            autoArchive.switches.firstMatch.tap()
        } else {
            autoArchive.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        }
        wait(for: autoArchive, value: "1", timeout: 15)
        sleep(2) // Let the change reach the instance before the screen reloads it.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        openSettings()
        XCTAssertTrue(app.switches["auto-archive"].waitForExistence(timeout: 30))
        wait(for: app.switches["auto-archive"], value: "1", timeout: 15)
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Studio says plainly that the instance has no AI provider.
        openArticle("A short history of bread")
        XCTAssertTrue(element("article").waitForExistence(timeout: 30))
        app.buttons["Studio: summary and questions"].tap()
        XCTAssertTrue(app.staticTexts["studio-unavailable"].waitForExistence(timeout: 30), "Studio explains that it is not set up")
    }

    /// The library row is one button whose label ends with the title; tapping the title text
    /// inside it doesn't always open it.
    private func openArticle(_ title: String) {
        let row = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The library lists “\(title)”")
        row.tap()
    }

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func containing(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch
    }

    private func openSettings() {
        app.buttons["More"].tap()
        app.buttons["Settings"].tap()
    }

    /// Listening asks once for notifications (for the daily briefing); allow it if the system asks.
    private func allowNotificationsIfAsked() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
    }

    private func wait(for element: XCUIElement, matching pattern: String, timeout: TimeInterval) {
        let reached = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label MATCHES %@", pattern), object: element)
        XCTAssertEqual(XCTWaiter().wait(for: [reached], timeout: timeout), .completed, "Expected “\(pattern)”, saw “\(element.label)”")
    }

    private func wait(for element: XCUIElement, value: String, timeout: TimeInterval) {
        let reached = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)
        XCTAssertEqual(XCTWaiter().wait(for: [reached], timeout: timeout), .completed, "Expected value \(value), saw \(String(describing: element.value))")
    }
}
