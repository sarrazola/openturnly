import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  type FactusPayAccountInput,
  fromMinorUnits,
  toMinorUnits,
  type WompiAccountInput,
} from "@openturnly/core";
import type { Config } from "../config.ts";
import type { OnlinePayment } from "../db/schema.ts";

/**
 * Talking to Wompi and Factus Pay. Both charge under a reference OpenTurnly chooses (the
 * payment's id), and both are asked how that reference stands: what a customer's browser or
 * a notification says is never taken as proof. See docs/colombian-payments.md.
 */

const REQUEST_TIMEOUT_MS = 15_000;
/** Both work in Colombian pesos only. */
const CURRENCY = "COP";

export type WompiCredentials = WompiAccountInput;
/** Factus Pay's token doesn't expire, but signing in again anywhere revokes it. */
export type FactusPayCredentials = Pick<FactusPayAccountInput, "email" | "password"> & {
  token?: string;
};

/** How a payment stands at its provider, once checked against what was asked for. */
export type Charge = {
  /**
   * "open": nobody has paid. "processing": the bank is deciding. "declined": the last try was
   * turned down. "paid": exactly what was asked. "mismatch": paid, but not what was asked.
   */
  state: "open" | "processing" | "declined" | "paid" | "mismatch";
  /** The provider's own id for it, or the reference when it has none. */
  id: string;
  /** With "mismatch": what came in, in minor units, if it can be told. */
  receivedAmount?: number | null;
};

/** What the customer needs to pay. */
export type Start = { checkoutUrl?: string; qrImage?: string; brebKey?: string };

export class GatewayError extends Error {
  readonly status: number;
  constructor(provider: string, status: number, body: string) {
    super(`${provider} ${status}: ${body.slice(0, 300)}`);
    this.status = status;
  }
}

/** Calls an API that speaks JSON. Throws a GatewayError when it answers with an error. */
async function requestJson<T>(provider: string, url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...init.headers },
    // Credentials go in these requests: they mustn't follow a redirect elsewhere.
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new GatewayError(provider, response.status, await response.text().catch(() => ""));
  }
  return (await response.json()) as T;
}

/** Compares two secrets without giving away how much of them matches. */
export function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// ---------------------------------------------------------------------------
// Wompi
// ---------------------------------------------------------------------------

type WompiTransaction = {
  id: string;
  reference: string;
  status: string;
  amount_in_cents: number;
  currency: string;
};

/** Wompi counts pesos in hundredths, whatever the business's currency does. */
const inCents = (amount: number) => Math.round(fromMinorUnits(amount, CURRENCY) * 100);

/** The signature that keeps the customer from changing what they're asked to pay. */
export function wompiIntegrity(
  input: { reference: string; amountInCents: number; expirationTime: string },
  secret: string,
): string {
  return sha256(
    `${input.reference}${input.amountInCents}${CURRENCY}${input.expirationTime}${secret}`,
  );
}

/**
 * Whether Wompi sent this event: the fields it lists, in its order, then the timestamp and
 * the account's events secret.
 */
export function wompiEventIsAuthentic(event: unknown, secret: string): boolean {
  const { data, signature, timestamp } = (event ?? {}) as {
    data?: unknown;
    signature?: { properties?: unknown; checksum?: unknown };
    timestamp?: unknown;
  };
  const { properties, checksum } = signature ?? {};
  if (!Array.isArray(properties) || properties.length === 0 || properties.length > 50) return false;
  if (typeof checksum !== "string" || typeof timestamp !== "number") return false;
  let signed = "";
  for (const path of properties) {
    let value: unknown = data;
    for (const key of String(path).split(".")) {
      if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return false;
      value = (value as Record<string, unknown>)[key];
    }
    signed += String(value);
  }
  return sameSecret(sha256(`${signed}${timestamp}${secret}`), checksum.toLowerCase());
}

