import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { expect, it } from "vitest";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

it("keeps the waiting customer's place until a valid booking commits", async () => {
  const app = await createTestApp();
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  const waiting = `${base}/waiting-list`;
  const today = todayIn("America/Bogota");
  let date = addDays(today, 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  const list = () => owner.get(`${waiting}?date=${date}`);
  expect((await list()).status).toBe(403);
  expect((await owner.patch(base, { waitingListEnabled: true })).status).toBe(200);
  const serviceId = (
    await owner.post(`${base}/services`, { name: "Corte", durationMin: 60, priceAmount: 0 })
  ).body.service.id;
  const locationId = (await owner.get(`${base}/locations`)).body.locations[0].id;
  const customer = { firstName: "Ana", lastName: "Pérez", phone: "+573001234567" };
  const input = {
    serviceId,
    locationId,
    date,
    earliest: "10:00",
    latest: "11:15",
    walkIn: false,
    customer,
  };
  expect((await owner.post(waiting, { ...input, walkIn: true })).status).toBe(400);
  expect((await owner.post(waiting, { ...input, locationId: "other" })).status).toBe(404);
  const entry = await owner.post(waiting, input);
  expect(entry.status).toBe(201);
  expect((await owner.post(waiting, input)).status).toBe(409);
  const [{ customerId }] = (await list()).body.entries;
  const book = (time: string) =>
    owner.post(`${base}/appointments`, {
      serviceId,
      locationId,
      resourceId: null,
      date,
      time,
      customerId,
      waitingId: entry.body.id,
    });
  expect((await book("09:00")).status).toBe(409);
  expect((await list()).body.entries).toHaveLength(1);
  const booked = await Promise.all([book("10:00"), book("11:00")]);
  expect(booked.map((b) => b.status).sort()).toEqual([201, 409]);
  expect((await list()).body.entries).toHaveLength(0);
  const walk = await owner.post(waiting, { ...input, date: today, walkIn: true });
  expect(walk.status).toBe(201);
  expect((await owner.get(`${waiting}?date=${today}`)).body.entries[0].walkIn).toBe(true);
  expect((await owner.delete(`${waiting}/${walk.body.id}`)).status).toBe(204);
});
