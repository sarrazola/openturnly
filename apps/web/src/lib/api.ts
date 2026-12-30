import type {
  ApiKeyKind,
  AutomationAction,
  AutomationTrigger,
  BookingAnswer,
  BookingForm,
  ColombianProvider,
  CommissionType,
  EventDetails,
  FormDefinition,
  Gender,
  GiftCardKind,
  MoneyMethod,
  PageTheme,
  PaymentProvider,
  PaymentResolution,
  ProductAttributeKind,
  ProductUnit,
  SaleItemKind,
  SalePaymentMethod,
  ServiceAssignment,
  ServiceMode,
  ServicePaymentMode,
  StockMovementKind,
} from "@openturnly/core";

/** Error returned by the OpenTurnly API or by Better Auth, normalized to a lowercase code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(status: number, code: string, fields: Record<string, string> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
};

export async function api<T>(path: string, { method = "GET", body, headers }: RequestOptions = {}) {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network");
  }
  if (res.status === 204) return undefined as T;

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // OpenTurnly: { error: { code, fields } }. Better Auth: { code: "INVALID_EMAIL_OR_PASSWORD" }.
    const code = String(data?.error?.code ?? data?.code ?? "unknown_error").toLowerCase();
    throw new ApiError(res.status, code, data?.error?.fields);
  }
  return data as T;
}

export type User = { id: string; name: string; email: string; role: "owner" | "member" };

/** How the signed-in user works in a business. */
export type BusinessAccess = {
  role: "owner" | "admin" | "professional";
  /**
   * The professional they are: for professionals, the only agenda they see; for owners and
   * admins who take appointments too, which one is theirs.
   */
  resourceId: string | null;
};

export type Business = {
  id: string;
  /** What admin URLs use instead of the id: /admin/<shortId>. */
  shortId: string;
  slug: string;
  name: string;
  description: string | null;
  timezone: string;
  currency: string;
  locale: "es" | "en";
  phone: string | null;
  email: string | null;
  address: string | null;
  slotIntervalMin: number;
  minNoticeMin: number;
  maxAdvanceDays: number;
  /** Of the free times, how many the booking page hides (percent) to look busier. */
  hiddenSlotsPercent: number;
  /** Most appointments a day per professional on the booking page; null: no limit. */
  maxDailyAppointments: number | null;
  /** Follows the time zone: holidays and the default phone country come from it. */
  country: string | null;
  /** The logo uploaded in Settings → Booking page, or null. */
  logoUrl: string | null;
  closedOnHolidays: boolean;
  /** Customers can change or cancel (through an AI agent) up to this many minutes before; null: never. */
  customerChangeNoticeMin: number | null;
  /** Booking page colours, "#rrggbb"; null is the default look. */
  brandColor: string | null;
  pageTheme: PageTheme;
  bookingForm: BookingForm;
  /** What the events in people's calendars leave out or call by another name. */
  eventDetails: EventDetails;
  waitingListEnabled: boolean;
  menuEnabled: boolean;
  membershipsEnabled: boolean;
  onlineTipsEnabled: boolean;
  /** Made-up data to try OpenTurnly with (see "Try a sample"). */
  sample: boolean;
  access: BusinessAccess;
  createdAt: string;
};

export type HolidaySettings = {
  /** The country of the business's time zone; null for zones like UTC. */
  country: string | null;
  closedOnHolidays: boolean;
  holidays: { date: string; name: string; closed: boolean }[];
};

/** "no_show": the customer didn't come; it frees the time it had. */
export type AppointmentStatus = "confirmed" | "cancelled" | "no_show" | "pending_payment";

export type Service = {
  id: string;
  name: string;
  description: string | null;
  /** Groups the booking page's menu; null: no group. */
  category: string | null;
  durationMin: number;
  priceAmount: number | null;
  /** What the booking page asks for online; always "none" until payments are connected. */
  paymentMode: ServicePaymentMode;
  /** With `paymentMode` "deposit": how much. */
  depositAmount: number | null;
  /** In person, or on a video call made by the professional's connected calendar. */
  mode: ServiceMode;
  /** Minutes the professional keeps free before and after it. */
  bufferBeforeMin: number;
  bufferAfterMin: number;
  /** Who gets a booking made with anyone, and with "priority", in which order. */
  assignment: ServiceAssignment;
  assignmentOrder: string[];
  /** On the main booking page; otherwise only through the booking links that offer it. */
  listed: boolean;
  active: boolean;
  /** Locations that offer it. */
  locationIds: string[];
};

