import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { onlinePayments, paymentAccounts } from "../src/db/schema.ts";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

type Reply = (status: number, value: unknown) => void;

async function listen(handle: (req: IncomingMessage, body: string, reply: Reply) => void) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () =>
      handle(req, body, (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const KEYS = {
  publicKey: "pub_test_abc123",
  privateKey: "prv_test_abc123",
  integritySecret: "test_integrity_abc123",
  eventsSecret: "test_events_abc123",
};
type Transaction = {
  id: string;
  reference: string;
  status: string;
  amount_in_cents: number;
  currency: string;
};

/** Stands in for Wompi's sandbox: a list of transactions tests add to. */
async function fakeWompi() {
  const transactions: Transaction[] = [];
  const state = { down: false, searchDown: false };
  const url = await listen((req, _body, reply) => {
    const { pathname, searchParams } = new URL(req.url ?? "", "http://wompi.test");
    if (state.down) return reply(500, {});
    if (pathname === `/merchants/${KEYS.publicKey}`) {
      return reply(200, { data: { name: "Barbería FTE" } });
    }
    if (!req.headers.authorization?.startsWith("Bearer prv_test_abc")) return reply(404, {});
    if (pathname === "/transactions") {
      if (state.searchDown) return reply(500, {});
      const reference = searchParams.get("reference");
      return reply(200, { data: transactions.filter((one) => one.reference === reference) });
    }
    const found = transactions.find((one) => pathname === `/transactions/${one.id}`);
    return found ? reply(200, { data: found }) : reply(404, {});
  });
  return { url, transactions, state };
}

const QR = "data:image/png;base64,iVBORw0KGgo=";
const LOGIN = { email: "pagos@fte.test", password: "a-factus-password", testMode: true };
type Collection = {
  reference_code: string;
  amount: number;
  status: string;
  breb_key?: string;
  qr: string;
};

/** Stands in for Factus Pay's sandbox. Signing in revokes the token before, as theirs does. */
async function fakeFactusPay() {
  const collections = new Map<string, Collection>();
  const created: Record<string, unknown>[] = [];
  const state = { token: "", signIns: 0, failCreates: false, down: false, qrOnly: false };
  const url = await listen((req, body, reply) => {
    if (state.down) return reply(500, {});
    if (req.url === "/auth") {
      const { email, password } = JSON.parse(body);
      if (email !== LOGIN.email || password !== LOGIN.password) {
        return reply(401, { message: "Credenciales inválidas" });
      }
      state.signIns += 1;
      state.token = `${state.signIns}|token`;
      return reply(200, { token: state.token });
    }
    if (req.headers.authorization !== `Bearer ${state.token}`) return reply(401, {});
    if (req.url === "/v1/collections" && req.method === "POST") {
      if (state.failCreates) return reply(500, {});
      const input = JSON.parse(body);
      created.push(input);
      const collection = {
        reference_code: input.reference_code,
        amount: input.amount,
        status: "ready",
        ...(state.qrOnly ? {} : { breb_key: `@FACTUS${created.length}` }),
        qr: QR,
      };
      collections.set(input.reference_code, collection);
      return reply(state.qrOnly ? 200 : 201, { data: collection, status: "success" });
    }
    const found = collections.get(req.url?.split("/v1/collections/")[1] ?? "");
    return found ? reply(200, { data: found }) : reply(404, { data: null });
  });
  return { url, collections, created, state };
}

function nextSaturday(): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
}

const MINUTE = 60_000;
const OTHER = { firstName: "Luz", lastName: "Gómez", phone: "+57 300 765 4321" };

async function shop(
  service: Record<string, unknown> = {},
  providers: ("mercadopago" | "wompi" | "factus_pay")[] = ["wompi", "factus_pay"],
) {
  const wompi = await fakeWompi();
  const factus = await fakeFactusPay();
  const mercadopagoApiUrl = await listen((req, _body, reply) =>
    req.url === "/users/me"
      ? reply(200, { id: 987, first_name: "Barber", site_id: "MCO", tags: [] })
      : reply(201, { id: "ORD1", status: "created", checkout_url: "https://checkout.test/ORD1" }),
  );
  const app = await createTestApp({
    mercadopagoApiUrl,
    wompiSandboxApiUrl: wompi.url,
    factusPaySandboxApiUrl: factus.url,
  });
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  if (providers.includes("mercadopago")) {
    await owner.put(`${base}/payments`, { accessToken: "APP_USR-a-token-long-enough" });
  }
  if (providers.includes("wompi")) {
    await owner.put(`${base}/payments/accounts/wompi`, KEYS);
    await owner.patch(`${base}/payments/accounts/wompi`, { enabled: true });
  }
  if (providers.includes("factus_pay")) {
    await owner.put(`${base}/payments/accounts/factus_pay`, LOGIN);
    await owner.patch(`${base}/payments/accounts/factus_pay`, { enabled: true });
  }
  const { body } = await owner.post(`${base}/services`, {
    name: "Corte",
    durationMin: 60,
    priceAmount: 50_000,
    paymentMode: "full",
    ...service,
  });
  const serviceId = body.service.id as string;
  const customer = app.client();
  const date = nextSaturday();
  const pub = "/api/public/businesses/fte-barber";
  const book = (extra: Record<string, unknown> = {}, time = "10:00") =>
    customer.post(`${pub}/bookings`, {
      serviceId,
      resourceId: null,
      date,
      time,
      customer: { firstName: "Ana", lastName: "Pérez", phone: "+57 300 123 4567" },
      ...extra,
    });
  /** The payment as its page shows it, asking the provider again each time. */
  const look = async (id: string) => {
    await app.db.update(onlinePayments).set({ checkedAt: null }).where(eq(onlinePayments.id, id));
    return (await customer.get(`${pub}/payments/${id}`)).body;
  };
  const free = async () =>
    (await customer.get(`${pub}/availability?serviceId=${serviceId}&from=${date}&to=${date}`)).body
      .days[date] as string[];
  return {
    app,
    owner,
    base,
    business,
    serviceId,
    wompi,
    factus,
    customer,
    pub,
    book,
    look,
    free,
    catalog: async () => (await customer.get(pub)).body,
    deposits: async () => (await owner.get(`${base}/deposits`)).body.deposits,
    overview: async () => (await owner.get(`${base}/payments`)).body,
    sweep: (now: number) => app.app.automations.sweep(now),
  };
}
type Shop = Awaited<ReturnType<typeof shop>>;

/** A transaction of this payment, right unless told otherwise. */
const transaction = (reference: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: "1292-1-10985",
  reference,
  status: "APPROVED",
  amount_in_cents: 5_000_000,
  currency: "COP",
  ...extra,
});

