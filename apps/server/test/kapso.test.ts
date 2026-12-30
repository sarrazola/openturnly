import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { afterEach, describe, expect, it } from "vitest";
import { appointmentConfirmations } from "../src/db/schema.ts";
import { decryptSecret, encryptSecret } from "../src/lib/secrets.ts";
import { addMember, createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

type RecordedCall = {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  json: Record<string, unknown> | null;
};

/** Local HTTP double for both Kapso Platform API and Kapso Meta-proxy WhatsApp API. */
async function fakeKapso() {
  const calls: RecordedCall[] = [];
  const state = {
    sendStatus: 200,
    sendError: null as { code: number; message: string } | null,
    phoneNumbers: [
      {
        id: "kapso_num_1",
        phone_number_id: "999888777",
        business_account_id: "777666555",
        display_phone_number: "+57 300 999 0000",
        verified_name: "OpenTurnly Kapso",
        status: "CONNECTED",
        quality_rating: "GREEN",
      },
      {
        id: "kapso_num_2",
        phone_number_id: "111222333",
        business_account_id: "444555666",
        display_phone_number: "+57 300 111 2222",
        verified_name: "Business Two Kapso",
        status: "CONNECTED",
        quality_rating: "GREEN",
      },
    ],
    templates: [
      {
        name: "recordatorio_cita",
        language: "es",
        status: "APPROVED",
        category: "UTILITY",
        components: [
          { type: "BODY", text: "Hola {{customer_name}}, cita en {{business_address}}." },
        ],
      },
      {
        name: "confirmar_asistencia_cita",
        language: "es",
        status: "APPROVED",
        category: "UTILITY",
        components: [{ type: "BODY", text: "Confirma tu cita {{customer_name}}." }],
      },
    ] as unknown[],
    nextCustomerId: "cust_kapso_1",
    nextSetupLink: {
      id: "sl_123",
      url: "https://app.kapso.ai/setup/sl_123",
    },
  };

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const url = req.url ?? "";
      const json = body ? (JSON.parse(body) as Record<string, unknown>) : null;
      calls.push({ method: req.method ?? "GET", url, headers: req.headers, json });

      const reply = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };

      const apiKey = req.headers["x-api-key"];
      if (!apiKey || apiKey === "bad-kapso-key") {
        return reply(401, { error: "Invalid Kapso API key" });
      }

      // Platform API routes
      if (url.startsWith("/platform/v1/customers") && url.endsWith("/setup_links")) {
        return reply(201, { data: state.nextSetupLink });
      }
      if (url === "/platform/v1/customers" && req.method === "POST") {
        return reply(201, { data: { id: state.nextCustomerId } });
      }
      if (url.startsWith("/platform/v1/whatsapp/phone_numbers/") && url.endsWith("/webhooks")) {
        return reply(201, { data: { id: "wh_1", active: true } });
      }
      if (url.startsWith("/platform/v1/whatsapp/phone_numbers")) {
        const parsed = new URL(`http://localhost${url}`);
        const filterId = parsed.searchParams.get("phone_number_id");
        const data = filterId
          ? state.phoneNumbers.filter((n) => n.phone_number_id === filterId)
          : state.phoneNumbers;
        return reply(200, { data });
      }

      // Meta-proxy WhatsApp routes via Kapso
      if (url.includes("/message_templates")) {
        if (req.method === "POST") {
          return reply(200, { id: `tpl_${calls.length}`, status: "PENDING" });
        }
        return reply(200, { data: state.templates });
      }
      if (url.endsWith("/messages")) {
        if (state.sendError) return reply(state.sendStatus, { error: state.sendError });
        return reply(200, { messages: [{ id: `wamid.kapso.${calls.length}` }] });
      }

      return reply(404, { error: "not_found" });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    platformUrl: `http://127.0.0.1:${port}/platform/v1`,
    whatsappUrl: `http://127.0.0.1:${port}/meta/whatsapp/v24.0`,
    calls,
    state,
  };
}

