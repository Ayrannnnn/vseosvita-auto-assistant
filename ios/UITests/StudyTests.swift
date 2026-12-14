import XCTest

final class StudyTests: XCTestCase {
    func testStudyAndBrowser() {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.buttons["browser"].waitForExistence(timeout:15))
        XCTAssertFalse(app.buttons["solve"].isEnabled)
        app.buttons["browser"].tap()
        XCTAssertTrue(app.buttons["capture"].waitForExistence(timeout:10))
        XCTAssertTrue(app.textFields["address"].exists)
        app.buttons["close"].tap()
        XCTAssertTrue(app.buttons["browser"].waitForExistence(timeout:5))
    }
}
