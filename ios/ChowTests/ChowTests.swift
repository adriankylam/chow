import XCTest
@testable import Chow

final class ChowTests: XCTestCase {
    // The fixtures are real answers from the Worker (the local dev server, seeded with sample
    // recipes), so a change on the server side shows up here. Copy new ones, don't hand-write them.
    private func fixture(_ name: String) throws -> Data {
        let url = Bundle(for: Self.self).url(forResource: name, withExtension: "json")!
        return try Data(contentsOf: url)
    }

    func testPairLinkAcceptsCollarTokens() {
        let token = "cl1_" + String(repeating: "aB3_-", count: 8) + "xyz"
        let link = PairLink.parse("chow://pair?server=https%3A%2F%2Fchow.example.com&token=\(token)&name=My%20iPhone")
        XCTAssertEqual(link?.server.absoluteString, "https://chow.example.com")
        XCTAssertEqual(link?.token, token)
        XCTAssertEqual(link?.name, "My iPhone")
    }

    func testPairLinkRejectsOthers() {
        let token = "cl1_" + String(repeating: "a", count: 43)
        XCTAssertNil(PairLink.parse("pedigree://pair?server=https://x.example.com&token=\(token)"))
        XCTAssertNil(PairLink.parse("chow://pair?server=http://x.example.com&token=\(token)"))
        XCTAssertNil(PairLink.parse("chow://pair?server=https://x.example.com/path&token=\(token)"))
        XCTAssertNil(PairLink.parse("chow://pair?server=https://x.example.com&token=chk_abc"))
        XCTAssertNotNil(PairLink.parse("chow://pair?server=http://localhost:8787&token=\(token)"))
    }

    func testMeDecodes() throws {
        let me = try JSONDecoder().decode(Me.self, from: fixture("me"))
        XCTAssertEqual(me.households.first?.id, "home")
        XCTAssertEqual(me.households.first?.role, "owner")
        XCTAssertTrue(me.households.first?.canCook ?? false)
        // A new person has no saved preferences yet: the server sends "prefs": {}.
        XCTAssertNotNil(me.user.prefs)
        XCTAssertNil(me.user.prefs?.list)
    }

    func testMealsGroupByDay() throws {
        let meals = try JSONDecoder().decode(MealsAhead.self, from: fixture("today"))
        XCTAssertFalse(meals.meals.isEmpty)
        let days = meals.days
        XCTAssertEqual(days.map(\.day), days.map(\.day).sorted())
        // Lunch comes before dinner on a day.
        if let first = days.first, let lunch = first.meals.firstIndex(where: { $0.type == "lunch" }), let dinner = first.meals.firstIndex(where: { $0.type == "dinner" }) {
            XCTAssertLessThan(lunch, dinner)
        }
        let withRecipe = try XCTUnwrap(meals.meals.first { $0.recipe != nil })
        XCTAssertTrue(withRecipe.route?.hasPrefix("r/") ?? false)
        XCTAssertNil(meals.meals.first { $0.recipe == nil }?.route)
    }

    func testListsDecode() throws {
        let page = try JSONDecoder().decode(ListsPage.self, from: fixture("lists"))
        XCTAssertFalse(page.lists.isEmpty)
        XCTAssertNotNil(page.lists[0].open)
    }

    func testListSections() throws {
        let page = try JSONDecoder().decode(ListPage.self, from: fixture("list"))
        XCTAssertFalse(page.items.isEmpty)
        XCTAssertEqual(page.sections.flatMap(\.items).count, page.items.filter { !$0.checked }.count)
        XCTAssertTrue(page.items.contains { $0.words == "Dish soap" })
        XCTAssertTrue(page.items.contains { $0.words.hasPrefix("500 g chicken") })
        XCTAssertEqual(page.sections.last?.aisle, "Other")
    }

    func testDayWords() {
        XCTAssertEqual(DayWords.say("2026-12-13", today: "2026-12-13"), "Today")
        XCTAssertEqual(DayWords.say("2026-12-14", today: "2026-12-13"), "Tomorrow")
        XCTAssertEqual(DayWords.say("2026-12-16", today: "2026-12-13"), "Wednesday 16 December")
        XCTAssertEqual(DayWords.minutes(30), "30 min")
        XCTAssertEqual(DayWords.minutes(75), "1 h 15 min")
        XCTAssertEqual(DayWords.minutes(120), "2 h")
        XCTAssertNil(DayWords.minutes(nil))
    }
}
