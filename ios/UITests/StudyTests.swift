import XCTest
final class StudyTests: XCTestCase {
    func testSolveAndAdvance() {
        let app = XCUIApplication()
        app.launchArguments = ["-fixture"]
        app.launch()
        XCTAssertTrue(app.buttons["solve"].waitForExistence(timeout:30))
        XCTAssertTrue(app.webViews.staticTexts["Example 7 + 8"].waitForExistence(timeout:20))
        app.buttons["solve"].tap()
        XCTAssertTrue(app.buttons["next"].waitForExistence(timeout:10))
        let ready = NSPredicate(format:"enabled == true")
        expectation(for:ready,evaluatedWith:app.buttons["next"])
        waitForExpectations(timeout:15)
        app.buttons["next"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Done"].waitForExistence(timeout:15))
    }
}