/** An event signed the way Wompi's documentation says. */
function wompiEvent(data: Transaction, secret = KEYS.eventsSecret) {
  const timestamp = 1_800_000_000;
  const checksum = createHash("sha256")
    .update(`${data.id}${data.status}${data.amount_in_cents}${timestamp}${secret}`)
    .digest("hex")
    .toUpperCase();
  return {
    event: "transaction.updated",
    data: { transaction: data },
    timestamp,
    signature: {
      properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"],
      checksum,
    },
  };
}

const pay = ({ factus }: Shop, id: string, extra: Partial<Collection> = {}) =>
  Object.assign(factus.collections.get(id) as Collection, { status: "paid", ...extra });

describe("connecting Wompi and Factus Pay", () => {
  it("starts turned off, encrypted, and never shows credentials", async () => {
    const { owner, base, app, catalog, overview } = await shop({}, []);
    const wompi = await owner.put(`${base}/payments/accounts/wompi`, KEYS);
    expect(wompi.status).toBe(200);
    expect(wompi.body.accounts).toEqual([
      expect.objectContaining({
        provider: "wompi",
        accountId: KEYS.publicKey,
        accountName: "Barbería FTE",
        testMode: true,
        enabled: false,
      }),
    ]);
    await owner.put(`${base}/payments/accounts/factus_pay`, LOGIN);
    const seen = JSON.stringify(await overview());
    const stored = JSON.stringify(await app.db.select().from(paymentAccounts));
    for (const secret of [
      KEYS.privateKey,
      KEYS.integritySecret,
      KEYS.eventsSecret,
      LOGIN.password,
      "1|token",
    ]) {
      expect(seen).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }
    const page = await catalog();
    expect(page.paymentMethods).toEqual([]);
    expect(page.services[0].paymentMode).toBe("none");
  });

  it("refuses keys of different environments, and ones that aren't right", async () => {
    const { owner, base } = await shop({}, []);
    const url = `${base}/payments/accounts/wompi`;
    const mixed = await owner.put(url, { ...KEYS, privateKey: "prv_prod_abc123" });
    expect(mixed.body.error.fields.privateKey).toBe("wompi_key_environment");
    const swapped = await owner.put(url, { ...KEYS, privateKey: KEYS.publicKey });
    expect(swapped.body.error.fields.privateKey).toBe("wompi_key_invalid");
    const unknown = await owner.put(url, { ...KEYS, privateKey: "prv_test_other" });
    expect(unknown.body.error.code).toBe("payment_credentials_invalid");
    const login = await owner.put(`${base}/payments/accounts/factus_pay`, {
      ...LOGIN,
      password: "wrong",
    });
    expect(login.body.error.code).toBe("payment_credentials_invalid");
  });

  it("only works in Colombian pesos", async () => {
    const { owner } = await shop({}, []);
    const other = await createBusiness(owner, { slug: "mx-barber", currency: "MXN" });
    const { status, body } = await owner.put(
      `/api/businesses/${other.id}/payments/accounts/wompi`,
      KEYS,
    );
    expect(status).toBe(409);
    expect(body.error.code).toBe("payment_only_cop");
  });

  it("keeps the accounts away from strangers and from AI agents' keys", async () => {
    const { app, owner, base } = await shop({}, []);
    const url = `${base}/payments/accounts/wompi`;
    expect((await app.client().patch(url, { enabled: true })).status).toBe(401);
    const key = await owner.post(`${base}/api-keys`, { name: "Bot", kind: "admin" });
    const headers = { authorization: `Bearer ${key.body.token}` };
    const agent = app.client();
    expect((await agent.post(`${base}/payments/x/resolve`, {}, headers)).status).toBe(403);
    expect((await agent.get(`${base}/payments`, headers)).status).toBe(403);
  });
});

