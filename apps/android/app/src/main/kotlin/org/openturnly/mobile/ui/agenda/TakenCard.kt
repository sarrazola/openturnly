package org.openturnly.mobile.ui.agenda

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import org.openturnly.mobile.AppModel
import org.openturnly.mobile.R
import org.openturnly.mobile.localization.Copy
import org.openturnly.mobile.rules.BusinessTime
import org.openturnly.mobile.rules.TakenTime
import org.openturnly.mobile.rules.TakenTimes
import org.openturnly.mobile.ui.LocalExtended
import org.openturnly.mobile.ui.tabular

/** Busy or blocked time between the appointments: flat and quiet, so the cards stand out. */
@Composable
fun TakenCard(model: AppModel, taken: TakenTime, day: LocalDate, modifier: Modifier = Modifier) {
    val ext = LocalExtended.current
    val zone = model.zone
    val allDay = TakenTimes.isAllDay(taken, day, zone)
    val start = BusinessTime.time(taken.startsAt, zone)
    val end = BusinessTime.time(taken.endsAt, zone)
    val name = if (taken.google) Copy.agenda.busy else taken.reason ?: Copy.agenda.blocked
    // Whose time it is. Professionals only get their own, so it goes without saying.
    val person = when {
        taken.resourceName != null -> taken.resourceName.takeIf { model.isAdmin }
        taken.google -> null
        else -> Copy.agenda.wholeBusiness
    }
    val spoken = listOfNotNull(if (allDay) Copy.agenda.allDay else "$start – $end", name, if (taken.google) "Google Calendar" else null, person).joinToString(", ")

    Row(
        modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).background(ext.neutral.container.copy(alpha = 0.7f))
            .height(IntrinsicSize.Min).padding(horizontal = 14.dp, vertical = 10.dp)
            .clearAndSetSemantics { contentDescription = spoken },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.width(48.dp)) {
            if (allDay) {
                Text(Copy.agenda.allDay, style = MaterialTheme.typography.labelMedium, color = ext.muted, fontWeight = FontWeight.SemiBold)
            } else {
                Text(start, style = MaterialTheme.typography.titleSmall.tabular, color = ext.muted)
                Text(end, style = MaterialTheme.typography.bodySmall.tabular, color = ext.subtle, modifier = Modifier.padding(top = 2.dp))
            }
        }
        Box(Modifier.padding(end = 12.dp).width(4.dp).fillMaxHeight().clip(RoundedCornerShape(2.dp)).background(ext.subtle.copy(alpha = 0.4f)))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (taken.google) Image(painterResource(R.drawable.google_logo), null, Modifier.size(16.dp))
                else Icon(Icons.Outlined.Lock, null, tint = ext.muted, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(7.dp))
                Text(name, style = MaterialTheme.typography.titleSmall, color = ext.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (person != null) {
                Row(Modifier.padding(top = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (taken.resourceId != null) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(ext.person(model.catalog.personIndex(taken.resourceId))))
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(person, style = MaterialTheme.typography.bodySmall, color = ext.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}