export type Professional = {
  id: string;
  name: string;
  active: boolean;
  serviceIds: string[];
  /** Locations they work at. */
  locationIds: string[];
  hasOwnHours: boolean;
  /** Their photo for the booking page, or null (their initials show). */
  photoUrl: string | null;
  /** Percent of the services and products they sell that is theirs. */
  serviceCommission: number;
  productCommission: number;
  /** Most appointments a day on the booking page; null: the business's limit. */
  maxDailyAppointments: number | null;
  /** Who signs in as them (an account of the team, below); null for nobody. */
  linkedUserId: string | null;
};

/** Someone who can sign in to the business. */
export type TeamAccount = {
  userId: string;
  name: string;
  email: string;
  role: BusinessAccess["role"];
};

/** A place the business works from, with what it offers and who works there. */
export type Location = {
  googleReviewUrl?: string | null;
  surveyAlertAt?: number | null;
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  active: boolean;
  serviceIds: string[];
  resourceIds: string[];
  /** Appointments booked there: a location with history can't be deleted. */
  appointmentCount: number;
};

export type WeeklyRange = { weekday: number; start: string; end: string };

/** Closed from `date` to `endDate`, both included. */
export type Closure = {
  id: string;
  date: string;
  endDate: string;
  /** One location; null with no professional closes every location. */
  locationId: string | null;
  resourceId: string | null;
  note: string | null;
};

/** Part of a day without bookings: a professional's, or with none, everyone's. */
export type TimeBlock = {
  id: string;
  resourceId: string | null;
  resourceName: string | null;
  startsAt: string;
  endsAt: string;
  reason: string | null;
};

/** Hours someone has taken in their own Google calendar: when, never what. */
export type OutsideBusy = {
  /** `null` in a business without professionals. */
  resourceId: string | null;
  resourceName: string | null;
  startsAt: string;
  endsAt: string;
};

/** Booking page, the business's own people, or an AI agent through MCP. */
export type AppointmentSource = "online" | "admin" | "agent";

export type Appointment = {
  id: string;
  code: string;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  locationId: string | null;
  locationName: string | null;
  serviceId: string | null;
  serviceName: string;
  resourceId: string | null;
  resourceName: string | null;
  priceAmount: number | null;
  source: AppointmentSource;
  /** For agent bookings: the name of the access key used. */
  sourceLabel: string | null;
  mode: ServiceMode;
  /** An online appointment's video call, once the professional's calendar made it. */
  meetingUrl: string | null;
  /** The booking link it came through (its name when booked); null: the main page or the team. */
  bookingLinkName: string | null;
  createdAt: string;
  cancelledAt: string | null;
  answers: BookingAnswer[];
  /** Taken off by the discount code used to book it (`giftCode`). */
  discountAmount: number;
  giftCode: string | null;
  /** The sale that charged it, if it was charged. */
  sale: { id: string; number: number } | null;
  /** Deposits left for it and not used yet. */
  depositAmount: number;
  /** Latest WhatsApp interactive attendance confirmation, if requested. */
  attendanceConfirmation?: {
    status: "pending" | "confirmed" | "declined";
    respondedAt: string | null;
    responseTitle: string | null;
  } | null;
  customer: {
    id: string;
    shortId: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
  };
};

export type PublicBusiness = Pick<
  Business,
  | "name"
  | "slug"
  | "description"
  | "timezone"
  | "currency"
  | "locale"
  | "phone"
  | "email"
  | "address"
  | "maxAdvanceDays"
  | "brandColor"
  | "pageTheme"
  | "bookingForm"
> & {
  onlineTipsEnabled?: boolean;
  /** Country of the business, for the default calling code of the phone input. */
  country: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
};