describe("choosing who to pay with", () => {
  it("offers what's on, with Mercado Pago first and by default", async () => {
    const context = await shop({}, ["mercadopago", "wompi", "factus_pay"]);
    expect((await context.catalog()).paymentMethods).toEqual([
      { provider: "mercadopago", testMode: false },
      { provider: "wompi", testMode: true },
      { provider: "factus_pay", testMode: true },
    ]);
    const { body } = await context.book();
    expect(body.payment.checkoutUrl).toBe("https://checkout.test/ORD1");
    // Another choice for the same booking replaces the payment left open.
    const again = await context.book({ paymentProvider: "factus_pay" });
    expect(again.status).toBe(201);
    expect((await context.look(again.body.payment.id)).payment.provider).toBe("factus_pay");
    expect((await context.look(body.payment.id)).payment.status).toBe("abandoned");
  });

  it("refuses one that isn't offered", async () => {
    const { owner, base, book, free } = await shop();
    await owner.patch(`${base}/payments/accounts/wompi`, { enabled: false });
    const { status, body } = await book({ paymentProvider: "wompi" });
    expect(status).toBe(409);
    expect(body.error.code).toBe("payment_method_unavailable");
    expect(await free()).toContain("10:00");
  });

  it("keeps Factus Pay to the amounts it takes", async () => {
    const context = await shop({ priceAmount: 12_100_000 }, ["factus_pay"]);
    const { owner, base, book, free, factus } = context;
    expect((await book()).status).toBe(201);
    expect(factus.created[0]?.amount).toBe(12_100_000);
    const { body } = await owner.get(`${base}/services`);
    await owner.patch(`${base}/services/${body.services[0].id}`, { priceAmount: 12_100_001 });
    const over = await book({ customer: OTHER }, "11:00");
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("payment_amount_unsupported");
    expect(await free()).toContain("11:00");
  });
});