export function createWompi(config: Config) {
  const apiUrl = (testMode: boolean) => (testMode ? config.wompiSandboxApiUrl : config.wompiApiUrl);
  const authorized = (credentials: WompiCredentials) => ({
    headers: { Authorization: `Bearer ${credentials.privateKey}` },
  });

  const search = async (credentials: WompiCredentials, testMode: boolean, reference: string) => {
    const { data } = await requestJson<{ data?: WompiTransaction[] }>(
      "wompi",
      `${apiUrl(testMode)}/transactions?reference=${encodeURIComponent(reference)}`,
      authorized(credentials),
    );
    if (!Array.isArray(data)) throw new Error("wompi: unexpected answer to a search");
    return data;
  };

  return {
    /** Checks the public and private keys and says whose account it is. */
    async verify(credentials: WompiCredentials, testMode: boolean) {
      const { data } = await requestJson<{ data?: { name?: string } }>(
        "wompi",
        `${apiUrl(testMode)}/merchants/${encodeURIComponent(credentials.publicKey)}`,
      );
      // Only the private key can search, so this tells whether it's right.
      await search(credentials, testMode, "openturnly-connection-check");
      return { accountName: data?.name ?? null };
    },

    /** Where to send the customer. Nothing is created at Wompi until they pay. */
    start(credentials: WompiCredentials, payment: OnlinePayment, returnUrl: string): Start {
      const amountInCents = inCents(payment.amount);
      const expirationTime = payment.expiresAt.toISOString();
      const url = new URL(config.wompiCheckoutUrl);
      url.search = new URLSearchParams({
        "public-key": credentials.publicKey,
        currency: CURRENCY,
        "amount-in-cents": String(amountInCents),
        reference: payment.id,
        "signature:integrity": wompiIntegrity(
          { reference: payment.id, amountInCents, expirationTime },
          credentials.integritySecret,
        ),
        "redirect-url": returnUrl,
        "expiration-time": expirationTime,
      }).toString();
      return { checkoutUrl: url.toString() };
    },

    /**
     * How the payment stands. One reference can have several transactions, because Wompi lets
     * the customer try again: an approved one counts above all, then one still being decided.
     * `transactionId` is one that's known of; it still has to be of this payment.
     */
    async read(
      credentials: WompiCredentials,
      testMode: boolean,
      payment: OnlinePayment,
      transactionId: string | null,
    ): Promise<Charge> {
      const found: WompiTransaction[] = [];
      let failure: unknown = null;
      if (transactionId) {
        await requestJson<{ data?: WompiTransaction }>(
          "wompi",
          `${apiUrl(testMode)}/transactions/${encodeURIComponent(transactionId)}`,
          authorized(credentials),
        ).then(
          ({ data }) => data && found.push(data),
          (error) => {
            // An id that doesn't exist says nothing about the payment.
            if (!(error instanceof GatewayError && error.status === 404)) failure = error;
          },
        );
      }
      const theirs = () => found.filter(({ reference }) => reference === payment.id);
      if (!theirs().some(({ status }) => status === "APPROVED")) {
        await search(credentials, testMode, payment.id).then(
          (transactions) => found.push(...transactions),
          (error) => {
            failure = error;
          },
        );
      }
      const transactions = theirs();
      const approved = transactions.filter(({ status }) => status === "APPROVED");
      const exact = approved.find(
        (transaction) =>
          transaction.currency === CURRENCY &&
          transaction.amount_in_cents === inCents(payment.amount),
      );
      if (exact && payment.currency === CURRENCY) return { state: "paid", id: exact.id };
      // Without an approval in sight, a failed read could be hiding one.
      if (failure && approved.length === 0) throw failure;
      const [other] = approved;
      if (other) {
        return {
          state: "mismatch",
          id: other.id,
          receivedAmount:
            other.currency === CURRENCY && Number.isFinite(other.amount_in_cents)
              ? toMinorUnits(other.amount_in_cents / 100, CURRENCY)
              : null,
        };
      }
      const pending = transactions.find(({ status }) => status === "PENDING");
      if (pending) return { state: "processing", id: pending.id };
      const last = transactions.at(0);
      return last ? { state: "declined", id: last.id } : { state: "open", id: payment.id };
    },
  };
}

// ---------------------------------------------------------------------------
// Factus Pay
// ---------------------------------------------------------------------------

type Collection = {
  reference_code: string;
  amount: number | string;
  status: string;
  breb_key?: string | null;
  qr?: string | null;
};

const PNG_DATA_URI = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_QR_LENGTH = 500_000;

/**
 * The key Factus Pay has to send with its notifications: made up by OpenTurnly for each
 * account from the install's SECRET, so there's nothing else to store.
 */
export function factusPayWebhookKey(config: Config, accountId: string): string {
  return createHmac("sha256", config.secret)
    .update(`factus-pay-webhook:${accountId}`)
    .digest("base64url");
}

