# Service forms

Reusable forms a business attaches to some of its services: an intake sheet, a health
questionnaire, a consent. They're **opt-in per business** and separate from the booking
page's own questions (**Settings → Booking page**), which work exactly as before.

## Turning them on

**Settings → Forms** (owners and admins): switch on "Use service forms", then create a
template and tick the services that ask for it. A template can serve many services; a
service has one template at most, so ticking it moves it from the previous one.

Turning the switch off stops new forms from being asked for. Templates, answers and links
already handed out are kept.

## The builder

- One stage or several (up to 10), and up to 50 fields: short text, long text, number, date,
  one choice, several choices, checkbox.
- Reorder by dragging the handle, or with the up and down buttons (keyboard and touch).
- **Conditions**: show a field only when an earlier one is, isn't, or has been answered.
  A condition that would point at a later field is refused on save. A stage whose fields
  are all hidden is skipped.
- **Terms**: an optional text the customer must accept.
- Live preview, desktop and mobile width.

## When the customer fills it in

- **While booking**: a step between the customer's details and the confirmation. The server
  checks the answers; a booking without them is refused. If the template changed while the
  customer was filling it in, they're asked to fill in the new one.
- **Later, through a private link**: the confirmation screen (also the one after paying
  online) shows the link, `/f/<token>`. It accepts one answer, for a confirmed appointment,
  until 30 days after it starts.

The link isn't sent by email, SMS or WhatsApp. Staff can copy it again from a waiting form
in **Settings → Forms → Answers** and send it themselves.

## What is kept

Each appointment keeps its own copy of the template, so editing or deleting a template never
changes what was answered or accepted. With terms, it keeps the accepted text, its version
number (it goes up each time the text changes) and when it was accepted. Answers to fields
that were hidden are discarded.

## Who can see the answers

- Owners and admins of the business, signed in. Not professionals, and not access keys
  (AI agents).
- The private link never returns answers, only whether the form was sent.
- The token is an HMAC of the form's id with the server's `SECRET`: it can't be guessed and
  isn't stored in the database. Changing `SECRET` invalidates the links.
- Anyone holding the link of a waiting form can fill it in, so it should be treated as
  personal. Answers are stored as plain data in the database, like booking answers; forms
  asking for health or other sensitive data must follow the law that applies to the business.

## Limits

- Appointments added by staff in the agenda don't ask for a form.
- An AI agent booking for a customer can't answer for them: for a "while booking" template
  the appointment is made and the form is left waiting, with its link in the response.
- No file uploads or drawn signatures; the list of answers shows the 200 most recent.
