package org.openturnly.mobile

import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.openturnly.mobile.api.ApiException
import org.openturnly.mobile.api.CalendarOverview
import org.openturnly.mobile.localization.Copy
import org.openturnly.mobile.rules.CalendarAnswer

/**
 * The person's own Google Calendar. Google asks in the phone's browser (it takes
 * no sign-ins inside apps) and the answer comes back as a link to this app,
 * which finishes with its own session.
 */
class CalendarState(private val model: AppModel) {
    var overview by mutableStateOf<CalendarOverview?>(null); private set
    var busy by mutableStateOf(false); private set
    /** The answer waits here while the app, closed meanwhile, opens its session again. */
    private var pending: CalendarAnswer? = null

    fun load() {
        model.viewModelScope.launch {
            try {
                overview = model.call { calendar() }
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: ApiException) {
                // An older server doesn't have it: the section just stays away.
            }
        }
    }

    /** Asks for Google's page and hands it to [open]. */
    fun connect(open: (String) -> Boolean) = run {
        val url = model.call { calendarConsent(Brand.urlScheme) }
        if (!open(url)) model.toast(Copy.calendar.failed)
    }

    fun answered(link: Uri) {
        fun value(name: String) = runCatching { link.getQueryParameter(name) }.getOrNull()
        pending = CalendarAnswer.of(value("code"), value("state"), value("error"))
        finish()
    }

    /** Called again once a session is open. */
    fun finish() {
        if (model.screen != AppModel.Screen.MAIN || model.api == null) return
        val answer = pending ?: return
        pending = null
        when (answer) {
            CalendarAnswer.Denied -> model.toast(Copy.calendar.denied)
            CalendarAnswer.Failed -> model.toast(Copy.calendar.failed)
            is CalendarAnswer.Granted -> run {
                overview = model.call { finishCalendar(answer.code, answer.state) }
                model.toast(Copy.calendar.done)
                // Their busy hours show in the agenda from now on.
                model.agenda.refresh()
            }
        }
    }

    fun reset() {
        overview = null
        pending = null
    }

    private fun run(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        model.viewModelScope.launch {
            try {
                block()
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: ApiException) {
                if (!failure.isUnauthorized) model.failure(failure)
            } finally {
                busy = false
            }
        }
    }
}
