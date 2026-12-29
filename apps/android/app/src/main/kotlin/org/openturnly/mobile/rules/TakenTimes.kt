package org.openturnly.mobile.rules

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.openturnly.mobile.api.Appointment
import org.openturnly.mobile.api.OutsideBusy
import org.openturnly.mobile.api.TimeBlock

/**
 * Time off the agenda that isn't an appointment: something in a person's own
 * Google Calendar (when, never what) or hours the business blocked.
 */
data class TakenTime(
    val id: String,
    val google: Boolean,
    /** Whose time it is; null is the whole business's. */
    val resourceId: String?,
    val resourceName: String?,
    val startsAt: Instant,
    val endsAt: Instant,
    /** Why it was blocked, when they said so. */
    val reason: String? = null,
)

/** One line of a day in the agenda. */
sealed interface AgendaRow {
    val id: String
    val startsAt: Instant
    val endsAt: Instant

    data class Booked(val appointment: Appointment) : AgendaRow {
        override val id get() = appointment.id
        override val startsAt: Instant = BusinessTime.parse(appointment.startsAt) ?: Instant.EPOCH
        override val endsAt: Instant = BusinessTime.parse(appointment.endsAt) ?: startsAt
    }

    data class Taken(val time: TakenTime) : AgendaRow {
        override val id get() = time.id
        override val startsAt get() = time.startsAt
        override val endsAt get() = time.endsAt
    }
}

object TakenTimes {
    fun of(busy: List<OutsideBusy>, blocks: List<TimeBlock>): List<TakenTime> {
        val google = busy.mapNotNull { item ->
            val start = BusinessTime.parse(item.startsAt) ?: return@mapNotNull null
            val end = BusinessTime.parse(item.endsAt) ?: return@mapNotNull null
            TakenTime("google-${item.resourceId}-$start-$end", true, item.resourceId, item.resourceName, start, end)
        }
        val blocked = blocks.mapNotNull { item ->
            val start = BusinessTime.parse(item.startsAt) ?: return@mapNotNull null
            val end = BusinessTime.parse(item.endsAt) ?: return@mapNotNull null
            TakenTime("block-${item.id}", false, item.resourceId, item.resourceName, start, end, item.reason?.trim()?.ifEmpty { null })
        }
        // Two equal events of the same person say nothing more than one.
        return (google + blocked).distinctBy { it.id }
    }

    /** What touches a day, cut to it: an event that goes on past midnight shows on both days. */
    fun onDay(taken: List<TakenTime>, day: LocalDate, zone: ZoneId): List<TakenTime> {
        val (from, to) = BusinessTime.dayRange(day, zone)
        return taken.filter { it.startsAt.isBefore(to) && it.endsAt.isAfter(from) }
            .map { it.copy(startsAt = maxOf(it.startsAt, from), endsAt = minOf(it.endsAt, to)) }
    }

    /**
     * The agenda's filters: the chosen professional's, or those who work at the
     * chosen location. What takes the whole business's time always shows.
     */
    fun filter(taken: List<TakenTime>, professionalId: String?, atLocation: List<String>?): List<TakenTime> = taken.filter {
        it.resourceId == null || ((professionalId == null || it.resourceId == professionalId) && (atLocation == null || it.resourceId in atLocation))
    }

    fun isAllDay(taken: TakenTime, day: LocalDate, zone: ZoneId): Boolean {
        val (from, to) = BusinessTime.dayRange(day, zone)
        return !taken.startsAt.isAfter(from) && !taken.endsAt.isBefore(to)
    }
}

/** Google's answer, back in the app from the phone's browser. */
sealed interface CalendarAnswer {
    data class Granted(val code: String, val state: String) : CalendarAnswer
    data object Denied : CalendarAnswer
    data object Failed : CalendarAnswer

    companion object {
        /** From the link's parameters; missing ones are null. */
        fun of(code: String?, state: String?, error: String?): CalendarAnswer = when {
            error == "denied" -> Denied
            error == null && !code.isNullOrEmpty() && !state.isNullOrEmpty() -> Granted(code, state)
            else -> Failed
        }
    }
}
