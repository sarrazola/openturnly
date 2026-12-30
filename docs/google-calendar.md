# Google Calendar and Google Meet

Each person on the team can connect their own Google account. Their appointments then show up
in their Google Calendar, and online services get a Google Meet video call when they're booked.

The install chooses where appointments go, with `GOOGLE_CALENDAR_ACCESS`:

|                           | `separate` (default)                   | `primary`                                      |
| ------------------------- | -------------------------------------- | ---------------------------------------------- |
| Appointments go to        | a calendar named after each business   | the person's main calendar                     |
| Reads the person's events | never                                  | only to know which hours are taken             |
| Google's permission       | `calendar.app.created` (non-sensitive) | `calendar.events.owned` (sensitive, see below) |

OpenTurnly is the source of truth either way: changes made in Google to the events it writes
aren't brought back.

## What people see

- **My account → Google Calendar**, on the web or in the [phone apps](mobile.md#google-calendar):
  **Connect Google Calendar** opens Google's consent screen. The rest is chosen on the web.
  Once connected, each business the person works in has a switch:
  - a **professional** gets their own appointments;
  - an **owner or admin** gets the whole team's appointments, or only the professionals they
    choose. When they take appointments too, they say which professional they are right there
    (or in **Professionals → Linked account**): they get their own, and add other people's if
    they want.
- With separate calendars, OpenTurnly creates one calendar per business, named after the business (and renamed
  with it), in the business's time zone. It can be hidden or recoloured like any other calendar.
- Each event is titled with the customer's name and the service, or in the main calendar, with
  the business and the customer. Its description has the
  customer's phone and email, the service, the professional, where it is, the price, the booking
  code, the answers to the booking form's questions and a link to the agenda.
- Owners and admins choose what that description says in **Settings → Integrations**: each
  detail, and each question of the booking form, can be left out or given another name. It's per
  business and the same for everyone's calendar. Upcoming events are written again without Google
  emailing the customer.
- New, moved and cancelled appointments are written while the change is made. When Google
  doesn't answer, the event is tried again a minute later, then with growing waits.
- [Blocked hours](#blocked-hours) are copied like appointments, to the calendar of whoever
  they belong to.
- **Disconnect** asks whether to delete what's in Google or keep it (the business calendars or,
  in the main calendar, the upcoming appointments), and revokes OpenTurnly's access. What's kept
  in the main calendar is found again when they connect the same account: it's brought up to
  date, and what was cancelled in between is taken out.

## Busy hours in the main calendar

With `GOOGLE_CALENDAR_ACCESS=primary`, an hour someone has taken in their main Google calendar
isn't offered with them: on the booking page, to AI agents and to the team in the agenda. It
counts what Google shows as **Busy**; events marked **Free**, declined invitations and working
locations don't count, and an all-day event marked busy takes the day. What's read is kept in
memory for up to ten seconds, never stored, and read again when an appointment is booked. If Google
doesn't answer, booking goes on with OpenTurnly's own agenda.

Those hours also show greyed in the calendar, a few seconds after they're added in Google, as **Busy** with the professional's name: owners
and admins see everyone's, professionals only their own. Titles, descriptions and guests aren't
asked for, so nobody sees what they are; only the hidden mark OpenTurnly leaves on the events it
writes, to know them. They're changed in Google, and the **Google Calendar** button hides
them. Clicking one offers an appointment only when someone else on screen is free then.

Each person can turn it off per business in **My account**: **Don't offer my busy hours**.

## Blocked hours

**Calendar → Block time** takes some hours of a day off the agenda, with an optional reason.
Professionals block their own; owners and admins, anyone's or the whole business's. It works
without Google too. Appointments already booked in those hours stay.

## Online services

In **Services**, **Where it happens** can be **Online (Google Meet)** once Google Calendar is
set up on the install. When an online service is booked:

1. The professional's own calendar creates the event with a Google Meet call and invites the
   customer (when they left an email), so they join without asking to be let in. Google emails
   them the invitation, and again when it moves or is cancelled.
2. The call's link is kept on the appointment: the booking page shows it with **Join the video
   call**, and so do the agenda and the phone apps.
3. Messages use it too. `{{appointment.meeting_link}}` is the link,
   `{{appointment.meeting_id}}` only what follows `https://meet.google.com/` (for a WhatsApp
   template button that already has that part), and
   `{{appointment.location_address}}` is the link instead of an address, so the ready-made
   WhatsApp, email and text templates say where to join without changes.

The booking page only offers an online service with professionals whose calendar is connected,
since someone has to host the call. A business without professionals needs an owner or admin
connected. Appointments the team books from the agenda are always allowed; without a connected
calendar they have no call, and the agenda says so.

The customer sees the description of the event they're invited to, so the link to the agenda is
left out of it.

## Set it up on your install

You need a Google Cloud project with an OAuth client. It's free.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or use
   one) and enable the **Google Calendar API**.
2. Open **Google Auth Platform**:
   - **Branding**: your app's name, a support email, and your domain as an authorized domain.
   - **Audience**: **External** (or **Internal** if everyone uses your Google Workspace).
   - **Data Access**: add `openid`, `.../auth/userinfo.email` and
     `https://www.googleapis.com/auth/calendar.app.created`. All three are non-sensitive:
     OpenTurnly only reaches the calendars it creates, never the person's own events. To use
     people's main calendars, add `https://www.googleapis.com/auth/calendar.events.owned`
     instead of the last one.
   - **Clients → Create client → Web application**, with this authorized redirect URI:
     `https://<your install>/api/integrations/google/callback`.
3. Set the client's id and secret, then restart:

   ```bash
   GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   # Only to use people's main calendars:
   GOOGLE_CALENDAR_ACCESS=primary
   ```

Google shows the secret only when the client is created. Without both variables the feature is
hidden.

While the app is in **Testing**, only the test users listed under **Audience** can connect, and
Google asks them to connect again every 7 days. Publish it to stop that. With only these scopes,
Google reviews just the app's name and logo, if you set one.

### Using people's main calendars

`calendar.events.owned` is a sensitive permission. Until Google verifies the app, people see a
warning that it isn't verified (they can go on from **Advanced**) and at most 100 can connect.
Verification asks why you need it and for a video of the app using it. **Internal** apps of a
Google Workspace need none of this.

Whoever was connected before the change keeps their separate calendars until they connect again:
**My account** asks them to. Their upcoming appointments then move to their main calendar, and
the old calendars stay in Google for them to delete.

### Several addresses

Google sends people back to one exact address. If your install answers on several hostnames,
register one of them as the redirect URI and set it in `GOOGLE_REDIRECT_URL`. Every consent
carries the address it started from in its `state` (signed with `SECRET`); read it there with
`stateOrigin` from `apps/server/src/lib/google-calendar.ts` and redirect to the same path on that
address, with the same query string. The install checks everything again when the request
arrives.

## For developers

- `src/lib/google-calendar.ts`: the consent round trip, tokens and the Calendar API calls,
  over `fetch`. `GOOGLE_OAUTH_URL` and `GOOGLE_API_URL` point it elsewhere (tests use a fake).
- `src/lib/calendar-sync.ts`: who gets which appointment, the business calendars, writing and
  retrying the copies, and the busy hours of main calendars. Retries run with the automations' `sweep()`, so anything that drives the
  automations from a scheduler drives them too.
- `src/routes/calendar.ts`: `/api/integrations/google/start` and `/callback`, and
  `GET`/`PATCH`/`DELETE /api/me/calendar`.
- Tokens are encrypted with `SECRET` (`src/lib/secrets.ts`) and never leave the server.
