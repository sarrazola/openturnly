# Digital menus and table reservations

Enable **Menu and resources** under **Settings → General → Optional features**, then open
**Administration → Menu and resources**. Publication and reservations have separate
switches. Both start off. Administrators can prepare items and tables before publishing.
Disabling the module hides the public page and preserves reservations and settings.

## Publish a menu

1. Add an item. Choose a custom dish, an active product for sale, or an active service listed on the main booking page. Only explicitly selected items appear.
2. Set the section, order, public description and optional HTTPS photo URL. Use an image host you trust, since visitors load the photo from that host. Position determines the order within a section and the first appearance of each section. Clear **Available** to show a sold-out item.
3. Choose **Publish menu** and save. Open the link or download the printable QR. It points to `/:slug/menu/view`, leaving two-segment booking links available. The main booking page also links to the published menu.

Linked items use current catalog names and selling prices. A service without a price shows “Ask for price”. Catalog descriptions, costs, commissions, SKU, stock and internal prices stay private. Inactive, unlisted or non-sale sources disappear automatically. Removing an item from the menu leaves its source intact. Availability on the menu is manual and independent of stock.

## Make the menu your own

The menu uses your booking page's logo, cover, colour and background. Update these in
the booking page settings. Your public description and address also appear on the menu.
Without a cover the header uses the business colour. Without a logo it shows the first
letter of the name. The printable QR uses the business logo and an invitation to view
the menu in the business language.

Guests can filter by section, search names and descriptions without accents, and
open an item to read the full description or see a larger photo. Switching between
English and Spanish changes the controls and leaves your own descriptions as written.
The menu still works without product photos.

## Accept reservations

Add active tables with a unique name per location and a capacity of 1–500. Set the
reservation length (15–720 minutes, initially 90), turn on **Accept reservations** and save.
On the published menu the customer chooses a location, party size, date and time, then
confirms with a name and mobile number. Table names stay private.

Choose **Room**, **Booth** or **Equipment** to offer a specific item by name. These names
and capacities are public. For example, a customer can pick a particular meeting room.
The server checks that exact resource at the selected location. Other resources remain
available for the same interval. All resources share the configured reservation length.

The server uses the business time zone, advance window, minimum notice, slot interval, location hours, closures, public holiday rules and business-wide time blocks. One party occupies one table for the full interval. The smallest available table that fits is assigned automatically. Tables cannot be joined. The booking transaction locks the business's menu settings row and rechecks availability before inserting. A stale selection returns HTTP 409. The public endpoint also uses the booking challenge and request limits.

**Upcoming reservations** shows the assigned table, local time, party size and contact information. Cancel a reservation here to release the table. Deactivating a table or unpublishing the menu stops new reservations and preserves existing ones. A table cannot move between locations or shrink below a current or upcoming party's size. Locations with reservation history can be deactivated.

Tables have their own inventory so they never enter professional assignment or change appointment availability. Table bookings appear in this module only. They do not create service appointments, calendar events, automated notifications, orders, payments or kitchen tickets.

## API

- `/api/businesses/:businessId/menu` supports GET for the admin view and PATCH for publication, reservations and duration. POST to `/items` or `/tables` to create or update by ID. DELETE `/items/:id` removes an entry and DELETE `/bookings/:id` cancels a reservation.
- `/api/public/businesses/:slug/menu` returns the published menu. GET `/slots?locationId=…&date=YYYY-MM-DD&party=2` returns local start times. POST `/bookings` accepts those fields plus `time` (HH:mm), `name`, `phone` and `proof` from the standard business challenge. The response contains only the start, end and party size.
- For a named resource, pass its `unitId` to both requests. Omitting it requests a table.