export type PublicCatalog = {
  menuPublished?: boolean;
  /** Services whose form is filled in while booking, by service id. */
  serviceForms?: Record<string, { version: number; definition: FormDefinition }>;
  business: PublicBusiness;
  /** The booking link the page was opened through; null for the main page. */
  link: { slug: string; name: string; description: string | null } | null;
  services: Omit<Service, "active" | "locationIds">[];
  professionals: { id: string; name: string; photoUrl: string | null; serviceIds: string[] }[];
  /** Locations taking bookings, with what each offers and who works there. */
  locations: PublicLocation[];
  /** Who the customer can pay with online, the default one first. */
  paymentMethods: { provider: PaymentProvider; testMode: boolean }[];
};

export type PublicLocation = {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  serviceIds: string[];
  professionalIds: string[];
};

export type BookedAppointment = {
  onlineTip?: number;
  id: string;
  /** Short code the customer can quote, e.g. "K7Q4XM". */
  code: string;
  status: AppointmentStatus;
  date: string;
  time: string;
  startsAt: string;
  endsAt: string;
  serviceName: string;
  resourceName: string | null;
  priceAmount: number | null;
  discountAmount: number;
  currency: string;
  location: { name: string; address: string | null };
  mode: ServiceMode;
  /** An online appointment's video call; null until it's made. */
  meetingUrl: string | null;
  /** Online, booked from another time zone: the customer's. Null: the business's. */
  customerTimeZone: string | null;
  /** The private link to a form still to fill in, sent with the confirmation. */
  formToken?: string;
};

/** Another way into the business's agenda: `/<business>/<slug>`, with its own services. */
export type BookingLink = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  serviceIds: string[];
  active: boolean;
  createdAt: string;
};

/** The signed-in person's connected calendar, and which businesses go to it. */
export type CalendarOverview = {
  /** Whether this install can connect calendars at all. */
  available: boolean;
  /** Where appointments go once connected: a calendar per business, or the main one. */
  access: "separate" | "primary";
  connection: {
    provider: "google";
    /** What this person granted; less than `access` until they connect again. */
    access: "separate" | "primary";
    email: string | null;
    /** "disconnected": Google stopped accepting the access; it takes connecting again. */
    status: "connected" | "disconnected";
    connectedAt: string;
  } | null;
  businesses: {
    id: string;
    name: string;
    role: BusinessAccess["role"];
    enabled: boolean;
    /** Owners and admins: whose appointments; null: everyone's. */
    resourceIds: string[] | null;
    /** The professional they are there; their own appointments always go. */
    ownResourceId: string | null;
    /** With the main calendar: whether its busy hours aren't offered. */
    blocksTimes: boolean;
    /** Appointments Google hasn't taken yet. */
    failing: number;
    /** Owners and admins: who they can choose from. `taken`: that's someone else. */
    professionals: { id: string; name: string; taken: boolean }[];
  }[];
};

/** What booking returns: `payment` is set when the customer has to pay to confirm it. */
export type BookingResult = {
  appointment: BookedAppointment;
  payment: { id: string; checkoutUrl: string | null; amount: number } | null;
};

/** How a payment stands, for the page waiting for it. */
export type PaymentState = {
  payment: {
    id: string;
    status:
      | "pending"
      | "paid"
      | "failed"
      | "cancelled"
      | "abandoned"
      | "refunding"
      | "refunded"
      | "unresolved"
      | "resolved";
    amount: number;
    currency: string;
    expiresAt: string;
    /** To go back to paying, while it can still be paid. */
    checkoutUrl: string | null;
    provider: PaymentProvider;
    /** With Factus Pay, what's paid from this page: a QR image and the key to copy instead. */
    qrImage: string | null;
    brebKey: string | null;
    /** The last try was turned down. */
    declined: boolean;
  };
  appointment: BookedAppointment | null;
};

/** Settings → Payments: the business's accounts, never their credentials. */
export type PaymentOverview = {
  connection: {
    accountId: string;
    accountName: string | null;
    siteId: string;
    /** A test account: no real money moves. */
    testMode: boolean;
    updatedAt: string;
  } | null;
  /** Where Mercado Pago can send its notifications. */
  webhookUrl: string;
  /** Payments that came too late to keep their time, sent back to the customer. */
  refunds: {
    id: string;
    amount: number;
    currency: string;
    status: "refunding" | "refunded";
    refundedAt: string | null;
    code: string | null;
    firstName: string | null;
    lastName: string | null;
  }[];
  /** Wompi and Factus Pay, once connected. */
  accounts: PaymentAccount[];
  /** Money that couldn't keep its appointment and the business has to decide about. */
  unresolved: UnresolvedPayment[];
};

