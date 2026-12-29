import XCTest
@testable import OpenTurnly

final class TakenTimesTests: XCTestCase {
    private let clock = BusinessClock(identifier: "America/Bogota")
    private let day = LocalDate(year: 2026, month: 11, day: 10)

    private func busy(_ from: String, _ to: String, who: String? = "p1") -> TakenTime {
        let object: [String: Any] = [
            "resourceId": who as Any? ?? NSNull(), "resourceName": who == nil ? NSNull() : "Juan" as Any,
            "startsAt": from, "endsAt": to,
        ]
        return TakenTime(Fixtures.decode(object, as: OutsideBusy.self))
    }

    private func block(_ from: String, _ to: String, who: String? = nil, reason: String? = nil) -> TakenTime {
        let object: [String: Any] = [
            "id": "b1", "resourceId": who as Any? ?? NSNull(), "resourceName": NSNull(),
            "startsAt": from, "endsAt": to, "reason": reason as Any? ?? NSNull(),
        ]
        return TakenTime(Fixtures.decode(object, as: TimeBlock.self))
    }

    func testTakenTimeGoesBetweenTheAppointmentsInOrder() {
        let appointments = [
            Fixtures.appointment(id: "late", startsAt: "2026-11-10T16:00:00.000Z", endsAt: "2026-11-10T16:45:00.000Z"),
            Fixtures.appointment(id: "early"),
        ]
        let taken = [busy("2026-11-10T15:00:00.000Z", "2026-11-10T15:30:00.000Z"),
                     block("2026-11-10T19:00:00.000Z", "2026-11-10T20:00:00.000Z", reason: " Almuerzo ")]
        let segments = AgendaRules.segments(appointments, taken: taken, clock: clock)
        XCTAssertEqual(segments.map(\.segment), [.morning, .afternoon])
        XCTAssertEqual(segments[0].items.map(\.id), ["early", taken[0].id, "late"])
        XCTAssertEqual(AgendaRules.count(segments[0].items.compactMap(\.appointment)), 2, "busy time isn't an appointment")
        XCTAssertEqual(taken[1].kind, .block(reason: "Almuerzo"))
        XCTAssertEqual(AgendaRules.nowLine(segments, now: Fixtures.date("2026-11-10T15:10:00.000Z")), .after(taken[0].id))
    }

    func testAnEventPastMidnightShowsOnBothDaysAndFillsTheOnesBetween() {
        // 22:00 on the 9th to 10:00 on the 11th, in Bogotá.
        let trip = busy("2026-11-10T03:00:00.000Z", "2026-11-11T15:00:00.000Z")
        let first = TakenRules.on(day.adding(days: -1), [trip], clock: clock)
        XCTAssertEqual(first.map { clock.time(of: $0.startsAt) }, ["22:00"])
        let middle = TakenRules.on(day, [trip], clock: clock)
        XCTAssertTrue(TakenRules.isAllDay(middle[0], day: day, clock: clock))
        XCTAssertFalse(TakenRules.isAllDay(first[0], day: day.adding(days: -1), clock: clock))
        XCTAssertTrue(TakenRules.on(day.adding(days: 2), [trip], clock: clock).isEmpty)
    }

    func testFiltersKeepTheWholeBusinessTime() {
        let list = [busy("2026-11-10T15:00:00.000Z", "2026-11-10T16:00:00.000Z"),
                    busy("2026-11-10T15:00:00.000Z", "2026-11-10T16:00:00.000Z", who: "p2"),
                    block("2026-11-10T17:00:00.000Z", "2026-11-10T18:00:00.000Z")]
        XCTAssertEqual(TakenRules.apply(.init(), to: list, atLocation: nil).count, 3)
        XCTAssertEqual(TakenRules.apply(.init(professionalIds: ["p2"]), to: list, atLocation: nil).map(\.resourceId), ["p2", nil])
        XCTAssertEqual(TakenRules.apply(.init(locationId: "l1"), to: list, atLocation: ["p1"]).map(\.resourceId), ["p1", nil])
    }

    func testGooglesAnswerIsReadFromTheLink() {
        func answer(_ query: String) -> CalendarAnswer { CalendarAnswer(URL(string: "openturnly://calendar?\(query)")!) }
        XCTAssertEqual(answer("state=a.b&code=4%2F0Ab_c"), .granted(code: "4/0Ab_c", state: "a.b"))
        XCTAssertEqual(answer("state=a.b&error=denied"), .denied)
        XCTAssertEqual(answer("state=a.b&error=failed"), .failed)
        XCTAssertEqual(answer("state=a.b"), .failed)
    }

    func testACalendarFromAnOlderServerCantBeConnectedHere() {
        let old = Fixtures.decode(["available": true, "access": "primary", "connection": NSNull(), "businesses": []] as [String: Any], as: CalendarOverview.self)
        XCTAssertFalse(old.canConnect)
        XCTAssertNil(old.connection)
    }
}