/** Local HTTP double for Meta Cloud API so we can assert zero cross-provider fallback. */
async function fakeMeta() {
  const calls: RecordedCall[] = [];
  const state = {
    sendStatus: 200,
    sendError: null as { code: number; message: string } | null,
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const url = req.url ?? "";
      const json = body ? (JSON.parse(body) as Record<string, unknown>) : null;
      calls.push({ method: req.method ?? "GET", url, headers: req.headers, json });
      const reply = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (url.endsWith("/messages")) {
        if (state.sendError) return reply(state.sendStatus, { error: state.sendError });
        return reply(200, { messages: [{ id: `wamid.meta.${calls.length}` }] });
      }
      return reply(200, { display_phone_number: "+1 202-555-0100", verified_name: "Meta Shop" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, calls, state };
}

function nextSaturday(): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
}

const kapsoSignature = (secret: string, body: string) =>
  createHmac("sha256", secret).update(body).digest("hex");

async function setupEnv({ withMeta = true } = {}) {
  const kapso = await fakeKapso();
  const meta = await fakeMeta();
  const app = await createTestApp({
    kapsoPlatformApiUrl: kapso.platformUrl,
    kapsoWhatsappApiUrl: kapso.whatsappUrl,
    whatsappApiUrl: meta.url,
    whatsapp: withMeta
      ? {
          phoneNumberId: "111111",
          wabaId: "222222",
          accessToken: "meta-install-token",
          appSecret: "meta-install-secret",
          verifyToken: "meta-verify",
        }
      : null,
  });
  const owner = await setUpOwner(app);
  const biz1 = await createBusiness(owner, { name: "Barber Uno", slug: "barber-uno" });
  const biz2 = await createBusiness(owner, { name: "Barber Dos", slug: "barber-dos" });

  const svc1 = (
    await owner.post(`/api/businesses/${biz1.id}/services`, {
      name: "Corte",
      durationMin: 30,
      priceAmount: 20_000,
    })
  ).body.service;
  const svc2 = (
    await owner.post(`/api/businesses/${biz2.id}/services`, {
      name: "Barba",
      durationMin: 30,
      priceAmount: 15_000,
    })
  ).body.service;

  const book = (slug: string, serviceId: string, time = "10:00", phone = "+57 300 123 4567") =>
    app.client().post(`/api/public/businesses/${slug}/bookings`, {
      serviceId,
      resourceId: null,
      date: nextSaturday(),
      time,
      customer: { firstName: "Ana", lastName: "Pérez", phone },
    });

  return { app, owner, kapso, meta, biz1, biz2, svc1, svc2, book };
}

describe("Kapso WhatsApp integration", () => {
  it("preserves Meta as primary and default at installation and business levels", async () => {
    const { owner, biz1 } = await setupEnv({ withMeta: true });

    const installProvider = await owner.get("/api/channels/whatsapp/provider");
    expect(installProvider.status).toBe(200);
    expect(installProvider.body).toMatchObject({
      defaultProvider: "meta",
      metaActive: "default",
      kapsoActive: null,
    });

    const bizWhatsapp = await owner.get(`/api/businesses/${biz1.id}/channels/whatsapp`);
    expect(bizWhatsapp.status).toBe(200);
    expect(bizWhatsapp.body).toMatchObject({
      provider: "inherit",
      effectiveProvider: "meta",
      installDefault: "meta",
      installHasMeta: true,
      installHasKapso: false,
      connection: null,
    });
  });

  it("supports the full installation guided wizard: key, setup link, discover, verify, webhook, templates, test", async () => {
    const { owner, kapso } = await setupEnv();

    // 1. Save Project API key only (guided wizard step 1)
    const savedKey = await owner.put("/api/channels/whatsapp/kapso", {
      apiKey: "kapso_proj_secret_123",
    });
    expect(savedKey.status).toBe(200);
    expect(savedKey.body.connection).toMatchObject({
      status: "disconnected",
      hasApiKey: true,
      hasWebhookSecret: true,
    });
    // Secrets never return to browser
    expect(JSON.stringify(savedKey.body)).not.toContain("kapso_proj_secret_123");

    // 2. Create setup link (creates Kapso customer + setup link via fixed platform endpoint)
    const setupLink = await owner.post("/api/channels/whatsapp/kapso/setup-link", {
      metaBillingMode: "customer_managed",
      provisionPhoneNumber: false,
    });
    expect(setupLink.status).toBe(200);
    expect(setupLink.body.setupLinkUrl).toBe("https://app.kapso.ai/setup/sl_123");
    expect(kapso.calls.some((c) => c.url === "/platform/v1/customers")).toBe(true);
    expect(
      kapso.calls.some((c) => c.url === "/platform/v1/customers/cust_kapso_1/setup_links"),
    ).toBe(true);

    // 3. Discover numbers and select + verify one
    const discovered = await owner.get("/api/channels/whatsapp/kapso/numbers");
    expect(discovered.status).toBe(200);
    expect(discovered.body.numbers).toHaveLength(2);

    const selected = await owner.post("/api/channels/whatsapp/kapso/select-number", {
      phoneNumberId: "999888777",
    });
    expect(selected.status).toBe(200);
    expect(selected.body.active).toBe("own");
    expect(selected.body.connection).toMatchObject({
      status: "connected",
      phoneNumberId: "999888777",
      wabaId: "777666555",
      phoneNumber: "+57 300 999 0000",
      displayName: "OpenTurnly Kapso",
    });

    // 4. Register webhook on Kapso
    const webhookRes = await owner.post("/api/channels/whatsapp/kapso/webhook", {});
    expect(webhookRes.status).toBe(200);
    expect(webhookRes.body.ok).toBe(true);
    expect(webhookRes.body.connection.webhookRegisteredAt).toBeTruthy();

    // 5. List & create templates (including attendance confirmation template)
    const listTpl = await owner.get("/api/channels/whatsapp/kapso/templates");
    expect(listTpl.status).toBe(200);
    expect(listTpl.body.templates.length).toBeGreaterThan(0);

    const createdTpl = await owner.post("/api/channels/whatsapp/kapso/templates", {
      includeAttendance: true,
    });
    expect(createdTpl.status).toBe(200);
    // 6 templates (5 standard + 1 attendance) x 2 languages = 12, minus 2 already existing = 10
    expect(createdTpl.body.created).toBe(10);

    // 6. Send test message
    const testRes = await owner.post("/api/channels/whatsapp/kapso/test", {
      phone: "+57 300 765 4321",
      template: "recordatorio_cita",
      language: "es",
      variables: [
        { name: "customer_name", value: "{{customer.first_name}}" },
        { name: "business_address", value: "{{business.address}}" },
      ],
    });
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({ ok: true });
    expect(testRes.body.messageId).toBeTruthy();
    const sentCall = kapso.calls.find((c) => c.url.endsWith("/999888777/messages"));
    expect(sentCall?.headers["x-api-key"]).toBe("kapso_proj_secret_123");
  });

  it("enforces fixed endpoints, separate encrypted credentials, permissions, and zero cross-business leakage", async () => {
    const { app, owner, biz1, biz2 } = await setupEnv();

    // Credentials use separate AES-GCM encryption and cannot be read with wrong secret
    const cipher = encryptSecret("secret-a", "kapso_key");
    expect(cipher).not.toContain("kapso_key");
    expect(() => decryptSecret("secret-b", cipher)).toThrow();

    // Configure isolated Kapso connection for biz1 only
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/kapso`, {
      apiKey: "kapso_biz1_secret",
      phoneNumberId: "999888777",
      webhookSecret: "whsec_biz1_secret",
    });
    const conn1 = await owner.post(`/api/businesses/${biz1.id}/channels/whatsapp/kapso/connect`);
    expect(conn1.body.connection.status).toBe("connected");

    // biz2 MUST NOT see biz1's connection, numbers, templates, or secrets
    const biz2View = await owner.get(`/api/businesses/${biz2.id}/channels/whatsapp`);
    expect(biz2View.body.connection).toBeNull();
    const biz2Kapso = await owner.get(`/api/businesses/${biz2.id}/channels/whatsapp/kapso`);
    expect(biz2Kapso.body).toEqual({ active: null, connection: null });
    expect(JSON.stringify(biz2View.body)).not.toContain("999888777");

    // Unauthenticated & non-owner permissions on install-level Kapso
    expect((await app.client().get("/api/channels/whatsapp/kapso")).status).toBe(401);
    const admin1 = await addMember(app, owner, biz1.id, "admin1@example.com");
    expect((await admin1.get("/api/channels/whatsapp/kapso")).status).toBe(403);
    expect(
      (await admin1.put("/api/channels/whatsapp/provider", { defaultProvider: "kapso" })).status,
    ).toBe(403);

    // Business admin of biz1 CANNOT access biz2
    expect((await admin1.get(`/api/businesses/${biz2.id}/channels/whatsapp`)).status).toBe(404);

    // Agent & Admin API keys cannot mutate Kapso credentials
    const adminKey = await owner.post(`/api/businesses/${biz1.id}/api-keys`, {
      name: "Admin Bot",
      kind: "admin",
    });
    const keyWrite = await app.app.fetch(
      new Request(`http://localhost/api/businesses/${biz1.id}/channels/whatsapp/kapso`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${adminKey.body.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ apiKey: "hijack", phoneNumberId: "999888777" }),
      }),
    );
    expect(keyWrite.status).toBe(403);

    // User-supplied URL fields are ignored/endpoints remain fixed
    const manualWithExtra = await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/kapso`, {
      apiKey: "kapso_biz1_secret",
      phoneNumberId: "999888777",
      baseUrl: "https://evil.example.com",
    });
    expect(manualWithExtra.status).toBe(200);
    expect(JSON.stringify(manualWithExtra.body)).not.toContain("evil.example.com");
  });

  it("overrides provider per business and NEVER falls back to the other provider on failure", async () => {
    const { app, owner, kapso, meta, biz1, biz2, svc1, svc2, book } = await setupEnv({
      withMeta: true,
    });

    // biz1 overrides to Kapso (own connection); biz2 stays on inherit (Meta default)
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/provider`, {
      provider: "kapso",
    });
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/kapso`, {
      apiKey: "kapso_biz1_key",
      phoneNumberId: "999888777",
    });
    await owner.post(`/api/businesses/${biz1.id}/channels/whatsapp/kapso/connect`);

    const flow1 = (
      await owner.post(`/api/businesses/${biz1.id}/automations`, {
        name: "Kapso reminder",
        trigger: "created",
        actions: [
          {
            id: "wa1",
            type: "whatsapp",
            template: "recordatorio_cita",
            language: "es",
            variables: [
              { name: "customer_name", value: "{{customer.first_name}}" },
              { name: "business_address", value: "{{business.address}}" },
            ],
          },
        ],
      })
    ).body.automation;

    const flow2 = (
      await owner.post(`/api/businesses/${biz2.id}/automations`, {
        name: "Meta reminder",
        trigger: "created",
        actions: [
          {
            id: "wa2",
            type: "whatsapp",
            template: "recordatorio_cita",
            language: "es",
            variables: [
              { name: "customer_name", value: "{{customer.first_name}}" },
              { name: "business_address", value: "{{business.address}}" },
            ],
          },
        ],
      })
    ).body.automation;

    // 1. Both deliver through their respective chosen providers
    await book(biz1.slug, svc1.id, "10:00", "+57 300 100 0001");
    await book(biz2.slug, svc2.id, "10:00", "+57 300 200 0002");
    await app.app.automations.deliverDue();

    expect(kapso.calls.filter((c) => c.url.endsWith("/messages"))).toHaveLength(1);
    expect(meta.calls.filter((c) => c.url.endsWith("/messages"))).toHaveLength(1);

    // 2. Kapso failure MUST NOT fall back to Meta!
    kapso.state.sendStatus = 400;
    kapso.state.sendError = { code: 132001, message: "Kapso template rejected" };
    await book(biz1.slug, svc1.id, "11:00", "+57 300 100 0003");
    await app.app.automations.deliverDue();

    const deliveries1 = (
      await owner.get(`/api/businesses/${biz1.id}/automations/${flow1.id}/deliveries`)
    ).body.deliveries;
    expect(deliveries1[0]).toMatchObject({
      status: "failed",
      error: "Kapso template rejected",
    });
    // Meta still has only the 1 call from biz2!
    expect(meta.calls.filter((c) => c.url.endsWith("/messages"))).toHaveLength(1);

    // 3. Meta failure on biz2 MUST NOT fall back to Kapso (even if install Kapso is connected)!
    await owner.put("/api/channels/whatsapp/kapso", {
      apiKey: "kapso_install_key",
      phoneNumberId: "111222333",
    });
    await owner.post("/api/channels/whatsapp/kapso/connect");
    meta.state.sendStatus = 400;
    meta.state.sendError = { code: 131026, message: "Meta undeliverable" };
    const kapsoMessagesBefore = kapso.calls.filter((c) => c.url.endsWith("/messages")).length;

    await book(biz2.slug, svc2.id, "11:00", "+57 300 200 0004");
    await app.app.automations.deliverDue();

    const deliveries2 = (
      await owner.get(`/api/businesses/${biz2.id}/automations/${flow2.id}/deliveries`)
    ).body.deliveries;
    expect(deliveries2[0]).toMatchObject({
      status: "failed",
      error: "Meta undeliverable",
    });
    expect(kapso.calls.filter((c) => c.url.endsWith("/messages"))).toHaveLength(
      kapsoMessagesBefore,
    );
  });

  it("verifies X-Webhook-Signature and tracks Kapso delivery statuses securely without backwards regression", async () => {
    const { app, owner, biz1, svc1, book } = await setupEnv({ withMeta: false });

    const webhookSecret = "whsec_kapso_verified_secret";
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/provider`, {
      provider: "kapso",
    });
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/kapso`, {
      apiKey: "kapso_biz1_key",
      phoneNumberId: "999888777",
      webhookSecret,
    });
    const conn = (await owner.post(`/api/businesses/${biz1.id}/channels/whatsapp/kapso/connect`))
      .body.connection;

    const flow = (
      await owner.post(`/api/businesses/${biz1.id}/automations`, {
        name: "Track status",
        trigger: "created",
        actions: [
          {
            id: "wa",
            type: "whatsapp",
            template: "recordatorio_cita",
            language: "es",
            variables: [{ name: "customer_name", value: "{{customer.first_name}}" }],
          },
        ],
      })
    ).body.automation;

    await book(biz1.slug, svc1.id, "10:00", "+57 300 555 0101");
    await app.app.automations.deliverDue();
    const [{ messageId }] = (
      await owner.get(`/api/businesses/${biz1.id}/automations/${flow.id}/deliveries`)
    ).body.deliveries;

    const webhookPath = `/api/public/whatsapp/kapso/${conn.id}/webhook`;
    const sendHook = (event: string, payload: unknown, secret = webhookSecret) => {
      const body = JSON.stringify(payload);
      return app.app.fetch(
        new Request(`http://localhost${webhookPath}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-webhook-event": event,
            "x-webhook-signature": kapsoSignature(secret, body),
          },
          body,
        }),
      );
    };

    // Invalid signature rejected with 401
    const badSig = await sendHook(
      "whatsapp.message.read",
      {
        phone_number_id: "999888777",
        message: { id: messageId, kapso: { direction: "outbound" } },
      },
      "wrong-secret",
    );
    expect(badSig.status).toBe(401);

    // Mismatched phone_number_id ignored
    const wrongPhone = await sendHook("whatsapp.message.read", {
      phone_number_id: "000000000",
      message: { id: messageId, kapso: { direction: "outbound", status: "read" } },
    });
    expect(wrongPhone.status).toBe(200);
    expect(
      (await owner.get(`/api/businesses/${biz1.id}/automations/${flow.id}/deliveries`)).body
        .deliveries[0].messageStatus,
    ).toBe("sent");

    // Valid read followed by out-of-order delivered keeps "read"
    expect(
      (
        await sendHook("whatsapp.message.read", {
          phone_number_id: "999888777",
          message: { id: messageId, kapso: { direction: "outbound", status: "read" } },
        })
      ).status,
    ).toBe(200);
    await sendHook("whatsapp.message.delivered", {
      phone_number_id: "999888777",
      message: { id: messageId, kapso: { direction: "outbound", status: "delivered" } },
    });
    expect(
      (await owner.get(`/api/businesses/${biz1.id}/automations/${flow.id}/deliveries`)).body
        .deliveries[0].messageStatus,
    ).toBe("read");
  });

  it("handles signed Meta attendance and resolves Kapso independently for the agenda", async () => {
    const { app, owner, meta, biz1, biz2, svc1, svc2, book } = await setupEnv({ withMeta: false });
    const channels = `/api/businesses/${biz1.id}/channels`;
    const number = "999888777";
    await owner.put(`${channels}/whatsapp/provider`, { provider: "kapso" });
    await owner.put(`${channels}/whatsapp/kapso`, {
      apiKey: "kapso_biz1_key",
      phoneNumberId: number,
      webhookSecret: "whsec_attendance_secret",
    });
    await owner.post(`${channels}/whatsapp/kapso/connect`);
    expect((await owner.get(channels)).body.whatsapp).toBe("own");
    expect((await owner.get(`/api/businesses/${biz2.id}/channels`)).body.whatsapp).toBeNull();

    const other = (await book(biz1.slug, svc1.id)).body.appointment;
    const kapsoRequest = await owner.post(
      `/api/businesses/${biz1.id}/appointments/${other.id}/whatsapp-confirmation`,
    );
    expect(kapsoRequest.body.confirmation.provider).toBe("kapso");

    const secret = "own-secret";
    await owner.put("/api/channels/whatsapp", {
      phoneNumberId: number,
      wabaId: "444444",
      accessToken: "own-token",
      appSecret: secret,
    });
    const { connection } = (await owner.post("/api/channels/whatsapp/connect")).body;
    const templates = "/api/channels/whatsapp/templates";
    expect((await owner.post(templates)).body.created).toBe(10);
    expect((await owner.post(templates, { includeAttendance: true })).body.created).toBe(12);
    expect(
      meta.calls.some(
        ({ json }) =>
          json?.name === "confirmar_asistencia_cita" &&
          JSON.stringify(json.components).includes("QUICK_REPLY"),
      ),
    ).toBe(true);

    const { appointment } = (await book(biz2.slug, svc2.id)).body;
    const { body } = await owner.post(
      `/api/businesses/${biz2.id}/appointments/${appointment.id}/whatsapp-confirmation`,
    );
    expect(body.confirmation).toMatchObject({ provider: "meta", status: "pending" });
    const reply = (message = {}, phone = number, key = secret) => {
      const payload = JSON.stringify({
        entry: [
          {
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: phone },
                  messages: [
                    {
                      id: "in.1",
                      from: "573001234567",
                      type: "button",
                      context: { id: body.messageId },
                      button: { text: "Confirm attendance" },
                      ...message,
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      return app.app.fetch(
        new Request(`http://localhost/api/public/whatsapp/${connection.id}/webhook`, {
          method: "POST",
          headers: {
            "x-hub-signature-256": `sha256=${kapsoSignature(key, payload)}`,
          },
          body: payload,
        }),
      );
    };
    const records = () => app.db.select().from(appointmentConfirmations);
    expect((await reply({}, number, "wrong")).status).toBe(401);
    await reply({}, "111111");
    await reply({ from: "573001234568" });
    await reply({ context: { id: "unrelated" } });
    await reply({ context: null });
    // Same number and customer, but the outbound message belongs to Kapso.
    await reply({ context: { id: kapsoRequest.body.messageId } });
    expect(await records()).toMatchObject([{ status: "pending" }, { status: "pending" }]);
    const results = await Promise.all([reply(), reply()]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    await reply({ id: "in.2", button: { text: "Can't attend" } });
    expect(await records()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: "meta",
          status: "confirmed",
          inboundMessageId: "in.1",
        }),
        expect.objectContaining({ provider: "kapso", status: "pending" }),
      ]),
    );
  });

  it("correlates interactive attendance confirmations securely without destructive appointment changes", async () => {
    const { app, owner, kapso, biz1, biz2, svc1, svc2, book } = await setupEnv({ withMeta: false });

    const webhookSecret = "whsec_attendance_secret";
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/provider`, {
      provider: "kapso",
    });
    await owner.put(`/api/businesses/${biz1.id}/channels/whatsapp/kapso`, {
      apiKey: "kapso_biz1_key",
      phoneNumberId: "999888777",
      webhookSecret,
    });
    const conn1 = (await owner.post(`/api/businesses/${biz1.id}/channels/whatsapp/kapso/connect`))
      .body.connection;

    // biz2 has its own separate Kapso connection
    await owner.put(`/api/businesses/${biz2.id}/channels/whatsapp/provider`, {
      provider: "kapso",
    });
    await owner.put(`/api/businesses/${biz2.id}/channels/whatsapp/kapso`, {
      apiKey: "kapso_biz2_key",
      phoneNumberId: "111222333",
      webhookSecret: "whsec_biz2_attendance",
    });
    const conn2 = (await owner.post(`/api/businesses/${biz2.id}/channels/whatsapp/kapso/connect`))
      .body.connection;

    const booking1 = await book(biz1.slug, svc1.id, "10:00", "+57 300 444 5566");
    const appointmentId = booking1.body.appointment.id as string;

    // Request interactive attendance confirmation from appointment endpoint
    const reqConfirm = await owner.post(
      `/api/businesses/${biz1.id}/appointments/${appointmentId}/whatsapp-confirmation`,
      { mode: "interactive" },
    );
    expect(reqConfirm.status).toBe(200);
    expect(reqConfirm.body).toMatchObject({
      ok: true,
      confirmation: { status: "pending", provider: "kapso" },
    });

    const interactiveCall = kapso.calls.find(
      (c) => c.url.endsWith("/999888777/messages") && c.json?.type === "interactive",
    );
    if (!interactiveCall?.json) throw new Error("expected interactive message call");
    const buttons = (
      interactiveCall.json.interactive as {
        action: { buttons: { reply: { id: string; title: string } }[] };
      }
    ).action.buttons;
    const confirmButtonId = buttons[0]?.reply.id ?? "";
    expect(confirmButtonId).toMatch(/^ot_att:confirm:/);
    const outboundMessageId = reqConfirm.body.messageId as string;

    const postKapsoReply = (
      connectionId: string,
      secret: string,
      payload: Record<string, unknown>,
    ) => {
      const body = JSON.stringify(payload);
      return app.app.fetch(
        new Request(`http://localhost/api/public/whatsapp/kapso/${connectionId}/webhook`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-webhook-event": "whatsapp.message.received",
            "x-webhook-signature": kapsoSignature(secret, body),
          },
          body,
        }),
      );
    };

    // 1. Spoofed sender phone MUST NOT confirm the appointment
    await postKapsoReply(conn1.id, webhookSecret, {
      phone_number_id: "999888777",
      message: {
        id: "wamid.in.spoof",
        from: "573009999999",
        type: "interactive",
        context: { id: outboundMessageId },
        interactive: {
          type: "button_reply",
          button_reply: { id: confirmButtonId, title: "Confirmar" },
        },
        kapso: { direction: "inbound" },
      },
    });

    // 2. Cross-business webhook replay MUST NOT confirm biz1's appointment
    await postKapsoReply(conn2.id, "whsec_biz2_attendance", {
      phone_number_id: "111222333",
      message: {
        id: "wamid.in.cross",
        from: "573004445566",
        type: "interactive",
        interactive: {
          type: "button_reply",
          button_reply: { id: confirmButtonId, title: "Confirmar" },
        },
        kapso: { direction: "inbound" },
      },
    });

    const date = nextSaturday();
    const listAfterAttacks = await owner.get(
      `/api/businesses/${biz1.id}/appointments?from=${date}T00:00:00Z&to=${date}T23:59:59Z`,
    );
    expect(listAfterAttacks.body.appointments[0].attendanceConfirmation.status).toBe("pending");

    // 3. Valid customer reply with matching phone + token + context.id confirms attendance
    const validRes = await postKapsoReply(conn1.id, webhookSecret, {
      phone_number_id: "999888777",
      message: {
        id: "wamid.in.valid",
        from: "573004445566",
        type: "interactive",
        context: { id: outboundMessageId },
        interactive: {
          type: "button_reply",
          button_reply: { id: confirmButtonId, title: "Confirmar asistencia" },
        },
        kapso: { direction: "inbound" },
      },
    });
    expect(validRes.status).toBe(200);

    const listAfterConfirm = await owner.get(
      `/api/businesses/${biz1.id}/appointments?from=${date}T00:00:00Z&to=${date}T23:59:59Z`,
    );
    expect(listAfterConfirm.body.appointments[0]).toMatchObject({
      id: appointmentId,
      status: "confirmed",
      attendanceConfirmation: {
        status: "confirmed",
        responseTitle: "Confirmar asistencia",
      },
    });

    // 4. Automation step with attendanceConfirmation=true + template QUICK_REPLY correlates via context.id
    //    and declining NEVER destructively cancels the appointment
    await owner.post(`/api/businesses/${biz1.id}/automations`, {
      name: "Attendance flow",
      trigger: "created",
      actions: [
        {
          id: "att-step",
          type: "whatsapp",
          template: "confirmar_asistencia_cita",
          language: "es",
          attendanceConfirmation: true,
          variables: [{ name: "customer_name", value: "{{customer.first_name}}" }],
        },
      ],
    });
    const booking2 = await book(biz1.slug, svc1.id, "12:00", "+57 300 777 8899");
    const appt2Id = booking2.body.appointment.id as string;
    await app.app.automations.deliverDue();

    const templateMessageCall = kapso.calls.at(-1);
    const tplWamid = `wamid.kapso.${kapso.calls.length}`;
    expect(templateMessageCall?.json?.type).toBe("template");

    await postKapsoReply(conn1.id, webhookSecret, {
      phone_number_id: "999888777",
      message: {
        id: "wamid.in.decline",
        from: "573007778899",
        type: "button",
        context: { id: tplWamid },
        button: { payload: "No podré asistir", text: "No podré asistir" },
        kapso: { direction: "inbound" },
      },
    });

    const listAfterDecline = await owner.get(
      `/api/businesses/${biz1.id}/appointments?from=${date}T00:00:00Z&to=${date}T23:59:59Z`,
    );
    const appt2 = listAfterDecline.body.appointments.find((a: { id: string }) => a.id === appt2Id);
    // Appointment itself stays confirmed (non-destructive); attendanceConfirmation shows declined!
    expect(appt2).toMatchObject({
      id: appt2Id,
      status: "confirmed",
      attendanceConfirmation: {
        status: "declined",
        responseTitle: "No podré asistir",
      },
    });
    // Unused svc2 check to keep TypeScript happy
    expect(svc2.id).toBeTruthy();
  });
});