export function createFactusPay(
  config: Config,
  store: {
    /** The account's credentials as they are now. */
    load: (accountId: string) => Promise<FactusPayCredentials | null>;
    save: (accountId: string, credentials: FactusPayCredentials) => Promise<void>;
  },
) {
  const apiUrl = (testMode: boolean) =>
    testMode ? config.factusPaySandboxApiUrl : config.factusPayApiUrl;

  const signIn = async (credentials: FactusPayCredentials, testMode: boolean) => {
    const { token } = await requestJson<{ token?: string }>(
      "factus pay",
      `${apiUrl(testMode)}/auth`,
      {
        method: "POST",
        body: JSON.stringify({ email: credentials.email, password: credentials.password }),
      },
    );
    if (!token) throw new Error("factus pay: no token in the answer");
    return token;
  };

  /**
   * Each sign-in revokes the token before it, so requests that find theirs revoked at the
   * same time have to share one new token instead of revoking each other's.
   */
  const renewing = new Map<string, Promise<string>>();
  const renew = (account: { id: string; testMode: boolean }, stale: string | undefined) => {
    const current = renewing.get(account.id);
    if (current) return current;
    const next = (async () => {
      const credentials = await store.load(account.id);
      if (!credentials) throw new Error("factus pay: no credentials");
      // Someone else, maybe another process, renewed it already.
      if (credentials.token && credentials.token !== stale) return credentials.token;
      const token = await signIn(credentials, account.testMode);
      await store.save(account.id, { ...credentials, token });
      return token;
    })().finally(() => renewing.delete(account.id));
    renewing.set(account.id, next);
    return next;
  };

  const request = async (
    account: { id: string; testMode: boolean },
    path: string,
    init: RequestInit = {},
  ): Promise<Collection | null> => {
    const send = async (token: string) =>
      (
        await requestJson<{ data?: Collection | null }>(
          "factus pay",
          `${apiUrl(account.testMode)}${path}`,
          { ...init, headers: { Authorization: `Bearer ${token}` } },
        )
      ).data ?? null;
    const known = (await store.load(account.id))?.token;
    const token = known ?? (await renew(account, undefined));
    try {
      return await send(token);
    } catch (error) {
      if (!(error instanceof GatewayError && error.status === 401)) throw error;
      return send(await renew(account, token));
    }
  };

  return {
    signIn,

    /** Creates the QR and the Bre-B key, good for this amount until the hold ends. */
    async start(
      account: { id: string; testMode: boolean },
      payment: OnlinePayment,
      seconds: number,
    ): Promise<Start> {
      const amount = fromMinorUnits(payment.amount, CURRENCY);
      const collection = await request(account, "/v1/collections", {
        method: "POST",
        body: JSON.stringify({ reference_code: payment.id, amount, expiration: seconds }),
      });
      if (
        collection?.reference_code !== payment.id ||
        Number(collection.amount) !== amount ||
        !collection.qr ||
        collection.qr.length > MAX_QR_LENGTH ||
        !PNG_DATA_URI.test(collection.qr)
      ) {
        throw new Error("factus pay: the collection isn't the one asked for");
      }
      // Sandbox can return a ready QR without a Bre-B key.
      return {
        qrImage: collection.qr,
        ...(collection.breb_key ? { brebKey: collection.breb_key } : {}),
      };
    },

    /** How the payment stands. Factus Pay works in pesos only and doesn't say a currency. */
    async read(
      account: { id: string; testMode: boolean },
      payment: OnlinePayment,
    ): Promise<Charge> {
      const collection = await request(
        account,
        `/v1/collections/${encodeURIComponent(payment.id)}`,
      ).catch((error) => {
        if (error instanceof GatewayError && error.status === 404) return null;
        throw error;
      });
      const id = payment.id;
      if (!collection) return { state: "open", id };
      if (collection.reference_code !== id) {
        throw new Error("factus pay: answered with another collection");
      }
      if (collection.status === "failed") return { state: "declined", id };
      if (collection.status !== "paid") return { state: "open", id };
      const received = Number(collection.amount);
      if (
        payment.currency === CURRENCY &&
        received === fromMinorUnits(payment.amount, payment.currency)
      ) {
        return { state: "paid", id };
      }
      return {
        state: "mismatch",
        id,
        receivedAmount: Number.isFinite(received) ? toMinorUnits(received, CURRENCY) : null,
      };
    },
  };
}
