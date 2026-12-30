import {
  AUTOMATION_EVENTS,
  kapsoConnectionSchema,
  kapsoCreateTemplatesSchema,
  kapsoSelectNumberSchema,
  kapsoSetupLinkSchema,
  normalizePhone,
  whatsappTestSchema,
  whatsappVariables,
} from "@openturnly/core";
import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import {
  type Business,
  businesses,
  type WhatsappKapsoConnection,
  whatsappKapsoConnections,
} from "../db/schema.ts";
import { sampleValues } from "../lib/automations.ts";
import { businessCountry } from "../lib/holidays.ts";
import { type AppEnv, apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";
import { newKapsoWebhookSecret } from "../lib/kapso.ts";
import { encryptSecret } from "../lib/secrets.ts";

export function presentKapsoConnection(appUrl: string, connection: WhatsappKapsoConnection | null) {
  if (!connection) return null;
  return {
    id: connection.id,
    phoneNumberId: connection.phoneNumberId,
    wabaId: connection.wabaId,
    status: connection.status,
    phoneNumber: connection.phoneNumber,
    displayName: connection.displayName,
    qualityRating: connection.qualityRating,
    lastError: connection.lastError,
    lastConnectedAt: connection.lastConnectedAt,
    webhookRegisteredAt: connection.webhookRegisteredAt,
    setupLinkUrl: connection.setupLinkUrl,
    hasApiKey: Boolean(connection.encryptedApiKey),
    hasWebhookSecret: Boolean(connection.encryptedWebhookSecret),
    webhookUrl: `${appUrl}/api/public/whatsapp/kapso/${connection.id}/webhook`,
  };
}

/**
 * Shared Kapso setup, guided wizard, templates, and test routes.
 * Parameterized by scope (`null` for installation-level, `Business` for per-business)
 * so installation and business configs never share or leak credentials.
 */
export function kapsoRoutes<E extends AppEnv | BusinessEnv>(
  { db, config, kapso }: Deps,
  resolveBusiness: (c: Context<E>) => Business | null,
) {
  const scopeId = (c: Context<E>) => resolveBusiness(c)?.id ?? null;

  const assertWritable = (c: Context<E>) => {
    const access = (c as unknown as Context<BusinessEnv>).get("access");
    if (access?.apiKey) throw apiError(403, "forbidden");
  };

  const anyBusiness = async (c: Context<E>) => {
    const scoped = resolveBusiness(c);
    if (scoped) return scoped;
    const [business] = await db.select().from(businesses).limit(1);
    if (!business) throw apiError(409, "no_business");
    return business;
  };

  const overview = async (businessId: string | null) => {
    const connection = await kapso.findConnection(businessId);
    const active =
      connection?.status === "connected" &&
      Boolean(connection.phoneNumberId) &&
      Boolean(kapso.readSecret(connection.encryptedApiKey));
    return {
      active: active ? ("own" as const) : null,
      connection: presentKapsoConnection(config.appUrl, connection),
    };
  };

  const requireSavedWithKey = async (businessId: string | null) => {
    const connection = await kapso.findConnection(businessId);
    if (!connection) throw apiError(404, "kapso_not_saved");
    const apiKey = kapso.readSecret(connection.encryptedApiKey);
    if (!apiKey) throw apiError(409, "kapso_api_key_missing");
    return { connection, apiKey };
  };

  const resolveSenderForScope = async (businessId: string | null) => {
    if (businessId === null) return kapso.installSender();
    const { effective } = await kapso.resolveEffectiveProvider(businessId);
    const own = await kapso.findConnection(businessId);
    if (own) return kapso.senderForBusiness(businessId);
    return effective === "kapso" ? kapso.senderForBusiness(businessId) : null;
  };

  return (
    new Hono<E>()
      .get("/", async (c) => c.json(await overview(scopeId(c))))

      /** Saves Kapso credentials (API key + optional manual Phone Number ID / WABA ID). */
      .put("/", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const input = await parseBody(c, kapsoConnectionSchema);
        const current = await kapso.findConnection(businessId);

        const values = {
          phoneNumberId: input.phoneNumberId,
          wabaId: input.wabaId || null,
          ...(input.apiKey ? { encryptedApiKey: encryptSecret(config.secret, input.apiKey) } : {}),
          ...(input.webhookSecret
            ? { encryptedWebhookSecret: encryptSecret(config.secret, input.webhookSecret) }
            : !current?.encryptedWebhookSecret
              ? { encryptedWebhookSecret: encryptSecret(config.secret, newKapsoWebhookSecret()) }
              : {}),
        };

        const changed =
          !current ||
          current.phoneNumberId !== input.phoneNumberId ||
          Boolean(input.apiKey) ||
          Boolean(input.webhookSecret);

        if (current) {
          await db
            .update(whatsappKapsoConnections)
            .set({
              ...values,
              ...(changed ? { status: "disconnected" as const, lastError: null } : {}),
              updatedAt: new Date(),
            })
            .where(eq(whatsappKapsoConnections.id, current.id));
        } else {
          await db.insert(whatsappKapsoConnections).values({
            businessId,
            ...values,
          });
        }
        return c.json(await overview(businessId));
      })

      /** Guided wizard Step 1: creates a Kapso customer + hosted setup link. */
      .post("/setup-link", async (c) => {
        assertWritable(c);
        const business = resolveBusiness(c);
        const input = await parseBody(c, kapsoSetupLinkSchema);
        const { connection, apiKey } = await requireSavedWithKey(business?.id ?? null);
        const result = await kapso.createSetupLink({
          connection,
          apiKey,
          business: business
            ? { id: business.id, shortId: business.shortId, name: business.name }
            : null,
          metaBillingMode: input.metaBillingMode,
          provisionPhoneNumber: input.provisionPhoneNumber,
        });
        if (!result.ok) throw apiError(502, "kapso_setup_link_failed", { _: result.error });
        return c.json({
          setupLinkId: result.setupLinkId,
          setupLinkUrl: result.setupLinkUrl,
          ...(await overview(business?.id ?? null)),
        });
      })

      /** Guided wizard: lists WhatsApp numbers present in the saved Kapso project. */
      .get("/numbers", async (c) => {
        assertWritable(c);
        const { apiKey } = await requireSavedWithKey(scopeId(c));
        const result = await kapso.listPhoneNumbers(apiKey);
        return c.json({ ok: result.ok, error: result.error, numbers: result.numbers });
      })

      /** Guided wizard: picks a discovered number and verifies it immediately. */
      .post("/select-number", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const input = await parseBody(c, kapsoSelectNumberSchema);
        const { connection, apiKey } = await requireSavedWithKey(businessId);

        const answer = await kapso.verifyNumber(apiKey, input.phoneNumberId);
        await db
          .update(whatsappKapsoConnections)
          .set(
            answer.ok
              ? {
                  phoneNumberId: input.phoneNumberId,
                  wabaId: input.wabaId || answer.wabaId || connection.wabaId,
                  status: "connected",
                  phoneNumber: answer.phoneNumber,
                  displayName: answer.displayName,
                  qualityRating: answer.qualityRating,
                  lastError: null,
                  lastConnectedAt: new Date(),
                  updatedAt: new Date(),
                }
              : {
                  phoneNumberId: input.phoneNumberId,
                  status: "error",
                  lastError: answer.error,
                  updatedAt: new Date(),
                },
          )
          .where(eq(whatsappKapsoConnections.id, connection.id));
        return c.json(await overview(businessId));
      })

      /** Verifies the saved Phone Number ID against Kapso and activates the connection. */
      .post("/connect", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const { connection, apiKey } = await requireSavedWithKey(businessId);
        if (!connection.phoneNumberId) throw apiError(409, "kapso_phone_required");

        const answer = await kapso.verifyNumber(apiKey, connection.phoneNumberId);
        await db
          .update(whatsappKapsoConnections)
          .set(
            answer.ok
              ? {
                  status: "connected",
                  phoneNumber: answer.phoneNumber,
                  displayName: answer.displayName,
                  wabaId: connection.wabaId || answer.wabaId,
                  qualityRating: answer.qualityRating,
                  lastError: null,
                  lastConnectedAt: new Date(),
                  updatedAt: new Date(),
                }
              : { status: "error", lastError: answer.error, updatedAt: new Date() },
          )
          .where(eq(whatsappKapsoConnections.id, connection.id));
        return c.json(await overview(businessId));
      })

      /** Registers this connection's signed webhook endpoint on Kapso. */
      .post("/webhook", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const { connection, apiKey } = await requireSavedWithKey(businessId);
        const result = await kapso.registerWebhook(connection, apiKey);
        if (!result.ok) throw apiError(502, "kapso_webhook_failed", { _: result.error });
        return c.json({ ok: true, webhookUrl: result.webhookUrl, ...(await overview(businessId)) });
      })

      .get("/templates", async (c) => {
        const sender = await resolveSenderForScope(scopeId(c));
        if (!sender) return c.json({ source: null, templates: [], error: null });
        return c.json({ source: sender.source, ...(await kapso.templates(sender)) });
      })

      .post("/templates", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const sender = await resolveSenderForScope(businessId);
        if (!sender) throw apiError(409, "whatsapp_not_connected");
        if (businessId !== null && sender.source !== "own") throw apiError(403, "forbidden");
        const raw = await c.req.text();
        let input = { includeAttendance: false };
        if (raw.trim()) {
          try {
            input = kapsoCreateTemplatesSchema.parse(JSON.parse(raw));
          } catch {
            throw apiError(400, "invalid_json");
          }
        }
        const { created, error } = await kapso.createTemplates(sender, {
          includeAttendance: input.includeAttendance,
        });
        const { templates } = await kapso.templates(sender);
        return c.json({ created, error, templates });
      })

      .post("/test", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const input = await parseBody(c, whatsappTestSchema);
        const business = await anyBusiness(c);
        const phone = normalizePhone(input.phone, businessCountry(business) ?? undefined);
        if (!phone) throw apiError(400, "validation_failed", { phone: "invalid_phone" });
        const sender = await resolveSenderForScope(businessId);
        if (!sender) throw apiError(409, "whatsapp_not_connected");
        const values = sampleValues(business, AUTOMATION_EVENTS.before, config.appUrl);
        const result = await kapso.sendTemplate(sender, {
          to: phone,
          template: input.template,
          language: input.language,
          variables: whatsappVariables(input.variables, values),
        });
        return c.json({ ok: result.ok, error: result.error, messageId: result.messageId });
      })

      .delete("/", async (c) => {
        assertWritable(c);
        const businessId = scopeId(c);
        const current = await kapso.findConnection(businessId);
        if (current) {
          await db
            .delete(whatsappKapsoConnections)
            .where(eq(whatsappKapsoConnections.id, current.id));
        }
        if (businessId === null) {
          // Removing the installation Kapso config reverts installation default back to Meta.
          await kapso.setInstallDefaultProvider("meta");
        }
        return c.json(await overview(businessId));
      })
  );
}
