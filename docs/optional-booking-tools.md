# Optional booking tools

Choose the tools for each business in the web admin panel. Existing installations
keep their WhatsApp and payment settings. The normal database migration runs on
server startup. Back up the database before updating.

## Share a professional's booking page

Open an active professional under **Professionals**. Copy the direct link or download
the QR code. The link adds `?professional=<id>` to the booking URL and keeps only
that person's bookable locations and services. The visitor can return to the full
catalog. A stale ID opens the ordinary page. The parameter cannot reveal services
outside the current [booking link](booking-links.md).

## Find an opening for a customer

Under **Settings → General → Optional features**, enable **Waiting list**. Staff with
management access can select a date, location and service and find an existing customer
or enter a new one. Set the earliest and latest start times. Use **Walk-in** for
someone already waiting at the business today.

The list refreshes available times every minute. Staff select an opening and press
**Book**. The server checks availability again and removes the entry as part of
the appointment transaction. If a different booking wins the slot, the entry stays
in the queue. Removing someone from the list keeps the customer record. The list
does not send a notification or reserve a slot automatically.

## Accept a voluntary tip

Enable **Tips on online bookings** in the same panel. When a professional can be assigned
and the service requires or offers an online payment, the customer can choose no tip
(the default), 5% or 10%. The percentage applies to the amount payable today after
discounts, including when paying only a deposit. The server rounds down to the smallest
currency unit, adds the tip to the payment and checks the provider's amount limits.

For example, a COP 50,000 service with a COP 20,000 deposit and a 10% tip costs
COP 22,000 online. At checkout the deposit covers COP 20,000 of the service and
COP 2,000 of the professional's tips. The remaining service balance is COP 30,000.
The cashier can record a further tip separately. After cancellation, an unused
deposit becomes credit for the same customer for its full amount. A returned deposit
cannot pay for a sale. Recording a return in the register does not move money at a bank.

## Other modules

| Feature                                                    | Where to start                               |
| ---------------------------------------------------------- | -------------------------------------------- |
| [Kapso and attendance replies](kapso.md)                   | Channels or the business's WhatsApp settings |
| [Wompi and Factus Pay](colombian-payments.md)              | Settings → Payments                          |
| [Digital menu, tables, rooms and equipment](restaurant.md) | Settings → General → Optional features       |
| [Memberships and session packs](memberships.md)            | Settings → General → Optional features       |
| [Service forms and consent](service-forms.md)              | Settings → Forms                             |
| [Google review links and follow-up](surveys.md)            | Surveys → Settings                           |
