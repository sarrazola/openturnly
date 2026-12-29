package org.openturnly.mobile

import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openturnly.mobile.api.Appointment
import org.openturnly.mobile.api.OutsideBusy
import org.openturnly.mobile.api.TimeBlock
import org.openturnly.mobile.rules.Appointments
import org.openturnly.mobile.rules.BusinessTime
import org.openturnly.mobile.rules.CalendarAnswer
import org.openturnly.mobile.rules.TakenTimes

/** Busy and blocked time in the agenda, with the iPhone app's cases. */
class TakenTimesTest {
    private val bogota = ZoneId.of("America/Bogota")
    private val day = LocalDate.of(2026, 11, 10)

    private fun busy(from: String, to: String, who: String? = "p1") = OutsideBusy(who, who?.let { "Juan" }, from, to)
    private fun appointment(id: String, from: String, to: String) = Appointment(id = id, startsAt = from, endsAt = to)

    @Test fun takenTimeGoesBetweenTheAppointmentsInOrder() {
        val appointments = listOf(
            appointment("late", "2026-11-10T16:00:00.000Z", "2026-11-10T16:45:00.000Z"),
            appointment("early", "2026-11-10T14:00:00.000Z", "2026-11-10T14:45:00.000Z"),
        )
        val taken = TakenTimes.of(
            listOf(busy("2026-11-10T15:00:00.000Z", "2026-11-10T15:30:00.000Z")),
            listOf(TimeBlock("b1", startsAt = "2026-11-10T19:00:00.000Z", endsAt = "2026-11-10T20:00:00.000Z", reason = " Almuerzo ")),
        )
        val sections = Appointments.group(appointments, bogota, taken)
        assertEquals(listOf(Appointments.Segment.MORNING, Appointments.Segment.AFTERNOON), sections.map { it.segment })
        assertEquals(listOf("early", taken[0].id, "late"), sections[0].rows.map { it.id })
        assertEquals(2, Appointments.count(sections[0].appointments))
        assertEquals("Almuerzo", taken[1].reason)
        assertEquals(2, Appointments.nowLineAfter(sections.flatMap { it.rows }, BusinessTime.parse("2026-11-10T15:10:00.000Z")!!))
    }

    @Test fun anEventPastMidnightShowsOnBothDaysAndFillsTheOnesBetween() {
        // 22:00 on the 9th to 10:00 on the 11th, in Bogotá.
        val trip = TakenTimes.of(listOf(busy("2026-11-10T03:00:00.000Z", "2026-11-11T15:00:00.000Z")), emptyList())
        val first = TakenTimes.onDay(trip, day.minusDays(1), bogota).single()
        assertEquals("22:00", BusinessTime.time(first.startsAt, bogota))
        assertFalse(TakenTimes.isAllDay(first, day.minusDays(1), bogota))
        assertTrue(TakenTimes.isAllDay(TakenTimes.onDay(trip, day, bogota).single(), day, bogota))
        assertTrue(TakenTimes.onDay(trip, day.plusDays(2), bogota).isEmpty())
    }

    @Test fun filtersKeepTheWholeBusinessTime() {
        val list = TakenTimes.of(
            listOf(busy("2026-11-10T15:00:00.000Z", "2026-11-10T16:00:00.000Z"), busy("2026-11-10T15:00:00.000Z", "2026-11-10T16:00:00.000Z", "p2")),
            listOf(TimeBlock("b1", startsAt = "2026-11-10T17:00:00.000Z", endsAt = "2026-11-10T18:00:00.000Z")),
        )
        assertEquals(3, TakenTimes.filter(list, null, null).size)
        assertEquals(listOf("p2", null), TakenTimes.filter(list, "p2", null).map { it.resourceId })
        assertEquals(listOf("p1", null), TakenTimes.filter(list, null, listOf("p1")).map { it.resourceId })
    }

    @Test fun googlesAnswerIsReadFromTheLink() {
        assertEquals(CalendarAnswer.Granted("4/0Ab_c", "a.b"), CalendarAnswer.of("4/0Ab_c", "a.b", null))
        assertEquals(CalendarAnswer.Denied, CalendarAnswer.of(null, "a.b", "denied"))
        assertEquals(CalendarAnswer.Failed, CalendarAnswer.of(null, "a.b", "failed"))
        assertEquals(CalendarAnswer.Failed, CalendarAnswer.of(null, "a.b", null))
    }
}