export type PaymentAccount = {
  provider: ColombianProvider;
  accountId: string;
  accountName: string | null;
  testMode: boolean;
  /** Whether customers can choose it. */
  enabled: boolean;
  updatedAt: string;
  webhookUrl: string;
  /** Factus Pay: the key to set in its panel next to the address. */
  webhookKey: string | null;
};

export type UnresolvedPayment = {
  id: string;
  provider: PaymentProvider;
  reference: string;
  amount: number;
  currency: string;
  status: "unresolved" | "resolved";
  /** "late": its time was gone. "mismatch": it wasn't the amount asked for. */
  reason: "late" | "mismatch" | null;
  paidAt: string | null;
  resolution: PaymentResolution | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  resolvedByName: string | null;
  code: string | null;
  startsAt: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  email: string | null;
};

export type Sale = {
  id: string;
  /** 1, 2, 3… per business. */
  number: number;
  status: "paid" | "void";
  internal: boolean;
  locationId: string | null;
  locationName: string | null;
  subtotal: number;
  discountAmount: number;
  total: number;
  tipAmount: number;
  note: string | null;
  createdAt: string;
  voidedAt: string | null;
  soldByName: string | null;
  customer: {
    id: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    email: string | null;
  } | null;
  items: {
    id: string;
    kind: SaleItemKind;
    appointmentId: string | null;
    serviceId: string | null;
    giftCardId: string | null;
    productId: string | null;
    name: string;
    resourceId: string | null;
    resourceName: string | null;
    quantity: number;
    unitPrice: number;
    discountAmount: number;
    total: number;
    /** Products: the IVA their price included when sold, in percent. */
    taxRate: number | null;
  }[];
  tips: { id: string; resourceId: string | null; resourceName: string; amount: number }[];
  payments: {
    id: string;
    method: SalePaymentMethod;
    amount: number;
    depositId: string | null;
    giftCardId: string | null;
  }[];
};

/** Something the business sells or uses, with its stock at each location. */
export type Product = {
  id: string;
  name: string;
  sku: string | null;
  categoryId: string | null;
  brandId: string | null;
  /** How much it holds, in `unit`: 400 (ml); both or neither. */
  content: number | null;
  unit: ProductUnit | null;
  description: string | null;
  priceAmount: number;
  internalPriceAmount: number | null;
  costAmount: number | null;
  /** A percent, or for "fixed" an amount per unit in minor units; null: the seller's own. */
  commissionValue: number | null;
  commissionType: CommissionType;
  /** The price includes this IVA, in percent. */
  taxRate: number | null;
  forSale: boolean;
  active: boolean;
  /** Units by location id. */
  stock: Record<string, number>;
  /** Where a warning shows, by location id: at this many units or fewer. */
  alerts: Record<string, number>;
};

/** An entry of the business's categories or brands, with how many products use it. */
export type ProductAttribute = {
  id: string;
  kind: ProductAttributeKind;
  /** "Cuidado capilar", "Pantene". */
  name: string;
  products: number;
  createdAt: string;
};

export type StockMovement = {
  id: string;
  kind: StockMovementKind;
  quantity: number;
  balanceAfter: number;
  unitCost: number | null;
  note: string | null;
  createdAt: string;
  productId: string;
  productName: string;
  locationId: string;
  locationName: string;
  sale: { id: string; number: number } | null;
  createdByName: string | null;
};

/** A discount code or a gift card with a balance, with how it was used. */
export type GiftCard = {
  id: string;
  code: string;
  kind: GiftCardKind;
  percent: number | null;
  amount: number | null;
  maxUses: number | null;
  validFrom: string | null;
  validUntil: string | null;
  note: string | null;
  active: boolean;
  createdAt: string;
  uses: number;
  spent: number;
  /** Gift cards: what's left on it. */
  remaining: number | null;
  state: "active" | "inactive" | "scheduled" | "expired" | "used_up" | "spent";
  customer: { id: string; firstName: string; lastName: string } | null;
};

