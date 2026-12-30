/**
 * Paying for an appointment on the booking page: the rules the server and the page share.
 * The money goes straight to the business's own account; the install never holds it.
 */
import { fromMinorUnits } from "./money.ts";

/** What a service asks for online: nothing, a choice, part of the price, or all of it. */
export const SERVICE_PAYMENT_MODES = ["none", "optional", "deposit", "full"] as const;
export type ServicePaymentMode = (typeof SERVICE_PAYMENT_MODES)[number];

/** The currency each Mercado Pago country works in, by its `site_id`. */
export const MERCADOPAGO_SITE_CURRENCIES: Record<string, string> = {
  MCO: "COP",
  MLA: "ARS",
  MLB: "BRL",
  MLC: "CLP",
  MLM: "MXN",
  MPE: "PEN",
  MLU: "UYU",
};

type ServicePayment = { paymentMode: ServicePaymentMode; depositAmount: number | null };

/**
 * What the customer pays to hold the appointment. `price` is what's left after any
 * discount; a deposit never asks for more than that.
 */
export function paymentDueNow(service: ServicePayment, price: number, payNow = false): number {
  if (service.paymentMode === "full") return price;
  if (service.paymentMode === "optional") return payNow ? price : 0;
  if (service.paymentMode === "deposit") return Math.min(service.depositAmount ?? 0, price);
  return 0;
}

/** Why these payment settings don't work for this price, or null when they do. */
export function servicePaymentProblem(
  service: ServicePayment,
  priceAmount: number | null,
): "price_required" | "deposit_required" | "deposit_too_high" | null {
  if (service.paymentMode === "none") return null;
  if (!priceAmount) return "price_required";
  if (service.paymentMode !== "deposit") return null;
  if (!service.depositAmount) return "deposit_required";
  return service.depositAmount > priceAmount ? "deposit_too_high" : null;
}

/**
 * Who can take the money. Each business connects the ones it wants, and the customer picks
 * when there's more than one. In order of preference: the first is what's chosen by default.
 */
export const PAYMENT_PROVIDERS = ["mercadopago", "wompi", "factus_pay"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/** The ones that only work in Colombia, in Colombian pesos. */
export const COLOMBIAN_PROVIDERS = ["wompi", "factus_pay"] as const;
export type ColombianProvider = (typeof COLOMBIAN_PROVIDERS)[number];

/** Factus Pay takes from 1,000 to 12,100,000 pesos in one payment. */
export const FACTUS_PAY_MIN = 1_000;
export const FACTUS_PAY_MAX = 12_100_000;

/** Whether a provider can charge exactly this amount (in minor units) in this currency. */
export function providerTakes(
  provider: PaymentProvider,
  amount: number,
  currency: string,
): boolean {
  if (!Number.isSafeInteger(amount) || amount <= 0) return false;
  if (provider === "mercadopago") return true;
  if (currency !== "COP") return false;
  if (provider === "wompi") return true;
  const pesos = fromMinorUnits(amount, currency);
  return pesos >= FACTUS_PAY_MIN && pesos <= FACTUS_PAY_MAX;
}

/**
 * Who charges this amount: the one the customer asked for, or the first that can. Null when
 * the one asked for isn't offered or can't, or when nobody can.
 */
export function choosePaymentProvider<Method extends { provider: PaymentProvider }>(
  methods: Method[],
  amount: number,
  currency: string,
  asked?: PaymentProvider,
): Method | null {
  return (
    methods.find(
      ({ provider }) =>
        (asked === undefined || provider === asked) && providerTakes(provider, amount, currency),
    ) ?? null
  );
}

/** How the business settled money that arrived for a time it no longer had. */
export const PAYMENT_RESOLUTIONS = ["refunded", "credited"] as const;
export type PaymentResolution = (typeof PAYMENT_RESOLUTIONS)[number];
