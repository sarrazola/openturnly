import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { describe, expect, it } from "vitest";
import { formSubmissions } from "../src/db/schema.ts";
import { formToken, readFormToken } from "../src/lib/service-forms.ts";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

/** The next Saturday at least two days ahead, in Bogotá (default hours: 9–13). */
function nextSaturday(): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
}

const definition = (text: string) => ({
  steps: [
    {
      id: "s1",
      title: "",
      fields: [{ id: "goal", type: "text", label: "Objetivo", required: true, options: [] }],
    },
  ],
  consent: { text },
});

async function shop(timing: "during" | "after") {
  const app = await createTestApp();
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  const haircut = (
    await owner.post(`${base}/services`, { name: "Corte", durationMin: 60, priceAmount: 25_000 })
  ).body.service;
  await owner.patch(`${base}/service-forms/settings`, { enabled: true });
  const input = {
    name: "Historial",
    timing,
    serviceIds: [haircut.id],
    definition: definition("Acepto."),
  };
  const template = (await owner.post(`${base}/service-forms/templates`, input)).body.templates[0];
  const saturday = nextSaturday();
  const book = (time: string, extra: Record<string, unknown> = {}) =>
    app.client().post("/api/public/businesses/fte-barber/bookings", {
      serviceId: haircut.id,
      resourceId: null,
      date: saturday,
      time,
      customer: { firstName: "Ana", lastName: "Pérez", phone: "+57 300 123 4567" },
      ...extra,
    });
  return { app, owner, base, book, haircut, input, template };
}

describe("service form links", () => {
  it("only reads tokens this server signed", () => {
    const token = formToken("secret", "abc");
    expect(readFormToken("secret", token)).toBe("abc");
    expect(readFormToken("other", token)).toBeNull();
    expect(readFormToken("secret", "abc.forged")).toBeNull();
    expect(readFormToken("secret", "abc")).toBeNull();
  });
});

describe("service forms", () => {
  it("does not expose templates for unlisted services on the main page", async () => {
    const { app, owner, base, haircut } = await shop("during");
    expect((await owner.patch(`${base}/services/${haircut.id}`, { listed: false })).status).toBe(
      200,
    );
    const page = await app.client().get("/api/public/businesses/fte-barber");
    expect(page.status).toBe(200);
    expect(page.body.serviceForms).toBeUndefined();
  });

  it("asks for the form while booking and keeps the accepted terms", async () => {
    const { app, owner, base, book, haircut, input, template } = await shop("during");
    const page = await app.client().get("/api/public/businesses/fte-barber");
    expect(page.body.serviceForms[haircut.id].version).toBe(1);

    expect((await book("09:00")).body.error.code).toBe("service_form_required");
    const missing = await book("09:00", {
      serviceForm: { version: 1, answers: {}, accepted: false },
    });
    expect(missing.body.error.code).toBe("validation_failed");

    const serviceForm = { version: 1, answers: { goal: "Cambio", hack: "x" }, accepted: true };
    const booked = await book("09:00", { serviceForm });
    expect(booked.status).toBe(201);
    expect(booked.body.appointment.formToken).toBeUndefined();

    // Rewording the terms changes neither what was accepted nor lets the old version through.
    await owner.put(`${base}/service-forms/templates/${template.id}`, {
      ...input,
      definition: definition("Acepto lo nuevo."),
    });
    expect((await book("11:00", { serviceForm })).body.error.code).toBe("form_changed");

    const list = (await owner.get(`${base}/service-forms/responses`)).body.responses;
    const detail = (await owner.get(`${base}/service-forms/responses/${list[0].id}`)).body;
    expect(detail.answers).toEqual({ goal: "Cambio" });
    expect(detail.definition.consent.text).toBe("Acepto.");
    expect(detail.consentVersion).toBe(1);
    expect(detail.consentAcceptedAt).toBeTruthy();
    expect((await app.client().get(`${base}/service-forms/responses`)).status).toBe(401);
  });

  it("takes the answers once through the private link and never shows them there", async () => {
    const { app, owner, base, book } = await shop("after");
    await owner.patch(base, { brandColor: "#0f766e", pageTheme: "cover" });
    const png = Uint8Array.fromBase64(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    );
    await owner.raw("PUT", `${base}/images/cover`, png, "image/png");
    const booked = await book("09:00");
    const token = booked.body.appointment.formToken;
    const anyone = app.client();
    const url = `/api/public/forms/${token}`;
    const page = await anyone.get(url);
    expect(page.body).toMatchObject({
      state: "open",
      business: {
        brandColor: "#0f766e",
        pageTheme: "cover",
        logoUrl: null,
        coverUrl: expect.stringContaining("/api/public/businesses/fte-barber/images/cover?v="),
      },
    });
    const invalid = await anyone.get(`${url}x`);
    expect(invalid.status).toBe(404);
    expect(invalid.body.business).toBeUndefined();
    const answer = { answers: { goal: "Cambio" }, accepted: true };
    expect((await anyone.post(url, answer)).status).toBe(200);
    expect((await anyone.post(url, answer)).status).toBe(409);
    const after = await anyone.get(url);
    expect(after.body).toMatchObject({
      state: "submitted",
      form: null,
      business: page.body.business,
    });
    expect(JSON.stringify(after.body)).not.toContain("Cambio");
  });

  it("changes nothing while the business has forms off", async () => {
    const { app, owner, base, book } = await shop("during");
    await owner.patch(`${base}/service-forms/settings`, { enabled: false });
    const page = await app.client().get("/api/public/businesses/fte-barber");
    expect(page.body.serviceForms).toBeUndefined();
    expect((await book("09:00")).status).toBe(201);
    expect(await app.db.select().from(formSubmissions)).toHaveLength(0);
  });
});
