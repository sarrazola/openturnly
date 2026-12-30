# Payments in Colombia: Wompi and Factus Pay

Businesses that charge in Colombian pesos can take payments on their booking page with:

- **Wompi**: cards, PSE, Nequi, Bancolombia and whatever else the business has on, on Wompi's
  own page (Web Checkout).
- **Factus Pay**: a QR and, when available, a Bre-B key, paid from a banking app on the booking
  page. From $1,000 to $12,100,000 COP per payment.

They work next to [Mercado Pago](payments.md) or without it. Everything there about services,
deposits and how the time is held applies here too. This page covers what's different.

The money goes straight to the business's own account. OpenTurnly starts the payment and reads
how it ended.

## Connect an account

In **Settings → Payments**. Each business connects its own, and only its admins can: neither
professionals nor AI agents' keys get there. **An account starts turned off**: customers only see
it after someone turns on **Offer it on your booking page**.

### Wompi

1. In Wompi's dashboard, open **Developers** and copy the public key, the private key, the
   integrity secret and the events secret.
2. Paste the four in OpenTurnly. They have to be all of the sandbox (`pub_test_`, `prv_test_`,
   `test_integrity_`, `test_events_`) or all of production.
3. Optional: paste the notification URL in Wompi as the **events URL** of that environment.

Connecting checks the public and the private key with Wompi. Its API has no way to check the two
secrets: with a wrong integrity secret Wompi's page refuses the payment, and with a wrong events
secret notifications are refused and payments confirm on the next check instead. Make a test
payment before turning it on.

### Factus Pay

1. Choose the environment and type the email and password of a Factus Pay user.
2. Optional: in Factus Pay's **Webhook** section, paste the notification URL and the
   notification key shown in OpenTurnly.

**Use a user only for this.** Factus Pay keeps one session per user, so signing in with it
anywhere else closes OpenTurnly's. It signs in again by itself, which in turn closes the other.

### How credentials are kept

Encrypted with the install's `SECRET` (AES-256-GCM), in a table apart from Mercado Pago's, and
never sent back to the browser. If you change `SECRET`, connect the accounts again and copy Factus
Pay's new notification key.

A payment keeps the account it was made with. Going from the sandbox to production, or
disconnecting, doesn't lose the ones underway: the old credentials are used only to look those up,
and are deleted once none has to be (at most a day after the last one closes).

## What the customer sees

With more than one way to pay, the customer picks one before booking. The first is chosen for
them: Mercado Pago if it's connected, then Wompi, then Factus Pay. A way that can't take the amount
isn't offered. If none can, the page says so and nothing is booked; **Services** warns about it
when a price or a deposit is out of range.

The amount is what the service asks for, all of it or the deposit, after any discount code.

- **Wompi** opens its page with the amount signed, so it can't be changed, and 15 minutes to pay.
- **Factus Pay** shows a QR for the exact amount for 15 minutes. The copyable key appears
  only when the provider includes it. The QR survives a reload and a declined attempt.

## When an appointment is confirmed

Only when the provider's API, asked by the server, says that this payment's own reference was paid
with the exact amount in Colombian pesos. The customer coming back or a notification arriving only
makes the server ask. It also asks while the customer waits, and every minute after that, so a lost
notification changes nothing. Asking twice, or two notifications at once, confirms once and records
one deposit.

- **Declined at Wompi**: the time is still held until the 15 minutes end, because Wompi lets the
  customer retry on its page. Booking the same time again starts a new payment.
- **The bank is still deciding** (PSE, for example), or the provider doesn't answer: the time is
  held for up to 24 hours more.
- **Nobody paid**: the time is freed about 5 minutes after the 15 end.

## Money that arrives late

Released payments are looked up for 24 more hours. If the money arrives and the time is still free,
the appointment is confirmed.

If it isn't, OpenTurnly **doesn't send the money back by itself**, as it does with Mercado Pago.
Factus Pay has no refunds, and Wompi's documentation only describes voiding card payments. The
payment shows at the top of **Settings → Payments**, under **Payments you have to settle**, with the
customer's contact. The customer is told to get in touch with the business. The same happens with a
payment that isn't the amount asked for.

To settle one, agree with the customer what to do and write it down, with a note:

- **I gave it back**: you returned the money yourself, by a transfer for example.
- **Keep it as a deposit**: it becomes a deposit of the customer, which counts in the cash register
  and can pay for another appointment.

Who did it and when is kept, and it can't be changed afterwards.

## Try it without real money

Connect sandbox credentials and turn the account on. It shows as a **Test account**, and the
customer sees **Test** next to it when there's more than one way to pay. Appointments paid in a
sandbox get confirmed like any other, so don't leave it on for real customers.

- **Wompi**: card `4242 4242 4242 4242` is approved and `4111 1111 1111 1111` is declined, with
  any future date and a three-digit code. In Nequi, `3991111111` is approved and `3992222222` is
  declined.
- **Factus Pay**: scan the QR in its [simulator](https://pay-api-sandbox.factus.com.co/simulator)
  and choose how it ends.

## Good to know

- Factus Pay sends its notification key in the address, so it can end up in the logs of a reverse
  proxy. All someone could do with it is make OpenTurnly ask Factus Pay about a payment.
- OpenTurnly can't cancel a payment at either of them. If a customer pays one they had given up, it
  goes to **Payments you have to settle**.
- If the same Wompi reference were ever charged twice, only the first payment is recorded. Wompi
  documents references as single use.
- AI agents don't charge, as with Mercado Pago.

## For developers

`apps/server/src/lib/payment-gateways.ts` talks to both APIs and `lib/payments.ts` decides what
each answer means. These variables point them somewhere else, for tests: `WOMPI_API_URL`,
`WOMPI_SANDBOX_API_URL`, `WOMPI_CHECKOUT_URL`, `FACTUS_PAY_API_URL` and
`FACTUS_PAY_SANDBOX_API_URL`.

Written against, in December 2026:

- Wompi: [Web Checkout](https://docs.wompi.co/docs/colombia/widget-checkout-web/),
  [events](https://docs.wompi.co/docs/colombia/eventos/),
  [keys](https://docs.wompi.co/docs/colombia/ambientes-y-llaves/) and its
  [API reference](https://app.swaggerhub.com/apis-docs/waybox/wompi/1.2.0), which is where searching
  transactions by reference is documented.
- Factus Pay: [collections](https://pay-developers.factus.com.co/recaudos/crear/),
  [webhooks](https://pay-developers.factus.com.co/webhooks/) and
  [questions](https://pay-developers.factus.com.co/preguntas-frecuentes/).

The Factus Pay sandbox returned HTTP 200 with a ready QR and no `breb_key`. Simulating an
unavailable Bre-B network returned `failed` on the next status check. A successful retry
on that same QR returned `paid`. The app holds the appointment until the payment expires.

Before taking live payments, check Wompi's search response with the merchant's sandbox
keys (the connector expects an array in `data`) and test expiry in Factus Pay.