describe("paying with Wompi", () => {
  it("sends the customer to its page with a signed amount", async () => {
    const { book } = await shop({ paymentMode: "deposit", depositAmount: 20_000 }, ["wompi"]);
    const { body } = await book();
    const url = new URL(body.payment.checkoutUrl);
    expect(url.origin + url.pathname).toBe("https://checkout.wompi.co/p/");
    const sent = Object.fromEntries(url.searchParams);
    expect(sent).toMatchObject({
      "public-key": KEYS.publicKey,
      currency: "COP",
      "amount-in-cents": "2000000",
      reference: body.payment.id,
      "redirect-url": `http://localhost:3000/api/public/payments/wompi/return/${body.payment.id}`,
    });
    const expires = sent["expiration-time"] ?? "";
    const minutes = (Date.parse(expires) - Date.now()) / MINUTE;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    expect(sent["signature:integrity"]).toBe(
      createHash("sha256")
        .update(`${body.payment.id}2000000COP${expires}${KEYS.integritySecret}`)
        .digest("hex"),
    );
  });

  it("confirms from a signed event, once, and only after asking its API", async () => {
    const context = await shop({}, ["wompi"]);
    const { app, wompi, book, look, deposits } = context;
    const { body } = await book();
    const paid = transaction(body.payment.id);
    const send = (event: unknown) => app.client().post("/api/public/payments/wompi", event);
    // Well signed, but Wompi's API knows nothing about it.
    expect((await send(wompiEvent(paid))).status).toBe(200);
    expect((await look(body.payment.id)).payment.status).toBe("pending");
    wompi.transactions.push(paid);
    expect((await send(wompiEvent(paid, "test_events_other"))).status).toBe(401);
    expect(await deposits()).toHaveLength(0);
    await Promise.all([send(wompiEvent(paid)), send(wompiEvent(paid))]);
    await send(wompiEvent(paid));
    expect((await look(body.payment.id)).appointment.status).toBe("confirmed");
    expect(await deposits()).toEqual([
      expect.objectContaining({ amount: 50_000, method: "online", note: `Wompi ${paid.id}` }),
    ]);
  });

  it("answers events about sales it doesn't know", async () => {
    const { app } = await shop({}, ["wompi"]);
    const event = wompiEvent(transaction("another-sale"));
    expect((await app.client().post("/api/public/payments/wompi", event)).status).toBe(200);
    expect((await app.client().post("/api/public/payments/wompi", [])).status).toBe(200);
  });

  it("checks the transaction the customer comes back with", async () => {
    const { app, wompi, book, look } = await shop({}, ["wompi"]);
    const { body } = await book();
    wompi.state.searchDown = true;
    wompi.transactions.push(
      transaction("someone-else", { id: "other" }),
      transaction(body.payment.id),
    );
    const back = (id: string) =>
      app.app.request(
        `http://localhost:3000/api/public/payments/wompi/return/${body.payment.id}?id=${id}`,
      );
    await back("other");
    expect((await look(body.payment.id)).payment.status).toBe("pending");
    const res = await back("1292-1-10985");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      `http://localhost:3000/fte-barber?payment=${body.payment.id}`,
    );
    expect((await look(body.payment.id)).payment.status).toBe("paid");
  });

  it("lets the customer try again after a declined payment", async () => {
    const { wompi, book, look, free } = await shop({}, ["wompi"]);
    const { body } = await book();
    wompi.transactions.push(transaction(body.payment.id, { id: "a", status: "DECLINED" }));
    const { payment } = await look(body.payment.id);
    expect(payment).toMatchObject({ status: "pending", declined: true, checkoutUrl: null });
    expect(await free()).not.toContain("10:00");
    // Booking it again starts another payment, with a reference Wompi hasn't seen.
    const again = await book();
    expect(again.status).toBe(201);
    expect(again.body.payment.id).not.toBe(body.payment.id);
  });

  it("counts an approved retry under the same reference", async () => {
    const { wompi, book, look } = await shop({}, ["wompi"]);
    const { body } = await book();
    wompi.transactions.push(
      transaction(body.payment.id, { id: "a", status: "DECLINED" }),
      transaction(body.payment.id, { id: "b" }),
    );
    expect((await look(body.payment.id)).payment.status).toBe("paid");
  });

  it("holds the time while the bank decides, and while Wompi can't say", async () => {
    const { wompi, book, look, free, sweep } = await shop({}, ["wompi"]);
    const { body } = await book();
    wompi.transactions.push(transaction(body.payment.id, { status: "PENDING" }));
    await sweep(Date.now() + 30 * MINUTE);
    expect(await free()).not.toContain("10:00");
    wompi.state.down = true;
    await sweep(Date.now() + 40 * MINUTE);
    expect(await free()).not.toContain("10:00");
    wompi.state.down = false;
    Object.assign(wompi.transactions[0] ?? {}, { status: "ERROR" });
    await sweep(Date.now() + 50 * MINUTE);
    expect(await free()).toContain("10:00");
    expect((await look(body.payment.id)).payment.status).toBe("failed");
  });

  it("doesn't confirm another amount: the business decides", async () => {
    const { wompi, book, look, free, deposits, overview } = await shop({}, ["wompi"]);
    const { body } = await book();
    wompi.transactions.push(transaction(body.payment.id, { amount_in_cents: 100_000 }));
    expect((await look(body.payment.id)).payment.status).toBe("unresolved");
    expect(await free()).toContain("10:00");
    expect(await deposits()).toHaveLength(0);
    expect((await overview()).unresolved).toEqual([
      expect.objectContaining({ reason: "mismatch", amount: 1_000, provider: "wompi" }),
    ]);
  });
});

