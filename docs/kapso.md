# Kapso WhatsApp integration (optional)

OpenTurnly uses **Meta's WhatsApp Cloud API** as its primary and default WhatsApp provider
(see [whatsapp.md](whatsapp.md)). **Kapso** is an optional alternative provider that can be
configured at the installation level or overridden per business, with isolated encrypted
credentials and zero cross-provider fallback.

## Fixed endpoints

To prevent SSRF and credential exfiltration, Kapso endpoints are fixed in server
configuration and cannot be overridden through the UI or API:

- **Platform API:** `https://api.kapso.ai/platform/v1` (customer onboarding, setup links,
  phone number discovery/verification, webhook registration)
- **WhatsApp API proxy:** `https://api.kapso.ai/meta/whatsapp/v24.0` (sending messages and
  managing message templates)

All Kapso API requests authenticate via the `X-API-Key` header using the Project API Key
stored encrypted with the installation's `SECRET` (`lib/secrets.ts`), separate from Meta's
`encryptedAccessToken` and `encryptedAppSecret`. Plaintext secrets are never returned to the
browser.

## Installation and per-business provider selection

- **Installation default** (`My account → Channels → WhatsApp`):
  - Defaults to `meta`.
  - The instance owner can configure an optional Kapso connection and optionally switch the
    installation default to `kapso`.
- **Per-business override** (`Settings → WhatsApp` inside each business):
  - `inherit` (default): follows the installation's default provider.
  - `meta`: always uses the installation's Meta configuration.
  - `kapso`: uses this business's own isolated Kapso connection (or the installation's Kapso
    connection if the business has not saved its own).

### Strict no-fallback guarantee

When a business resolves to `meta` and Meta fails or is not connected, OpenTurnly never falls
back to Kapso. Likewise, when a business resolves to `kapso` and Kapso fails or is not
connected, OpenTurnly never falls back to Meta.

## Guided wizard and manual setup

Both **Channels → WhatsApp → Kapso** (installation-level, owner only) and **Settings →
WhatsApp** (per-business, admin/owner) provide:

1. **Guided wizard**
   - Save the Kapso Project API Key (`PUT .../kapso`).
   - Generate a hosted Kapso Setup Link (`POST .../kapso/setup-link`, which creates a Kapso
     customer and returns a setup URL) or discover phone numbers already linked in the
     project (`GET .../kapso/numbers`).
   - Select and verify the phone number (`POST .../kapso/select-number` or
     `POST .../kapso/connect`), automatically populating `displayPhoneNumber`, `verifiedName`,
     `wabaId`, and `qualityRating`.
   - Register the signed webhook on Kapso (`POST .../kapso/webhook`) or copy the webhook URL.
   - List and create templates (`GET/POST .../kapso/templates`), optionally including the
     interactive attendance confirmation template (`confirmar_asistencia_cita`).
   - Send a real test template message (`POST .../kapso/test`).
2. **Manual setup**
   - Paste the Project API Key, Phone Number ID, optional WABA ID, and optional Webhook
     Secret, then save and verify.

## Verified delivery statuses

Kapso webhook events arrive at `/api/public/whatsapp/kapso/:connectionId/webhook`:

- Every request must pass `X-Webhook-Signature` HMAC-SHA256 verification against the raw
  request body using the connection's decrypted webhook secret (`timingSafeEqual`).
- Events for a different `phone_number_id` are ignored.
- For business-scoped connections, status updates only match deliveries belonging to that
  `businessId`.
- Delivery statuses progress monotonically (`sent` → `delivered` → `read`, or `failed` with
  error details).

## Interactive attendance confirmation (non-destructive)

Businesses can request appointment attendance confirmation via:

- An automation `whatsapp` step with `attendanceConfirmation: true`, or
- Directly from an appointment in the Agenda (`POST /api/businesses/:businessId/appointments/:appointmentId/whatsapp-confirmation`),
  which sends interactive quick-reply buttons (`Confirmar asistencia` / `No podré asistir`,
  or English equivalents).

Meta remains the default. In **Channels > WhatsApp**, owners of a connected Meta number
can opt into the attendance template when creating appointment templates
(`POST /api/channels/whatsapp/templates` with `{"includeAttendance":true}`). The standard
set is unchanged by default. For an environment-managed number, create the template
outside the panel. Wait for Meta to approve `confirmar_asistencia_cita` in the sending
language before using it from Agenda or choosing it in an automation. A connected
business Kapso number works independently of the installation's Meta settings.

Inbound replies are correlated in `appointment_confirmations` using

1. Verified `X-Hub-Signature-256` on the installation or connected Meta webhook, or
   `X-Webhook-Signature` on the Kapso webhook.
2. Matching provider and phone number ID, scoped to the connection's business when present.
3. Normalized customer phone number match.
4. Unguessable per-confirmation `token` (for interactive `button_reply`) or matching
   `context.id === outboundMessageId` (for template `QUICK_REPLY` buttons).

Both identifiers must agree when supplied. Ambiguous matches are ignored. Only the first
valid reply to a pending, unexpired request for a confirmed appointment is recorded.

Confirming or declining **never mutates `appointments.status` destructively** (for example,
declining never auto-cancels a booked or paid appointment); instead, the response is surfaced
on the appointment in the Agenda so staff can follow up or reschedule manually.
