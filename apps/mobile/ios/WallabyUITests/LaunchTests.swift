import XCTest

final class LaunchTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    /// A fresh install opens on the connect screen, ready for an address and the account, or a token.
    func testFreshInstallShowsConnect() {
        let app = XCUIApplication()
        // Not offering to save a link the simulator may have on its pasteboard (shared with the Mac).
        app.launchArguments = ["-WallabyUITestReset", "-copied.offer", "NO"]
        app.launch()
        XCTAssertTrue(app.textFields["address"].waitForExistence(timeout: 90))
        XCTAssertTrue(app.textFields["username"].exists)
        XCTAssertTrue(app.secureTextFields["password"].exists)
        app.buttons["API token"].tap()
        XCTAssertTrue(app.secureTextFields["token"].waitForExistence(timeout: 10))
        let connect = app.buttons["connect"]
        XCTAssertTrue(connect.exists)
        XCTAssertFalse(connect.isEnabled, "Nothing to connect to yet")
        app.textFields["address"].tap()
        app.textFields["address"].typeText("not an address")
        app.secureTextFields["token"].tap()
        app.secureTextFields["token"].typeText("wb_token")
        connect.tap()
        let problem = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "full address")).firstMatch
        XCTAssertTrue(problem.waitForExistence(timeout: 30))
    }
}