describe("paying with Factus Pay", () => {
  it("credits only the service deposit in the agenda and releases the full payment on cancellation", async () => {
    const ctx = await shop({ paymentMode: "deposit", depositAmount: 20_000 }, ["factus_pay"]);
    const { owner, base, serviceId } = ctx;
    const { professional } = (
      await owner.post(`${base}/professionals`, { name: "Luis", serviceIds: [serviceId] })
    ).body;
    await owner.patch(base, { onlineTipsEnabled: true });
    const { body } = await ctx.book({ resourceId: professional.id, tipPercent: 10 });
    pay(ctx, body.payment.id);
    expect((await ctx.look(body.payment.id)).payment.status).toBe("paid");
    const date = nextSaturday();
    const agenda = async () =>
      (
        await owner.get(
          `${base}/appointments?from=${date}T00:00:00Z&to=${date}T23:59:59Z&includeCancelled=true`,
        )
      ).body.appointments[0];
    expect(await agenda()).toMatchObject({
      id: body.appointment.id,
      priceAmount: 50_000,
      discountAmount: 0,
      depositAmount: 20_000,
    });
    expect((await ctx.deposits())[0]).toMatchObject({ amount: 22_000, onlineTip: 2_000 });
    await owner.post(`${base}/appointments/${body.appointment.id}/cancel`, {});
    expect(await agenda()).toMatchObject({ status: "cancelled", depositAmount: 22_000 });
    const [credit] = await ctx.deposits();
    expect(credit.amount).toBe(22_000);
    expect(credit.onlineTip).toBeUndefined();
  });

  it("accepts a ready QR without a Bre-B key, as returned by the sandbox", async () => {
    const ctx = await shop({ paymentMode: "deposit", depositAmount: 20_000 }, ["factus_pay"]);
    ctx.factus.state.qrOnly = true;
    const { body, status } = await ctx.book();
    expect(status).toBe(201);
    const { payment } = await ctx.look(body.payment.id);
    expect(payment).toMatchObject({
      qrImage: QR,
      brebKey: null,
      status: "pending",
      amount: 20_000,
    });
    pay(ctx, body.payment.id, { status: "failed" });
    expect((await ctx.look(body.payment.id)).payment).toMatchObject({
      declined: true,
      status: "pending",
      qrImage: QR,
    });
    expect(await ctx.deposits()).toHaveLength(0);
    expect((await ctx.book()).body.payment.id).toBe(body.payment.id);
    pay(ctx, body.payment.id);
    expect((await ctx.look(body.payment.id)).appointment.status).toBe("confirmed");
    expect((await ctx.look(body.payment.id)).payment.qrImage).toBeNull();
    expect(await ctx.deposits()).toEqual([expect.objectContaining({ amount: 20_000 })]);
  });

  it("shows a QR and a key for the exact amount, for 15 minutes", async () => {
    const { book, look, factus, sweep } = await shop({}, ["factus_pay"]);
    const { body } = await book();
    expect(body.appointment.status).toBe("pending_payment");
    expect(body.payment.checkoutUrl).toBeNull();
    expect(factus.created[0]).toMatchObject({ reference_code: body.payment.id, amount: 50_000 });
    expect(factus.created[0]?.expiration).toBeGreaterThan(890);
    expect(factus.created[0]?.expiration).toBeLessThanOrEqual(900);
    const { payment } = await look(body.payment.id);
    expect(payment).toMatchObject({ qrImage: QR, brebKey: "@FACTUS1", status: "pending" });
    // The same booking picks up the same QR.
    expect((await book()).body.payment.id).toBe(body.payment.id);
    expect(factus.created).toHaveLength(1);
    await sweep(Date.now() + 21 * MINUTE);
    const released = await look(body.payment.id);
    expect(released.payment).toMatchObject({ status: "cancelled", qrImage: null, brebKey: null });
  });

  it("confirms from its notification only with the key, and after asking its API", async () => {
    const context = await shop({ paymentMode: "deposit", depositAmount: 20_000 }, ["factus_pay"]);
    const { app, book, look, deposits, overview } = context;
    const { body } = await book();
    const [account] = (await overview()).accounts;
    const data = { reference_code: body.payment.id, amount: 20_000, status: "paid" };
    const send = (key: string) =>
      app.client().post(`/api/public/payments/factus-pay?key=${key}`, { data });
    expect((await send("wrong")).status).toBe(401);
    expect((await send(account.webhookKey)).status).toBe(200);
    expect((await look(body.payment.id)).payment.status).toBe("pending");
    pay(context, body.payment.id);
    await send(account.webhookKey);
    await send(account.webhookKey);
    expect((await look(body.payment.id)).appointment.status).toBe("confirmed");
    expect(await deposits()).toEqual([expect.objectContaining({ amount: 20_000 })]);
  });

  it("signs in again when its token was revoked, once for everybody", async () => {
    const { book, factus } = await shop({}, ["factus_pay"]);
    factus.state.token = "signed in somewhere else";
    const [one, two] = await Promise.all([book(), book({ customer: OTHER }, "12:00")]);
    expect([one.status, two.status]).toEqual([201, 201]);
    expect(factus.state.signIns).toBe(2);
  });

  it("gives the time back if the QR can't be created", async () => {
    const { book, free, factus } = await shop({}, ["factus_pay"]);
    factus.state.failCreates = true;
    const { status, body } = await book();
    expect(status).toBe(502);
    expect(body.error.code).toBe("payment_unavailable");
    expect(await free()).toContain("10:00");
  });

  it("still looks up open payments after disconnecting, then forgets the password", async () => {
    const context = await shop({}, ["factus_pay"]);
    const { app, owner, base, book, look, sweep, catalog } = context;
    const { body } = await book();
    await owner.delete(`${base}/payments/accounts/factus_pay`);
    expect((await catalog()).paymentMethods).toEqual([]);
    pay(context, body.payment.id);
    expect((await look(body.payment.id)).payment.status).toBe("paid");
    await sweep(Date.now());
    const [account] = await app.db.select().from(paymentAccounts);
    expect(account?.encryptedCredentials).toBeNull();
  });
});

