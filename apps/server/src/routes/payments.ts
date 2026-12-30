import {
  COLOMBIAN_PROVIDERS,
  factusPayAccountSchema,
  paymentAccountToggleSchema,
  paymentConnectionSchema,
  paymentResolutionSchema,
  wompiAccountSchema,
} from "@openturnly/core";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Business, PaymentConnection } from "../db/schema.ts";
import { clientIp, networkKey } from "../lib/client-ip.ts";
import { type AppEnv, apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";

/** Settings → Payments: the business's own accounts at Mercado Pago, Wompi and Factus Pay. */
export function paymentRoutes({ config, payments }: Deps) {
  /** The account as an admin sees it: never the token. */
  const present = (connection: PaymentConnection | null) =>
    connection && {
      accountId: connection.accountId,
      accountName: connection.accountName,
      siteId: connection.siteId,
      testMode: connection.testMode,
      updatedAt: connection.updatedAt,
    };
  const overview = async (business: Business, connection: PaymentConnection | null) => ({
    connection: present(connection),
    webhookUrl: `${config.appUrl}/api/public/payments/mercadopago`,
    refunds: await payments.refunds(business.id),
    // Wompi and Factus Pay, never with their credentials.
    accounts: (await payments.listAccounts(business.id)).map((account) => ({
      provider: account.provider,
      accountId: account.accountId,
      accountName: account.accountName,
      testMode: account.testMode,
      enabled: account.enabled,
      updatedAt: account.updatedAt,
      webhookUrl:
        account.provider === "wompi"
          ? `${config.appUrl}/api/public/payments/wompi`
          : `${config.appUrl}/api/public/payments/factus-pay`,
      // Factus Pay sends back a key to prove it's them; this one is made up here for that.
      webhookKey: account.provider === "factus_pay" ? payments.webhookKey(account) : null,
    })),
    unresolved: await payments.unresolved(business.id),
  });
  const current = async (business: Business) =>
    overview(business, await payments.findConnection(business.id));
  const providerOf = (c: Context) => {
    const provider = COLOMBIAN_PROVIDERS.find((name) => name === c.req.param("provider"));
    if (!provider) throw apiError(404, "not_found");
    return provider;
  };

  return (
    new Hono<BusinessEnv>()
      // Where a business's money goes is for its people, not for an AI agent's key.
      .use(async (c, next) => {
        if (c.get("access").apiKey) throw apiError(403, "forbidden");
        await next();
      })

      .get("/", async (c) => c.json(await current(c.get("business"))))

      .put("/", async (c) => {
        const { accessToken } = await parseBody(c, paymentConnectionSchema);
        const business = c.get("business");
        return c.json(await overview(business, await payments.connect(business, accessToken)));
      })

      .delete("/", async (c) => {
        const business = c.get("business");
        await payments.disconnect(business.id);
        return c.json(await overview(business, null));
      })

      .put("/accounts/wompi", async (c) => {
        const input = await parseBody(c, wompiAccountSchema);
        const business = c.get("business");
        await payments.connectWompi(business, input);
        return c.json(await current(business));
      })

      .put("/accounts/factus_pay", async (c) => {
        const input = await parseBody(c, factusPayAccountSchema);
        const business = c.get("business");
        await payments.connectFactusPay(business, input);
        return c.json(await current(business));
      })

      /** Offers it to customers, or stops offering it, without losing its credentials. */
      .patch("/accounts/:provider", async (c) => {
        const provider = providerOf(c);
        const { enabled } = await parseBody(c, paymentAccountToggleSchema);
        const business = c.get("business");
        await payments.setAccountEnabled(business, provider, enabled);
        return c.json(await current(business));
      })

      .delete("/accounts/:provider", async (c) => {
        const provider = providerOf(c);
        const business = c.get("business");
        await payments.disconnectAccount(business.id, provider);
        return c.json(await current(business));
      })

      /** What the business did with money that came too late to keep its appointment. */
      .post("/:paymentId/resolve", async (c) => {
        const input = await parseBody(c, paymentResolutionSchema);
        const business = c.get("business");
        await payments.resolve(
          business.id,
          c.req.param("paymentId"),
          input,
          c.get("user")?.id ?? null,
        );
        return c.json(await current(business));
      })
  );
}

/** The providers' notifications. They only make us go and ask how the payment stands. */
export function paymentWebhookRoutes({ payments, config, guard }: Deps) {
  const small = bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) => c.json({ error: { code: "too_large" } }, 413),
  });
  const app = new Hono<AppEnv>();

  // Signed with the account's events secret. Wompi repeats what isn't answered with a 200.
  app.post("/wompi", small, async (c) => {
    const event = await c.req.json().catch(() => null);
    if (!(await payments.wompiNotified(event))) throw apiError(401, "invalid_signature");
    return c.json({ ok: true });
  });

  // Factus Pay proves it's them with the key set in its panel, sent in the address.
  app.post("/factus-pay", small, async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!(await payments.factusPayNotified(c.req.query("key") ?? "", body))) {
      throw apiError(401, "invalid_key");
    }
    return c.json({ ok: true });
  });

  // Where Wompi sends the customer back, with the transaction's id. It proves nothing: it's
  // only a transaction to ask about before showing the customer how their payment stands.
  app.get("/wompi/return/:paymentId", async (c) => {
    if (!guard.allow.availability(networkKey(clientIp(c, config.trustProxy)))) {
      throw apiError(429, "too_many_requests");
    }
    const page = await payments.wompiReturned(c.req.param("paymentId"), c.req.query("id"));
    if (!page) throw apiError(404, "payment_not_found");
    return c.redirect(`${config.appUrl}${page}`, 303);
  });

  // Mercado Pago's. Anyone could call this: it only makes us re-read the order.
  return app.post("/mercadopago", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { data?: { id?: unknown } } | null;
    const orderId = c.req.query("data.id") ?? body?.data?.id;
    if (typeof orderId === "string") {
      await payments
        .notified(orderId)
        .catch((error) => console.error("payments: notification:", (error as Error).message));
    }
    return c.json({ ok: true });
  });
}
