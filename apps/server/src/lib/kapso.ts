import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  WHATSAPP_ATTENDANCE_BUTTONS,
  WHATSAPP_ATTENDANCE_TEMPLATE,
  WHATSAPP_LANGUAGES,
  WHATSAPP_TEMPLATES,
  type WhatsappLanguage,
  type WhatsappProvider,
  type WhatsappProviderOverride,
  whatsappAttendanceTemplateComponents,
  whatsappTemplateComponents,
  whatsappVariableNames,
} from "@openturnly/core";
import { and, desc, eq, exists, gt, inArray, isNull } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import {
  appointmentConfirmations,
  appointments,
  type WhatsappKapsoConnection,
  whatsappBusinessSettings,
  whatsappInstallSettings,
  whatsappKapsoConnections,
} from "../db/schema.ts";
import { decryptSecret, encryptSecret } from "./secrets.ts";
import type {
  WhatsappSend,
  WhatsappStatusUpdate,
  WhatsappTemplate,
  WhatsappVariable,
} from "./whatsapp.ts";
import { whatsappStatusUpdates } from "./whatsapp.ts";

const TIMEOUT_MS = 10_000;
const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131048, 131056, 133016]);

export type KapsoSender = {
  provider: "kapso";
  source: "own" | "default";
  connectionId: string;
  businessId: string | null;
  phoneNumberId: string;
  wabaId: string | null;
  apiKey: string;
};

export type KapsoDiscoveredNumber = {
  phoneNumberId: string;
  wabaId: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  status: string | null;
  qualityRating: string | null;
};

export type KapsoInteractiveReply = {
  phoneNumberId: string | null;
  from: string | null;
  inboundMessageId: string | null;
  contextMessageId: string | null;
  buttonId: string | null;
  buttonTitle: string | null;
};

export type KapsoPhoneCreated = {
  phoneNumberId: string;
  customerId: string | null;
  wabaId: string | null;
  displayPhoneNumber: string | null;
};

type ApiAnswer = {
  status: number | null;
  json: unknown;
  text: string;
  error: string | null;
  code: number | null;
};

const asRecord = (value: unknown) =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
const asList = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);
const asText = (value: unknown) => (typeof value === "string" ? value : null);
const digitsOnly = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");

function parseApiError(status: number, json: unknown): { error: string; code: number | null } {
  const root = asRecord(json);
  const nested = asRecord(root.error);
  const message =
    asText(nested.message) ??
    asText(root.message) ??
    asText(root.error) ??
    (Array.isArray(root.errors) ? asText(asRecord(root.errors[0]).detail ?? root.errors[0]) : null);
  return {
    error: (message ?? `HTTP ${status}`).slice(0, 300),
    code: typeof nested.code === "number" ? nested.code : null,
  };
}

/** Calls a fixed Kapso endpoint using X-API-Key. Never accepts user-supplied URLs. */
async function callKapso(
  baseUrl: string,
  apiKey: string,
  path: string,
  method: "GET" | "POST" = "GET",
  body?: unknown,
): Promise<ApiAnswer> {
  try {
    const res = await fetch(`${baseUrl}/${path.replace(/^\/+/, "")}`, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "x-api-key": apiKey,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Non-JSON response: status explains the failure.
    }
    if (res.ok) return { status: res.status, json, text, error: null, code: null };
    const parsed = parseApiError(res.status, json);
    return { status: res.status, json, text, error: parsed.error, code: parsed.code };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.name === "TimeoutError"
          ? "timeout"
          : ((error.cause as { code?: string; message?: string } | undefined)?.code ??
            (error.cause as { message?: string } | undefined)?.message ??
            error.message)
        : String(error);
    return { status: null, json: null, text: "", error: message.slice(0, 300), code: null };
  }
}

function readKapsoTemplate(raw: unknown): WhatsappTemplate {
  const template = asRecord(raw);
  const components = asList(template.components).map(asRecord);
  const body = asText(components.find((item) => item.type === "BODY")?.text) ?? "";
  const others = JSON.stringify(components.filter((item) => item.type !== "BODY"));
  return {
    name: asText(template.name) ?? "",
    language: asText(template.language) ?? "",
    status: asText(template.status) ?? "UNKNOWN",
    category: asText(template.category),
    body,
    variables: whatsappVariableNames(body),
    usable: !/\{\{\s*\w+\s*\}\}/.test(others) && !/"format":"(IMAGE|VIDEO|DOCUMENT)"/.test(others),
  };
}

