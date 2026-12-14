import XCTest

final class StudyTests: XCTestCase {
    func testStudyAndBrowser() {
        let app = XCUIApplication()
        app.launchArguments = ["-fixture"]
        app.launch()
        XCTAssertTrue(app.buttons["browser"].waitForExistence(timeout:15))
        XCTAssertFalse(app.buttons["solve"].isEnabled)
        app.buttons["browser"].tap()
        XCTAssertTrue(app.buttons["capture"].waitForExistence(timeout:10))
        XCTAssertTrue(app.textFields["address"].exists)
        XCTAssertTrue(app.webViews.staticTexts["Example 7 + 8"].waitForExistence(timeout:15))
        app.buttons["capture"].tap()
        XCTAssertTrue(app.buttons["browser"].waitForExistence(timeout:5))
        let field = app.descendants(matching:.any).matching(identifier:"question").firstMatch
        XCTAssertTrue((field.value as? String)?.contains("Example") == true)
        XCTAssertFalse(app.buttons["solve"].isEnabled)
    }
}
