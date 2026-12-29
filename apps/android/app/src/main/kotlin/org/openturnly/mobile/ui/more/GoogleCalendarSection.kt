package org.openturnly.mobile.ui.more

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.openturnly.mobile.AppModel
import org.openturnly.mobile.R
import org.openturnly.mobile.api.CalendarOverview
import org.openturnly.mobile.localization.Copy
import org.openturnly.mobile.ui.AppCard
import org.openturnly.mobile.ui.Chip
import org.openturnly.mobile.ui.LocalExtended
import org.openturnly.mobile.ui.PrimaryButton
import org.openturnly.mobile.ui.openUrl

/**
 * "Google Calendar" in My account: whether the person's own Google account is
 * connected, and connecting it. Hidden on servers without Google set up.
 * Choosing businesses and disconnecting stay on the web.
 */
@Composable
fun GoogleCalendarSection(model: AppModel) {
    LaunchedEffect(Unit) { model.calendar.load() }
    val overview = model.calendar.overview?.takeIf { it.available } ?: return
    val ext = LocalExtended.current
    val context = LocalContext.current
    val connection = overview.connection
    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Image(painterResource(R.drawable.google_logo), null, Modifier.size(24.dp))
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text("Google Calendar", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                connection?.email?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = ext.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (connection != null) {
                Spacer(Modifier.width(8.dp))
                if (connection.isLive) Chip(Copy.calendar.connected, ext.success) else Chip(Copy.calendar.disconnected, ext.warning)
            }
        }
        Text(hint(overview), style = MaterialTheme.typography.bodySmall, color = ext.muted, modifier = Modifier.padding(top = 10.dp))
        val title = connectTitle(overview)
        if (overview.connectsFromApp && title != null) {
            PrimaryButton(title, Modifier.padding(top = 12.dp), busy = model.calendar.busy) { model.calendar.connect { context.openUrl(it) } }
        }
    }
}

/** The main calendar is offered now, and they gave less when they connected. */
private fun canUpgrade(overview: CalendarOverview): Boolean =
    overview.connection?.isLive == true && overview.access == "primary" && overview.connection.access != "primary"

/** What the button does, or null when there's nothing to connect. */
private fun connectTitle(overview: CalendarOverview): String? = when {
    overview.connection == null -> Copy.calendar.connect
    !overview.connection.isLive -> Copy.calendar.reconnect
    canUpgrade(overview) -> Copy.calendar.upgrade
    else -> null
}

private fun hint(overview: CalendarOverview): String = when {
    !overview.connectsFromApp && connectTitle(overview) != null -> Copy.calendar.onTheWeb
    overview.connection == null -> if (overview.access == "primary") Copy.calendar.pitchPrimary else Copy.calendar.pitch
    !overview.connection.isLive -> Copy.calendar.reconnectHint
    canUpgrade(overview) -> Copy.calendar.upgradeHint
    else -> Copy.calendar.manageHint
}