function mapDiscoveredNumber(raw: unknown): KapsoDiscoveredNumber | null {
  const row = asRecord(raw);
  const phoneNumberId = asText(row.phone_number_id) ?? asText(row.id);
  if (!phoneNumberId) return null;
  return {
    phoneNumberId,
    wabaId: asText(row.business_account_id) ?? asText(row.waba_id),
    displayPhoneNumber: asText(row.display_phone_number) ?? asText(row.phone_number),
    verifiedName: asText(row.verified_name) ?? asText(row.display_name) ?? asText(row.name),
    status: asText(row.status),
    qualityRating: asText(row.quality_rating),
  };
}

export function newKapsoWebhookSecret() {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

/** Verifies Kapso's X-Webhook-Signature (HMAC-SHA256 hex of raw body). */
export function validKapsoSignature(
  secret: string,
  rawBody: string,
  header: string | undefined,
): boolean {
  if (!secret || !header) return false;
  const normalized = header
    .trim()
    .toLowerCase()
    .replace(/^sha256=/, "");
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"), "utf8");
  const given = Buffer.from(normalized, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Extracts verified delivery updates, interactive button replies, and phone-number lifecycle
 * events from Kapso webhook payloads (v2 single/batch envelopes or Meta-forwarded envelopes).
 */
export function kapsoWebhookEvents(payload: unknown, headerEvent?: string) {
  const root = asRecord(payload);
  const statusUpdates: WhatsappStatusUpdate[] = [];
  const interactiveReplies: KapsoInteractiveReply[] = [];
  const phoneNumberCreated: KapsoPhoneCreated[] = [];

  // Meta-forwarded format if configured in Kapso webhook settings.
  if (Array.isArray(root.entry)) {
    statusUpdates.push(...whatsappStatusUpdates(payload));
    interactiveReplies.push(...metaInteractiveReplies(payload));
    return { statusUpdates, interactiveReplies, phoneNumberCreated };
  }

  const items = root.batch === true && Array.isArray(root.data) ? root.data : [payload];
  for (const itemRaw of items) {
    const item = asRecord(itemRaw);
    const eventName = asText(item.event) ?? headerEvent ?? "";
    const data = item.data && typeof item.data === "object" ? asRecord(item.data) : item;
    const message = asRecord(data.message);
    const kapsoMeta = asRecord(message.kapso);
    const conversation = asRecord(data.conversation);
    const topPhoneId =
      asText(data.phone_number_id) ??
      asText(item.phone_number_id) ??
      asText(kapsoMeta.phone_number_id) ??
      asText(conversation.phone_number_id);

    if (
      eventName === "whatsapp.phone_number.created" ||
      (!message.id && data.phone_number_id && data.customer)
    ) {
      const phoneId = asText(data.phone_number_id);
      if (phoneId) {
        phoneNumberCreated.push({
          phoneNumberId: phoneId,
          customerId: asText(asRecord(data.customer).id),
          wabaId: asText(data.business_account_id),
          displayPhoneNumber: asText(data.display_phone_number),
        });
      }
      continue;
    }

    const messageId = asText(message.id);
    const direction = asText(kapsoMeta.direction);
    const kapsoStatus = asText(kapsoMeta.status);
    const statusesList = asList(kapsoMeta.statuses);

    // Outbound delivery statuses: either raw `statuses[]` or `message.kapso.status`.
    if (statusesList.length > 0 && messageId) {
      for (const statusRaw of statusesList) {
        const statusObj = asRecord(statusRaw);
        const state = asText(statusObj.status) ?? kapsoStatus;
        if (!state) continue;
        const [problem] = asList(statusObj.errors).map(asRecord);
        statusUpdates.push({
          phoneNumberId: topPhoneId,
          messageId: asText(statusObj.id) ?? messageId,
          status: state,
          callback: asText(statusObj.biz_opaque_callback_data),
          error: problem
            ? [problem.code, problem.title ?? problem.message]
                .filter(Boolean)
                .join(": ")
                .slice(0, 300)
            : null,
        });
      }
    } else if (
      messageId &&
      (direction === "outbound" ||
        eventName === "whatsapp.message.sent" ||
        eventName === "whatsapp.message.delivered" ||
        eventName === "whatsapp.message.read" ||
        eventName === "whatsapp.message.failed")
    ) {
      const mappedStatus =
        eventName === "whatsapp.message.delivered"
          ? "delivered"
          : eventName === "whatsapp.message.read"
            ? "read"
            : eventName === "whatsapp.message.failed"
              ? "failed"
              : eventName === "whatsapp.message.sent"
                ? "sent"
                : kapsoStatus;
      if (mappedStatus && ["sent", "delivered", "read", "failed"].includes(mappedStatus)) {
        const errObj = asRecord(kapsoMeta.error);
        const errorText =
          asText(kapsoMeta.error_message) ??
          asText(errObj.message) ??
          (mappedStatus === "failed" ? "delivery_failed" : null);
        statusUpdates.push({
          phoneNumberId: topPhoneId,
          messageId,
          status: mappedStatus,
          callback: null,
          error: errorText ? errorText.slice(0, 300) : null,
        });
      }
    }

    // Inbound messages / interactive button taps.
    if (
      direction === "inbound" ||
      eventName === "whatsapp.message.received" ||
      message.interactive !== undefined ||
      message.button !== undefined
    ) {
      const reply = extractInteractiveReply(message, conversation, topPhoneId);
      if (reply) interactiveReplies.push(reply);
    }
  }

  return { statusUpdates, interactiveReplies, phoneNumberCreated };
}

export function metaInteractiveReplies(payload: unknown) {
  const interactiveReplies: KapsoInteractiveReply[] = [];
  for (const entry of asList(asRecord(payload).entry)) {
    for (const change of asList(asRecord(entry).changes)) {
      const value = asRecord(asRecord(change).value);
      const phoneNumberId = asText(asRecord(value.metadata).phone_number_id);
      for (const msgRaw of asList(value.messages)) {
        const msg = asRecord(msgRaw);
        const reply = extractInteractiveReply(msg, null, phoneNumberId);
        if (reply) interactiveReplies.push(reply);
      }
    }
  }
  return interactiveReplies;
}

function extractInteractiveReply(
  message: Record<string, unknown>,
  conversation: Record<string, unknown> | null,
  phoneNumberId: string | null,
): KapsoInteractiveReply | null {
  const type = asText(message.type);
  const interactive = asRecord(message.interactive);
  const buttonReply = asRecord(interactive.button_reply);
  const button = asRecord(message.button);
  const kapsoMeta = asRecord(message.kapso);

  const isButton =
    (type === "interactive" && asText(interactive.type) === "button_reply") ||
    type === "button" ||
    Boolean(buttonReply.id || buttonReply.title || button.text || button.payload);

  if (!isButton) return null;

  const from =
    asText(message.from) ?? asText(conversation?.phone_number) ?? asText(kapsoMeta.phone_number);
  const context = asRecord(message.context);
  return {
    phoneNumberId,
    from: from ? digitsOnly(from) : null,
    inboundMessageId: asText(message.id),
    contextMessageId: asText(context.id) ?? asText(kapsoMeta.context_message_id),
    buttonId: asText(buttonReply.id) ?? asText(button.payload),
    buttonTitle: asText(buttonReply.title) ?? asText(button.text),
  };
}

const CONFIRM_TEXTS = new Set([
  "confirm",
  "confirmo",
  "confirmar",
  "confirmar asistencia",
  "confirm attendance",
  "si",
  "sí",
  "yes",
  "asistire",
  "asistiré",
]);

const DECLINE_TEXTS = new Set([
  "decline",
  "no",
  "no podre asistir",
  "no podré asistir",
  "cant attend",
  "can't attend",
  "no asistire",
  "no asistiré",
]);

function classifyAttendanceReply(
  buttonId: string | null,
  buttonTitle: string | null,
): { decision: "confirmed" | "declined"; token: string | null } | null {
  if (buttonId) {
    const tokenMatch = /^ot_att:(confirm|decline):([A-Za-z0-9_-]{8,64})$/.exec(buttonId.trim());
    if (tokenMatch) {
      return {
        decision: tokenMatch[1] === "confirm" ? "confirmed" : "declined",
        token: tokenMatch[2] ?? null,
      };
    }
    if (buttonId.trim().startsWith("ot_att:")) return null;
  }
  const candidates = [buttonId, buttonTitle]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase());
  for (const candidate of candidates) {
    if (CONFIRM_TEXTS.has(candidate)) return { decision: "confirmed", token: null };
    if (DECLINE_TEXTS.has(candidate)) return { decision: "declined", token: null };
  }
  return null;
}

export type Kapso = ReturnType<typeof createKapso>;

export function createKapso({ db, config }: { db: Db; config: Config }) {
  const readSecret = (stored: string | null) => {
    if (!stored) return null;
    try {
      return decryptSecret(config.secret, stored);
    } catch {
      return null;
    }
  };

  const findConnection = async (
    businessId: string | null,
  ): Promise<WhatsappKapsoConnection | null> => {
    const [row] = await db
      .select()
      .from(whatsappKapsoConnections)
      .where(
        businessId === null
          ? isNull(whatsappKapsoConnections.businessId)
          : eq(whatsappKapsoConnections.businessId, businessId),
      )
      .limit(1);
    return row ?? null;
  };

  const getInstallDefaultProvider = async (): Promise<WhatsappProvider> => {
    const [row] = await db.select().from(whatsappInstallSettings).limit(1);
    return row?.defaultProvider ?? "meta";
  };

  const setInstallDefaultProvider = async (defaultProvider: WhatsappProvider) => {
    const [existing] = await db.select().from(whatsappInstallSettings).limit(1);
    if (existing) {
      await db
        .update(whatsappInstallSettings)
        .set({ defaultProvider, updatedAt: new Date() })
        .where(eq(whatsappInstallSettings.id, existing.id));
    } else {
      await db.insert(whatsappInstallSettings).values({ defaultProvider });
    }
    return defaultProvider;
  };

  const getBusinessProviderOverride = async (
    businessId: string,
  ): Promise<WhatsappProviderOverride> => {
    const [row] = await db
      .select()
      .from(whatsappBusinessSettings)
      .where(eq(whatsappBusinessSettings.businessId, businessId))
      .limit(1);
    return row?.provider ?? "inherit";
  };

  const setBusinessProviderOverride = async (
    businessId: string,
    provider: WhatsappProviderOverride,
  ) => {
    await db
      .insert(whatsappBusinessSettings)
      .values({ businessId, provider, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: whatsappBusinessSettings.businessId,
        set: { provider, updatedAt: new Date() },
      });
    return provider;
  };

  const resolveEffectiveProvider = async (businessId: string) => {
    const [override, installDefault] = await Promise.all([
      getBusinessProviderOverride(businessId),
      getInstallDefaultProvider(),
    ]);
    const effective: WhatsappProvider = override === "inherit" ? installDefault : override;
    return { override, installDefault, effective };
  };

  /**
   * Resolves the Kapso sender for a business. If the business saved its own Kapso row,
   * only that row is used (never leaking or falling back to install Kapso). Otherwise uses
   * the install's connected Kapso row if available.
   */
  const senderForBusiness = async (businessId: string): Promise<KapsoSender | null> => {
    const own = await findConnection(businessId);
    if (own) {
      const apiKey = readSecret(own.encryptedApiKey);
      if (own.status === "connected" && own.phoneNumberId && apiKey) {
        return {
          provider: "kapso",
          source: "own",
          connectionId: own.id,
          businessId,
          phoneNumberId: own.phoneNumberId,
          wabaId: own.wabaId,
          apiKey,
        };
      }
      return null;
    }
    const install = await findConnection(null);
    const apiKey = readSecret(install?.encryptedApiKey ?? null);
    if (install?.status === "connected" && install.phoneNumberId && apiKey) {
      return {
        provider: "kapso",
        source: "default",
        connectionId: install.id,
        businessId: null,
        phoneNumberId: install.phoneNumberId,
        wabaId: install.wabaId,
        apiKey,
      };
    }
    return null;
  };

  const installSender = async (): Promise<KapsoSender | null> => {
    const install = await findConnection(null);
    const apiKey = readSecret(install?.encryptedApiKey ?? null);
    if (install?.status === "connected" && install.phoneNumberId && apiKey) {
      return {
        provider: "kapso",
        source: "own",
        connectionId: install.id,
        businessId: null,
        phoneNumberId: install.phoneNumberId,
        wabaId: install.wabaId,
        apiKey,
      };
    }
    return null;
  };

  return {
    readSecret,
    findConnection,
    getInstallDefaultProvider,
    setInstallDefaultProvider,
    getBusinessProviderOverride,
    setBusinessProviderOverride,
    resolveEffectiveProvider,
    senderForBusiness,
    installSender,

    async listPhoneNumbers(apiKey: string) {
      const answer = await callKapso(
        config.kapsoPlatformApiUrl,
        apiKey,
        "whatsapp/phone_numbers?per_page=50",
        "GET",
      );
      if (answer.error) return { ok: false as const, error: answer.error, numbers: [] };
      const root = asRecord(answer.json);
      const rawList = Array.isArray(root.data)
        ? root.data
        : Array.isArray(root.phone_numbers)
          ? root.phone_numbers
          : root.data && typeof root.data === "object"
            ? [root.data]
            : [];
      const numbers = rawList
        .map(mapDiscoveredNumber)
        .filter((item): item is KapsoDiscoveredNumber => item !== null);
      return { ok: true as const, error: null, numbers };
    },

    async verifyNumber(apiKey: string, phoneNumberId: string) {
      const answer = await callKapso(
        config.kapsoPlatformApiUrl,
        apiKey,
        `whatsapp/phone_numbers?phone_number_id=${encodeURIComponent(phoneNumberId)}`,
        "GET",
      );
      if (answer.error) return { ok: false as const, error: answer.error };
      const root = asRecord(answer.json);
      const rawList = Array.isArray(root.data)
        ? root.data
        : Array.isArray(root.phone_numbers)
          ? root.phone_numbers
          : root.data && typeof root.data === "object"
            ? [root.data]
            : [];
      const matched =
        rawList.map(mapDiscoveredNumber).find((item) => item?.phoneNumberId === phoneNumberId) ??
        null;
      if (!matched) return { ok: false as const, error: "kapso_phone_not_found" };
      if (
        matched.status &&
        ["DISCONNECTED", "DELETED", "ERROR"].includes(matched.status.toUpperCase())
      ) {
        return { ok: false as const, error: `kapso_status_${matched.status.toLowerCase()}` };
      }
      return {
        ok: true as const,
        phoneNumber: matched.displayPhoneNumber,
        displayName: matched.verifiedName,
        wabaId: matched.wabaId,
        qualityRating: matched.qualityRating,
      };
    },

    async createSetupLink({
      connection,
      apiKey,
      business,
      metaBillingMode,
      provisionPhoneNumber,
    }: {
      connection: WhatsappKapsoConnection;
      apiKey: string;
      business: { id: string; shortId: string; name: string } | null;
      metaBillingMode: "customer_managed" | "partner_managed";
      provisionPhoneNumber: boolean;
    }) {
      let customerId = connection.kapsoCustomerId;
      if (!customerId) {
        const created = await callKapso(config.kapsoPlatformApiUrl, apiKey, "customers", "POST", {
          customer: {
            name: business?.name ?? "OpenTurnly",
            external_customer_id: business
              ? `openturnly_business_${business.id}`
              : "openturnly_install",
          },
        });
        if (created.error) return { ok: false as const, error: created.error };
        const data = asRecord(asRecord(created.json).data ?? created.json);
        customerId = asText(data.id);
        if (!customerId) return { ok: false as const, error: "kapso_customer_missing" };
        await db
          .update(whatsappKapsoConnections)
          .set({ kapsoCustomerId: customerId, updatedAt: new Date() })
          .where(eq(whatsappKapsoConnections.id, connection.id));
      }

      const origin = new URL(config.appUrl).origin;
      const returnBase = business
        ? `${config.appUrl}/admin/${business.shortId}/settings?tab=whatsapp`
        : `${config.appUrl}/admin/channels`;
      const linkAnswer = await callKapso(
        config.kapsoPlatformApiUrl,
        apiKey,
        `customers/${encodeURIComponent(customerId)}/setup_links`,
        "POST",
        {
          setup_link: {
            success_redirect_url: `${returnBase}${returnBase.includes("?") ? "&" : "?"}kapso_setup=completed`,
            failure_redirect_url: `${returnBase}${returnBase.includes("?") ? "&" : "?"}kapso_setup=failed`,
            allowed_origins: [origin],
            meta_billing_mode: metaBillingMode,
            provision_phone_number: provisionPhoneNumber,
          },
        },
      );
      if (linkAnswer.error) return { ok: false as const, error: linkAnswer.error };
      const data = asRecord(asRecord(linkAnswer.json).data ?? linkAnswer.json);
      const setupLinkUrl = asText(data.url);
      const setupLinkId = asText(data.id);
      if (!setupLinkUrl) return { ok: false as const, error: "kapso_setup_link_missing" };
      await db
        .update(whatsappKapsoConnections)
        .set({ setupLinkId, setupLinkUrl, updatedAt: new Date() })
        .where(eq(whatsappKapsoConnections.id, connection.id));
      return { ok: true as const, setupLinkId, setupLinkUrl };
    },

    async registerWebhook(connection: WhatsappKapsoConnection, apiKey: string) {
      if (!connection.phoneNumberId) {
        return { ok: false as const, error: "kapso_phone_required" };
      }
      let secret = readSecret(connection.encryptedWebhookSecret);
      if (!secret) {
        secret = newKapsoWebhookSecret();
        await db
          .update(whatsappKapsoConnections)
          .set({
            encryptedWebhookSecret: encryptSecret(config.secret, secret),
            updatedAt: new Date(),
          })
          .where(eq(whatsappKapsoConnections.id, connection.id));
      }
      const webhookUrl = `${config.appUrl}/api/public/whatsapp/kapso/${connection.id}/webhook`;
      const answer = await callKapso(
        config.kapsoPlatformApiUrl,
        apiKey,
        `whatsapp/phone_numbers/${encodeURIComponent(connection.phoneNumberId)}/webhooks`,
        "POST",
        {
          whatsapp_webhook: {
            url: webhookUrl,
            secret_key: secret,
            events: [
              "whatsapp.message.received",
              "whatsapp.message.sent",
              "whatsapp.message.delivered",
              "whatsapp.message.read",
              "whatsapp.message.failed",
            ],
            active: true,
          },
        },
      );
      if (answer.error) return { ok: false as const, error: answer.error };
      await db
        .update(whatsappKapsoConnections)
        .set({ webhookRegisteredAt: new Date(), updatedAt: new Date() })
        .where(eq(whatsappKapsoConnections.id, connection.id));
      return { ok: true as const, webhookUrl };
    },

    async sendTemplate(
      sender: KapsoSender,
      message: {
        to: string;
        template: string;
        language: string;
        variables: readonly WhatsappVariable[];
        callback?: string;
      },
    ): Promise<WhatsappSend> {
      const startedAt = performance.now();
      const tag = config.whatsappCallbackTag;
      const answer = await callKapso(
        config.kapsoWhatsappApiUrl,
        sender.apiKey,
        `${encodeURIComponent(sender.phoneNumberId)}/messages`,
        "POST",
        {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: digitsOnly(message.to),
          type: "template",
          template: {
            name: message.template,
            language: { code: message.language },
            components:
              message.variables.length > 0
                ? [
                    {
                      type: "body",
                      parameters: message.variables.map(({ name, text }) => ({
                        type: "text",
                        ...(/^\d+$/.test(name) ? {} : { parameter_name: name }),
                        text,
                      })),
                    },
                  ]
                : [],
          },
          ...(message.callback
            ? { biz_opaque_callback_data: tag ? `${tag}:${message.callback}` : message.callback }
            : {}),
        },
      );
      const [first] = asList(asRecord(answer.json).messages);
      return {
        ok: answer.error === null,
        status: answer.status,
        error: answer.error,
        durationMs: Math.round(performance.now() - startedAt),
        response: answer.text.slice(0, 2_000),
        messageId: asText(asRecord(first).id),
        retry:
          answer.error !== null &&
          (answer.status === null ||
            answer.status >= 500 ||
            answer.status === 429 ||
            RATE_LIMIT_CODES.has(answer.code ?? 0)),
      };
    },

    async sendInteractiveButtons(
      sender: KapsoSender,
      message: {
        to: string;
        body: string;
        buttons: readonly { id: string; title: string }[];
      },
    ): Promise<WhatsappSend> {
      const startedAt = performance.now();
      const answer = await callKapso(
        config.kapsoWhatsappApiUrl,
        sender.apiKey,
        `${encodeURIComponent(sender.phoneNumberId)}/messages`,
        "POST",
        {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: digitsOnly(message.to),
          type: "interactive",
          interactive: {
            type: "button",
            body: { text: message.body },
            action: {
              buttons: message.buttons.slice(0, 3).map((button) => ({
                type: "reply",
                reply: { id: button.id, title: button.title.slice(0, 20) },
              })),
            },
          },
        },
      );
      const [first] = asList(asRecord(answer.json).messages);
      return {
        ok: answer.error === null,
        status: answer.status,
        error: answer.error,
        durationMs: Math.round(performance.now() - startedAt),
        response: answer.text.slice(0, 2_000),
        messageId: asText(asRecord(first).id),
        retry:
          answer.error !== null &&
          (answer.status === null ||
            answer.status >= 500 ||
            answer.status === 429 ||
            RATE_LIMIT_CODES.has(answer.code ?? 0)),
      };
    },

    async templates(sender: KapsoSender) {
      if (!sender.wabaId) return { templates: [], error: "whatsapp_account_missing" };
      const answer = await callKapso(
        config.kapsoWhatsappApiUrl,
        sender.apiKey,
        `${encodeURIComponent(sender.wabaId)}/message_templates?fields=name,language,status,category,components&limit=200`,
        "GET",
      );
      if (answer.error) return { templates: [], error: answer.error };
      const templates = asList(asRecord(answer.json).data).map(readKapsoTemplate);
      return { templates, error: null };
    },

    async createTemplates(sender: KapsoSender, { includeAttendance = false } = {}) {
      if (!sender.wabaId) return { created: 0, error: "whatsapp_account_missing" };
      const existing = await this.templates(sender);
      if (existing.error) return { created: 0, error: existing.error };
      const have = new Set(existing.templates.map((item) => `${item.name}:${item.language}`));
      let created = 0;

      const definitions = includeAttendance
        ? [...WHATSAPP_TEMPLATES, WHATSAPP_ATTENDANCE_TEMPLATE]
        : WHATSAPP_TEMPLATES;

      for (const template of definitions) {
        for (const language of WHATSAPP_LANGUAGES) {
          if (have.has(`${template.name}:${language}`)) continue;
          const components =
            template.name === WHATSAPP_ATTENDANCE_TEMPLATE.name
              ? whatsappAttendanceTemplateComponents(language as WhatsappLanguage)
              : whatsappTemplateComponents(template, language);
          const answer = await callKapso(
            config.kapsoWhatsappApiUrl,
            sender.apiKey,
            `${encodeURIComponent(sender.wabaId)}/message_templates`,
            "POST",
            {
              name: template.name,
              language,
              category: "UTILITY",
              parameter_format: "named",
              components,
            },
          );
          if (answer.error) return { created, error: answer.error };
          created += 1;
        }
      }
      return { created, error: null };
    },

    /** Creates a secure pending attendance confirmation correlation record. */
    async createPendingConfirmation({
      businessId,
      appointmentId,
      deliveryId = null,
      provider,
      phoneNumberId,
      customerPhone,
      expiresAt,
      outboundMessageId = null,
    }: {
      businessId: string;
      appointmentId: string;
      deliveryId?: string | null;
      provider: WhatsappProvider;
      phoneNumberId: string;
      customerPhone: string;
      expiresAt: Date;
      outboundMessageId?: string | null;
    }) {
      const token = randomBytes(12).toString("base64url");
      const [created] = await db
        .insert(appointmentConfirmations)
        .values({
          businessId,
          appointmentId,
          deliveryId,
          provider,
          phoneNumberId,
          customerPhone: digitsOnly(customerPhone),
          outboundMessageId,
          token,
          status: "pending",
          expiresAt,
        })
        .returning();
      return created;
    },

    async attachOutboundMessageId(confirmationId: string, outboundMessageId: string) {
      await db
        .update(appointmentConfirmations)
        .set({ outboundMessageId, updatedAt: new Date() })
        .where(eq(appointmentConfirmations.id, confirmationId));
    },

    /**
     * Correlates inbound WhatsApp interactive replies strictly by webhook signature (caller),
     * phone_number_id, optional businessId, normalized customer phone, and either the
     * unguessable button token or the original outboundMessageId (context.id). Never mutates
     * `appointments.status` destructively.
     */
    async processInteractiveConfirmations(
      connection: { provider: WhatsappProvider; businessId: string | null; phoneNumberId: string },
      replies: KapsoInteractiveReply[],
      now = Date.now(),
    ) {
      let updated = 0;
      for (const reply of replies) {
        if (connection.provider === "meta" && !reply.phoneNumberId) continue;
        if (reply.phoneNumberId && reply.phoneNumberId !== connection.phoneNumberId) continue;
        if (!reply.from) continue;
        const parsed = classifyAttendanceReply(reply.buttonId, reply.buttonTitle);
        if (!parsed) continue;

        if (!parsed.token && !reply.contextMessageId) continue;

        // Shared numbers can serve multiple businesses. Never guess between ambiguous replies.
        const matches = await db
          .select({ id: appointmentConfirmations.id })
          .from(appointmentConfirmations)
          .where(
            and(
              eq(appointmentConfirmations.provider, connection.provider),
              eq(appointmentConfirmations.phoneNumberId, connection.phoneNumberId),
              eq(appointmentConfirmations.customerPhone, reply.from),
              connection.businessId
                ? eq(appointmentConfirmations.businessId, connection.businessId)
                : undefined,
              parsed.token ? eq(appointmentConfirmations.token, parsed.token) : undefined,
              reply.contextMessageId
                ? eq(appointmentConfirmations.outboundMessageId, reply.contextMessageId)
                : undefined,
            ),
          )
          .limit(2);
        const [match] = matches;
        if (!match || matches.length !== 1) continue;

        const changed = await db
          .update(appointmentConfirmations)
          .set({
            status: parsed.decision,
            responseButtonId: reply.buttonId,
            responseTitle: reply.buttonTitle,
            inboundMessageId: reply.inboundMessageId,
            respondedAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(appointmentConfirmations.id, match.id),
              eq(appointmentConfirmations.status, "pending"),
              gt(appointmentConfirmations.expiresAt, new Date(now)),
              exists(
                db
                  .select({ id: appointments.id })
                  .from(appointments)
                  .where(
                    and(
                      eq(appointments.id, appointmentConfirmations.appointmentId),
                      eq(appointments.businessId, appointmentConfirmations.businessId),
                      eq(appointments.status, "confirmed"),
                    ),
                  ),
              ),
            ),
          )
          .returning({ id: appointmentConfirmations.id });
        updated += changed.length;
      }
      return updated;
    },

    /** Latest attendance confirmation per appointment, scoped strictly to one business. */
    async latestConfirmations(businessId: string, appointmentIds: string[]) {
      if (appointmentIds.length === 0) return new Map();
      const rows = await db
        .select({
          appointmentId: appointmentConfirmations.appointmentId,
          status: appointmentConfirmations.status,
          respondedAt: appointmentConfirmations.respondedAt,
          responseTitle: appointmentConfirmations.responseTitle,
          createdAt: appointmentConfirmations.createdAt,
        })
        .from(appointmentConfirmations)
        .where(
          and(
            eq(appointmentConfirmations.businessId, businessId),
            inArray(appointmentConfirmations.appointmentId, appointmentIds),
          ),
        )
        .orderBy(desc(appointmentConfirmations.createdAt));
      const map = new Map<
        string,
        {
          status: "pending" | "confirmed" | "declined";
          respondedAt: Date | null;
          responseTitle: string | null;
        }
      >();
      for (const row of rows) {
        if (!map.has(row.appointmentId)) {
          map.set(row.appointmentId, {
            status: row.status,
            respondedAt: row.respondedAt,
            responseTitle: row.responseTitle,
          });
        }
      }
      return map;
    },
  };
}

export function attendanceButtonLabels(locale: string) {
  return WHATSAPP_ATTENDANCE_BUTTONS[locale === "en" ? "en" : "es"];
}
