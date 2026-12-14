import XCTest
final class StudyTests: XCTestCase {
    func testSolveAndAdvance() {
        let app = XCUIApplication()
        app.launchArguments = ["-fixture"]
        app.launch()
        XCTAssertTrue(app.buttons["solve"].waitForExistence(timeout:30))
        XCTAssertTrue(app.webViews.staticTexts["Example 7 + 8"].waitForExistence(timeout:20))
        app.buttons["solve"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format:"label CONTAINS '15' AND NOT label CONTAINS 'вручную'")).firstMatch.waitForExistence(timeout:10))
        app.buttons["next"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Done"].waitForExistence(timeout:15))
    }
}
