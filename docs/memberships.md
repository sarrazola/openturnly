# Memberships and Session Packs (`membershipsEnabled`)

Optional per-business module for selling prepaid service session packs ("membresías / bonos"), renewing them manually, tracking live balances, and redeeming sessions once at checkout or directly against a customer's appointment.

**Off by default**: every business starts with `membershipsEnabled = false`. Enable it per business under **Settings → Optional modules** (`PATCH /api/businesses/:businessId { membershipsEnabled: true }`).

## Scope & Principles

- **Per-business isolation**: memberships belong to one business, one customer, and one service. Cross-business, cross-customer, and cross-service uses are rejected.
- **Manual renewals only**: renewing a membership adds sessions and optionally extends `validUntil` via an explicit admin action. OpenTurnly never runs automatic recurring charges or stores card tokens.
- **Real cash without duplication**:
  - Selling or manually renewing a membership with a real payment method (`cash`, `card`, `transfer`, `other`) records a standard `sales` entry (`sale_items.kind = "membership"`), so money counts once in **Sales**, **Cash register**, and **Cash in drawer**.
  - Redeeming a session at checkout records a `sale_payments` line with `method = "membership"`, which is excluded from cash-inflow methods in `lib/cash.ts` (just like `deposit` and `gift_card`). Any extra products, services, or tips paid with cash/card in the same sale still count normally.
- **Single-use & concurrency safety**:
  - Checkout verifies the customer and service of every booked line against the stored appointment. Each pass covers one distinct service line and must pay a positive amount within the outstanding balance after discounts and deposits. Tips require separate payment.
  - A fully prepaid appointment cannot consume a session, even through direct redemption or when its deposit is deselected at checkout. A prepaid tip is excluded from the service credit.
  - Sales and redemptions serialize per business via PostgreSQL advisory transaction locks (`lockSales`).
  - `membership_redemptions` enforces a partial unique index on `appointment_id` where `appointment_id IS NOT NULL AND status = 'active'`.
  - Checkout and direct redemptions cross-check `chargedAppointments` and `redeemedAppointments` so an appointment can never be both paid in checkout and redeemed directly.
- **Coherent voiding**:
  - Voids take the same business lock as redemptions. Voiding a purchase or renewal returns 409 membership_sessions_in_use if the remaining grants would no longer cover active redemptions. Reverse the dependent redemptions first.
  - Voiding a checkout sale that redeemed a session automatically voids its `membership_redemptions` row, returning the session to the balance.
  - Voiding a renewal sale removes those granted sessions from the balance and reverts `validUntil` to the latest remaining active grant.
  - Voiding the initial purchase sale (leaving zero active grants) deactivates the membership (`active = false`).
  - Direct (non-sale) redemptions can be voided from the membership detail modal; sale-linked redemptions must be voided through the sale itself.

## Data Model

- `businesses.memberships_enabled`: boolean flag, `false` by default.
- `memberships`: customer + service pack definition (`name`, `sessions_total`, `price_amount`, `valid_from`, `valid_until`, `active`, `note`).
- `membership_grants`: ledger of initial purchases and manual renewals (`kind: "initial" | "renewal"`, `sessions`, `amount`, `valid_until`, optional `sale_id`).
- `membership_redemptions`: ledger of redeemed sessions (`sessions`, `status: "active" | "void"`, optional `appointment_id`, optional `sale_id`).
- `sale_items.membership_id` and `sale_payments.membership_id`: links sales and payments to memberships without modifying online payment gateways or booking forms.

## API Endpoints (`/api/businesses/:businessId/memberships`)

All routes require admin access and return `403 forbidden` while `membershipsEnabled` is `false`.

- `GET /` — List memberships (optional `?customerId=`) with live `sessionsGranted`, `sessionsUsed`, `sessionsRemaining`, `renewals`, and `state` (`active | inactive | scheduled | expired | used_up`).
- `GET /:membershipId` — Single membership with `grants` and `redemptions` history.
- `POST /` — Create/sell a membership (creates a real sale when `paidWith` is set and `priceAmount > 0`).
- `PATCH /:membershipId` — Update `active`, `name`, `validFrom`, `validUntil`, `note`.
- `POST /:membershipId/renew` — Manual renewal (adds sessions, optionally extends `validUntil`, creates a real sale when `paidWith` is set and `priceAmount > 0`).
- `POST /:membershipId/redeem` — Direct redemption of 1 session (optionally bound to a confirmed `appointmentId`).
- `POST /:membershipId/redemptions/:redemptionId/void` — Void a direct redemption (returns `409 membership_redemption_from_sale` if created by a sale).
- `DELETE /:membershipId` — Delete only if never sold and never redeemed (`409 membership_in_use` otherwise).
