import {
  answersSchema,
  instantToZoned,
  isDateString,
  isTimeString,
  parseTime,
  slotsForDate,
  staffBookingSchema,
  WHATSAPP_ATTENDANCE_TEMPLATE_NAME,
  WHATSAPP_VARIABLE_DATA,
  whatsappAttendanceRequestSchema,
  whatsappVariables,
  zonedTimeToInstant,
} from "@openturnly/core";
import { and, asc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  appointmentConfirmations,
  appointments,
  BUSY_STATUSES,
  type Business,
  customers,
  giftCards,
  locations,
  resources,
  services,
  waitingEntries,
} from "../db/schema.ts";
import type { BusinessAccess } from "../lib/access.ts";
import {
  closedError,
  moveAppointment,
  staffRules,
  zoneToKeep,
} from "../lib/appointment-changes.ts";
import { assignProfessional } from "../lib/assignment.ts";
import { automationValues } from "../lib/automations.ts";
import { newBookingCode } from "../lib/codes.ts";
import { matchCustomer, saveBookingCustomer } from "../lib/customers.ts";
import { apiError, type BusinessEnv, type Deps, parseBody, validateWith } from "../lib/http.ts";
import { attendanceButtonLabels } from "../lib/kapso.ts";
import { resolveLocation } from "../lib/locations.ts";
import { appointmentCredits } from "../lib/memberships.ts";
import { chargedAppointments } from "../lib/sales.ts";
import { loadSchedules } from "../lib/schedules.ts";

const rangeQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  includeCancelled: z.enum(["true", "false"]).optional(),
  locationId: z.string().min(1).optional(),
});

/** Longest period one request can cover: enough for a yearly export. */
const MAX_RANGE_MS = 400 * 24 * 60 * 60 * 1000;

const rescheduleSchema = z.object({
  /** Another location; left out, the appointment stays where it is. */
  locationId: z.string().min(1).optional(),
  serviceId: z.string().min(1),
  /** A professional, or null for whoever is free. */
  resourceId: z.string().min(1).nullable(),
  date: z.string().refine(isDateString, "invalid_date"),
  time: z.string().refine(isTimeString, "invalid_time"),
});

