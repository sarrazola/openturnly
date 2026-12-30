import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { describe, expect, it } from "vitest";
import { createBusiness, createTestApp, setUpOwner, solveProof } from "./helpers.ts";

async function restaurant() {
  const app = await createTestApp();
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  const admin = `${base}/menu`;
  expect((await owner.get(admin)).status).toBe(403);
  expect((await owner.patch(base, { menuEnabled: true })).status).toBe(200);
  const page = `/api/public/businesses/${business.slug}/menu`;
  const visitor = app.client();
  const state = async () => (await owner.get(admin)).body;
  const locationId = (await state()).locations[0].id;
  const publish = (reservations = false) =>
    owner.patch(admin, { published: true, reservations, durationMin: 90 });
  return { owner, base, admin, page, visitor, state, locationId, publish, business };
}

describe("digital menu", () => {
  it("uses the published business's branding and versioned images, without private settings", async () => {
    const { owner, base, publish, visitor, page, business } = await restaurant();
    const brand = {
      brandColor: "#d5ed74",
      pageTheme: "cover",
      description: "Café de origen",
      address: "Plaza del parque",
    };
    await owner.patch(base, brand);
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      ),
      (char) => char.charCodeAt(0),
    );
    for (const kind of ["logo", "cover"]) {
      expect((await owner.raw("PUT", `${base}/images/${kind}`, png, "image/png")).status).toBe(200);
    }
    expect((await visitor.get(page)).status).toBe(404);
    await publish();
    const menu = (await visitor.get(page)).body;
    expect(menu).toMatchObject(brand);
    for (const kind of ["logo", "cover"]) {
      expect(menu[`${kind}Url`]).toContain(
        `/api/public/businesses/${business.slug}/images/${kind}?v=`,
      );
    }
    expect(menu).not.toHaveProperty("id");
    expect(menu).not.toHaveProperty("email");
    await owner.raw("DELETE", `${base}/images/cover`);
    expect((await visitor.get(page)).body.coverUrl).toBeNull();
  });

  it("books a named room independently, never falling back to a free table", async () => {
    const { owner, admin, page, visitor, state, publish, business, locationId, base } =
      await restaurant();
    await owner.patch(base, { closedOnHolidays: false });
    let date = addDays(todayIn("America/Bogota"), 2);
    while (weekdayOf(date) !== 6) date = addDays(date, 1);
    for (const kind of ["table", "room"]) {
      expect(
        (
          await owner.post(`${admin}/tables`, {
            locationId,
            name: kind === "table" ? "Private table label" : "Azul",
            kind,
            capacity: 4,
            active: true,
          })
        ).status,
      ).toBe(204);
    }
    await publish(true);
    const menu = (await visitor.get(page)).body;
    expect(JSON.stringify(menu)).not.toContain("Private table label");
    const [room] = menu.locations[0].units;
    expect(room).toMatchObject({ kind: "room", name: "Azul" });
    const params = `${page}/slots?date=${date}&party=2&locationId=${locationId}`;
    const named = `${params}&unitId=${room.id}`;
    expect((await visitor.get(`${params}&unitId=unknown`)).body.times).toEqual([]);
    expect((await visitor.get(named)).body.times).toContain("09:00");
    const result = await visitor.post(`${page}/bookings`, {
      locationId,
      unitId: room.id,
      date,
      party: 2,
      time: "09:00",
      name: "Ana",
      phone: "+573001234567",
      proof: await solveProof(visitor, business.slug),
    });
    expect(result.status).toBe(201);
    expect((await state()).bookings[0].tableId).toBe(room.id);
    expect((await visitor.get(named)).body.times).not.toContain("09:30");
    expect((await visitor.get(params)).body.times).toContain("09:30");
    await owner.patch(base, { menuEnabled: false });
    expect((await visitor.get(page)).status).toBe(404);
  });

  it("only publishes explicit public fields and rechecks catalog eligibility", async () => {
    const { owner, base, admin, page, visitor, state, publish } = await restaurant();
    expect((await visitor.get(admin)).status).toBe(401);
    expect((await visitor.get(page)).status).toBe(404);
    expect((await state()).settings).toMatchObject({ published: false, reservations: false });
    const product = (
      await owner.post(`${base}/products`, {
        name: "Café",
        priceAmount: 4200,
        costAmount: 800,
        description: "Internal",
        sku: "internal",
      })
    ).body.product;
    const service = (
      await owner.post(`${base}/services`, { name: "Cata", durationMin: 60, priceAmount: 30000 })
    ).body.service;
    const main = page.slice(0, -"/menu".length);
    expect((await visitor.get(main)).body.menuPublished).toBeUndefined();
    await publish();
    expect((await visitor.get(main)).body.menuPublished).toBe(true);
    expect((await visitor.get(page)).body.items).toEqual([]);
    const dish = {
      section: "Bar",
      name: "Té",
      description: "Frío",
      photo: "https://example.org/tea.jpg",
      priceAmount: 2300,
      available: false,
    };
    const input = { ...dish, position: 2, productId: null, serviceId: null };
    const add = (fields: object) => owner.post(`${admin}/items`, { ...input, ...fields });
    expect((await add({ photo: "javascript:alert(1)" })).status).toBe(400);
    expect((await add({})).status).toBe(204);
    expect((await add({ productId: product.id, position: 1 })).status).toBe(204);
    expect((await add({ serviceId: service.id, position: 3 })).status).toBe(204);
    expect((await visitor.get(page)).body.items).toEqual([
      { ...dish, name: "Café", priceAmount: 4200 },
      dish,
      { ...dish, name: "Cata", priceAmount: 30000 },
    ]);
    await owner.patch(`${base}/products/${product.id}`, { forSale: false });
    await owner.patch(`${base}/services/${service.id}`, { listed: false });
    expect((await visitor.get(page)).body.items).toEqual([dish]);
    expect((await add({ productId: product.id })).status).toBe(400);
    const other = await createBusiness(owner, { slug: "other-shop" });
    await owner.patch(`/api/businesses/${other.id}`, { menuEnabled: true });
    expect(
      (
        await owner.post(`/api/businesses/${other.id}/menu/items`, {
          ...input,
          serviceId: service.id,
        })
      ).status,
    ).toBe(400);
  });
  it("fits the party, prevents overlapping reservations and releases a cancellation", async () => {
    const { owner, admin, page, visitor, state, publish, business, locationId, base } =
      await restaurant();
    await owner.patch(base, { closedOnHolidays: false });
    let date = addDays(todayIn("America/Bogota"), 2);
    while (weekdayOf(date) !== 6) date = addDays(date, 1);
    const table = { name: "Patio", capacity: 4, active: true, locationId };
    expect((await owner.post(`${admin}/tables`, table)).status).toBe(204);
    const slots = (party = 3) =>
      visitor.get(`${page}/slots?date=${date}&party=${party}&locationId=${locationId}`);
    await publish();
    expect((await slots()).status).toBe(404);
    await publish(true);
    expect((await slots(5)).body.times).toEqual([]);
    expect((await slots()).body.times).toContain("09:00");
    expect((await slots()).body.times).not.toContain("12:00");
    const book = async (time: string, phone: string) =>
      visitor.post(`${page}/bookings`, {
        locationId,
        date,
        party: 3,
        time,
        name: "Ana",
        phone,
        proof: await solveProof(visitor, business.slug),
      });
    const attempts = await Promise.all([
      book("09:00", "+573001234567"),
      book("09:30", "+573001234568"),
    ]);
    expect(attempts.map((a) => a.status).sort()).toEqual([201, 409]);
    expect((await slots()).body.times).not.toContain("09:30");
    expect((await slots()).body.times).toContain("11:00");
    const data = await state();
    expect(data.bookings).toHaveLength(1);
    expect(
      (await owner.post(`${admin}/tables`, { ...table, id: data.tables[0].id, capacity: 2 }))
        .status,
    ).toBe(409);
    expect((await owner.delete(`${admin}/bookings/${data.bookings[0].id}`)).status).toBe(204);
    expect((await slots()).body.times).toContain("09:30");
    const block = await owner.post(`${base}/time-blocks`, {
      resourceId: null,
      date,
      start: "10:00",
      end: "11:00",
    });
    expect(block.status).toBe(201);
    expect((await slots()).body.times).not.toContain("09:30");
    expect((await slots()).body.times).toContain("11:00");
    expect(
      (await owner.post(`${admin}/tables`, { ...table, id: data.tables[0].id, active: false }))
        .status,
    ).toBe(204);
    expect((await slots()).body.times).toEqual([]);
  });
});
