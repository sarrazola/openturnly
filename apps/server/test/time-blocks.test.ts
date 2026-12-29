import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { describe, expect, it } from "vitest";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

/** The next Saturday at least two days ahead, in Bogotá (default hours: 9–13). */
function nextSaturday(): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
}

async function shop() {
  const app = await createTestApp();
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  const service = (
    await owner.post(`${base}/services`, { name: "Corte", durationMin: 60, priceAmount: 0 })
  ).body.service;
  const add = async (name: string) =>
    (await owner.post(`${base}/professionals`, { name, serviceIds: [service.id] })).body
      .professional.id as string;
  const juan = await add("Juan");
  const pepe = await add("Pepe");
  await owner.post(`${base}/members`, {
    name: "Juan",
    email: "juan@example.com",
    password: "juan-password-1",
    role: "professional",
    resourceId: juan,
  });
  const juanClient = app.client();
  await juanClient.post("/api/auth/sign-in/email", {
    email: "juan@example.com",
    password: "juan-password-1",
  });
  const date = nextSaturday();
  const range = `from=${date}T00:00:00Z&to=${addDays(date, 1)}T06:00:00Z`;
  const free = async (resourceId: string) =>
    (
      await app
        .client()
        .get(
          `/api/public/businesses/fte-barber/availability?serviceId=${service.id}&resourceId=${resourceId}&from=${date}&to=${date}`,
        )
    ).body.days[date] as string[];
  return { app, owner, base, service, juan, pepe, juanClient, date, range, free };
}

describe("blocked time", () => {
  it("takes one professional's hours, or everyone's, until it's taken off", async () => {
    const { owner, base, service, juan, pepe, date, range, free } = await shop();
    await owner.post(`${base}/appointments`, {
      serviceId: service.id,
      resourceId: juan,
      date,
      time: "09:00",
      customer: { firstName: "Luz", lastName: "Mar", phone: "+57 300 765 4321", email: "" },
    });
    const created = await owner.post(`${base}/time-blocks`, {
      resourceId: juan,
      date,
      start: "09:30",
      end: "11:00",
      reason: "  Reunión con el contador ",
    });
    expect(created.status).toBe(201);
    // The appointment in it stays booked, and whoever blocks the time knows.
    expect(created.body.appointments).toBe(1);
    expect(created.body.block.reason).toBe("Reunión con el contador");
    expect(await free(juan)).toEqual(["11:00", "11:30", "12:00"]);
    expect(await free(pepe)).toContain("09:00");

    await owner.post(`${base}/time-blocks`, {
      resourceId: null,
      date,
      start: "12:00",
      end: "13:00",
    });
    expect(await free(juan)).toEqual(["11:00"]);
    expect(await free(pepe)).not.toContain("12:00");

    const { blocks } = (await owner.get(`${base}/time-blocks?${range}`)).body;
    expect(blocks).toEqual([
      expect.objectContaining({ resourceName: "Juan", reason: "Reunión con el contador" }),
      expect.objectContaining({ resourceId: null, resourceName: null, reason: null }),
    ]);

    expect((await owner.delete(`${base}/time-blocks/${blocks[0].id}`)).status).toBe(204);
    expect((await owner.delete(`${base}/time-blocks/${blocks[0].id}`)).status).toBe(404);
    expect(await free(juan)).toEqual(["10:00", "10:30", "11:00"]);
  });

  it("the business can't book over it either", async () => {
    const { owner, base, service, juan, date } = await shop();
    await owner.post(`${base}/time-blocks`, {
      resourceId: juan,
      date,
      start: "09:00",
      end: "10:00",
    });
    const res = await owner.post(`${base}/appointments`, {
      serviceId: service.id,
      resourceId: juan,
      date,
      time: "09:00",
      customer: { firstName: "Luz", lastName: "Mar", phone: "+57 300 765 4321", email: "" },
    });
    expect(res.status).toBe(409);
  });

  it("professionals block their own time and nobody else's", async () => {
    const { owner, base, juan, pepe, juanClient, date, range } = await shop();
    // Asking for someone else's gives them their own.
    const own = await juanClient.post(`${base}/time-blocks`, {
      resourceId: pepe,
      date,
      start: "09:00",
      end: "10:00",
    });
    expect(own.body.block.resourceId).toBe(juan);
    const of = async (resourceId: string | null) =>
      (await owner.post(`${base}/time-blocks`, { resourceId, date, start: "11:00", end: "12:00" }))
        .body.block.id as string;
    const pepes = await of(pepe);
    const everyones = await of(null);
    const seen = (await juanClient.get(`${base}/time-blocks?${range}`)).body.blocks;
    expect(seen.map((block: { id: string }) => block.id)).toEqual([own.body.block.id, everyones]);
    expect((await juanClient.delete(`${base}/time-blocks/${pepes}`)).status).toBe(404);
    expect((await juanClient.delete(`${base}/time-blocks/${everyones}`)).status).toBe(404);
    expect((await juanClient.delete(`${base}/time-blocks/${own.body.block.id}`)).status).toBe(204);
  });

  it("needs an end after the start and a professional of the business", async () => {
    const { owner, base, date } = await shop();
    const backwards = await owner.post(`${base}/time-blocks`, {
      resourceId: null,
      date,
      start: "11:00",
      end: "11:00",
    });
    expect(backwards.body.error.fields).toEqual({ end: "end_before_start" });
    const stranger = await owner.post(`${base}/time-blocks`, {
      resourceId: "nobody",
      date,
      start: "11:00",
      end: "12:00",
    });
    expect(stranger.status).toBe(404);
  });
});
