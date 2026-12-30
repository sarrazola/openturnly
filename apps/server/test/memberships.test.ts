import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { describe, expect, it } from "vitest";
import { deposits } from "../src/db/schema.ts";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

function nextWeekday(weekday: number): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== weekday) date = addDays(date, 1);
  return date;
}

describe("memberships and session packs", () => {
  it("stays disabled by default and supports selling, redeeming without double cash counting, renewing and coherent voiding", async () => {
    const app = await createTestApp();
    const owner = await setUpOwner(app);
    const business = await createBusiness(owner);
    const base = `/api/businesses/${business.id}`;
    await owner.patch(base, { closedOnHolidays: false });

    // Disabled by default.
    expect((await owner.get(`${base}/memberships`)).status).toBe(403);
    expect((await owner.patch(base, { membershipsEnabled: true })).status).toBe(200);

    const [location] = (await owner.get(`${base}/locations`)).body.locations;
    const haircut = (
      await owner.post(`${base}/services`, { name: "Corte", durationMin: 60, priceAmount: 50_000 })
    ).body.service;
    const shave = (
      await owner.post(`${base}/services`, { name: "Barba", durationMin: 30, priceAmount: 25_000 })
    ).body.service;
    const ana = (
      await owner.post(`${base}/customers`, {
        firstName: "Ana",
        lastName: "Pérez",
        phone: "+573001112233",
      })
    ).body.customer;
    const luis = (
      await owner.post(`${base}/customers`, {
        firstName: "Luis",
        lastName: "Gómez",
        phone: "+573004445566",
      })
    ).body.customer;

    const today = todayIn("America/Bogota");
    const initialUntil = addDays(today, 30);

    // Sell a 2-session pack in cash (80,000 COP).
    const created = await owner.post(`${base}/memberships`, {
      customerId: ana.id,
      serviceId: haircut.id,
      name: "Bono 2 cortes",
      sessionsTotal: 2,
      priceAmount: 80_000,
      validFrom: today,
      validUntil: initialUntil,
      paidWith: "cash",
      locationId: location.id,
    });
    expect(created.status).toBe(201);
    const pack = created.body.membership;
    expect(pack.sessionsGranted).toBe(2);
    expect(pack.sessionsUsed).toBe(0);
    expect(pack.sessionsRemaining).toBe(2);
    expect(pack.state).toBe("active");

    const range = () =>
      `from=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`;

    const cashAfterSale = (await owner.get(`${base}/cash?${range()}&locationId=${location.id}`))
      .body;
    expect(cashAfterSale.flows.sales).toBe(80_000);
    expect(cashAfterSale.byMethod.cash).toBe(80_000);
    expect(cashAfterSale.cashInDrawer).toBe(80_000);

    // Book two appointments for Ana and one for Luis.
    const day = nextWeekday(6);
    const apt1 = (
      await owner.post(`${base}/appointments`, {
        locationId: location.id,
        serviceId: haircut.id,
        resourceId: null,
        date: day,
        time: "09:00",
        customerId: ana.id,
      })
    ).body.appointment;
    const apt2 = (
      await owner.post(`${base}/appointments`, {
        locationId: location.id,
        serviceId: haircut.id,
        resourceId: null,
        date: day,
        time: "10:00",
        customerId: ana.id,
      })
    ).body.appointment;
    const luisApt = (
      await owner.post(`${base}/appointments`, {
        locationId: location.id,
        serviceId: haircut.id,
        resourceId: null,
        date: day,
        time: "11:00",
        customerId: luis.id,
      })
    ).body.appointment;

    // Cross-customer and cross-service redemptions are rejected.
    expect(
      (await owner.post(`${base}/memberships/${pack.id}/redeem`, { appointmentId: luisApt.id }))
        .status,
    ).toBe(409);
    expect(
      (
        await owner.post(`${base}/sales`, {
          customerId: ana.id,
          items: [{ kind: "service", serviceId: shave.id, unitPrice: 25_000 }],
          payments: [{ method: "membership", amount: 25_000, membershipId: pack.id }],
        })
      ).status,
    ).toBe(409);

    const first = {
      kind: "service",
      serviceId: haircut.id,
      appointmentId: apt1.id,
      unitPrice: 50_000,
    };
    const redeem = { method: "membership", amount: 50_000, membershipId: pack.id };
    for (const [second, code] of [
      [{ ...first, appointmentId: luisApt.id }, "membership_customer_mismatch"],
      [{ ...first, appointmentId: apt2.id, serviceId: shave.id }, "membership_service_mismatch"],
      [first, "membership_already_redeemed"],
    ] as const) {
      const result = await owner.post(`${base}/sales`, {
        customerId: ana.id,
        items: [first, second],
        payments: [redeem, { method: "cash", amount: 50_000 }],
      });
      expect(result.body.error.code).toBe(code);
    }

    // Redeem 1st session at checkout for apt1: no extra cash counted.
    const checkoutSale = await owner.post(`${base}/sales`, {
      customerId: ana.id,
      items: [
        {
          kind: "service",
          serviceId: haircut.id,
          appointmentId: apt1.id,
          unitPrice: 50_000,
        },
      ],
      payments: [{ method: "membership", amount: 50_000, membershipId: pack.id }],
    });
    expect(checkoutSale.status).toBe(201);

    const cashAfterRedeem = (await owner.get(`${base}/cash?${range()}&locationId=${location.id}`))
      .body;
    expect(cashAfterRedeem.flows.sales).toBe(80_000);
    expect(cashAfterRedeem.byMethod.cash).toBe(80_000);
    expect(cashAfterRedeem.cashInDrawer).toBe(80_000);

    // Re-charging or re-redeeming apt1 is blocked.
    expect(
      (await owner.post(`${base}/memberships/${pack.id}/redeem`, { appointmentId: apt1.id }))
        .status,
    ).toBe(409);

    // Concurrent direct redemption of the last remaining session on apt2 allows only one.
    const [r1, r2] = await Promise.all([
      owner.post(`${base}/memberships/${pack.id}/redeem`, { appointmentId: apt2.id }),
      owner.post(`${base}/memberships/${pack.id}/redeem`, { appointmentId: apt2.id }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const directRedemption = r1.status === 201 ? r1.body.redemption : r2.body.redemption;

    // Pack is now used_up and apt2 cannot be charged in checkout either.
    const detailExhausted = (await owner.get(`${base}/memberships/${pack.id}`)).body;
    expect(detailExhausted.membership.sessionsRemaining).toBe(0);
    expect(detailExhausted.membership.state).toBe("used_up");
    const purchaseId = detailExhausted.grants[0].saleId;
    const blocked = await owner.post(`${base}/sales/${purchaseId}/void`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("membership_sessions_in_use");
    expect(
      (await owner.get(`${base}/memberships/${pack.id}`)).body.membership.sessionsGranted,
    ).toBe(2);
    expect(
      (
        await owner.post(`${base}/sales`, {
          customerId: ana.id,
          items: [
            {
              kind: "service",
              serviceId: haircut.id,
              appointmentId: apt2.id,
              unitPrice: 50_000,
            },
          ],
          payments: [{ method: "cash", amount: 50_000 }],
        })
      ).status,
    ).toBe(409);

    // Sale-linked redemption cannot be voided directly; voiding the sale returns the session.
    const saleRedemption = detailExhausted.redemptions.find(
      (r: { saleId: string | null }) => r.saleId === checkoutSale.body.sale.id,
    );
    expect(
      (await owner.post(`${base}/memberships/${pack.id}/redemptions/${saleRedemption.id}/void`, {}))
        .status,
    ).toBe(409);
    expect((await owner.post(`${base}/sales/${checkoutSale.body.sale.id}/void`, {})).status).toBe(
      200,
    );
    expect(
      (await owner.get(`${base}/memberships/${pack.id}`)).body.membership.sessionsRemaining,
    ).toBe(1);

    // Voiding the direct redemption returns the other session too.
    expect(
      (
        await owner.post(
          `${base}/memberships/${pack.id}/redemptions/${directRedemption.id}/void`,
          {},
        )
      ).status,
    ).toBe(200);
    expect(
      (await owner.get(`${base}/memberships/${pack.id}`)).body.membership.sessionsRemaining,
    ).toBe(2);

    // Manual renewal adds 3 sessions, extends validity, and records real card income once.
    const extendedUntil = addDays(today, 90);
    const renewed = await owner.post(`${base}/memberships/${pack.id}/renew`, {
      sessions: 3,
      priceAmount: 100_000,
      validUntil: extendedUntil,
      paidWith: "card",
      locationId: location.id,
    });
    expect(renewed.status).toBe(201);
    expect(renewed.body.membership.sessionsGranted).toBe(5);
    expect(renewed.body.membership.validUntil).toBe(extendedUntil);

    const cashAfterRenew = (await owner.get(`${base}/cash?${range()}&locationId=${location.id}`))
      .body;
    expect(cashAfterRenew.byMethod.card).toBe(100_000);
    expect(cashAfterRenew.flows.sales).toBe(180_000);

    // Voiding the renewal sale removes those 3 sessions and restores initial validUntil.
    const detailAfterRenew = (await owner.get(`${base}/memberships/${pack.id}`)).body;
    const renewalGrant = detailAfterRenew.grants.find(
      (g: { kind: string }) => g.kind === "renewal",
    );
    const uses: string[] = [];
    for (let index = 0; index < 3; index++) {
      const use = await owner.post(`${base}/memberships/${pack.id}/redeem`, {});
      expect(use.status).toBe(201);
      uses.push(use.body.redemption.id);
    }
    const voidRenewal = () => owner.post(`${base}/sales/${renewalGrant.saleId}/void`, {});
    expect((await voidRenewal()).status).toBe(409);
    const reverse = (id: string) =>
      owner.post(`${base}/memberships/${pack.id}/redemptions/${id}/void`, {});
    const lastUse = uses.pop();
    if (!lastUse) throw new Error("Expected a redemption");
    expect((await reverse(lastUse)).status).toBe(200);
    expect((await voidRenewal()).status).toBe(200);
    for (const id of uses) expect((await reverse(id)).status).toBe(200);
    const afterVoidRenew = (await owner.get(`${base}/memberships/${pack.id}`)).body.membership;
    expect(afterVoidRenew.sessionsGranted).toBe(2);
    expect(afterVoidRenew.validUntil).toBe(initialUntil);

    // A full online payment blocks direct redemption and cannot be bypassed by unticking it.
    const [credit] = await app.db
      .insert(deposits)
      .values({
        businessId: business.id,
        customerId: ana.id,
        appointmentId: apt1.id,
        amount: 50_000,
        method: "online",
      })
      .returning();
    if (!credit) throw new Error("Expected a deposit");
    const deposit = { method: "deposit", amount: 50_000, depositId: credit.id };
    const direct = await owner.post(`${base}/memberships/${pack.id}/redeem`, {
      appointmentId: apt1.id,
    });
    expect(direct.body.error.code).toBe("appointment_paid");
    const ignored = await owner.post(`${base}/sales`, {
      customerId: ana.id,
      items: [first],
      payments: [redeem],
    });
    expect(ignored.body.error.code).toBe("appointment_paid");

    // Discounts and deposits can leave nothing but a tip to pay.
    const professional = (
      await owner.post(`${base}/professionals`, {
        name: "Juan",
        serviceIds: [haircut.id],
      })
    ).body.professional;
    const tips = [{ resourceId: professional.id, amount: 5_000 }];
    const item = { kind: "service", serviceId: haircut.id, unitPrice: 50_000 };
    for (const input of [
      { discountAmount: 50_000, payments: [{ ...redeem, amount: 0 }] },
      { discountAmount: 50_000, tips, payments: [{ ...redeem, amount: 5_000 }] },
      { payments: [deposit, { ...redeem, amount: 0 }] },
      { tips, payments: [deposit, { ...redeem, amount: 5_000 }] },
    ]) {
      const result = await owner.post(`${base}/sales`, {
        customerId: ana.id,
        items: [item],
        ...input,
      });
      expect(result.body.error.fields.payments).toBe("membership_amount");
    }
    expect((await owner.get(`${base}/memberships/${pack.id}`)).body.membership.sessionsUsed).toBe(
      0,
    );
    const split = await owner.post(`${base}/sales`, {
      customerId: ana.id,
      items: [item],
      discountAmount: 10_000,
      tips,
      payments: [
        { ...redeem, amount: 40_000 },
        { method: "cash", amount: 5_000 },
      ],
    });
    expect(split.status).toBe(201);
    expect((await owner.post(`${base}/sales/${split.body.sale.id}/void`, {})).status).toBe(200);

    // Deleting a sold/redeemed membership is blocked; voiding initial sale deactivates it.
    expect((await owner.delete(`${base}/memberships/${pack.id}`)).status).toBe(409);
    const initialGrant = detailAfterRenew.grants.find(
      (g: { kind: string }) => g.kind === "initial",
    );
    expect((await owner.post(`${base}/sales/${initialGrant.saleId}/void`, {})).status).toBe(200);
    const afterVoidInitial = (await owner.get(`${base}/memberships/${pack.id}`)).body.membership;
    expect(afterVoidInitial.active).toBe(false);
    expect(afterVoidInitial.sessionsGranted).toBe(0);
    expect(afterVoidInitial.state).toBe("inactive");
  });

  it("blocks expired, scheduled, and cross-business memberships and allows deleting unused complimentary ones", async () => {
    const app = await createTestApp();
    const owner = await setUpOwner(app);
    const bizA = await createBusiness(owner, { slug: "biz-a" });
    const bizB = await createBusiness(owner, { slug: "biz-b" });
    const baseA = `/api/businesses/${bizA.id}`;
    const baseB = `/api/businesses/${bizB.id}`;
    await owner.patch(baseA, { membershipsEnabled: true });
    await owner.patch(baseB, { membershipsEnabled: true });

    const serviceA = (
      await owner.post(`${baseA}/services`, {
        name: "Masaje",
        durationMin: 60,
        priceAmount: 60_000,
      })
    ).body.service;
    const serviceB = (
      await owner.post(`${baseB}/services`, {
        name: "Masaje",
        durationMin: 60,
        priceAmount: 60_000,
      })
    ).body.service;
    const customerA = (
      await owner.post(`${baseA}/customers`, {
        firstName: "Sofía",
        lastName: "Ruiz",
        phone: "+573009998877",
      })
    ).body.customer;
    const customerB = (
      await owner.post(`${baseB}/customers`, {
        firstName: "Mateo",
        lastName: "Díaz",
        phone: "+573007776655",
      })
    ).body.customer;

    const today = todayIn("America/Bogota");

    // Expired membership cannot be redeemed.
    const expired = (
      await owner.post(`${baseA}/memberships`, {
        customerId: customerA.id,
        serviceId: serviceA.id,
        sessionsTotal: 3,
        priceAmount: 0,
        validUntil: addDays(today, -1),
        paidWith: null,
      })
    ).body.membership;
    expect(expired.state).toBe("expired");
    expect((await owner.post(`${baseA}/memberships/${expired.id}/redeem`, {})).status).toBe(409);

    // Scheduled (future) membership cannot be redeemed yet, and can be deleted if unused & unsold.
    const scheduled = (
      await owner.post(`${baseA}/memberships`, {
        customerId: customerA.id,
        serviceId: serviceA.id,
        sessionsTotal: 3,
        priceAmount: 0,
        validFrom: addDays(today, 5),
        paidWith: null,
      })
    ).body.membership;
    expect(scheduled.state).toBe("scheduled");
    expect((await owner.post(`${baseA}/memberships/${scheduled.id}/redeem`, {})).status).toBe(409);
    expect((await owner.delete(`${baseA}/memberships/${scheduled.id}`)).status).toBe(204);

    // Cross-business isolation: bizA membership cannot be read, redeemed, or used in bizB.
    const activeA = (
      await owner.post(`${baseA}/memberships`, {
        customerId: customerA.id,
        serviceId: serviceA.id,
        sessionsTotal: 2,
        priceAmount: 0,
        paidWith: null,
      })
    ).body.membership;
    expect((await owner.get(`${baseB}/memberships/${activeA.id}`)).status).toBe(404);
    expect((await owner.post(`${baseB}/memberships/${activeA.id}/redeem`, {})).status).toBe(404);
    expect(
      (
        await owner.post(`${baseB}/sales`, {
          customerId: customerB.id,
          items: [{ kind: "service", serviceId: serviceB.id, unitPrice: 60_000 }],
          payments: [{ method: "membership", amount: 60_000, membershipId: activeA.id }],
        })
      ).status,
    ).toBe(404);
  });
});