describe("money that arrives late", () => {
  /** Books, lets the hold run out, and leaves the money ready to be found. */
  async function late(taken: boolean) {
    const context = await shop({}, ["factus_pay"]);
    const { body } = await context.book();
    const id = body.payment.id as string;
    await context.sweep(Date.now() + 25 * MINUTE);
    expect((await context.look(id)).payment.status).toBe("cancelled");
    if (taken) expect((await context.book({ customer: OTHER })).status).toBe(201);
    pay(context, id);
    // Not on a later sweep when the time is taken: it'd free that other unpaid booking too.
    if (taken) await context.look(id);
    else await context.sweep(Date.now() + 40 * MINUTE);
    return { ...context, id };
  }

  it("keeps the appointment if its time is still free", async () => {
    const { id, look, deposits } = await late(false);
    const state = await look(id);
    expect(state.payment.status).toBe("paid");
    expect(state.appointment.status).toBe("confirmed");
    expect(await deposits()).toHaveLength(1);
  });

  it("waits for the business otherwise, which writes down a refund only once", async () => {
    const { id, look, deposits, overview, owner, base } = await late(true);
    expect((await look(id)).payment.status).toBe("unresolved");
    expect((await look(id)).appointment.status).toBe("cancelled");
    expect((await overview()).unresolved).toEqual([
      expect.objectContaining({ id, status: "unresolved", reason: "late", amount: 50_000 }),
    ]);
    const resolve = (input: unknown) => owner.post(`${base}/payments/${id}/resolve`, input);
    expect((await resolve({ resolution: "refunded", note: "" })).status).toBe(400);
    const { body } = await resolve({ resolution: "refunded", note: "Transferencia 123" });
    expect(body.unresolved[0]).toMatchObject({
      status: "resolved",
      resolution: "refunded",
      resolutionNote: "Transferencia 123",
      resolvedByName: "Owner",
    });
    expect((await resolve({ resolution: "credited", note: "Otra vez" })).status).toBe(409);
    expect(await deposits()).toHaveLength(0);
  });

  it("can keep the money as a deposit of the customer", async () => {
    const { id, deposits, owner, base } = await late(true);
    const resolve = () =>
      owner.post(`${base}/payments/${id}/resolve`, {
        resolution: "credited",
        note: "La usa luego",
      });
    const answers = await Promise.all([resolve(), resolve()]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await deposits()).toEqual([
      expect.objectContaining({ amount: 50_000, method: "online", appointmentId: null }),
    ]);
  });

  it("doesn't let another business decide about it", async () => {
    const { id, owner } = await late(true);
    const other = await createBusiness(owner, { slug: "other-barber" });
    const { status } = await owner.post(`/api/businesses/${other.id}/payments/${id}/resolve`, {
      resolution: "refunded",
      note: "No es mío",
    });
    expect(status).toBe(404);
  });
});