/** The business calendar: appointments between two instants, with who booked them. */
export function appointmentRoutes({
  db,
  config,
  automations,
  notifications,
  calendar,
  whatsapp,
  kapso,
}: Deps) {
  /** An appointment of the business, whatever its status; professionals only reach their own. */
  const findAny = async (businessId: string, appointmentId: string, access: BusinessAccess) => {
    const [appointment] = await db
      .select()
      .from(appointments)
      .where(and(eq(appointments.businessId, businessId), eq(appointments.id, appointmentId)));
    if (!appointment) throw apiError(404, "appointment_not_found");
    if (access.role === "professional" && appointment.resourceId !== access.resourceId) {
      throw apiError(404, "appointment_not_found");
    }
    return appointment;
  };

  /** A confirmed appointment of the business; professionals only reach their own. */
  const findAppointment = async (
    businessId: string,
    appointmentId: string,
    access: BusinessAccess,
  ) => {
    const appointment = await findAny(businessId, appointmentId, access);
    if (appointment.status !== "confirmed") throw closedError(appointment);
    return appointment;
  };

  const findService = async (businessId: string, serviceId: string) => {
    const [service] = await db
      .select()
      .from(services)
      .where(and(eq(services.businessId, businessId), eq(services.id, serviceId)));
    if (!service) throw apiError(404, "service_not_found");
    return service;
  };

  /**
   * Free times on `date` for a service, with who is free at each. Professionals only see
   * times when they themselves are free.
   */
  const freeSlots = async (
    business: Business,
    access: BusinessAccess,
    locationId: string | null | undefined,
    serviceId: string,
    date: string,
    ignoreAppointmentId?: string,
  ) => {
    if (!isDateString(date)) throw apiError(400, "invalid_date");
    const location = await resolveLocation(db, business.id, locationId, { forBooking: true });
    const service = await findService(business.id, serviceId);
    const schedules = await loadSchedules(db, business, location.id, service.id, null, date, date, {
      ignoreAppointmentId,
      outsideBusy: await calendar.busyTimes(business, date, date),
    });
    const own = access.role === "professional" ? access.resourceId : null;
    return slotsForDate(date, service, schedules, staffRules(business), Date.now())
      .map((slot) => ({
        time: slot.time,
        resourceIds: slot.resourceIds.filter(
          (id): id is string => id !== null && (own === null || id === own),
        ),
      }))
      .filter((slot) => own === null || slot.resourceIds.length > 0);
  };

  /** The professional a booking goes to: professionals always book for themselves. */
  const bookedFor = (access: BusinessAccess, resourceId: string | null) => {
    if (access.role !== "professional") return resourceId;
    if (!access.resourceId) throw apiError(403, "no_profile");
    return access.resourceId;
  };

  return (
    new Hono<BusinessEnv>()
      .get("/", async (c) => {
        const access = c.get("access");
        const query = rangeQuery.safeParse(c.req.query());
        if (!query.success) throw apiError(400, "invalid_range");
        const from = new Date(query.data.from);
        const to = new Date(query.data.to);
        if (to <= from || to.getTime() - from.getTime() > MAX_RANGE_MS) {
          throw apiError(400, "invalid_range");
        }

        const rows = await db
          .select({
            id: appointments.id,
            code: appointments.code,
            startsAt: appointments.startsAt,
            endsAt: appointments.endsAt,
            status: appointments.status,
            locationId: appointments.locationId,
            locationName: locations.name,
            serviceId: appointments.serviceId,
            serviceName: appointments.serviceName,
            resourceId: appointments.resourceId,
            resourceName: appointments.resourceName,
            priceAmount: appointments.priceAmount,
            discountAmount: appointments.discountAmount,
            onlineTip: appointments.onlineTip,
            giftCode: giftCards.code,
            answers: appointments.answers,
            source: appointments.source,
            sourceLabel: appointments.sourceLabel,
            mode: appointments.mode,
            meetingUrl: appointments.meetingUrl,
            bookingLinkName: appointments.bookingLinkName,
            createdAt: appointments.createdAt,
            cancelledAt: appointments.cancelledAt,
            customer: {
              id: customers.id,
              shortId: customers.shortId,
              firstName: customers.firstName,
              lastName: customers.lastName,
              email: customers.email,
              phone: customers.phone,
            },
          })
          .from(appointments)
          .innerJoin(customers, eq(customers.id, appointments.customerId))
          .leftJoin(locations, eq(locations.id, appointments.locationId))
          .leftJoin(giftCards, eq(giftCards.id, appointments.giftCardId))
          .where(
            and(
              eq(appointments.businessId, c.get("business").id),
              query.data.locationId
                ? eq(appointments.locationId, query.data.locationId)
                : undefined,
              lt(appointments.startsAt, to),
              gt(appointments.endsAt, from),
              query.data.includeCancelled === "true"
                ? undefined
                : ne(appointments.status, "cancelled"),
              // Professionals see only their own agenda.
              access.role === "professional"
                ? eq(appointments.resourceId, access.resourceId ?? "")
                : undefined,
            ),
          )
          .orderBy(asc(appointments.startsAt));
        // Whether each one was charged, and the deposits waiting to pay for it.
        const ids = rows.map((row) => row.id);
        const [charged, confirmations, credits] = await Promise.all([
          chargedAppointments(db, ids),
          kapso.latestConfirmations(c.get("business").id, ids),
          appointmentCredits(db, c.get("business").id, access.role === "professional" ? [] : rows),
        ]);
        return c.json({
          appointments: rows.map(({ onlineTip: _onlineTip, ...row }) => ({
            ...row,
            sale: charged.get(row.id) ?? null,
            depositAmount: credits.get(row.id) ?? 0,
            attendanceConfirmation: confirmations.get(row.id) ?? null,
          })),
        });
      })

      /** Times a new appointment could take on `date`, and who is free at each. */
      .get("/slots", async (c) => {
        const { serviceId = "", date = "", locationId } = c.req.query();
        const slots = await freeSlots(
          c.get("business"),
          c.get("access"),
          locationId,
          serviceId,
          date,
        );
        return c.json({ slots });
      })

      /** Times an appointment could move to on `date`, and who is free at each. */
      .get("/:appointmentId/slots", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const appointment = await findAppointment(
          business.id,
          c.req.param("appointmentId"),
          access,
        );
        const { serviceId = "", date = "", locationId } = c.req.query();
        const slots = await freeSlots(
          business,
          access,
          locationId || appointment.locationId,
          serviceId,
          date,
          appointment.id,
        );
        return c.json({ slots });
      })

      /** An appointment the business books itself (phone call, walk-in…). */
      .post("/", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const input = await parseBody(c, staffBookingSchema);
        const { answers } = validateWith(
          z.object({
            answers: answersSchema(business.bookingForm.questions, { byBusiness: true }),
          }),
          { answers: input.answers },
        );
        const resourceId = bookedFor(access, input.resourceId);
        const location = await resolveLocation(db, business.id, input.locationId, {
          forBooking: true,
        });
        const service = await findService(business.id, input.serviceId);
        const startsAt = zonedTimeToInstant(input.date, parseTime(input.time), business.timezone);
        const endsAt = startsAt + service.durationMin * 60_000;
        // Read before the transaction: Google mustn't hold up the business's booking queue.
        const outsideBusy = await calendar.busyTimes(business, input.date, input.date, {
          fresh: true,
        });

        const appointment = await db.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${business.id}, 0))`);

          let customerId: string;
          if (input.customerId) {
            const [customer] = await tx
              .select({ id: customers.id })
              .from(customers)
              .where(
                and(eq(customers.businessId, business.id), eq(customers.id, input.customerId)),
              );
            if (!customer) throw apiError(404, "customer_not_found");
            customerId = customer.id;
          } else {
            const details = input.customer;
            if (!details) throw apiError(400, "validation_failed", { customerId: "required" });
            const match = await matchCustomer(tx, business.id, details);
            customerId = await saveBookingCustomer(tx, business.id, match, details);
          }

          // Claim and book in one transaction. A racing booking or a taken time rolls
          // the claim back, so the person keeps their place in line.
          if (input.waitingId) {
            if (!business.waitingListEnabled || access.role === "professional") {
              throw apiError(403, "forbidden");
            }
            const [entry] = await tx
              .delete(waitingEntries)
              .where(
                and(
                  eq(waitingEntries.businessId, business.id),
                  eq(waitingEntries.id, input.waitingId),
                  eq(waitingEntries.customerId, customerId),
                  eq(waitingEntries.serviceId, service.id),
                  eq(waitingEntries.locationId, location.id),
                  eq(waitingEntries.date, input.date),
                ),
              )
              .returning();
            if (
              !entry ||
              input.time < entry.earliest ||
              input.time > entry.latest ||
              startsAt < Date.now()
            ) {
              throw apiError(409, "slot_taken");
            }
          }
          const [clash] = await tx
            .select({ code: appointments.code, startsAt: appointments.startsAt })
            .from(appointments)
            .where(
              and(
                eq(appointments.customerId, customerId),
                inArray(appointments.status, BUSY_STATUSES),
                lt(appointments.startsAt, new Date(endsAt)),
                gt(appointments.endsAt, new Date(startsAt)),
              ),
            )
            .limit(1);
          if (clash) {
            throw apiError(409, "already_booked", {
              code: clash.code,
              startsAt: clash.startsAt.toISOString(),
            });
          }

          const schedules = await loadSchedules(
            tx,
            business,
            location.id,
            service.id,
            resourceId,
            input.date,
            input.date,
            { outsideBusy },
          );
          const slot = slotsForDate(
            input.date,
            service,
            schedules,
            staffRules(business),
            Date.now(),
          ).find((candidate) => candidate.time === input.time);
          if (!slot) throw apiError(409, "slot_taken");
          const assigned = await assignProfessional(tx, service, slot.resourceIds);
          const [resource] = assigned
            ? await tx
                .select({ name: resources.name })
                .from(resources)
                .where(eq(resources.id, assigned))
            : [];
          const [created] = await tx
            .insert(appointments)
            .values({
              code: await newBookingCode(tx),
              businessId: business.id,
              locationId: location.id,
              serviceId: service.id,
              resourceId: assigned,
              customerId,
              startsAt: new Date(slot.start),
              endsAt: new Date(slot.end),
              serviceName: service.name,
              resourceName: resource?.name ?? null,
              priceAmount: service.priceAmount,
              mode: service.mode,
              customerTimeZone: zoneToKeep(business, service, input.customerTimeZone),
              answers,
              bufferBeforeMin: service.bufferBeforeMin,
              bufferAfterMin: service.bufferAfterMin,
              // Booked by an AI agent with the business's admin key, or by its people.
              source: access.apiKey ? "agent" : "admin",
              sourceLabel: access.apiKey?.name ?? null,
            })
            .returning();
          return created;
        });
        if (appointment) {
          // First, so an online appointment's call link is in what goes out next.
          appointment.meetingUrl = (await calendar.appointmentChanged(appointment.id)).meetingUrl;
          await automations.emit(appointment.id, "created");
          await notifications.appointmentBooked(appointment.id, c.get("user")?.id ?? null);
        }
        return c.json({ appointment }, 201);
      })

      /** Moves an appointment to another time, professional or service. */
      .patch("/:appointmentId", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const current = await findAppointment(business.id, c.req.param("appointmentId"), access);
        const parsed = await parseBody(c, rescheduleSchema);
        // Professionals move their own appointments, but can't hand them to someone else.
        const location = await resolveLocation(
          db,
          business.id,
          parsed.locationId ?? current.locationId,
          { forBooking: false },
        );
        const input = {
          ...parsed,
          locationId: location.id,
          resourceId: bookedFor(access, parsed.resourceId),
        };
        const service = await findService(business.id, input.serviceId);
        const appointment = await moveAppointment(
          db,
          business,
          current,
          service,
          input,
          staffRules(business),
          await calendar.busyTimes(business, input.date, input.date, { fresh: true }),
        );
        appointment.meetingUrl = (await calendar.appointmentChanged(appointment.id)).meetingUrl;
        await automations.emit(appointment.id, "rescheduled", current.startsAt);
        await notifications.appointmentRescheduled(
          appointment.id,
          current,
          c.get("user")?.id ?? null,
        );
        return c.json({ appointment });
      })

      /**
       * The customer didn't come. Only once the appointment has started and while it isn't
       * charged; the time it had is free again.
       */
      .post("/:appointmentId/no-show", async (c) => {
        const businessId = c.get("business").id;
        const appointment = await findAppointment(
          businessId,
          c.req.param("appointmentId"),
          c.get("access"),
        );
        if (appointment.startsAt.getTime() > Date.now()) {
          throw apiError(409, "appointment_not_started");
        }
        if ((await chargedAppointments(db, [appointment.id])).size > 0) {
          throw apiError(409, "appointment_paid");
        }
        const [marked] = await db
          .update(appointments)
          .set({ status: "no_show" })
          .where(and(eq(appointments.id, appointment.id), eq(appointments.status, "confirmed")))
          .returning({ id: appointments.id, status: appointments.status });
        if (marked) await automations.emit(marked.id, "no_show");
        return c.json({ appointment: marked ?? { id: appointment.id, status: "no_show" } });
      })

      /** Undoes a no-show: they did come after all, if nobody took the time meanwhile. */
      .delete("/:appointmentId/no-show", async (c) => {
        const businessId = c.get("business").id;
        const appointment = await findAny(
          businessId,
          c.req.param("appointmentId"),
          c.get("access"),
        );
        if (appointment.status === "confirmed") {
          return c.json({ appointment: { id: appointment.id, status: appointment.status } });
        }
        if (appointment.status !== "no_show") throw closedError(appointment);
        const restored = await db.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${businessId}, 0))`);
          const [clash] = await tx
            .select({ id: appointments.id })
            .from(appointments)
            .where(
              and(
                eq(appointments.businessId, businessId),
                inArray(appointments.status, BUSY_STATUSES),
                appointment.resourceId
                  ? eq(appointments.resourceId, appointment.resourceId)
                  : and(
                      isNull(appointments.resourceId),
                      appointment.locationId
                        ? eq(appointments.locationId, appointment.locationId)
                        : undefined,
                    ),
                lt(appointments.startsAt, appointment.endsAt),
                gt(appointments.endsAt, appointment.startsAt),
              ),
            )
            .limit(1);
          if (clash) throw apiError(409, "slot_taken");
          const [updated] = await tx
            .update(appointments)
            .set({ status: "confirmed" })
            .where(and(eq(appointments.id, appointment.id), eq(appointments.status, "no_show")))
            .returning({ id: appointments.id, status: appointments.status });
          return updated;
        });
        return c.json({ appointment: restored ?? { id: appointment.id, status: "confirmed" } });
      })

      .post("/:appointmentId/cancel", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const appointment = await findAny(business.id, c.req.param("appointmentId"), access);
        // Undoing a sale is for the business's admins.
        if (
          access.role === "professional" &&
          (await chargedAppointments(db, [appointment.id])).size > 0
        ) {
          throw apiError(409, "appointment_paid");
        }
        const [cancelled] = await db
          .update(appointments)
          .set({ status: "cancelled", cancelledAt: new Date() })
          .where(
            and(
              eq(appointments.businessId, business.id),
              eq(appointments.id, appointment.id),
              eq(appointments.status, "confirmed"),
              // Handed to someone else meanwhile: it isn't theirs to cancel any more.
              access.role === "professional"
                ? eq(appointments.resourceId, access.resourceId ?? "")
                : undefined,
            ),
          )
          .returning({ id: appointments.id, status: appointments.status });
        if (cancelled) {
          await calendar.appointmentChanged(cancelled.id);
          await automations.emit(cancelled.id, "cancelled");
          await notifications.appointmentCancelled(cancelled.id, c.get("user")?.id ?? null);
          return c.json({ appointment: cancelled });
        }
        // Already cancelled: nothing changes and nothing is sent again.
        const existing = await findAny(business.id, appointment.id, access);
        return c.json({ appointment: { id: existing.id, status: existing.status } });
      })

      /**
       * Sends an interactive WhatsApp attendance confirmation request for a confirmed
       * appointment and creates a correlated pending confirmation record without modifying
       * the appointment itself.
       */
      .post("/:appointmentId/whatsapp-confirmation", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const appointment = await findAppointment(
          business.id,
          c.req.param("appointmentId"),
          access,
        );
        const raw = await c.req.text();
        let input = whatsappAttendanceRequestSchema.parse({});
        if (raw.trim()) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            throw apiError(400, "invalid_json");
          }
          input = validateWith(whatsappAttendanceRequestSchema, parsed);
        }
        const [customer] = await db
          .select()
          .from(customers)
          .where(
            and(eq(customers.id, appointment.customerId), eq(customers.businessId, business.id)),
          );
        if (!customer?.phone) throw apiError(409, "whatsapp_no_phone");
        const sender = await whatsapp.senderForBusiness(business.id);
        if (!sender) throw apiError(409, "whatsapp_not_connected");

        const confirmation = await kapso.createPendingConfirmation({
          businessId: business.id,
          appointmentId: appointment.id,
          provider: sender.provider,
          phoneNumberId: sender.phoneNumberId,
          customerPhone: customer.phone,
          expiresAt: appointment.endsAt,
        });
        if (!confirmation) throw apiError(500, "internal_error");

        const locale = input.language ?? (business.locale === "en" ? "en" : "es");
        const labels = attendanceButtonLabels(locale);
        let sendResult: { ok: boolean; error: string | null; messageId: string | null };

        if (input.mode === "interactive" && sender.provider === "kapso") {
          const start = instantToZoned(appointment.startsAt.getTime(), business.timezone);
          const timeText = new Intl.DateTimeFormat(locale, {
            hour: "numeric",
            minute: "2-digit",
            hour12: true,
            timeZone: "UTC",
          }).format(new Date(`${start.date}T${start.time}:00Z`));
          const body =
            locale === "en"
              ? `Hi ${customer.firstName}, please confirm your attendance at ${business.name} on ${start.date} at ${timeText} (code ${appointment.code}).`
              : `Hola ${customer.firstName}, por favor confirma tu asistencia en ${business.name} el ${start.date} a las ${timeText} (código ${appointment.code}).`;
          sendResult = await kapso.sendInteractiveButtons(sender, {
            to: customer.phone,
            body,
            buttons: [
              { id: `ot_att:confirm:${confirmation.token}`, title: labels.confirm },
              { id: `ot_att:decline:${confirmation.token}`, title: labels.decline },
            ],
          });
        } else {
          const values = automationValues(
            business,
            { appointment, customer },
            "appointment.reminder",
            config.appUrl,
          );
          const variableNames = [
            "customer_name",
            "business_name",
            "appointment_date",
            "appointment_time",
            "booking_code",
            "business_address",
          ];
          sendResult = await whatsapp.sendResolved(sender, {
            to: customer.phone,
            template: input.template ?? WHATSAPP_ATTENDANCE_TEMPLATE_NAME,
            language: locale,
            variables: whatsappVariables(
              variableNames.map((name) => ({
                name,
                value: WHATSAPP_VARIABLE_DATA[name] ?? "",
              })),
              values,
            ),
          });
        }

        if (sendResult.ok && sendResult.messageId) {
          await kapso.attachOutboundMessageId(confirmation.id, sendResult.messageId);
        } else if (!sendResult.ok) {
          await db
            .delete(appointmentConfirmations)
            .where(eq(appointmentConfirmations.id, confirmation.id));
        }

        return c.json({
          ok: sendResult.ok,
          error: sendResult.error,
          messageId: sendResult.messageId,
          confirmation: sendResult.ok
            ? {
                id: confirmation.id,
                status: confirmation.status,
                provider: confirmation.provider,
              }
            : null,
        });
      })
  );
}
