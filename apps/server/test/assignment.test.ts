import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { describe, expect, it } from "vitest";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

/** The next Saturday at least two days ahead, in Bogotá (default hours: 9–13). */
function nextSaturday(): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
}

async function team() {
  const app = await createTestApp();
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  const service = (
    await owner.post(`${base}/services`, { name: "Reunión", durationMin: 60, priceAmount: 0 })
  ).body.service;
  const add = async (name: string) =>
    (await owner.post(`${base}/professionals`, { name, serviceIds: [service.id] })).body
      .professional.id as string;
  const [ana, beto, caro] = [await add("Ana"), await add("Beto"), await add("Caro")];
  const date = nextSaturday();
  let phone = 3001000000;
  /** Books with whoever is free, as a new customer; returns who got it. */
  const book = async (time: string, day = date, resourceId: string | null = null) => {
    const res = await app.client().post("/api/public/businesses/fte-barber/bookings", {
      serviceId: service.id,
      resourceId,
      date: day,
      time,
      customer: {
        firstName: "Ana",
        lastName: "Pérez",
        phone: `+57 ${phone++}`,
        email: `c${phone}@example.com`,
      },
    });
    expect(res.status).toBe(201);
    return res.body.appointment.resourceName as string;
  };
  return { app, owner, base, service, date, ana, beto, caro, book };
}

describe("who gets a booking made with anyone", () => {
  it("balanced: goes round the team, whatever day each booking is for", async () => {
    const { book, date } = await team();
    const other = addDays(date, 7);
    expect(await book("09:00")).toBe("Ana");
    expect(await book("11:00", other)).toBe("Beto");
    expect(await book("12:00")).toBe("Caro");
    expect(await book("10:00", other)).toBe("Ana");
  });

  it("balanced: someone booked by name is skipped until the others catch up", async () => {
    const { book, ana } = await team();
    await book("09:00", undefined, ana);
    await book("10:00", undefined, ana);
    expect(await book("11:00")).toBe("Beto");
    expect(await book("11:00")).toBe("Caro");
    expect(await book("12:00")).toBe("Beto");
    expect(await book("12:00")).toBe("Caro");
    // All even: whoever has gone longest without one.
    expect(await book("12:00")).toBe("Ana");
  });

  it("balanced: a cancelled appointment doesn't count", async () => {
    const { owner, base, book, date } = await team();
    expect(await book("09:00")).toBe("Ana");
    const { appointments } = (
      await owner.get(
        `${base}/appointments?from=${date}T00:00:00Z&to=${addDays(date, 1)}T00:00:00Z`,
      )
    ).body;
    await owner.post(`${base}/appointments/${appointments[0].id}/cancel`);
    expect(await book("10:00")).toBe("Ana");
  });

  it("priority: the first one free in the service's order, then the rest", async () => {
    const { owner, base, service, beto, caro, book } = await team();
    const saved = await owner.patch(`${base}/services/${service.id}`, {
      assignment: "priority",
      assignmentOrder: [caro, beto],
    });
    expect(saved.body.service).toMatchObject({
      assignment: "priority",
      assignmentOrder: [caro, beto],
    });
    expect(await book("09:00")).toBe("Caro");
    expect(await book("10:00")).toBe("Caro");
    expect(await book("10:00")).toBe("Beto");
    expect(await book("10:00")).toBe("Ana");
  });

  it("the business's own bookings follow it too", async () => {
    const { owner, base, service, date, caro } = await team();
    await owner.patch(`${base}/services/${service.id}`, {
      assignment: "priority",
      assignmentOrder: [caro],
    });
    const res = await owner.post(`${base}/appointments`, {
      serviceId: service.id,
      resourceId: null,
      date,
      time: "09:00",
      customer: { firstName: "Luz", lastName: "Mar", phone: "+57 300 765 4321", email: "" },
    });
    expect(res.body.appointment.resourceId).toBe(caro);
  });
});