export type MembershipState = "active" | "inactive" | "scheduled" | "expired" | "used_up";

/** A customer's service session pack / membership with live balance. */
export type Membership = {
  id: string;
  customerId: string;
  serviceId: string | null;
  serviceName: string;
  name: string;
  sessionsTotal: number;
  priceAmount: number;
  validFrom: string | null;
  validUntil: string | null;
  note: string | null;
  active: boolean;
  createdAt: string;
  sessionsGranted: number;
  sessionsUsed: number;
  sessionsRemaining: number;
  renewals: number;
  state: MembershipState;
  customer: {
    id: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    email: string | null;
  };
  service: { id: string; name: string } | null;
};

export type MembershipGrant = {
  id: string;
  kind: "initial" | "renewal";
  sessions: number;
  amount: number;
  validUntil: string | null;
  saleId: string | null;
  saleNumber: number | null;
  saleStatus: "paid" | "void" | null;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
};

export type MembershipRedemption = {
  id: string;
  sessions: number;
  status: "active" | "void";
  appointmentId: string | null;
  appointmentCode: string | null;
  appointmentStartsAt: string | null;
  saleId: string | null;
  saleNumber: number | null;
  saleStatus: "paid" | "void" | null;
  note: string | null;
  redeemedByName: string | null;
  voidedAt: string | null;
  createdAt: string;
};

/** Money a customer left in advance ("abono"). */
export type Deposit = {
  onlineTip?: number;
  professionalId?: string | null;
  id: string;
  amount: number;
  method: MoneyMethod;
  note: string | null;
  status: "active" | "void";
  createdAt: string;
  voidedAt: string | null;
  appointmentId: string | null;
  appointmentCode: string | null;
  locationId: string | null;
  locationName: string | null;
  /** The sale it paid for, once used. */
  appliedSale: { id: string; number: number } | null;
  customer: { id: string; firstName: string; lastName: string };
};

/** A row of the customer list. */
export type CustomerSummary = {
  id: string;
  /** What links use instead of the id: ?customer=<shortId>. */
  shortId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  /** Optional details, asked on the booking form if the business wants. */
  birthDate: string | null;
  document: string | null;
  gender: Gender | null;
  /** Private notes; only admins get them. */
  notes: string | null;
  createdAt: string;
  /** Confirmed appointments, past and upcoming. */
  visits: number;
  lastVisit: string | null;
  nextVisit: string | null;
};

export type Customer = Omit<CustomerSummary, "visits" | "lastVisit" | "nextVisit"> & {
  updatedAt: string;
};

export type CustomerAppointment = {
  id: string;
  code: string;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  serviceName: string;
  resourceName: string | null;
  priceAmount: number | null;
  answers: BookingAnswer[];
  source: AppointmentSource;
};

export type Member = {
  userId: string;
  name: string;
  email: string;
  role: "admin" | "professional";
  resourceId: string | null;
  resourceName: string | null;
};
export type PendingInvitation = { id: string; email: string; expiresAt: string; createdAt: string };

/** An access key for the business's MCP server; the key itself is only shown once. */
export type ApiKey = {
  id: string;
  name: string;
  kind: ApiKeyKind;
  /** Last characters of the key. */
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  createdByName: string | null;
};

export type AutomationDelivery = {
  id: string;
  /** The step of the flow it belongs to. */
  actionId: string | null;
  event: string;
  payload: Record<string, unknown>;
  /** "skipped": the appointment was cancelled while it waited, or the step was removed. */
  status: "pending" | "sent" | "failed" | "skipped";
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  /** When a pending send goes out (again). */
  nextAttemptAt: string;
  /** How far a message got: sent, delivered, read or failed. */
  messageStatus: string | null;
  /** What the provider charged for the message, once it says, e.g. "0.059200". */
  cost: string | null;
  costCurrency: string | null;
};

/** A send in the install's log: any business's flow, with what it was about. */
export type DeliveryLogEntry = AutomationDelivery & {
  automationId: string;
  automationName: string;
  channel: "webhook" | "whatsapp" | "email" | "sms" | null;
  /** Whether a message went out on the business's own account or the install's. */
  account: "own" | "default" | null;
  /** What a message on the install's account counted for. */
  charge: string | null;
  chargeCurrency: string | null;
  business: { id: string; name: string; timezone: string };
  appointment: { code: string } | null;
  customer: { firstName: string; lastName: string } | null;
};

