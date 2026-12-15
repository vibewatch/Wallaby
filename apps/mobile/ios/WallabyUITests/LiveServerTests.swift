import XCTest

/// The app against a real Wallaby instance, seeded by `apps/web/scripts/seed-mobile-e2e.ts`: one
/// reader on Plus with three short English articles. CI starts the server and passes its address
/// and token as `TEST_RUNNER_WALLABY_E2E_URL` and `TEST_RUNNER_WALLABY_E2E_TOKEN`, and the reader's
/// username and password as `TEST_RUNNER_WALLABY_E2E_USERNAME` and `_PASSWORD`; without them
/// these tests are skipped.
final class LiveServerTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let address = environment["WALLABY_E2E_URL"], let token = environment["WALLABY_E2E_TOKEN"] else {
            throw XCTSkip("No test instance: set TEST_RUNNER_WALLABY_E2E_URL and TEST_RUNNER_WALLABY_E2E_TOKEN")
        }
        try startFromTheSeededLibrary(address: address, token: token)
        app = XCUIApplication()
        // Not offering to save a link the simulator may have on its pasteboard (shared with the Mac).
        app.launchArguments = ["-WallabyUITestReset", "-copied.offer", "NO"]
        app.launch()
        let field = app.textFields["address"]
        XCTAssertTrue(field.waitForExistence(timeout: 90))
        field.tap()
        field.typeText(address)
        // The account sign-in has its own test; the others connect with the token.
        if name.contains("testSignsInWithTheAccount") { return }
        app.buttons["API token"].tap()
        app.secureTextFields["token"].tap()
        app.secureTextFields["token"].typeText(token)
        app.buttons["connect"].tap()
        dismissPasswordOffer()
        let skip = app.buttons["intro-skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 60), "The introduction shows after connecting for the first time")
        // A tap while the introduction is still sliding in can be lost: tap again if it stays.
        skip.tap()
        if !skip.waitForNonExistence(timeout: 10) { skip.tap() }
        XCTAssertTrue(app.staticTexts["How tides work"].waitForExistence(timeout: 60), "The library lists the seeded articles")
    }

    /// Each test, and each retry of one, starts from the seeded library: the three articles unread and
    /// no article saved since, whatever an earlier attempt left. Highlights, tags and the queue are kept
    /// (the gate checks them at the end), and so are books.
    private func startFromTheSeededLibrary(address: String, token: String) throws {
        func call(_ method: String, _ path: String, _ body: [String: Any]? = nil) throws -> Data {
            var request = URLRequest(url: try XCTUnwrap(URL(string: "\(address)/api/\(path)")))
            request.httpMethod = method
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if let body {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
            }
            let answer = Answer()
            let done = expectation(description: "\(method) \(path)")
            URLSession.shared.dataTask(with: request) { data, _, error in
                answer.result = error.map { .failure($0) } ?? .success(data ?? Data())
                done.fulfill()
            }.resume()
            wait(for: [done], timeout: 30)
            return try answer.result.get()
        }
        let seeded: Set<String> = ["How tides work", "Why bees dance", "A short history of bread"]
        let listed = try JSONSerialization.jsonObject(with: call("GET", "entries?view=all&perPage=100")) as? [String: Any]
        for item in listed?["items"] as? [[String: Any]] ?? [] {
            guard let id = item["id"] as? String, let title = item["title"] as? String else { continue }
            let archived = item["archived"] as? Bool ?? false
            let url = item["url"] as? String ?? ""
            if seeded.contains(title) {
                if archived { _ = try call("PATCH", "entries/\(id)", ["archived": false]) }
            } else if !archived && !url.hasPrefix("https://book.wallaby.invalid/") {
                _ = try call("DELETE", "entries/\(id)")
            }
        }
    }

    /// The system offers to keep the token or password with the passwords; the test doesn't want it to.
    private func dismissPasswordOffer() {
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 10) {
            notNow.tap()
            if !notNow.waitForNonExistence(timeout: 10) { notNow.tap() }
            XCTAssertTrue(notNow.waitForNonExistence(timeout: 10))
        }
    }

    /// Signing in with the username and password makes a token for the phone; then the introduction,
    /// page by page, and the library.
    func testSignsInWithTheAccount() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let username = environment["WALLABY_E2E_USERNAME"], let password = environment["WALLABY_E2E_PASSWORD"] else {
            throw XCTSkip("Set TEST_RUNNER_WALLABY_E2E_USERNAME and TEST_RUNNER_WALLABY_E2E_PASSWORD")
        }
        XCTAssertTrue(app.textFields["username"].exists, "Signing in with the account is the default")
        app.textFields["username"].tap()
        app.textFields["username"].typeText(username)
        app.secureTextFields["password"].tap()
        app.secureTextFields["password"].typeText("not the password")
        app.buttons["connect"].tap()
        let refused = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "Problem", "password")).firstMatch
        XCTAssertTrue(refused.waitForExistence(timeout: 30), "A wrong password is explained")
        let field = app.secureTextFields["password"]
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20))
        field.typeText(password)
        app.buttons["connect"].tap()
        dismissPasswordOffer()
        let next = app.buttons["intro-next"]
        XCTAssertTrue(next.waitForExistence(timeout: 60), "The introduction shows after signing in")
        for _ in 0..<3 { next.tap() }
        XCTAssertTrue(app.buttons["Start reading"].waitForExistence(timeout: 10), "The last page starts reading")
        next.tap()
        XCTAssertTrue(app.staticTexts["How tides work"].waitForExistence(timeout: 60), "The library lists the reader's articles")
    }

    /// Reading, the text view with a highlight and its note, tagging and filtering by tag, listening with the natural voice, the mini player, the queue,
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
        let highlight = app.buttons["Highlight"]
        // A press while the text is still being laid out selects nothing: press again.
        for attempt in 0..<3 where !highlight.exists {
            paragraph.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.2)).press(forDuration: 1.2)
            _ = highlight.waitForExistence(timeout: attempt == 2 ? 15 : 5)
        }
        XCTAssertTrue(highlight.exists, "Selecting words offers Highlight")
        highlight.tap()
        XCTAssertTrue(highlight.waitForNonExistence(timeout: 15))
        app.buttons["More"].tap()
        app.buttons["Highlights"].tap()
        XCTAssertTrue(app.navigationBars["Highlights"].waitForExistence(timeout: 15))
        let addNote = app.buttons["Add a note"].firstMatch
        XCTAssertTrue(addNote.waitForExistence(timeout: 15), "The highlight is listed, with a button for a note")
        addNote.tap()
        let note = app.alerts.textFields.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 15))
        note.typeText("Remember the tides")
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(containing("Remember the tides").waitForExistence(timeout: 15), "The note shows under the highlight")
        app.navigationBars["Highlights"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Highlights"].waitForNonExistence(timeout: 15))

        // A tag typed in the reader's tag sheet is saved on the instance.
        app.buttons["More"].tap()
        // "Tags" once the article has some (a retried run tagged it already).
        let addTags = app.buttons["Add tags"]
        (addTags.waitForExistence(timeout: 5) ? addTags : app.buttons["Tags"]).tap()
        let tagField = app.textFields["tag-field"]
        XCTAssertTrue(tagField.waitForExistence(timeout: 15))
        tagField.tap()
        tagField.typeText("oceans\n")
        XCTAssertTrue(app.buttons["Remove oceans"].waitForExistence(timeout: 10), "The typed tag is chosen")
        app.navigationBars["Tags"].buttons["Save"].tap()
        XCTAssertTrue(app.navigationBars["Tags"].waitForNonExistence(timeout: 15))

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

        // Filtering by the tag shows only the tagged article, until the filter is cleared.
        app.buttons["Filter by tag"].tap()
        let oceans = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "#oceans")).firstMatch
        XCTAssertTrue(oceans.waitForExistence(timeout: 15), "The new tag is offered")
        oceans.tap()
        XCTAssertTrue(app.buttons["Showing #oceans. Show all articles"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "How tides work")).firstMatch.waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Why bees dance")).firstMatch.exists, "Untagged articles are hidden")
        app.buttons["Showing #oceans. Show all articles"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Why bees dance")).firstMatch.waitForExistence(timeout: 30), "Clearing the filter shows every article")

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

        // The sites followed by RSS are listed from Settings; the test instance follows none.
        // Below the other sections: scroll to it.
        let sites = app.buttons["Sites you follow"]
        for _ in 0..<6 where !sites.isHittable { app.swipeUp() }
        sites.tap()
        XCTAssertTrue(app.staticTexts["No subscriptions yet"].waitForExistence(timeout: 30), "Subscriptions load from the instance")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Studio says plainly that the instance has no AI provider.
        openArticle("A short history of bread")
        XCTAssertTrue(element("article").waitForExistence(timeout: 30))
        app.buttons["Studio: summary and questions"].tap()
        XCTAssertTrue(app.staticTexts["studio-unavailable"].waitForExistence(timeout: 30), "Studio explains that it is not set up")

        // So does asking the whole library, from the library screen.
        app.swipeDown(velocity: .fast)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["Ask your library"].tap()
        XCTAssertTrue(app.navigationBars["Ask your library"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["studio-unavailable"].waitForExistence(timeout: 30), "Asking the library explains that it is not set up")
        app.navigationBars["Ask your library"].buttons["Close"].tap()
    }

    /// Archiving with a swipe offers Undo; Select archives several articles together, and Undo brings them all back.
    func testSelectsSeveralAndUndoes() throws {
        let bees = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Why bees dance")).firstMatch
        let bread = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "A short history of bread")).firstMatch
        XCTAssertTrue(bees.waitForExistence(timeout: 30))
        reveal(bees)
        bees.swipeLeft()
        // The row's swipe action, not the view picker's Archive.
        app.collectionViews.buttons["Archive"].firstMatch.tap()
        let undo = app.buttons["Undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "Archiving from the list offers Undo")
        XCTAssertTrue(bees.waitForNonExistence(timeout: 15), "The archived article leaves Unread")
        undo.tap()
        XCTAssertTrue(bees.waitForExistence(timeout: 30), "Undo moves it back to Unread")

        app.buttons["More"].tap()
        app.buttons["Select articles"].tap()
        reveal(bread)
        bees.tap()
        bread.tap()
        XCTAssertTrue(app.staticTexts["2 selected"].waitForExistence(timeout: 10))
        app.buttons["select-archive"].tap()
        XCTAssertTrue(containing("Archived 2 articles").waitForExistence(timeout: 15))
        XCTAssertTrue(bread.waitForNonExistence(timeout: 15), "Both leave Unread")
        XCTAssertFalse(bees.exists)
        undo.tap()
        XCTAssertTrue(bees.waitForExistence(timeout: 30), "Undo brings both back")
        XCTAssertTrue(bread.waitForExistence(timeout: 30))
    }

    /// The library row is one button whose label holds the title (and the excerpt); tapping the title text
    /// inside it doesn't always open it.
    /// Today's review shows the seeded month-old highlight; it opens its article, and "Remembered" schedules it.
    func testTodaysReview() throws {
        let highlight = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "four centimetres")).firstMatch
        XCTAssertTrue(highlight.waitForExistence(timeout: 30), "Today's review shows the old highlight")
        highlight.tap()
        // It opens at the highlight, in the text view or on the page: the reader's Studio button shows either way.
        XCTAssertTrue(app.buttons["Studio: summary and questions"].waitForExistence(timeout: 30), "The highlight opens its article")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let remembered = app.buttons["Remembered"]
        XCTAssertTrue(remembered.waitForExistence(timeout: 30))
        remembered.tap()
        XCTAssertTrue(highlight.waitForNonExistence(timeout: 30), "An answered highlight leaves the review")
    }

    private func openArticle(_ title: String) {
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The library lists “\(title)”")
        reveal(row)
        row.tap()
    }

    /// Scrolls the library until [row] is clear of the search field floating at the bottom, which
    /// would take a tap on its middle (Continue reading and the review push the list down).
    private func reveal(_ row: XCUIElement) {
        let search = app.searchFields.firstMatch
        for _ in 0..<4 {
            let floor = search.exists ? search.frame.minY - 8 : app.windows.firstMatch.frame.maxY - 120
            if row.frame.maxY <= floor { return }
            app.collectionViews.firstMatch.swipeUp(velocity: .slow)
        }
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

/// A request's answer, handed from URLSession's queue to the test once it has waited for it.
private final class Answer: @unchecked Sendable {
    var result: Result<Data, Error> = .failure(URLError(.timedOut))
}