export type DeliveryLog = {
  deliveries: DeliveryLogEntry[];
  /** This page, from 1, and how many sends a page holds; `totals.sends` says how many in all. */
  page: number;
  pageSize: number;
  totals: { sends: number; failed: number; charged: { currency: string; amount: string }[] };
};

/** The install's own WhatsApp number. The token and app secret never come back. */
export type WhatsappConnection = {
  id: string;
  phoneNumberId: string;
  wabaId: string | null;
  status: "disconnected" | "connected" | "error";
  phoneNumber: string | null;
  displayName: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  webhookUrl: string;
  webhookVerifyToken: string;
};

/** Which number messages go out on, and the one from the environment, if any. */
export type WhatsappOverview = {
  active: "own" | "default" | null;
  default: { phoneNumber: string | null; displayName: string | null } | null;
  connection: WhatsappConnection | null;
};

/** Optional Kapso connection (installation-level or per-business). Secrets stay on the server. */
export type KapsoConnection = {
  id: string;
  phoneNumberId: string;
  wabaId: string | null;
  status: "disconnected" | "connected" | "error";
  phoneNumber: string | null;
  displayName: string | null;
  qualityRating: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  webhookRegisteredAt: string | null;
  setupLinkUrl: string | null;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  webhookUrl: string;
};

export type KapsoOverview = {
  active: "own" | null;
  connection: KapsoConnection | null;
};

export type KapsoProviderOverview = {
  defaultProvider: "meta" | "kapso";
  metaActive: "own" | "default" | null;
  kapsoActive: "own" | null;
};

export type KapsoDiscoveredNumber = {
  phoneNumberId: string;
  wabaId: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  status: string | null;
  qualityRating: string | null;
};

export type BusinessWhatsappOverview = {
  provider: "inherit" | "meta" | "kapso";
  effectiveProvider: "meta" | "kapso";
  installDefault: "meta" | "kapso";
  installHasMeta: boolean;
  installHasKapso: boolean;
  connection: KapsoConnection | null;
};

/** The install's own email account. The password never comes back. */
export type EmailConnection = {
  id: string;
  provider: string;
  host: string;
  port: number;
  username: string;
  fromEmail: string;
  status: "disconnected" | "connected" | "error";
  lastError: string | null;
  lastConnectedAt: string | null;
  hasPassword: boolean;
};

/** Which account emails go out on, and the address from the environment, if any. */
export type EmailOverview = {
  active: "own" | "default" | null;
  default: string | null;
  connection: EmailConnection | null;
};

/** The install's own Twilio account. The key's secret never comes back. */
export type SmsConnection = {
  id: string;
  accountSid: string;
  apiKeySid: string;
  /** A number with its country code, or a messaging service (MG…). */
  sender: string;
  status: "disconnected" | "connected" | "error";
  lastError: string | null;
  lastConnectedAt: string | null;
  hasApiKeySecret: boolean;
};

/** Which account texts go out on, and the environment's sender, if any. */
export type SmsOverview = {
  active: "own" | "default" | null;
  default: string | null;
  connection: SmsConnection | null;
};

export type WhatsappTemplate = {
  name: string;
  language: string;
  status: string;
  category: string | null;
  body: string;
  variables: string[];
  usable: boolean;
};

/** A flow: when it fires and the steps it runs: messages and POSTs to other tools. */
export type Automation = {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  offsetMin: number;
  actions: AutomationAction[];
  /** Signs every delivery (X-OpenTurnly-Signature). */
  secret: string;
  active: boolean;
  createdAt: string;
  lastDelivery: Pick<
    AutomationDelivery,
    "status" | "responseStatus" | "error" | "createdAt"
  > | null;
};

/** How one step answered a test run. */
export type AutomationStepResult = {
  actionId: string;
  event: string;
  ok: boolean;
  status: number | null;
  error: string | null;
  durationMs: number;
  /** Start of the receiver's answer. */
  response: string | null;
  /** The data that was sent. */
  payload: Record<string, unknown>;
};
