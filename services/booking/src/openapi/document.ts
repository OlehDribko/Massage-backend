import { z } from "zod";
import { MARKETING_CONSENT_TEXT_VERSION } from "../modules/marketing/consent.js";
import { subscribeSchema } from "../modules/marketing/marketing.routes.js";
import { actionTokenSchema } from "../modules/email/schema/email.schema.js";
import { adminCancelSchema, createBookingSchema, rescheduleBookingSchema } from "../modules/bookings/booking.schema.js";
import { createGiftCardRequestSchema, MAX_DESCRIPTION_LENGTH, updateGiftCardStatusSchema } from "../modules/gift-cards/gift-card.schema.js";
import { DEFAULT_GIFT_CARD_LIMITS } from "../modules/gift-cards/gift-card.service.js";
import { ownSubscriptionSchema, syncSchema } from "../modules/profiles/profile.routes.js";
import { updateOwnProfileSchema } from "../modules/profiles/profile.schema.js";
import {
  MAX_DAYS_PER_REQUEST,
  scheduleClosuresSchema,
  scheduleDaysSchema,
  scheduleExceptionSchema,
  weeklyScheduleSchema,
} from "../modules/schedule/schedule.schema.js";
import { DEFAULT_BOOKING_RULES } from "../modules/schedule/booking-rules.js";
import { createSalesSchema, MAX_SALE_ITEMS, updateSaleSchema } from "../modules/catalog/service-sale.schema.js";
import { createCampaignSchema, updateCampaignSchema } from "../modules/marketing/campaigns/campaign.schema.js";
import { issueGiftCardSchema, resendGiftCardSchema } from "../modules/gift-cards/issued/issued-card.schema.js";
import { DEFAULT_CAMPAIGN_DAILY_LIMIT } from "../config/config.js";
import { BLOCK_NOTE_MAX_LENGTH, BLOCK_TITLE_MAX_LENGTH, createBlockSchema, updateBlockSchema } from "../modules/schedule/schedule-block.schema.js";
import { BLOCK_HORIZON_DAYS } from "../modules/schedule/schedule-block.service.js";
import {
  adminBookingSchema,
  adminGiftCardRequestListSchema,
  adminGiftCardRequestSchema,
  adminNotificationSchema,
  adminSaleBatchResultSchema,
  adminSaleDeletedSchema,
  adminSaleResultSchema,
  adminSaleSchema,
  adminSaleUpdateResultSchema,
  adminServiceListSchema,
  adminServiceSchema,
  availabilitySchema,
  campaignListSchema,
  campaignOfferSchema,
  campaignPreviewSchema,
  campaignResultSchema,
  campaignSchema,
  giftCardListSchema,
  giftCardResendResultSchema,
  giftCardResultSchema,
  giftCardSchema,
  clientBookingSchema,
  clientGiftCardRequestSchema,
  clientNotificationSchema,
  errorSchema,
  liveSchema,
  marketingStatusSchema,
  notReadySchema,
  ownSubscriptionRequestedSchema,
  profileViewSchema,
  publicServiceSchema,
  readySchema,
  scheduleExceptionViewSchema,
  scheduleDayViewSchema,
  scheduleBlockListSchema,
  scheduleBlockResultSchema,
  scheduleBlockSchema,
  scheduleBlockUpdateResultSchema,
  scheduleChangeResultSchema,
  scheduleClosureResultSchema,
  scheduleDaysChangeResultSchema,
  scheduleDaysViewSchema,
  scheduleExceptionChangeResultSchema,
  scheduleExceptionRemovedSchema,
  scheduleViewSchema,
  syncResponseSchema,
} from "./schemas.js";

/**
 * OpenAPI 3.1 description of the HTTP API (served at /openapi.json when
 * ENABLE_API_DOCS=true). Built from the code only: request bodies come from
 * the validation schemas of the modules, responses from ./schemas.ts. Pure:
 * no database, Firebase or Brevo access. Invented example data only.
 */

type Json = unknown;
type Method = "get" | "post" | "put" | "patch" | "delete";
type Operation = {
  operationId: string;
  tags: string[];
  summary: string;
  description: string;
  /** [] = public; otherwise the Firebase ID token. Always explicit. */
  security: Record<string, string[]>[];
  parameters?: Json[];
  requestBody?: Json;
  responses: Record<string, Json>;
};
export type OpenApiDocument = {
  openapi: "3.1.0";
  info: { title: string; version: string; description: string };
  servers: { url: string; description: string }[];
  tags: { name: string; description: string }[];
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components: { securitySchemes: Record<string, Json>; schemas: Record<string, Json> };
};

const SECURITY_SCHEME = "firebaseIdToken";
const PUBLIC: Record<string, string[]>[] = [];
const PROTECTED: Record<string, string[]>[] = [{ [SECURITY_SCHEME]: [] }];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const SAFE_INTEGER_BOUNDS = new Set([Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]);

/**
 * Readable JSON Schema: without the `$schema`/`$id` keywords, the generated
 * regex next to a `format` (uuid, date, date-time) that already says the
 * same, and the ±2^53 bounds Zod adds to every integer. Property names
 * (e.g. a property called `id`) are kept: only keywords are dropped.
 */
const clean = (value: unknown, isPropertyMap = false): Json => {
  if (Array.isArray(value)) {
    return value.map((item) => clean(item));
  }
  if (!isRecord(value)) {
    return value;
  }
  const result: Record<string, Json> = {};
  for (const [key, child] of Object.entries(value)) {
    if (!isPropertyMap) {
      if (key === "$schema" || key === "$id") {
        continue;
      }
      if (key === "pattern" && (value.format === "uuid" || value.format === "date-time" || value.format === "date")) {
        continue;
      }
      if ((key === "minimum" || key === "maximum") && typeof child === "number" && SAFE_INTEGER_BOUNDS.has(child)) {
        continue;
      }
    }
    result[key] = clean(child, !isPropertyMap && (key === "properties" || key === "$defs" || key === "patternProperties"));
  }
  return result;
};

/** Request body schema from a module's validation schema (input side; refinements are described in text). */
const input = (schema: z.ZodType): Json => clean(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));

/**
 * Response schemas (./schemas.ts) carry `.meta({ id })` and become
 * components/schemas; nested schemas without an id are inlined with their
 * descriptions. Only the ids of this module are taken from the registry.
 */
const COMPONENT_SCHEMAS = {
  Error: errorSchema,
  Service: publicServiceSchema,
  Availability: availabilitySchema,
  MarketingStatus: marketingStatusSchema,
  ProfileView: profileViewSchema,
  SyncResponse: syncResponseSchema,
  OwnSubscriptionRequested: ownSubscriptionRequestedSchema,
  ClientNotification: clientNotificationSchema,
  AdminNotification: adminNotificationSchema,
  Booking: clientBookingSchema,
  AdminBooking: adminBookingSchema,
  GiftCardRequest: clientGiftCardRequestSchema,
  AdminGiftCardRequest: adminGiftCardRequestSchema,
  AdminGiftCardRequestList: adminGiftCardRequestListSchema,
  AdminSale: adminSaleSchema,
  AdminService: adminServiceSchema,
  AdminServiceList: adminServiceListSchema,
  AdminSaleBatchResult: adminSaleBatchResultSchema,
  AdminSaleResult: adminSaleResultSchema,
  AdminSaleUpdateResult: adminSaleUpdateResultSchema,
  AdminSaleDeleted: adminSaleDeletedSchema,
  CampaignOffer: campaignOfferSchema,
  Campaign: campaignSchema,
  CampaignList: campaignListSchema,
  CampaignResult: campaignResultSchema,
  CampaignPreview: campaignPreviewSchema,
  GiftCard: giftCardSchema,
  GiftCardResult: giftCardResultSchema,
  GiftCardResendResult: giftCardResendResultSchema,
  GiftCardList: giftCardListSchema,
  Schedule: scheduleViewSchema,
  ScheduleChangeResult: scheduleChangeResultSchema,
  ScheduleException: scheduleExceptionViewSchema,
  ScheduleExceptionChangeResult: scheduleExceptionChangeResultSchema,
  ScheduleExceptionRemoved: scheduleExceptionRemovedSchema,
  ScheduleDay: scheduleDayViewSchema,
  ScheduleDays: scheduleDaysViewSchema,
  ScheduleDaysChangeResult: scheduleDaysChangeResultSchema,
  ScheduleClosureResult: scheduleClosureResultSchema,
  ScheduleBlock: scheduleBlockSchema,
  ScheduleBlockResult: scheduleBlockResultSchema,
  ScheduleBlockUpdateResult: scheduleBlockUpdateResultSchema,
  ScheduleBlockList: scheduleBlockListSchema,
  Live: liveSchema,
  Ready: readySchema,
  NotReady: notReadySchema,
} satisfies Record<string, z.ZodType>;

const responseComponents = (): Record<string, Json> => {
  const converted = z.toJSONSchema(z.globalRegistry, { io: "output", uri: (id) => `#/components/schemas/${id}` });
  const schemas: Record<string, Json> = {};
  for (const id of Object.keys(COMPONENT_SCHEMAS)) {
    const schema = converted.schemas[id];
    if (schema === undefined) {
      throw new Error(`OpenAPI: response schema ${id} is not registered`);
    }
    schemas[id] = clean(schema);
  }
  return schemas;
};

const ref = (id: string): Json => ({ $ref: `#/components/schemas/${id}` });
const object = (properties: Record<string, Json>, required: string[] = Object.keys(properties)): Json => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const json = (schema: Json, example?: Json): Json => ({
  "application/json": example === undefined ? { schema } : { schema, example },
});
const ok = (description: string, schema: Json, example?: Json, headers?: Record<string, Json>): Json => ({
  description,
  ...(headers === undefined ? {} : { headers }),
  content: json(schema, example),
});

type ErrorExample = { message: string; code: string } & Record<string, Json>;
/** One error status with the fixed codes it can carry (examples keyed by code). */
const errors = (description: string, examples: ErrorExample[], retryAfter = false): Json => ({
  description,
  ...(retryAfter
    ? { headers: { "Retry-After": { description: "Seconds to wait before retrying (same as retryAfterSeconds)", schema: { type: "integer" } } } }
    : {}),
  content: {
    "application/json": {
      schema: ref("Error"),
      examples: Object.fromEntries(examples.map((example) => [example.code, { value: example }])),
    },
  },
});

const validation = (field = "startsAt"): ErrorExample => ({
  message: "Validation failed",
  code: "VALIDATION_FAILED",
  errors: [{ field: [field], message: "Invalid input" }],
});
const INVALID_JSON: ErrorExample = { message: "Malformed JSON request body", code: "INVALID_JSON" };

/** Errors of every operation that needs the Firebase ID token. */
const authErrors = (): Record<string, Json> => ({
  "401": errors("No, invalid, expired or revoked ID token", [
    { message: "Authentication required", code: "AUTH_REQUIRED" },
    { message: "Invalid ID token", code: "INVALID_TOKEN" },
    { message: "ID token expired; refresh it and retry", code: "TOKEN_EXPIRED" },
    { message: "Session revoked; sign in again", code: "SESSION_REVOKED" },
  ]),
  "403": errors("Firebase account disabled, or the account was deleted (DELETE /api/me; sign the user out)", [
    { message: "Account disabled", code: "ACCOUNT_DISABLED" },
    { message: "This account has been deleted; sign out", code: "ACCOUNT_DELETED" },
  ]),
  "503": errors(
    "Firebase cannot be reached to verify the token",
    [{ message: "Authentication is temporarily unavailable; retry later", code: "AUTH_UNAVAILABLE", retryAfterSeconds: 5 }],
    true,
  ),
});

/** Merges extra error examples into a status that authErrors() already has. */
const withAuth = (responses: Record<string, Json>, extra: Record<string, ErrorExample[]> = {}, retryAfter: string[] = []): Record<string, Json> => {
  const base = authErrors();
  const authExamples: Record<string, ErrorExample[]> = {
    "403": [
      { message: "Account disabled", code: "ACCOUNT_DISABLED" },
      { message: "This account has been deleted; sign out", code: "ACCOUNT_DELETED" },
    ],
    "503": [{ message: "Authentication is temporarily unavailable; retry later", code: "AUTH_UNAVAILABLE", retryAfterSeconds: 5 }],
  };
  const merged: Record<string, Json> = { ...base, ...responses };
  for (const [status, examples] of Object.entries(extra)) {
    merged[status] = errors(
      status === "503" ? "Temporarily unavailable" : status === "403" ? "Not allowed" : "Error",
      [...(authExamples[status] ?? []), ...examples],
      status === "503" || retryAfter.includes(status),
    );
  }
  return merged;
};

const pathParam = (name: string, description: string, schema: Json, example: string): Json => ({
  name,
  in: "path",
  required: true,
  description,
  schema,
  example,
});
/** The two steps of a schedule change that leaves bookings outside the working hours (owner's decision 2026-12-11). */
const KEEP_BOOKINGS_RULE =
  "If an active booking (not yet ended) of a changed date would fall outside the new working hours: without `keepBookings` the change is refused (`409 SCHEDULE_CONFLICT` lists them, nothing saved); the same request with `keepBookings: true` saves it and lists them in `bookings` (always present, [] when none). The bookings stay valid as they are (no change, no event, no email); the new hours apply to new bookings and moves at once. A booking left outside is listed again by every later change of its date.";

const OUTSIDE_BOOKING_EXAMPLE = {
  bookingId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
  date: "2027-03-08",
  startsAt: "2027-03-08T09:00:00.000Z",
  endsAt: "2027-03-08T10:00:00.000Z",
  serviceName: "Massage example",
};

const queryParam = (name: string, description: string, required: boolean, example: string): Json => ({
  name,
  in: "query",
  required,
  description,
  schema: { type: "string", format: "date" },
  example,
});

const SERVICE_ID = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const BOOKING_ID = "8f0c2b1e-4a5d-4c6e-9f7a-1b2c3d4e5f60";
const PROFILE_ID = "1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

const serviceIdParam = pathParam("serviceId", "Service id (from GET /api/services)", { type: "string", format: "uuid" }, SERVICE_ID);
const bookingIdParam = pathParam("bookingId", "Booking id", { type: "string", format: "uuid" }, BOOKING_ID);
const dateParam = pathParam("date", "Local date of the studio, YYYY-MM-DD", { type: "string", format: "date" }, "2027-03-08");

const SERVICE_EXAMPLE = {
  id: SERVICE_ID,
  name: "Massage example",
  description: "Un massage d’exemple pour illustrer la réponse.",
  features: ["Première particularité.", "Seconde particularité."],
  durationMinutes: 60,
  priceCents: 8500,
  effectivePriceCents: 8500,
  salePriceCents: null,
  saleEndsAt: null,
  currency: "EUR",
  sales: [],
};
const SALE_ID = "9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const saleIdParam = pathParam("saleId", "Sale id (from GET /api/admin/services)", { type: "string", format: "uuid" }, SALE_ID);
/** A sale of the example service for the first two weeks of March 2027 (Paris). */
const SALE_EXAMPLE = {
  id: SALE_ID,
  serviceId: SERVICE_ID,
  salePriceCents: 6900,
  startsOn: "2027-03-01",
  endsOn: "2027-03-14",
  startsAt: "2027-02-28T23:00:00.000Z",
  endsAt: "2027-03-14T23:00:00.000Z",
  status: "active",
  endedEarlyAt: null,
  // The admin (ADMIN_PROFILE_ID below).
  createdByProfileId: "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60",
  updatedByProfileId: "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60",
  createdAt: "2027-02-20T09:00:00.000Z",
  updatedAt: "2027-02-20T09:00:00.000Z",
};
const CAMPAIGN_ID = "4a5b6c7d-8e9f-4a0b-9c1d-2e3f4a5b6c7d";
const campaignIdParam = pathParam("campaignId", "Campaign id", { type: "string", format: "uuid" }, CAMPAIGN_ID);
const OFFER_EXAMPLE = {
  saleId: SALE_ID,
  serviceId: SERVICE_ID,
  serviceName: "Massage example",
  durationMinutes: 60,
  regularPriceCents: 8500,
  salePriceCents: 6900,
  startsOn: "2027-03-01",
  endsOn: "2027-03-14",
  startsAt: "2027-02-28T23:00:00.000Z",
  endsAt: "2027-03-14T23:00:00.000Z",
};
const CAMPAIGN_EXAMPLE = {
  id: CAMPAIGN_ID,
  subject: "Les offres de mars",
  intro: "Profitez de nos offres de saison.",
  status: "draft",
  saleIds: [SALE_ID],
  offers: [OFFER_EXAMPLE],
  recipientsTotal: 0,
  stats: { queued: 0, sent: 0, failed: 0, skipped: 0 },
  createdByProfileId: "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60",
  createdAt: "2027-02-25T09:00:00.000Z",
  updatedAt: "2027-02-25T09:00:00.000Z",
  launchedByProfileId: null,
  launchedAt: null,
  finishedAt: null,
};
const SENDING_CAMPAIGN_EXAMPLE = {
  ...CAMPAIGN_EXAMPLE,
  status: "sending",
  recipientsTotal: 420,
  stats: { queued: 270, sent: 148, failed: 0, skipped: 2 },
  launchedByProfileId: "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60",
  launchedAt: "2027-03-01T08:00:00.000Z",
};
const ISSUED_CARD_ID = "8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a";
const giftCardIdParam = pathParam("giftCardId", "Gift card id", { type: "string", format: "uuid" }, ISSUED_CARD_ID);
const ISSUED_CARD_EXAMPLE = {
  id: ISSUED_CARD_ID,
  serialNumber: "CC-2026-0004",
  kind: "service",
  service: { id: SERVICE_ID, name: "Massage example", durationMinutes: 60 },
  amountCents: null,
  abonnement: null,
  sender: { firstName: "Marie", lastName: "Dupont", email: "marie@example.invalid" },
  recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" },
  issuedOn: "2026-12-02",
  validUntil: "2027-06-02",
  giftCardRequestId: null,
  createdByProfileId: "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60",
  createdAt: "2026-12-02T09:00:00.000Z",
  personalDataErasedAt: null,
  emails: {
    sender: { status: "sent", reason: null, requestedAt: "2026-12-02T09:00:00.000Z" },
    recipient: { status: "pending", reason: null, requestedAt: "2026-12-02T09:00:00.000Z" },
  },
};
const giftCardNotFoundError = { message: "Gift card not found", code: "GIFT_CARD_NOT_FOUND" };
const idempotencyHeader = (what: string) => ({
  name: "Idempotency-Key",
  in: "header",
  required: true,
  description: `8–128 characters [A-Za-z0-9_-]; one per ${what}. Repeat it to retry safely.`,
  schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$" },
  example: "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b",
});
const campaignNotFoundError = { message: "Campaign not found", code: "CAMPAIGN_NOT_FOUND" };
const notDraftError = { message: "Only a draft campaign can be changed or launched", code: "CAMPAIGN_NOT_DRAFT", campaignStatus: "sending" };
const BOOKING_EXAMPLE = {
  id: BOOKING_ID,
  status: "confirmed",
  phase: "upcoming",
  timeZone: "Europe/Paris",
  startsAt: "2027-03-02T08:00:00.000Z",
  endsAt: "2027-03-02T09:00:00.000Z",
  // Booked while SALE_EXAMPLE covered 2027-03-02: the sale price is stored in the booking.
  service: { id: SERVICE_ID, name: "Massage example", durationMinutes: 60, priceCents: 6900, regularPriceCents: 8500, salePriceCents: 6900, currency: "EUR" },
  payment: "on_site",
  cancellation: null,
  allowedActions: { reschedule: true, cancel: true },
  history: [{ type: "created", at: "2027-03-01T07:00:00.000Z" }],
  createdAt: "2027-03-01T07:00:00.000Z",
  deadlines: { rescheduleUntil: "2027-03-01T17:30:00.000Z", cancelUntil: "2027-03-01T17:30:00.000Z" },
  notification: { event: "created", status: "accepted", reason: null },
};
const CANCELLED_DEADLINES = { rescheduleUntil: null, cancelUntil: null };
const ADMIN_BOOKING_EXAMPLE = {
  ...Object.fromEntries(Object.entries(BOOKING_EXAMPLE).filter(([key]) => key !== "notification" && key !== "deadlines")),
  allowedActions: { reschedule: false, cancel: true },
  client: { profileId: PROFILE_ID, name: "Anna Example", email: "anna@example.invalid", phone: "+33612345678", deleted: false },
  notifications: [
    {
      event: "created",
      occurredAt: "2027-03-01T07:00:00.000Z",
      client: { status: "accepted", reason: null, attempts: 1, lastAttemptAt: "2027-03-01T07:00:01.000Z", acceptedAt: "2027-03-01T07:00:01.000Z" },
      studio: { status: "failed", reason: "temporary_errors", attempts: 3, lastAttemptAt: "2027-03-01T07:06:40.000Z", acceptedAt: null },
    },
  ],
};
const GIFT_CARD_ID = "5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d";
const ADMIN_PROFILE_ID = "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60";
const giftCardRequestIdParam = pathParam("requestId", "Gift card request id", { type: "string", format: "uuid" }, GIFT_CARD_ID);
const GIFT_CARD_EXAMPLE = {
  id: GIFT_CARD_ID,
  number: 42,
  status: "new",
  amountCents: 15000,
  currency: "EUR",
  description: "Pour l’anniversaire de ma sœur",
  preferredContactChannel: "whatsapp",
  createdAt: "2027-03-01T07:00:00.000Z",
  notification: { status: "pending", reason: null },
};
const ADMIN_GIFT_CARD_EXAMPLE = {
  ...Object.fromEntries(Object.entries(GIFT_CARD_EXAMPLE).filter(([key]) => key !== "notification")),
  status: "in_progress",
  client: { profileId: PROFILE_ID, name: "Anna Example", email: "anna@example.invalid", phone: "+33612345678" },
  updatedAt: "2027-03-01T09:30:00.000Z",
  allowedStatuses: ["completed", "cancelled"],
  history: [
    { fromStatus: null, toStatus: "new", at: "2027-03-01T07:00:00.000Z", by: { profileId: PROFILE_ID, role: "client", name: "Anna Example", email: "anna@example.invalid" } },
    { fromStatus: "new", toStatus: "in_progress", at: "2027-03-01T09:30:00.000Z", by: { profileId: ADMIN_PROFILE_ID, role: "admin", name: "Studio Example", email: "studio@example.invalid" } },
  ],
  notification: { status: "accepted", reason: null, attempts: 1, lastAttemptAt: "2027-03-01T07:00:01.000Z", acceptedAt: "2027-03-01T07:00:01.000Z" },
};
const GIFT_CARD_LIMIT_PER_DAY = String(DEFAULT_GIFT_CARD_LIMITS.perWindow);
const pageParam = (name: string, description: string, example: string): Json => ({
  name,
  in: "query",
  required: false,
  description,
  schema: { type: "string", pattern: "^[1-9][0-9]*$" },
  example,
});

const PROFILE_EXAMPLE = {
  profile: {
    id: PROFILE_ID,
    role: "client",
    authState: "registered",
    name: "Anna Example",
    email: "anna@example.invalid",
    emailVerified: true,
    phone: "+33612345678",
    signInProvider: "password",
    createdAt: "2027-02-20T10:00:00.000Z",
    updatedAt: "2027-02-20T10:05:00.000Z",
  },
  bookingReadiness: { ready: true, blockers: [] },
  marketing: {
    subscribed: false,
    pendingConfirmation: false,
    consentGivenAt: null,
    consentSource: null,
    consentTextVersion: null,
    unsubscribedAt: null,
  },
  marketingAvailable: true,
};
const SCHEDULE_EXAMPLE = {
  timeZone: "Europe/Paris",
  weekly: [
    { weekday: 1, start: "09:00", end: "13:00" },
    { weekday: 1, start: "14:00", end: "20:30" },
  ],
  exceptions: [{ date: "2027-03-08", closed: true, intervals: [] }],
};

const OPEN = (intervals: Json[]) => ({ closure: null, effective: { open: intervals.length > 0, intervals }, blocks: [] });
const BLOCK_ID = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const blockIdParam = pathParam("blockId", "Block id", { type: "string", format: "uuid" }, BLOCK_ID);
const BLOCK_EXAMPLE = {
  id: BLOCK_ID,
  title: "Rendez-vous personnel",
  note: null,
  start: "2027-03-03T14:00",
  end: "2027-03-03T15:00",
  startsAt: "2027-03-03T13:00:00.000Z",
  endsAt: "2027-03-03T14:00:00.000Z",
  createdAt: "2027-03-01T08:00:00.000Z",
  updatedAt: "2027-03-01T08:00:00.000Z",
};
const SCHEDULE_DAYS_EXAMPLE = {
  timeZone: "Europe/Paris",
  days: [
    {
      date: "2027-03-01",
      weekday: 1,
      closed: false,
      source: "exception",
      intervals: [{ start: "09:00", end: "13:00" }, { start: "14:00", end: "20:30" }],
      ...OPEN([{ start: "09:00", end: "13:00" }, { start: "14:00", end: "20:30" }]),
    },
    { date: "2027-03-02", weekday: 2, closed: true, source: "exception", intervals: [], ...OPEN([]) },
    {
      date: "2027-03-03",
      weekday: 3,
      closed: false,
      source: "weekly",
      intervals: [{ start: "09:00", end: "20:30" }],
      ...OPEN([{ start: "09:00", end: "20:30" }]),
      blocks: [BLOCK_EXAMPLE],
    },
  ],
};

const CLOSED_DAY_EXAMPLE = {
  date: "2027-03-10",
  weekday: 3,
  closed: false,
  source: "weekly",
  intervals: [{ start: "09:00", end: "20:30" }],
  closure: { closedAt: "2027-03-01T08:00:00.000Z" },
  effective: { open: false, intervals: [] },
  blocks: [],
};

const rules = DEFAULT_BOOKING_RULES;
const hours = (minutes: number) => `${String(minutes / 60)} h`;
const clock = (minuteOfDay: number) => `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;

const DESCRIPTION = `
Booking API of the massage studio (modular monolith, one application). All payloads are JSON.

## Try it out runs real operations
"Try it out" sends real requests to **this server**, in the environment you opened the page from: bookings are created, profiles and schedules change, emails can be sent. Use test accounts and test data.

## Sign-in happens in Firebase, not in this API
Google, email/password and anonymous (guest) sign-in are done by the frontend with the **Firebase Authentication client SDK**. This API has no sign-in, sign-up or password routes. It only receives the resulting **Firebase ID token** in \`Authorization: Bearer <token>\` and verifies it on every request (signature, project, expiry, revocation, disabled account).

To try protected operations: obtain an ID token from your own Firebase session in the frontend (\`await auth.currentUser.getIdToken()\`), click **Authorize** and paste it. ID tokens expire after about an hour. The page does not keep the token after a reload. Never paste tokens of other people.

## Who may do what
- **Public** (no token): catalogue, availability, health, the marketing subscription form and its email links. A token sent to a public route is ignored.
- **Guest**: Firebase anonymous session. Has a profile (\`POST /api/me/sync\`), sees and cancels own bookings, but **cannot book** (\`BOOKING_NOT_READY\` with \`anonymous_session\`).
- **Registered client**: role \`client\`, not anonymous. To book or reschedule, the email must be verified and the profile needs a name and a phone (\`bookingReadiness.blockers\` lists what is missing).
- **Gift card requests** (\`POST /api/gift-card-requests\`): the same profile requirements as booking (\`GIFT_CARD_REQUEST_NOT_READY\` with the same \`blockers\`); guests cannot submit.
- **Administrator**: role \`admin\` (assigned by the owner with a command, never through the API), not anonymous, **verified email**. Only administrators use \`/api/admin\`; they do not book for themselves.
- **Deleting the account** (\`DELETE /api/me\`): registered clients only, once nothing is pending (no booking that has not ended, no open gift card request). Afterwards the identity gets \`403 ACCOUNT_DELETED\` (or \`401\` once Firebase has deleted the user) everywhere.

Routes under \`/api/me\`, \`/api/bookings\`, \`/api/gift-card-requests\` and \`/api/admin\` exist only when Firebase is configured on the server; \`/api/marketing\` and \`POST /api/me/marketing/subscription\` only when marketing is enabled (otherwise \`404 NOT_FOUND\`).

## Money
Integer **euro cents**, currency \`EUR\` (8500 = 85,00 €).
- **Seasonal sales** ("Offre de saison"): a lower price of one service for a period of Paris dates, inclusive (00:00 of the first date to 24:00 of the last; a sale from today starts when it is written). At most one sale of a service at any moment: a sale ended early today does not block a new one from today. Managed by the admin (\`/api/admin/service-sales\`).
- **The price is fixed when the booking is created**: if a sale existing at that moment covers the visit's start, the booking gets the sale price, otherwise the regular price. It is stored in the booking; rescheduling and later changes of sales (created, changed, ended, deleted) or of the catalogue never change it. Booking views: \`service.priceCents\` (what the visit costs), \`service.regularPriceCents\` (regular price when booked; show it crossed out when a sale applies), \`service.salePriceCents\` (the sale price applied, or \`null\`). Emails use the booking's price.
- Catalogue: \`priceCents\` — regular price; \`effectivePriceCents\`, \`salePriceCents\`, \`saleEndsAt\` — for a visit starting **now** (\`salePriceCents\` and \`saleEndsAt\` only while a sale is active, otherwise \`null\`; exactly at \`saleEndsAt\` the regular price applies); \`sales\` — active and upcoming sales within the booking horizon, to show the price of the chosen day.
- Prices in requests are not accepted.

## Time
- Requests: instants in ISO 8601 **with an offset** (\`2027-03-02T08:00:00Z\` or \`2027-03-02T09:00:00+01:00\`). Responses: UTC (\`…Z\`).
- Business time zone: **${rules.timeZone}** (summer and winter time). Local dates are \`YYYY-MM-DD\`, local times \`HH:MM\`.
- One minimum break of **${String(rules.breakMinutes)} minutes** between two sessions.
- **Grid of starts:** every ${String(rules.slotStepMinutes)} minutes from the start of a free stretch: the start of a working interval, or the end of the previous session plus the break. The session must fit in the working interval (the break after the last session need not).
- **Latest start ${clock(rules.latestStartMinuteOfDay)}** local time (inclusive).
- **Working time** = the working intervals of the schedule (weekly rules or the exception of a date) minus closed dates and calendar blocks. Nights, non-working hours, days off and closed dates do not count; other clients' bookings do not reduce it.
- A new start (booking or rescheduling) needs at least **${hours(rules.minLeadWorkingMinutes)} of working time** between now and the start (exactly ${hours(rules.minLeadWorkingMinutes)} is enough; otherwise \`SLOT_UNAVAILABLE\` \`too_soon\`) and must be before the end of the local day **today + ${String(rules.horizonDays)} days**. Example with a 09:00–19:00 schedule: at 18:00 the earliest start is 10:00 the next working day.
- **Rescheduling** by the client follows **the same rule**: allowed while the current start could still be booked as a new one, i.e. at least **${hours(rules.minLeadWorkingMinutes)} of working time** remain before it (exactly ${hours(rules.minLeadWorkingMinutes)} is enough). \`deadlines.rescheduleUntil\` is the last such moment, **inclusive** (possible while now ≤ it). The service and the agreed price stay.
- **Cancelling by the client** closes **at the same moment** as rescheduling: \`deadlines.cancelUntil\` = \`deadlines.rescheduleUntil\`, inclusive; later \`409 CANCELLATION_WINDOW_CLOSED\` (the site then shows the studio's contacts). **Cancelling by the admin**: any time **before the start**.

## Idempotency-Key
Required on \`POST /api/bookings\`, \`POST /api/gift-card-requests\` and \`POST /api/admin/schedule/blocks\` (the same rules; below for bookings; for blocks see that operation): 8–128 characters \`[A-Za-z0-9_-]\` (a UUID fits), one per booking attempt of the client. A repeat with the same key and the same request returns the original booking (\`200\`, header \`Idempotent-Replayed: true\`) with its original price, even after a sale has ended; no second booking or event. The same key with a different request is \`422 IDEMPOTENCY_KEY_REUSED\`. Rescheduling and cancelling are idempotent without a key: a repeat answers \`changed: false\`.

## Email status
Booking emails are separate from the booking status. \`accepted\` means **accepted by the email provider for sending, not delivered to the mailbox**. A failed email never cancels or changes the booking.

## retryAfterSeconds
- In errors (also the \`Retry-After\` header, and in the message): \`AUTH_UNAVAILABLE\` (5 s), \`CALENDAR_BUSY\` (2 s), \`ACCOUNT_DELETION_BUSY\` (2 s), \`GIFT_CARD_REQUEST_BUSY\` (2 s), \`GIFT_CARD_REQUEST_LIMIT_REACHED\` (until the oldest of the client's requests of the last 24 h is 24 h old), \`CONFIRMATION_EMAIL_NOT_SENT\`: the remaining resend block of the address after a provider rate limit (until the provider's Retry-After, or 10 minutes), otherwise 60 s. A retry before that sends nothing and answers \`no_action\`.
- In \`POST /api/me/marketing/subscription\` with \`outcome: "no_action"\`: seconds until "send again" may send a new confirmation email (10-minute interval after a sent email; after a provider rate limit, until the provider's Retry-After).

## Errors
\`{ "message": "…", "code": "…" }\` plus fields of some codes (\`errors\`, \`blockers\`, \`reason\`, \`retryAfterSeconds\`, \`currentConsentTextVersion\`, \`conflicts\`, \`activeBookings\`, \`openGiftCardRequests\`, \`saleConflicts\`, \`saleStatus\`, \`campaignStatus\`, \`missingSettings\`, \`providerCode\`). Unknown fields in request bodies are rejected (\`400 VALIDATION_FAILED\`). Malformed JSON: \`400 INVALID_JSON\`; body over 16 kB: \`413 PAYLOAD_TOO_LARGE\`; unknown route: \`404 NOT_FOUND\`.
`.trim();

const op = (operation: Operation): Operation => operation;

const paths = (): OpenApiDocument["paths"] => ({
  "/health/live": {
    get: op({
      operationId: "getLiveness",
      tags: ["Health"],
      summary: "Liveness",
      description: "The process is up and serving HTTP. No database, Firebase or email access. Public.",
      security: PUBLIC,
      responses: { "200": ok("Alive", ref("Live"), { status: "ok" }) },
    }),
  },
  "/health/ready": {
    get: op({
      operationId: "getReadiness",
      tags: ["Health"],
      summary: "Readiness",
      description: "Ready to serve: not shutting down and the database answers `SELECT 1` within the readiness timeout. Public. Do not point external uptime monitors here: it wakes the database (use /health/live).",
      security: PUBLIC,
      responses: {
        "200": ok("Ready", ref("Ready"), { status: "ready", version: "0123456789abcdef0123456789abcdef01234567" }),
        "503": ok("Not ready", ref("NotReady"), { status: "unavailable", reason: "database_unavailable" }),
      },
    }),
  },

  "/api/services": {
    get: op({
      operationId: "listServices",
      tags: ["Catalogue"],
      summary: "List bookable services",
      description: "Fixed catalogue; only bookable services. Each service carries its client-facing `description` and `features` (French, plain text; maintained with the catalogue). Photos and card design live in the frontend, keyed by `id`. Prices for a booking created now: see Money. `Cache-Control: no-store`. Public.",
      security: PUBLIC,
      responses: {
        "200": ok("Bookable services", object({ services: { type: "array", items: ref("Service") } }), { services: [SERVICE_EXAMPLE] }),
      },
    }),
  },
  "/api/services/{serviceId}": {
    get: op({
      operationId: "getService",
      tags: ["Catalogue"],
      summary: "One bookable service",
      description: "Same fields as in the list. A service that is not bookable is not found. `Cache-Control: no-store`. Public.",
      security: PUBLIC,
      parameters: [serviceIdParam],
      responses: {
        "200": ok("The service", object({ service: ref("Service") }), {
          service: {
            ...SERVICE_EXAMPLE,
            effectivePriceCents: 6900,
            salePriceCents: 6900,
            saleEndsAt: "2027-03-14T23:00:00.000Z",
            sales: [
              { salePriceCents: 6900, startsAt: "2027-02-28T23:00:00.000Z", endsAt: "2027-03-14T23:00:00.000Z" },
              { salePriceCents: 7500, startsAt: "2027-04-04T22:00:00.000Z", endsAt: "2027-04-11T22:00:00.000Z" },
            ],
          },
        }),
        "404": errors("Unknown or not bookable", [{ message: "Service not found", code: "SERVICE_NOT_FOUND" }]),
      },
    }),
  },
  "/api/services/{serviceId}/availability": {
    get: op({
      operationId: "getAvailability",
      tags: ["Availability"],
      summary: "Free starts of a service",
      description: `Free starts per local date (${rules.timeZone}) for the service's duration, by the time rules (grid, break, latest start, ${hours(rules.minLeadWorkingMinutes)} of working time lead, ${String(rules.horizonDays)}-day horizon). The range is clipped to [today, today + ${String(rules.horizonDays)}]. Contains times only, nothing about other clients. Public.`,
      security: PUBLIC,
      parameters: [
        serviceIdParam,
        queryParam("from", "First local date (default: today)", false, "2027-03-02"),
        queryParam("to", "Last local date (default: the end of the horizon); not before from", false, "2027-03-03"),
      ],
      responses: {
        "200": ok("Free starts", ref("Availability"), {
          serviceId: SERVICE_ID,
          durationMinutes: 60,
          timeZone: "Europe/Paris",
          from: "2027-03-02",
          to: "2027-03-03",
          days: [
            { date: "2027-03-02", slots: [{ startsAt: "2027-03-02T08:00:00.000Z", endsAt: "2027-03-02T09:00:00.000Z" }] },
            { date: "2027-03-03", slots: [] },
          ],
        }),
        "400": errors("Invalid dates", [validation("to")]),
        "404": errors("Unknown or not bookable service", [{ message: "Service not found", code: "SERVICE_NOT_FOUND" }]),
      },
    }),
  },

  "/api/me/sync": {
    post: op({
      operationId: "syncProfile",
      tags: ["Profile"],
      summary: "Create or refresh the caller's profile from the ID token",
      description:
        "Call after every sign-in, after linking an anonymous session to Google or email/password, after email verification (with a forced token refresh) and after an email change. Idempotent and safe in parallel; writes only when the token changes something. The response already contains the profile (no need for GET /api/me afterwards). Optional sign-up checkbox: `marketingOptIn: true` with the consent text version shown (`" +
        MARKETING_CONSENT_TEXT_VERSION +
        "`) starts the double opt-in at most once per address; the result is in `marketingOptIn` and never fails the sync. Any signed-in user, guests included.",
      security: PROTECTED,
      requestBody: {
        required: false,
        description: "Optional. `marketingConsentTextVersion` is required when `marketingOptIn` is true.",
        content: json(input(syncSchema), { marketingOptIn: true, marketingConsentTextVersion: MARKETING_CONSENT_TEXT_VERSION }),
      },
      responses: withAuth(
        {
          "200": ok("The profile", ref("SyncResponse"), {
            ...PROFILE_EXAMPLE,
            marketingOptIn: { outcome: "confirmation_sent", currentConsentTextVersion: MARKETING_CONSENT_TEXT_VERSION },
          }),
          "400": errors("Invalid body", [validation("marketingConsentTextVersion"), INVALID_JSON]),
        },
      ),
    }),
  },
  "/api/me": {
    get: op({
      operationId: "getProfile",
      tags: ["Profile"],
      summary: "The caller's profile",
      description: "Read only. Any signed-in user. `marketing` is null unless the email is verified.",
      security: PROTECTED,
      responses: withAuth(
        {
          "200": ok("The profile", ref("ProfileView"), PROFILE_EXAMPLE),
          "404": errors("No profile yet", [{ message: "Profile not found; call POST /api/me/sync first", code: "PROFILE_NOT_FOUND" }]),
        },
      ),
    }),
    patch: op({
      operationId: "updateProfile",
      tags: ["Profile"],
      summary: "Change own name and phone",
      description:
        "At least one of `name`, `phone`; `null` clears a field. Phone in international or French format, stored as E.164. Email, role and verification are not accepted (email changes go through Firebase and reach the profile with the next sync). Any signed-in user.",
      security: PROTECTED,
      requestBody: { required: true, content: json(input(updateOwnProfileSchema), { name: "Anna Example", phone: "+33 6 12 34 56 78" }) },
      responses: withAuth(
        {
          "200": ok("The updated profile", ref("ProfileView"), PROFILE_EXAMPLE),
          "400": errors("Invalid body", [validation("phone"), INVALID_JSON]),
          "404": errors("No profile yet", [{ message: "Profile not found; call POST /api/me/sync first", code: "PROFILE_NOT_FOUND" }]),
        },
      ),
    }),
    delete: op({
      operationId: "deleteOwnAccount",
      tags: ["Profile"],
      summary: "Delete own account",
      description:
        "No body. Registered clients only: a guest (anonymous session) or an administrator gets `403 ACCOUNT_DELETION_FORBIDDEN` (an admin account is never deleted this way). **Refused** with `409 ACCOUNT_DELETION_BLOCKED` while the client has a confirmed booking that has not ended (upcoming or in progress: `activeBookings`) or a gift card request with status `new` or `in_progress` (`openGiftCardRequests`); nothing is cancelled automatically and nothing changes. The check and the deletion are one transaction: a booking made at the same time in another tab either blocks the deletion or is refused. **On success** (`204`): the profile's name, email and phone are erased and it is no longer linked to the Firebase user; bookings and gift card requests stay for the studio's history with the contacts copied at the time (erased 2 years later); the marketing subscription of the address is not changed (unsubscribe with the link in any offer email); then the Firebase user is deleted with its password and Google link, so all its ID tokens stop working. A new sign-up with the same email or Google account is a new, separate account. **Repeating**: after a `502` the same token can simply be sent again; the call finishes the deletion (`204`). After a complete deletion the old token is rejected (`401 INVALID_TOKEN`): treat that as already deleted and sign out. Meanwhile, other routes answer `403 ACCOUNT_DELETED` for this identity; `POST /api/me/sync` never recreates the profile.",
      security: PROTECTED,
      responses: withAuth(
        {
          "204": { description: "Deleted (also when a previous call had already erased the profile)" },
          "409": errors("Active bookings or open gift card requests: nothing changed", [
            {
              message: "The account has active bookings or open gift card requests",
              code: "ACCOUNT_DELETION_BLOCKED",
              activeBookings: [
                { id: BOOKING_ID, startsAt: "2027-03-02T08:00:00.000Z", endsAt: "2027-03-02T09:00:00.000Z", serviceName: "Massage example", phase: "upcoming" },
              ],
              openGiftCardRequests: [{ id: GIFT_CARD_ID, status: "in_progress", createdAt: "2027-03-01T07:00:00.000Z" }],
            },
          ]),
          "502": errors("The profile was erased but Firebase could not delete the user: send the same request again (shown to the user as \"could not delete the account, try again\")", [
            { message: "The account could not be deleted; retry", code: "ACCOUNT_DELETION_FAILED" },
          ]),
        },
        {
          "403": [
            { message: "This account cannot be deleted here", code: "ACCOUNT_DELETION_FORBIDDEN" },
          ],
          "503": [{ message: "The account is busy; retry shortly", code: "ACCOUNT_DELETION_BUSY", retryAfterSeconds: 2 }],
        },
      ),
    }),
  },
  "/api/me/marketing/subscription": {
    post: op({
      operationId: "requestOwnSubscription",
      tags: ["Marketing"],
      summary: "Subscribe the signed-in user's own address (verified: at once; unverified: double opt-in)",
      description:
        "Explicit (re-)subscription of the signed-in user's own email (from the verified Firebase token; there is no address in the body), also after unsubscribing. **Verified email** (`email_verified` in the token): active at once, `200 { outcome: \"subscribed\", welcomeEmail, marketing }` and a 'you are subscribed' email with an unsubscribe link; a waiting confirmation link stops working; `already_subscribed` when it was active (no email). A failed welcome email never undoes the subscription (`welcomeEmail: \"not_sent\"`, or `\"unknown\"` after a timeout). **Unverified email**: double opt-in, `202`, subscribed only after the emailed link (POST /api/marketing/subscriptions/confirm); at most one confirmation email per address per 10 minutes: inside that interval (or while a provider rate limit lasts) `no_action` with `retryAfterSeconds`; when the outcome of sending is unknown (timeout), `no_action` too. Registered users only (not guests); only when marketing is enabled.",
      security: PROTECTED,
      requestBody: { required: true, content: json(input(ownSubscriptionSchema), { consentTextVersion: MARKETING_CONSENT_TEXT_VERSION }) },
      responses: withAuth(
        {
          "200": ok("Verified email: subscribed now, or already subscribed", ref("OwnSubscriptionRequested"), {
            outcome: "subscribed",
            welcomeEmail: "sent",
            marketing: {
              subscribed: true,
              pendingConfirmation: false,
              consentGivenAt: "2027-02-20T10:06:00.000Z",
              consentSource: "account_request",
              consentTextVersion: MARKETING_CONSENT_TEXT_VERSION,
              unsubscribedAt: null,
            },
          }),
          "202": ok("Unverified email: confirmation requested", ref("OwnSubscriptionRequested"), { outcome: "no_action", retryAfterSeconds: 412 }),
          "400": errors("Invalid body", [validation("consentTextVersion"), INVALID_JSON]),
          "404": errors("Marketing is not enabled", [{ message: "Not found", code: "NOT_FOUND" }]),
          "409": errors("The consent text shown is outdated", [
            { message: "The consent text shown is outdated; reload and show the current one", code: "CONSENT_TEXT_OUTDATED", currentConsentTextVersion: MARKETING_CONSENT_TEXT_VERSION },
          ]),
        },
        {
          "403": [
            { message: "A registered account with an email is required; guests use the subscription form", code: "REGISTERED_ACCOUNT_REQUIRED" },
            { message: "This test environment sends marketing emails to approved test addresses only", code: "TEST_RECIPIENT_NOT_ALLOWED" },
          ],
          "503": [
            { message: "The confirmation email could not be sent; retry in 600 seconds", code: "CONFIRMATION_EMAIL_NOT_SENT", retryAfterSeconds: 600 },
          ],
        },
      ),
    }),
    delete: op({
      operationId: "unsubscribeOwn",
      tags: ["Marketing"],
      summary: "Unsubscribe from offers",
      description: "Marketing only; booking emails are not affected. Works even when marketing emails are switched off. Idempotent. Requires a verified email.",
      security: PROTECTED,
      responses: withAuth(
        { "200": ok("The profile after unsubscribing", ref("ProfileView"), PROFILE_EXAMPLE) },
        { "403": [{ message: "Verify your email first", code: "EMAIL_NOT_VERIFIED" }] },
      ),
    }),
  },
  "/api/me/sessions/revoke": {
    post: op({
      operationId: "revokeSessions",
      tags: ["Profile"],
      summary: "Sign out everywhere",
      description: "Revokes the caller's Firebase refresh tokens; ID tokens issued before now are rejected from the next request on (`401 SESSION_REVOKED`). Any signed-in user.",
      security: PROTECTED,
      responses: withAuth({ "204": { description: "Revoked" } }),
    }),
  },

  "/api/marketing/subscriptions": {
    post: op({
      operationId: "requestSubscription",
      tags: ["Marketing"],
      summary: "Subscription form (no account needed)",
      description:
        "Starts the double opt-in for an address. The answer is the same for new, pending, recently emailed and already subscribed addresses (reveals nothing). At most one confirmation email per address per 10 minutes; after a provider rate limit, none until its Retry-After. Public; only when marketing is enabled.",
      security: PUBLIC,
      requestBody: { required: true, content: json(input(subscribeSchema), { email: "anna@example.invalid", consentTextVersion: MARKETING_CONSENT_TEXT_VERSION }) },
      responses: {
        "202": ok("Requested", object({ code: { const: "SUBSCRIPTION_REQUESTED" }, message: { type: "string" } }), {
          code: "SUBSCRIPTION_REQUESTED",
          message: "If this address can receive email and is not subscribed yet, a confirmation link has been sent to it.",
        }),
        "400": errors("Invalid body", [validation("email"), INVALID_JSON]),
        "403": errors("Test environment only (MARKETING_RECIPIENT_ALLOWLIST): the address is not an approved test address; nothing was recorded or sent", [{ message: "This test environment sends marketing emails to approved test addresses only", code: "TEST_RECIPIENT_NOT_ALLOWED" }]),
        "409": errors("The consent text shown is outdated", [
          { message: "The consent text shown is outdated; reload and show the current one", code: "CONSENT_TEXT_OUTDATED", currentConsentTextVersion: MARKETING_CONSENT_TEXT_VERSION },
        ]),
        "503": errors(
          "The provider certainly did not accept the email. retryAfterSeconds (= Retry-After header = the number in the message): after a provider rate limit, the remaining block of the address (provider's Retry-After or 10 minutes); otherwise 60",
          [{ message: "The confirmation email could not be sent; retry in 600 seconds", code: "CONFIRMATION_EMAIL_NOT_SENT", retryAfterSeconds: 600 }],
          true,
        ),
      },
    }),
  },
  "/api/marketing/subscriptions/confirm": {
    post: op({
      operationId: "confirmSubscription",
      tags: ["Marketing"],
      summary: "Confirm the subscription (link from the email)",
      description: "The token comes from the confirmation link (`/marketing/confirm?token=…` of the frontend). Single use; a later link replaces earlier ones. Public; only when marketing is enabled.",
      security: PUBLIC,
      requestBody: { required: true, content: json(input(actionTokenSchema), { token: "<token from the emailed link>" }) },
      responses: {
        "200": ok("Subscribed", object({ code: { enum: ["SUBSCRIBED", "ALREADY_SUBSCRIBED"] }, message: { type: "string" } }), {
          code: "SUBSCRIBED",
          message: "Subscription to offers confirmed.",
        }),
        "400": errors("Invalid, expired, used or replaced link", [{ message: "Invalid or expired link", code: "INVALID_ACTION_TOKEN" }, validation("token")]),
      },
    }),
  },
  "/api/marketing/subscriptions/unsubscribe": {
    post: op({
      operationId: "unsubscribeByLink",
      tags: ["Marketing"],
      summary: "Unsubscribe (link from an email)",
      description: "The token comes from the unsubscribe link of a marketing email. Same answer whether or not the subscription exists. Booking emails are not affected. Public; only when marketing is enabled.",
      security: PUBLIC,
      requestBody: { required: true, content: json(input(actionTokenSchema), { token: "<token from the emailed link>" }) },
      responses: {
        "200": ok("Unsubscribed", object({ code: { const: "UNSUBSCRIBED" }, message: { type: "string" } }), {
          code: "UNSUBSCRIBED",
          message: "You will no longer receive marketing emails. Emails about your account and bookings are not affected.",
        }),
        "400": errors("Invalid link", [{ message: "Invalid or expired link", code: "INVALID_ACTION_TOKEN" }, validation("token")]),
      },
    }),
  },
  "/api/marketing/subscriptions/unsubscribe/one-click": {
    post: op({
      operationId: "unsubscribeOneClick",
      tags: ["Marketing"],
      summary: "One-click unsubscribe (List-Unsubscribe-Post, RFC 8058)",
      description: "The URL of the `List-Unsubscribe` header of offers emails; mail clients POST to it directly (body `List-Unsubscribe=One-Click`, form-encoded, not required). The token in the query is the subscriber's unsubscribe token. Same answer whether or not the subscription exists. Not for the frontend: its page uses `POST /api/marketing/subscriptions/unsubscribe`. Public; only when marketing is enabled.",
      security: PUBLIC,
      parameters: [queryParam("token", "Unsubscribe token from the email's header", true, "<token>")],
      responses: {
        "200": ok("Unsubscribed", object({ code: { const: "UNSUBSCRIBED" }, message: { type: "string" } }), {
          code: "UNSUBSCRIBED",
          message: "You will no longer receive marketing emails.",
        }),
        "400": errors("Invalid link", [{ message: "Invalid or expired link", code: "INVALID_ACTION_TOKEN" }]),
      },
    }),
  },

  "/api/bookings": {
    post: op({
      operationId: "createBooking",
      tags: ["Bookings"],
      summary: "Book a service",
      description:
        "Confirmed at once. The server computes the end, duration and price (the sale price if a sale is active at this moment), under the calendar lock. Only a booking-ready client (registered, verified email, name, phone; not an admin). Requires `Idempotency-Key` (see Idempotency-Key). The response does not wait for or promise an email; `notification` shows its state.",
      security: PROTECTED,
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description: "8–128 characters [A-Za-z0-9_-]; one per booking attempt. Repeat it to retry safely.",
          schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$" },
          example: "3f0e1c9a-6f5b-4c1e-9d7a-2b8c4e6f1a20",
        },
      ],
      requestBody: { required: true, content: json(input(createBookingSchema), { serviceId: SERVICE_ID, startsAt: "2027-03-02T09:00:00+01:00" }) },
      responses: withAuth(
        {
          "201": ok("Booked", object({ booking: ref("Booking") }), { booking: { ...BOOKING_EXAMPLE, notification: { event: "created", status: "pending", reason: null } } }),
          "200": ok("Repeat of an earlier request with the same key: the original booking", object({ booking: ref("Booking") }), { booking: BOOKING_EXAMPLE }, {
            "Idempotent-Replayed": { description: "true", schema: { type: "string", const: "true" } },
          }),
          "400": errors("Invalid body or key", [
            validation("startsAt"),
            { message: "Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" },
            { message: "Idempotency-Key must be 8–128 characters of A–Z, a–z, 0–9, _ or -", code: "IDEMPOTENCY_KEY_INVALID" },
            INVALID_JSON,
          ]),
          "404": errors("Unknown service", [{ message: "Service not found", code: "SERVICE_NOT_FOUND" }]),
          "409": errors("Not possible", [
            { message: "The requested time is not available", code: "SLOT_UNAVAILABLE", reason: "taken" },
            { message: "This service is no longer available for booking", code: "SERVICE_NOT_BOOKABLE" },
          ]),
          "422": errors("Key reused for another request", [{ message: "This Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }]),
        },
        {
          "403": [{ message: "Profile is not ready for booking", code: "BOOKING_NOT_READY", blockers: ["email_not_verified", "phone_missing"] }],
          "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }],
        },
      ),
    }),
    get: op({
      operationId: "listOwnBookings",
      tags: ["Bookings"],
      summary: "The caller's bookings",
      description: "Own bookings only, cancelled and past included. Any signed-in user (guests see their own).",
      security: PROTECTED,
      responses: withAuth({ "200": ok("Own bookings", object({ bookings: { type: "array", items: ref("Booking") } }), { bookings: [BOOKING_EXAMPLE] }) }),
    }),
  },
  "/api/bookings/{bookingId}": {
    get: op({
      operationId: "getOwnBooking",
      tags: ["Bookings"],
      summary: "One own booking",
      description: "With history and the client's email state. Someone else's booking is 404 (never 403). Any signed-in user.",
      security: PROTECTED,
      parameters: [bookingIdParam],
      responses: withAuth({
        "200": ok("The booking", object({ booking: ref("Booking") }), { booking: BOOKING_EXAMPLE }),
        "404": errors("Not found (or not yours)", [{ message: "Booking not found", code: "BOOKING_NOT_FOUND" }]),
      }),
    }),
  },
  "/api/bookings/{bookingId}/reschedule": {
    post: op({
      operationId: "rescheduleBooking",
      tags: ["Bookings"],
      summary: "Move an own booking",
      description: `Only the owning, booking-ready client, while at least ${hours(rules.minLeadWorkingMinutes)} of working time remain before the current start, the same rule as for a new booking (until \`deadlines.rescheduleUntil\`, inclusive); the new start follows the time rules. Service and agreed price stay. Atomic: if the new time is not free nothing changes. Repeating a successful request answers \`changed: false\`.`,
      security: PROTECTED,
      parameters: [bookingIdParam],
      requestBody: { required: true, content: json(input(rescheduleBookingSchema), { startsAt: "2027-03-03T10:00:00+01:00" }) },
      responses: withAuth(
        {
          "200": ok("Moved (or already at that time)", object({ booking: ref("Booking"), changed: { type: "boolean" } }), { booking: BOOKING_EXAMPLE, changed: true }),
          "400": errors("Invalid body", [validation("startsAt"), INVALID_JSON]),
          "404": errors("Not found (or not yours)", [{ message: "Booking not found", code: "BOOKING_NOT_FOUND" }]),
          "409": errors("Not possible", [
            { message: "A booking can be moved only while at least 2 working hours remain before it", code: "RESCHEDULE_WINDOW_CLOSED" },
            { message: "The booking is cancelled", code: "BOOKING_NOT_ACTIVE" },
            { message: "The requested time is not available", code: "SLOT_UNAVAILABLE", reason: "too_soon" },
          ]),
        },
        {
          "403": [{ message: "Profile is not ready for booking", code: "BOOKING_NOT_READY", blockers: ["phone_missing"] }],
          "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }],
        },
      ),
    }),
  },
  "/api/bookings/{bookingId}/cancel": {
    post: op({
      operationId: "cancelOwnBooking",
      tags: ["Bookings"],
      summary: "Cancel an own booking",
      description: `While at least ${hours(rules.minLeadWorkingMinutes)} of working time remain before the start: the same limit as rescheduling (until \`deadlines.cancelUntil\` = \`deadlines.rescheduleUntil\`, inclusive); later \`409 CANCELLATION_WINDOW_CLOSED\`. Body empty or \`{}\`. Frees the time; the booking stays in the history. A repeat answers \`changed: false\` (also after the limit). Owner only (guests included).`,
      security: PROTECTED,
      parameters: [bookingIdParam],
      requestBody: { required: false, content: json({ type: "object", additionalProperties: false }, {}) },
      responses: withAuth(
        {
          "200": ok("Cancelled (or already)", object({ booking: ref("Booking"), changed: { type: "boolean" } }), {
            booking: { ...BOOKING_EXAMPLE, status: "cancelled", phase: "cancelled", deadlines: CANCELLED_DEADLINES },
            changed: true,
          }),
          "400": errors("Invalid body", [validation("x"), INVALID_JSON]),
          "404": errors("Not found (or not yours)", [{ message: "Booking not found", code: "BOOKING_NOT_FOUND" }]),
          "409": errors("Less than 2 working hours before the start", [
            { message: "A booking can be cancelled online only while at least 2 working hours remain before it", code: "CANCELLATION_WINDOW_CLOSED" },
          ]),
        },
        { "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },

  "/api/gift-card-requests": {
    post: op({
      operationId: "createGiftCardRequest",
      tags: ["Gift card requests"],
      summary: "Ask the studio for a gift card",
      description: `A request handled by hand by the studio: no online payment, no card code, no tracking of its use. Only a client ready as for booking (registered, verified email, name, phone; not an admin). Name and phone come from the profile, the email from the verified identity: the body never carries contacts (unknown fields are \`400\`). They are copied into the request: later profile changes do not touch it. The phone is format-checked, not verified. Currency EUR, set by the server; any whole number of cents > 0 within the stored range (no fixed values, no minimum or maximum). \`description\`: optional, at most ${String(MAX_DESCRIPTION_LENGTH)} characters after trimming; empty or only spaces is stored as null; no control characters except line breaks and tabs. \`preferredContactChannel\`: how the client wants to be contacted by hand (\`whatsapp\` is only a preference, there is no WhatsApp integration). Requires \`Idempotency-Key\` (see Idempotency-Key; one key per request the client decides to send). At most ${GIFT_CARD_LIMIT_PER_DAY} new requests per client in 24 hours (replays do not count). The studio gets one email at once (no delay); \`notification\` shows its state, separate from \`status\`: a failed email never cancels the request. The client gets one acknowledgement email ("Votre demande de carte cadeau est bien reçue") at the verified address, once per request. Does not take the masseuse's time (no calendar lock).`,
      security: PROTECTED,
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description: "8–128 characters [A-Za-z0-9_-]; one per request the client decides to send. Repeat it with the same body to retry safely.",
          schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$" },
          example: "6a1f0c9e-3b2d-4e5f-8a7b-9c0d1e2f3a4b",
        },
      ],
      requestBody: {
        required: true,
        content: json(input(createGiftCardRequestSchema), { amountCents: 15000, description: "Pour l’anniversaire de ma sœur", preferredContactChannel: "whatsapp" }),
      },
      responses: withAuth(
        {
          "201": ok("Request recorded (status new)", object({ giftCardRequest: ref("GiftCardRequest") }), { giftCardRequest: GIFT_CARD_EXAMPLE }),
          "200": ok("Repeat of an earlier request with the same key: the original request", object({ giftCardRequest: ref("GiftCardRequest") }), { giftCardRequest: { ...GIFT_CARD_EXAMPLE, notification: { status: "accepted", reason: null } } }, {
            "Idempotent-Replayed": { description: "true", schema: { type: "string", const: "true" } },
          }),
          "400": errors("Invalid body or key", [
            validation("amountCents"),
            { message: "Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" },
            { message: "Idempotency-Key must be 8–128 characters of A–Z, a–z, 0–9, _ or -", code: "IDEMPOTENCY_KEY_INVALID" },
            INVALID_JSON,
          ]),
          "422": errors("Key reused for another request", [{ message: "This Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }]),
          "429": errors(
            "Too many requests of this client in 24 hours",
            [{ message: "Too many gift card requests; retry later", code: "GIFT_CARD_REQUEST_LIMIT_REACHED", retryAfterSeconds: 3600 }],
            true,
          ),
        },
        {
          "403": [{ message: "Profile is not ready for a gift card request", code: "GIFT_CARD_REQUEST_NOT_READY", blockers: ["email_not_verified", "phone_missing"] }],
          "503": [{ message: "Gift card requests are busy; retry shortly", code: "GIFT_CARD_REQUEST_BUSY", retryAfterSeconds: 2 }],
        },
      ),
    }),
  },

  "/api/admin/schedule": {
    get: op({
      operationId: "getSchedule",
      tags: ["Admin: schedule"],
      summary: "Weekly schedule and exceptions",
      description: "Weekly working intervals and every date exception from today on. Verified administrator only.",
      security: PROTECTED,
      responses: withAuth({ "200": ok("The schedule", ref("Schedule"), SCHEDULE_EXAMPLE) }, adminOnly()),
    }),
  },
  "/api/admin/schedule/weekly": {
    put: op({
      operationId: "replaceWeeklySchedule",
      tags: ["Admin: schedule"],
      summary: "Replace the whole weekly schedule",
      description:
        `All weekly intervals at once (days without intervals are days off). Per weekday at most 6 intervals that must not overlap; start before end. Dates with an exception keep it. ${KEEP_BOOKINGS_RULE} Verified administrator only.`,
      security: PROTECTED,
      requestBody: { required: true, content: json(input(weeklyScheduleSchema), { intervals: SCHEDULE_EXAMPLE.weekly, keepBookings: true }) },
      responses: withAuth(
        {
          "200": ok("The new schedule, with the bookings left outside", ref("ScheduleChangeResult"), { ...SCHEDULE_EXAMPLE, bookings: [OUTSIDE_BOOKING_EXAMPLE] }),
          "400": errors("Invalid body", [validation("intervals"), INVALID_JSON]),
          "409": errors("Active bookings would fall outside the working hours", [scheduleConflict()]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/schedule/days": {
    get: op({
      operationId: "getScheduleDays",
      tags: ["Admin: schedule"],
      summary: "Hours in effect on each date of a range (a week, a month)",
      description: `Every date from \`from\` to \`to\` (inclusive, at most ${String(MAX_DAYS_PER_REQUEST)} dates) with its working hours: the exception of the date if set, else the weekly rule. \`effective.intervals\` stays the working hours; \`blocks\` lists the blocks overlapping the date (their time is not cut out of the hours). Verified administrator only.`,
      security: PROTECTED,
      parameters: [queryParam("from", "First date (required)", true, "2027-03-01"), queryParam("to", "Last date (required)", true, "2027-03-07")],
      responses: withAuth(
        {
          "200": ok("Hours of each date", ref("ScheduleDays"), SCHEDULE_DAYS_EXAMPLE),
          "400": errors("Missing or invalid dates, or too long a range", [validation("to")]),
        },
        adminOnly(),
      ),
    }),
    put: op({
      operationId: "setScheduleDays",
      tags: ["Admin: schedule"],
      summary: "Set the hours of several dates at once (a week, a month)",
      description: `1–${String(MAX_DAYS_PER_REQUEST)} dates, each at most once: \`{ "date", "closed": true }\` for a day off, \`{ "date", "intervals": [...] }\` (1–6, not overlapping) for own working hours (different on each date if needed), or \`{ "date", "useWeekly": true }\` to go back to the weekly rule. All or nothing. ${KEEP_BOOKINGS_RULE} Returns the hours now in effect on these dates. Verified administrator only.`,
      security: PROTECTED,
      requestBody: {
        required: true,
        content: json(input(scheduleDaysSchema), {
          days: [
            { date: "2027-03-01", intervals: [{ start: "09:00", end: "13:00" }, { start: "14:00", end: "20:30" }] },
            { date: "2027-03-02", closed: true },
            { date: "2027-03-03", useWeekly: true },
          ],
          keepBookings: true,
        }),
      },
      responses: withAuth(
        {
          "200": ok("Hours now in effect on these dates, with the bookings left outside", ref("ScheduleDaysChangeResult"), { ...SCHEDULE_DAYS_EXAMPLE, bookings: [] }),
          "400": errors("Invalid body", [validation("days"), INVALID_JSON]),
          "409": errors("Active bookings would fall outside the working hours", [scheduleConflict()]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/schedule/closures": {
    post: op({
      operationId: "closeScheduleDates",
      tags: ["Admin: schedule"],
      summary: "Close dates for new bookings and moves (existing bookings stay)",
      description: `1–${String(MAX_DAYS_PER_REQUEST)} distinct dates, all at once under the calendar lock. A closure is a layer on top of the date's schedule: no new booking or move to these dates, time freed later by a cancellation or a move stays closed. Existing bookings stay valid, are not cancelled and are listed in \`bookings\` so the clients can be contacted. Closing a closed date again changes nothing. Other schedule changes keep their \`409 SCHEDULE_CONFLICT\` checks. Verified administrator only.`,
      security: PROTECTED,
      requestBody: { required: true, content: json(input(scheduleClosuresSchema), { dates: ["2027-03-10", "2027-03-11"] }) },
      responses: withAuth(
        {
          "200": ok("The dates, now closed, and their bookings", ref("ScheduleClosureResult"), {
            timeZone: "Europe/Paris",
            days: [CLOSED_DAY_EXAMPLE],
            bookings: [
              { bookingId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", date: "2027-03-10", startsAt: "2027-03-10T09:00:00.000Z", endsAt: "2027-03-10T10:00:00.000Z", serviceName: "Massage 60" },
            ],
          }),
          "400": errors("Invalid body", [validation("dates"), INVALID_JSON]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/schedule/closures/reopen": {
    post: op({
      operationId: "reopenScheduleDates",
      tags: ["Admin: schedule"],
      summary: "Remove the closures of dates",
      description: `1–${String(MAX_DAYS_PER_REQUEST)} distinct dates. Only the closures go: each date's own schedule (its exception, else the weekly rule) applies again — which may itself have no hours (\`effective.open: false\`). Reopening an open date changes nothing. Verified administrator only.`,
      security: PROTECTED,
      requestBody: { required: true, content: json(input(scheduleClosuresSchema), { dates: ["2027-03-10"] }) },
      responses: withAuth(
        {
          "200": ok("The dates with their schedule in effect again", ref("ScheduleDays"), {
            timeZone: "Europe/Paris",
            days: [{ ...CLOSED_DAY_EXAMPLE, ...OPEN([{ start: "09:00", end: "20:30" }]) }],
          }),
          "400": errors("Invalid body", [validation("dates"), INVALID_JSON]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/services": {
    get: op({
      operationId: "listAdminServices",
      tags: ["Admin: seasonal sales"],
      summary: "Bookable services with their regular prices and sales",
      description: "Every bookable (not archived) service variant with its regular price and all its sales (scheduled, active, finished), oldest first. Verified administrator only.",
      security: PROTECTED,
      responses: withAuth(
        {
          "200": ok("Services", ref("AdminServiceList"), {
            timeZone: "Europe/Paris",
            services: [{ id: SERVICE_ID, name: "Massage example", durationMinutes: 60, priceCents: 8500, currency: "EUR", sales: [SALE_EXAMPLE] }],
          }),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/service-sales": {
    post: op({
      operationId: "createServiceSales",
      tags: ["Admin: seasonal sales"],
      summary: "Create sales of several services for one period (all or nothing)",
      description: `One period of local dates (${rules.timeZone}), inclusive: from 00:00 of \`startsOn\` to 24:00 of \`endsOn\`; when \`startsOn\` is today the sale starts now (\`startsAt\` = the moment it is created), so only the part of the period still to come is checked for overlaps; up to ${String(MAX_SALE_ITEMS)} items, one per service, each with its sale price in whole cents. Checks: \`startsOn\` today or later, \`startsOn\` ≤ \`endsOn\`; each service exists and is not archived; 0 < \`salePriceCents\` < its regular price. Invalid items are reported together (\`400 VALIDATION_FAILED\`, \`errors[].field\` = \`["items", index, "serviceId" | "salePriceCents"]\`). A service that already has a sale overlapping the period: \`409 SALE_OVERLAP\` with \`saleConflicts\`. Nothing is written unless every item is valid. Bookings created from then on for a visit in the period get the sale price; existing bookings keep theirs. Requires \`Idempotency-Key\`: a repeat with the same body returns the sales it created that still exist (\`200\`, \`Idempotent-Replayed: true\`); the same key with another body is \`422 IDEMPOTENCY_KEY_REUSED\`. Verified administrator only.`,
      security: PROTECTED,
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description: "8–128 characters [A-Za-z0-9_-]; one per batch the admin decides to create. Repeat it to retry safely.",
          schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$" },
          example: "6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a",
        },
      ],
      requestBody: {
        required: true,
        content: json(input(createSalesSchema), { startsOn: "2027-03-01", endsOn: "2027-03-14", items: [{ serviceId: SERVICE_ID, salePriceCents: 6900 }] }),
      },
      responses: withAuth(
        {
          "201": ok("Created", ref("AdminSaleBatchResult"), { timeZone: "Europe/Paris", sales: [{ ...SALE_EXAMPLE, status: "scheduled" }] }),
          "200": ok("Repeat of an earlier request with the same key: its sales as they are now", ref("AdminSaleBatchResult"), { timeZone: "Europe/Paris", sales: [SALE_EXAMPLE] }, {
            "Idempotent-Replayed": { description: "true", schema: { type: "string", const: "true" } },
          }),
          "400": errors("Invalid body, items or key", [
            {
              message: "Validation failed",
              code: "VALIDATION_FAILED",
              errors: [{ field: ["items", 1, "salePriceCents"], message: "must be below the regular price (8500 cents)" }],
            },
            { message: "Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" },
            INVALID_JSON,
          ]),
          "409": errors("A service already has a sale in this period", [
            {
              message: "A service already has a sale in this period",
              code: "SALE_OVERLAP",
              saleConflicts: [
                {
                  itemIndex: 0,
                  serviceId: SERVICE_ID,
                  serviceName: "Massage example",
                  sale: { id: SALE_ID, salePriceCents: 6900, startsOn: "2027-03-01", endsOn: "2027-03-14", startsAt: "2027-02-28T23:00:00.000Z", endsAt: "2027-03-14T23:00:00.000Z" },
                },
              ],
            },
          ]),
          "422": errors("Key reused for another request", [{ message: "This Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }]),
        },
        { ...adminOnly(), "503": [{ message: "The catalogue is busy; retry shortly", code: "SALE_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/service-sales/{saleId}": {
    patch: op({
      operationId: "updateServiceSale",
      tags: ["Admin: seasonal sales"],
      summary: "Change the price and/or the dates of a sale that has not started",
      description: "Only a scheduled sale (its start still to come); a sale that has started cannot be changed, only ended (`409 SALE_ALREADY_STARTED`, then `POST …/end`). Any of `salePriceCents`, `startsOn`, `endsOn`; the others keep their values. The result is checked like a new sale (`400`: `startsOn` today or later, `startsOn` ≤ `endsOn`, price below the regular price, service not archived; `409 SALE_OVERLAP` with another sale of the service). Existing bookings keep their price. Repeating a request changes nothing (`changed: false`). Verified administrator only.",
      security: PROTECTED,
      parameters: [saleIdParam],
      requestBody: { required: true, content: json(input(updateSaleSchema), { endsOn: "2027-03-21" }) },
      responses: withAuth(
        {
          "200": ok("The sale now", ref("AdminSaleUpdateResult"), {
            timeZone: "Europe/Paris",
            sale: { ...SALE_EXAMPLE, endsOn: "2027-03-21", endsAt: "2027-03-21T23:00:00.000Z", updatedAt: "2027-03-05T09:00:00.000Z" },
            changed: true,
          }),
          "400": errors("Invalid body", [validation("endsOn"), INVALID_JSON]),
          "404": errors("No such sale", [{ message: "Sale not found", code: "SALE_NOT_FOUND" }]),
          "409": errors("Already started, or another sale of the service in the period", [
            { message: "This sale has already started: it can only be ended", code: "SALE_ALREADY_STARTED", saleStatus: "active" },
            { message: "A service already has a sale in this period", code: "SALE_OVERLAP" },
          ]),
        },
        { ...adminOnly(), "503": [{ message: "The catalogue is busy; retry shortly", code: "SALE_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
    delete: op({
      operationId: "deleteServiceSale",
      tags: ["Admin: seasonal sales"],
      summary: "Delete a sale that has not started",
      description: "Only a scheduled sale (its start still to come); a started one is `409 SALE_ALREADY_STARTED` (end it instead). Bookings already made keep their price. Verified administrator only.",
      security: PROTECTED,
      parameters: [saleIdParam],
      responses: withAuth(
        {
          "200": ok("Deleted", ref("AdminSaleDeleted"), { id: SALE_ID, deleted: true }),
          "404": errors("No such sale", [{ message: "Sale not found", code: "SALE_NOT_FOUND" }]),
          "409": errors("Already started", [
            { message: "This sale has already started: it can only be ended", code: "SALE_ALREADY_STARTED", saleStatus: "active" },
          ]),
        },
        { ...adminOnly(), "503": [{ message: "The catalogue is busy; retry shortly", code: "SALE_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/gift-cards": {
    post: op({
      operationId: "issueGiftCard",
      tags: ["Admin: gift cards"],
      summary: "Issue a gift card and email it",
      description: "A card sold outside the site (no payment, no code here). `kind: \"service\"` with `serviceId` (a bookable service = massage + duration; its name and duration are kept on the card; unknown or archived: `404 SERVICE_NOT_FOUND`) or `kind: \"amount\"` with `amountCents` (> 0, whole cents) or `kind: \"abonnement\"` with `abonnement` `{ name, sessions, durationMinutes }` (a package of sessions as listed by the site, kept as given: name one line 1–120, sessions 2–50, minutes 15–240; its emails show the name and \"sessions × duration\", no price). `serialNumber`: 1–40 letters, digits, `-`, `/` or spaces, trimmed, unique regardless of case (`409 GIFT_CARD_SERIAL_TAKEN`). `recipient` (required): first and last name (1–80); `email` optional since 2026-12-21 (an empty string meaning none). At least one address, the giver's or the receiver's: otherwise `400 VALIDATION_ERROR` on `sender.email`. `sender` (optional): absent, `null`, `{}` or only empty strings mean no giver (`sender: null` in the card); otherwise each of `firstName`, `lastName` (1–80) and `email` is optional, an empty string meaning the same as a missing field. Without the giver's name the receiver's email does not mention the giver; the giver gets an email only with an address of their own. `issuedOn` (Paris date, default today); `validUntil` (default `issuedOn` + 6 calendar months, the last day of the month when that day does not exist; not before `issuedOn`). Optional `giftCardRequestId` (an existing request). Retention: 12 months after `validUntil` the names and emails are erased (`sender` and `recipient` become `null`, `personalDataErasedAt` is set); number, kind, service, amount or abonnement, dates and author stay. The emails (giver and receiver; only the receiver's when the giver has no address or the same one; only the giver's when the receiver has none) are queued in the outbox in the same transaction and sent by the notifications worker; in a test environment only to approved test addresses. Requires `Idempotency-Key`: a repeat returns the card (`200`, `Idempotent-Replayed: true`) and queues nothing; the same key with another body is `422 IDEMPOTENCY_KEY_REUSED`. Verified administrator only.",
      security: PROTECTED,
      parameters: [idempotencyHeader("card to issue")],
      requestBody: {
        required: true,
        content: json(input(issueGiftCardSchema), {
          kind: "service",
          serviceId: SERVICE_ID,
          serialNumber: "CC-2026-0004",
          sender: { firstName: "Marie", lastName: "Dupont", email: "marie@example.invalid" },
          recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" },
        }),
      },
      responses: withAuth(
        {
          "201": ok("Issued; emails queued", ref("GiftCardResult"), { giftCard: { ...ISSUED_CARD_EXAMPLE, emails: { sender: { status: "pending", reason: null, requestedAt: "2026-12-02T09:00:00.000Z" }, recipient: { status: "pending", reason: null, requestedAt: "2026-12-02T09:00:00.000Z" } } } }),
          "200": ok("Repeat of an earlier request with the same key", ref("GiftCardResult"), { giftCard: ISSUED_CARD_EXAMPLE }, {
            "Idempotent-Replayed": { description: "true", schema: { type: "string", const: "true" } },
          }),
          "400": errors("Invalid body or key", [validation("serialNumber"), { message: "Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" }, INVALID_JSON]),
          "404": errors("Unknown or archived service", [{ message: "Service not found", code: "SERVICE_NOT_FOUND" }]),
          "409": errors("Number already used", [{ message: "This gift card number is already used", code: "GIFT_CARD_SERIAL_TAKEN" }]),
          "422": errors("Key reused for another request", [{ message: "This Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }]),
        },
        adminOnly(),
      ),
    }),
    get: op({
      operationId: "listGiftCards",
      tags: ["Admin: gift cards"],
      summary: "Issued gift cards, newest first",
      description: "Paginated like gift card requests (`page` from 1, `pageSize` 1–100, default 20). Each card with the state of its latest email per recipient. Verified administrator only.",
      security: PROTECTED,
      parameters: [queryParam("page", "Page, from 1 (default 1)", false, "1"), queryParam("pageSize", "1–100 (default 20)", false, "20")],
      responses: withAuth(
        { "200": ok("Cards", ref("GiftCardList"), { page: 1, pageSize: 20, total: 1, giftCards: [ISSUED_CARD_EXAMPLE] }), "400": errors("Invalid page", [validation("pageSize")]) },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/gift-cards/{giftCardId}": {
    get: op({
      operationId: "getGiftCard",
      tags: ["Admin: gift cards"],
      summary: "One issued gift card",
      description: "Verified administrator only.",
      security: PROTECTED,
      parameters: [giftCardIdParam],
      responses: withAuth({ "200": ok("The card", ref("GiftCardResult"), { giftCard: ISSUED_CARD_EXAMPLE }), "404": errors("No such card", [giftCardNotFoundError]) }, adminOnly()),
    }),
  },
  "/api/admin/gift-cards/{giftCardId}/resend": {
    post: op({
      operationId: "resendGiftCard",
      tags: ["Admin: gift cards"],
      summary: "Email the card again",
      description: "`to`: `sender`, `recipient` or `both`. When both addresses are the same only the receiver's email is sent. Without a giver's address: `sender` is `409 GIFT_CARD_SENDER_EMAIL_MISSING` (nothing queued, the key is not used up); `both` sends the receiver's email only. Without the receiver's address: `recipient` is `409 GIFT_CARD_RECIPIENT_EMAIL_MISSING`; `both` sends the giver's email only. A card whose names and emails were erased (retention) cannot be emailed: `409 GIFT_CARD_DATA_ERASED`. Queued in the outbox like at issue. Requires `Idempotency-Key`: a repeat queues nothing (`changed: false`, `Idempotent-Replayed: true`). Verified administrator only.",
      security: PROTECTED,
      parameters: [giftCardIdParam, idempotencyHeader("resend")],
      requestBody: { required: true, content: json(input(resendGiftCardSchema), { to: "recipient" }) },
      responses: withAuth(
        {
          "200": ok("Queued (or a repeat)", ref("GiftCardResendResult"), { giftCard: ISSUED_CARD_EXAMPLE, changed: true }),
          "400": errors("Invalid body or key", [validation("to"), INVALID_JSON]),
          "404": errors("No such card", [giftCardNotFoundError]),
          "409": errors("Personal data erased, or no address for the person in `to`", [
            { message: "The names and emails of this card were erased (retention period): it cannot be emailed", code: "GIFT_CARD_DATA_ERASED" },
            { message: "No email address was given for the giver of this card", code: "GIFT_CARD_SENDER_EMAIL_MISSING" },
            { message: "No email address was given for the receiver of this card", code: "GIFT_CARD_RECIPIENT_EMAIL_MISSING" },
          ]),
          "422": errors("Key reused for another request", [{ message: "This Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/marketing-campaigns": {
    get: op({
      operationId: "listCampaigns",
      tags: ["Admin: offers emails"],
      summary: "Offers emails with their statistics",
      description: `Newest first, with deliveries by status and today's use of the daily limit (\`dailyLimit\`, default ${String(DEFAULT_CAMPAIGN_DAILY_LIMIT)} campaign emails per Paris day for all campaigns together). Verified administrator only; only when marketing is enabled.`,
      security: PROTECTED,
      responses: withAuth({ "200": ok("Campaigns", ref("CampaignList"), { dailyLimit: DEFAULT_CAMPAIGN_DAILY_LIMIT, usedToday: 148, campaigns: [SENDING_CAMPAIGN_EXAMPLE] }) }, adminOnly()),
    }),
    post: op({
      operationId: "createCampaign",
      tags: ["Admin: offers emails"],
      summary: "Create a draft offers email",
      description: "`subject` (one line, 1–150 characters) and `intro` (1–2000 characters; blank lines separate paragraphs) are the admin's text, in French; the email's title is always \"Offre de saison\". `saleIds`: 1–30 seasonal sales in the email's order; each must exist and not have ended (`400`, `errors[].field = [\"saleIds\", index]`). Nothing is sent. Verified administrator only.",
      security: PROTECTED,
      requestBody: { required: true, content: json(input(createCampaignSchema), { subject: "Les offres de mars", intro: "Profitez de nos offres de saison.", saleIds: [SALE_ID] }) },
      responses: withAuth(
        {
          "201": ok("Draft created", ref("CampaignResult"), { campaign: CAMPAIGN_EXAMPLE }),
          "400": errors("Invalid body or sales", [{ message: "Validation failed", code: "VALIDATION_FAILED", errors: [{ field: ["saleIds", 0], message: "this sale has ended" }] }, INVALID_JSON]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/marketing-campaigns/{campaignId}": {
    get: op({
      operationId: "getCampaign",
      tags: ["Admin: offers emails"],
      summary: "One offers email",
      description: "Verified administrator only.",
      security: PROTECTED,
      parameters: [campaignIdParam],
      responses: withAuth({ "200": ok("The campaign", ref("CampaignResult"), { campaign: SENDING_CAMPAIGN_EXAMPLE }), "404": errors("No such campaign", [campaignNotFoundError]) }, adminOnly()),
    }),
    patch: op({
      operationId: "updateCampaign",
      tags: ["Admin: offers emails"],
      summary: "Change a draft",
      description: "Any of `subject`, `intro`, `saleIds` (replaces the list), with the checks of creating. Only a draft (`409 CAMPAIGN_NOT_DRAFT` otherwise). Verified administrator only.",
      security: PROTECTED,
      parameters: [campaignIdParam],
      requestBody: { required: true, content: json(input(updateCampaignSchema), { subject: "Nos offres de mars" }) },
      responses: withAuth(
        {
          "200": ok("The draft now", ref("CampaignResult"), { campaign: { ...CAMPAIGN_EXAMPLE, subject: "Nos offres de mars" } }),
          "400": errors("Invalid body or sales", [validation("subject"), INVALID_JSON]),
          "404": errors("No such campaign", [campaignNotFoundError]),
          "409": errors("Not a draft", [notDraftError]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/marketing-campaigns/{campaignId}/preview": {
    get: op({
      operationId: "previewCampaign",
      tags: ["Admin: offers emails"],
      summary: "The email as subscribers would get it now",
      description: "Rendered HTML and text, the List-Unsubscribe headers and the offers shown (the linked sales that have not ended). The unsubscribe link is a placeholder that changes nothing; missing studio settings show as `[STUDIO_ADDRESS]` etc. Verified administrator only.",
      security: PROTECTED,
      parameters: [campaignIdParam],
      responses: withAuth(
        {
          "200": ok("Preview", ref("CampaignPreview"), {
            subject: "Les offres de mars",
            html: "<!doctype html>…",
            text: "Offre de saison\n\nBonjour,\n…",
            headers: { "List-Unsubscribe": "<https://api.example.invalid/api/marketing/subscriptions/unsubscribe/one-click?token=…>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
            offers: [OFFER_EXAMPLE],
          }),
          "404": errors("No such campaign", [campaignNotFoundError]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/marketing-campaigns/{campaignId}/test": {
    post: op({
      operationId: "sendCampaignTest",
      tags: ["Admin: offers emails"],
      summary: "Send a test email to the admin's own address",
      description: "The email as it is now, subject prefixed `[Test]`, to the calling admin's email only, right away (outside the queue and the daily limit); its unsubscribe link changes nothing. Any status. In a test environment only to approved test addresses (`403 TEST_RECIPIENT_NOT_ALLOWED`). Needs the studio settings STUDIO_PHONE, STUDIO_EMAIL, STUDIO_ADDRESS and PUBLIC_API_URL (`409 CAMPAIGN_SENDER_DETAILS_MISSING` with `missingSettings`). `502 CAMPAIGN_TEST_NOT_SENT` when the provider did not accept it. Verified administrator only.",
      security: PROTECTED,
      parameters: [campaignIdParam],
      responses: withAuth(
        {
          "200": ok("Accepted by the provider for sending", object({ sentTo: { type: "string", format: "email" } }), { sentTo: "admin@example.invalid" }),
          "403": errors("Not an approved test address (test environment)", [{ message: "This test environment sends marketing emails to approved test addresses only", code: "TEST_RECIPIENT_NOT_ALLOWED" }]),
          "404": errors("No such campaign", [campaignNotFoundError]),
          "409": errors("Sender settings missing", [{ message: "Campaign emails are not configured on this server", code: "CAMPAIGN_SENDER_DETAILS_MISSING", missingSettings: ["PUBLIC_API_URL"] }]),
          "502": errors("Not accepted by the provider", [{ message: "The test email could not be sent; retry", code: "CAMPAIGN_TEST_NOT_SENT", providerCode: "provider_unavailable" }]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/marketing-campaigns/{campaignId}/launch": {
    post: op({
      operationId: "launchCampaign",
      tags: ["Admin: offers emails"],
      summary: "Launch a draft (once)",
      description: `Queues one email per confirmed subscriber (\`subscribed = true\`; at most one per address and campaign) and starts sending. Only a draft: a second launch (double click, another tab) is \`409 CAMPAIGN_NOT_DRAFT\` and queues nothing more. Needs at least one offer that has not ended (\`409 CAMPAIGN_NO_OFFERS\`), the sender settings (\`409 CAMPAIGN_SENDER_DETAILS_MISSING\`) and the notifications worker on this server (\`409 CAMPAIGN_SENDING_UNAVAILABLE\`). Sending: at most the daily limit (default ${String(DEFAULT_CAMPAIGN_DAILY_LIMIT)}) per Paris day, the rest the next day automatically; who unsubscribed meanwhile is skipped; before each batch the offers are re-read and ended sales leave the email; with none left the campaign stops (\`stopped_no_offers\`). With no subscriber the campaign is \`sent\` at once. Verified administrator only.`,
      security: PROTECTED,
      parameters: [campaignIdParam],
      responses: withAuth(
        {
          "200": ok("Launched", ref("CampaignResult"), { campaign: { ...SENDING_CAMPAIGN_EXAMPLE, stats: { queued: 420, sent: 0, failed: 0, skipped: 0 } } }),
          "404": errors("No such campaign", [campaignNotFoundError]),
          "409": errors("Not launchable", [
            notDraftError,
            { message: "The campaign has no running or upcoming offer", code: "CAMPAIGN_NO_OFFERS" },
            { message: "Campaign emails are not configured on this server", code: "CAMPAIGN_SENDER_DETAILS_MISSING", missingSettings: ["STUDIO_ADDRESS"] },
            { message: "Campaign emails cannot be sent from this server (booking notifications are off)", code: "CAMPAIGN_SENDING_UNAVAILABLE" },
          ]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/marketing-campaigns/{campaignId}/cancel": {
    post: op({
      operationId: "cancelCampaign",
      tags: ["Admin: offers emails"],
      summary: "Cancel a draft or the rest of the queue",
      description: "A draft or a campaign being sent becomes `cancelled`; queued emails not being sent at this moment are skipped (an email already handed to the provider stays sent). A finished campaign: `409 CAMPAIGN_ALREADY_FINISHED`. Verified administrator only.",
      security: PROTECTED,
      parameters: [campaignIdParam],
      responses: withAuth(
        {
          "200": ok("Cancelled", ref("CampaignResult"), { campaign: { ...SENDING_CAMPAIGN_EXAMPLE, status: "cancelled", stats: { queued: 0, sent: 148, failed: 0, skipped: 272 }, finishedAt: "2027-03-02T09:00:00.000Z" } }),
          "404": errors("No such campaign", [campaignNotFoundError]),
          "409": errors("Already finished", [{ message: "This campaign is already finished", code: "CAMPAIGN_ALREADY_FINISHED", campaignStatus: "sent" }]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/service-sales/{saleId}/end": {
    post: op({
      operationId: "endServiceSale",
      tags: ["Admin: seasonal sales"],
      summary: "End (cancel) a running sale now",
      description: "Only an active sale: `endsAt` and `endedEarlyAt` become now; bookings created from now on get the regular price, bookings already made keep their price. The confirmation step is the frontend's. A sale that has not started or is over: `409 SALE_NOT_ACTIVE` (delete a scheduled one instead). No body. Verified administrator only.",
      security: PROTECTED,
      parameters: [saleIdParam],
      responses: withAuth(
        {
          "200": ok("The sale now", ref("AdminSaleResult"), {
            timeZone: "Europe/Paris",
            sale: { ...SALE_EXAMPLE, endsOn: "2027-03-05", endsAt: "2027-03-05T10:00:00.000Z", status: "finished", endedEarlyAt: "2027-03-05T10:00:00.000Z", updatedAt: "2027-03-05T10:00:00.000Z" },
          }),
          "404": errors("No such sale", [{ message: "Sale not found", code: "SALE_NOT_FOUND" }]),
          "409": errors("Not running", [{ message: "Only a sale that is running can be ended", code: "SALE_NOT_ACTIVE", saleStatus: "scheduled" }]),
        },
        { ...adminOnly(), "503": [{ message: "The catalogue is busy; retry shortly", code: "SALE_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/schedule/blocks": {
    get: op({
      operationId: "listScheduleBlocks",
      tags: ["Admin: schedule"],
      summary: "Blocks of the calendar in a range of dates",
      description: `Blocks overlapping any local date from \`from\` to \`to\` (inclusive, at most ${String(MAX_DAYS_PER_REQUEST)} dates), by start. The same blocks are in \`GET /api/admin/schedule/days\` per date. Verified administrator only.`,
      security: PROTECTED,
      parameters: [queryParam("from", "First date (required)", true, "2027-03-01"), queryParam("to", "Last date (required)", true, "2027-03-07")],
      responses: withAuth(
        {
          "200": ok("Blocks", ref("ScheduleBlockList"), { timeZone: "Europe/Paris", blocks: [BLOCK_EXAMPLE] }),
          "400": errors("Missing or invalid dates, or too long a range", [validation("to")]),
        },
        adminOnly(),
      ),
    }),
    post: op({
      operationId: "createScheduleBlock",
      tags: ["Admin: schedule"],
      summary: "Block time in the calendar (e.g. a personal appointment)",
      description: `Time kept out of booking on top of the working hours: no new booking or move overlaps the block, and a ${String(rules.breakMinutes)}-minute break is kept on each side (a block 14:00–15:00 allows a session ending at 13:45 and the next start at 15:15; the grid after a block starts at its end plus the break). Blocks may overlap each other; their time merges. \`start\` and \`end\`: local time of ${rules.timeZone}, \`YYYY-MM-DDTHH:MM\` without an offset, minutes a multiple of 5; \`start\` and \`end\` lie on one local date: \`end\` may be \`…T24:00\` (the midnight ending that date, the same as the next date at 00:00; returned as the next date at 00:00), any later end is refused (\`400\`, field \`end\`). At least 15 minutes of real time; a whole local day is allowed also on the days of summer and winter time (23 or 25 real hours). Local times that do not exist (spring) or occur twice (autumn) on that date are refused (\`400\`). \`end\` must be in the future when written (\`400\`, field \`end\`); the start date is at most today + ${String(BLOCK_HORIZON_DAYS)} days. \`title\` 1–${String(BLOCK_TITLE_MAX_LENGTH)} characters, \`note\` optional, up to ${String(BLOCK_NOTE_MAX_LENGTH)} (both trimmed; an empty note is none). Refused with \`409 BLOCK_CONFLICT\` (listing them) if a confirmed booking or its break would touch the block or its breaks; nothing is cancelled. Checked and written under the calendar lock of bookings. No events and no emails. Requires \`Idempotency-Key\` (one per block the admin decides to create): a repeat with the same request returns the block as it is now (\`200\`, \`Idempotent-Replayed: true\`); the same key with another request is \`422 IDEMPOTENCY_KEY_REUSED\`; a repeat after the block was deleted is \`410 BLOCK_DELETED\` and never creates it again. Verified administrator only.`,
      security: PROTECTED,
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description: "8–128 characters [A-Za-z0-9_-]; one per block to create. Repeat it to retry safely.",
          schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$" },
          example: "5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
        },
      ],
      requestBody: {
        required: true,
        content: json(input(createBlockSchema), { title: "Rendez-vous personnel", start: "2027-03-03T14:00", end: "2027-03-03T15:00" }),
      },
      responses: withAuth(
        {
          "201": ok("Created", ref("ScheduleBlockResult"), { timeZone: "Europe/Paris", block: BLOCK_EXAMPLE }),
          "200": ok("Repeat of an earlier request with the same key: the block as it is now", ref("ScheduleBlockResult"), { timeZone: "Europe/Paris", block: BLOCK_EXAMPLE }, {
            "Idempotent-Replayed": { description: "true", schema: { type: "string", const: "true" } },
          }),
          "400": errors("Invalid body or key", [
            validation("end"),
            { message: "Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" },
            { message: "Idempotency-Key must be 8–128 characters of A–Z, a–z, 0–9, _ or -", code: "IDEMPOTENCY_KEY_INVALID" },
            INVALID_JSON,
          ]),
          "409": errors("Confirmed bookings in the way", [blockConflict()]),
          "410": errors("The block of this request was deleted", [{ message: "The block created by this request has been deleted", code: "BLOCK_DELETED" }]),
          "422": errors("Key reused for another request", [{ message: "This Idempotency-Key was already used for a different request", code: "IDEMPOTENCY_KEY_REUSED" }]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/schedule/blocks/{blockId}": {
    get: op({
      operationId: "getScheduleBlock",
      tags: ["Admin: schedule"],
      summary: "One block",
      description: "Verified administrator only.",
      security: PROTECTED,
      parameters: [blockIdParam],
      responses: withAuth(
        {
          "200": ok("The block", ref("ScheduleBlockResult"), { timeZone: "Europe/Paris", block: BLOCK_EXAMPLE }),
          "404": errors("No such block", [{ message: "Schedule block not found", code: "BLOCK_NOT_FOUND" }]),
        },
        adminOnly(),
      ),
    }),
    patch: op({
      operationId: "updateScheduleBlock",
      tags: ["Admin: schedule"],
      summary: "Change a block",
      description: "Any of `title`, `note` (`null` removes it), `start`, `end`; the others keep their values. The resulting bounds are checked by the rules of creating a block on every change, also of the title or note only (`400`): a past block can be read and deleted, not changed. Moved bounds are refused with `409 BLOCK_CONFLICT` if a confirmed booking or its break would touch them. Repeating a request changes nothing (`changed: false`). Under the calendar lock; no events and no emails. Verified administrator only.",
      security: PROTECTED,
      parameters: [blockIdParam],
      requestBody: { required: true, content: json(input(updateBlockSchema), { end: "2027-03-03T15:30" }) },
      responses: withAuth(
        {
          "200": ok("The block now", ref("ScheduleBlockUpdateResult"), { timeZone: "Europe/Paris", block: { ...BLOCK_EXAMPLE, end: "2027-03-03T15:30", endsAt: "2027-03-03T14:30:00.000Z", updatedAt: "2027-03-01T09:00:00.000Z" }, changed: true }),
          "400": errors("Invalid body", [validation("end"), INVALID_JSON]),
          "404": errors("No such block", [{ message: "Schedule block not found", code: "BLOCK_NOT_FOUND" }]),
          "409": errors("Confirmed bookings in the way", [blockConflict()]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
    delete: op({
      operationId: "deleteScheduleBlock",
      tags: ["Admin: schedule"],
      summary: "Delete a block for good",
      description: "Its time is free for booking again at once (subject to the other rules). Deleting a missing block answers `deleted: false`. A later repeat of the request that created it is `410 BLOCK_DELETED`. No events and no emails. Verified administrator only.",
      security: PROTECTED,
      parameters: [blockIdParam],
      responses: withAuth(
        { "200": ok("Deleted, or there was no such block", object({ id: { type: "string", format: "uuid" }, deleted: { type: "boolean" } }), { id: BLOCK_ID, deleted: true }) },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/schedule/exceptions": {
    get: op({
      operationId: "listScheduleExceptions",
      tags: ["Admin: schedule"],
      summary: "Date exceptions in a range",
      description: "Verified administrator only.",
      security: PROTECTED,
      parameters: [queryParam("from", "First date (default: today)", false, "2027-03-01"), queryParam("to", "Last date (default: no limit)", false, "2027-03-31")],
      responses: withAuth(
        {
          "200": ok("Exceptions", object({ timeZone: { const: "Europe/Paris" }, exceptions: { type: "array", items: ref("ScheduleException") } }), {
            timeZone: "Europe/Paris",
            exceptions: SCHEDULE_EXAMPLE.exceptions,
          }),
          "400": errors("Invalid dates", [validation("from")]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/schedule/exceptions/{date}": {
    put: op({
      operationId: "setScheduleException",
      tags: ["Admin: schedule"],
      summary: "Set the hours of one date",
      description:
        `\`{ "closed": true }\` for a day off, or \`{ "intervals": [...] }\` (1–6, not overlapping) for own working hours that replace the weekly rule on that date. ${KEEP_BOOKINGS_RULE} Verified administrator only.`,
      security: PROTECTED,
      parameters: [dateParam],
      requestBody: { required: true, content: json(input(scheduleExceptionSchema), { closed: true, keepBookings: true }) },
      responses: withAuth(
        {
          "200": ok("The exception, with the bookings left outside", ref("ScheduleExceptionChangeResult"), {
            date: "2027-03-08",
            closed: true,
            intervals: [],
            bookings: [OUTSIDE_BOOKING_EXAMPLE],
          }),
          "400": errors("Invalid date or body", [validation("date"), INVALID_JSON]),
          "409": errors("Active bookings would fall outside the working hours", [scheduleConflict()]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
    delete: op({
      operationId: "removeScheduleException",
      tags: ["Admin: schedule"],
      summary: "Back to the weekly rule for one date",
      description: `\`removed: false\` when there was no exception. ${KEEP_BOOKINGS_RULE} Here \`keepBookings\` is a query parameter (no body): \`?keepBookings=true\`; other values than true/false → \`400 VALIDATION_FAILED\`. Verified administrator only.`,
      security: PROTECTED,
      parameters: [
        dateParam,
        {
          name: "keepBookings",
          in: "query",
          required: false,
          description: "true: save even if active bookings are left outside the weekly hours of the date (listed in `bookings`). Default false",
          schema: { type: "string", enum: ["true", "false"] },
          example: "true",
        },
      ],
      responses: withAuth(
        {
          "200": ok("Removed, with the bookings left outside", ref("ScheduleExceptionRemoved"), { date: "2027-03-08", removed: true, bookings: [OUTSIDE_BOOKING_EXAMPLE] }),
          "400": errors("Invalid date or keepBookings", [validation("date"), validation("keepBookings")]),
          "409": errors("Active bookings would fall outside the working hours", [scheduleConflict()]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/bookings": {
    get: op({
      operationId: "listBookingsOfDate",
      tags: ["Admin: bookings"],
      summary: "Bookings starting on a local date or on every date of a range",
      description:
        "Either `date`, or `from` and `to` (inclusive, a week or a month: at most 62 dates), in the studio time zone. All statuses, with client contact data and email results for both recipients. One request for a whole calendar view. Verified administrator only.",
      security: PROTECTED,
      parameters: [
        queryParam("date", "Local date; not together with from/to", false, "2027-03-02"),
        queryParam("from", "First local date of the range (with to)", false, "2027-03-01"),
        queryParam("to", "Last local date of the range, inclusive; at most 62 dates", false, "2027-03-31"),
      ],
      responses: withAuth(
        {
          "200": ok(
            "Bookings of the date or the range, by start time",
            {
              oneOf: [
                object({ date: { type: "string", format: "date" }, timeZone: { const: "Europe/Paris" }, bookings: { type: "array", items: ref("AdminBooking") } }),
                object({
                  from: { type: "string", format: "date" },
                  to: { type: "string", format: "date" },
                  timeZone: { const: "Europe/Paris" },
                  bookings: { type: "array", items: ref("AdminBooking") },
                }),
              ],
            },
            { from: "2027-03-01", to: "2027-03-31", timeZone: "Europe/Paris", bookings: [ADMIN_BOOKING_EXAMPLE] },
          ),
          "400": errors("Missing or invalid date or range", [validation("date"), validation("to")]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/bookings/{bookingId}": {
    get: op({
      operationId: "getAnyBooking",
      tags: ["Admin: bookings"],
      summary: "Any booking",
      description: "With client data, history and email results. Verified administrator only.",
      security: PROTECTED,
      parameters: [bookingIdParam],
      responses: withAuth(
        {
          "200": ok("The booking", object({ booking: ref("AdminBooking") }), { booking: ADMIN_BOOKING_EXAMPLE }),
          "404": errors("Not found", [{ message: "Booking not found", code: "BOOKING_NOT_FOUND" }]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/bookings/{bookingId}/cancel": {
    post: op({
      operationId: "cancelAnyBooking",
      tags: ["Admin: bookings"],
      summary: "Cancel a booking (studio)",
      description: "Before its start (the client's 2-working-hour limit does not apply); the reason (optional, 1–500 characters) is shown to the client in the email. A repeat answers `changed: false`. Administrators cannot reschedule. Verified administrator only.",
      security: PROTECTED,
      parameters: [bookingIdParam],
      requestBody: { required: false, content: json(input(adminCancelSchema), { reason: "Fermeture exceptionnelle" }) },
      responses: withAuth(
        {
          "200": ok("Cancelled (or already)", object({ booking: ref("AdminBooking"), changed: { type: "boolean" } }), {
            booking: { ...ADMIN_BOOKING_EXAMPLE, status: "cancelled", phase: "cancelled" },
            changed: true,
          }),
          "400": errors("Invalid body", [validation("reason"), INVALID_JSON]),
          "404": errors("Not found", [{ message: "Booking not found", code: "BOOKING_NOT_FOUND" }]),
          "409": errors("Already started", [{ message: "A booking can be cancelled only before it starts", code: "CANCELLATION_WINDOW_CLOSED" }]),
        },
        { ...adminOnly(), "503": [{ message: "The calendar is busy; retry shortly", code: "CALENDAR_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
  "/api/admin/gift-card-requests": {
    get: op({
      operationId: "listGiftCardRequests",
      tags: ["Admin: gift card requests"],
      summary: "Gift card requests, newest first",
      description:
        "Paginated (`page` from 1, `pageSize` 1–100, default 20; `total` counts all pages). Filters: `status`, and the creation date range `createdFrom`–`createdTo` (local dates of the studio time zone, inclusive, either one alone). Full data with the client's contact snapshot, history and the studio email state. Verified administrator only.",
      security: PROTECTED,
      parameters: [
        {
          name: "status",
          in: "query",
          required: false,
          description: "Only requests with this status",
          schema: { type: "string", enum: ["new", "in_progress", "completed", "cancelled"] },
          example: "new",
        },
        queryParam("createdFrom", "Created on or after this local date", false, "2027-03-01"),
        queryParam("createdTo", "Created on or before this local date (inclusive)", false, "2027-03-31"),
        pageParam("page", "Page number, from 1 (default 1)", "1"),
        pageParam("pageSize", "Requests per page, 1–100 (default 20)", "20"),
      ],
      responses: withAuth(
        {
          "200": ok("One page of requests", ref("AdminGiftCardRequestList"), {
            timeZone: "Europe/Paris",
            page: 1,
            pageSize: 20,
            total: 1,
            giftCardRequests: [ADMIN_GIFT_CARD_EXAMPLE],
          }),
          "400": errors("Invalid filters or page", [validation("createdFrom"), validation("pageSize")]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/gift-card-requests/{requestId}": {
    get: op({
      operationId: "getGiftCardRequest",
      tags: ["Admin: gift card requests"],
      summary: "One gift card request",
      description: "Full data, the status history and the studio email state. Verified administrator only.",
      security: PROTECTED,
      parameters: [giftCardRequestIdParam],
      responses: withAuth(
        {
          "200": ok("The request", object({ giftCardRequest: ref("AdminGiftCardRequest") }), { giftCardRequest: ADMIN_GIFT_CARD_EXAMPLE }),
          "404": errors("Not found", [{ message: "Gift card request not found", code: "GIFT_CARD_REQUEST_NOT_FOUND" }]),
        },
        adminOnly(),
      ),
    }),
  },
  "/api/admin/gift-card-requests/{requestId}/status": {
    patch: op({
      operationId: "setGiftCardRequestStatus",
      tags: ["Admin: gift card requests"],
      summary: "Set the status of a gift card request",
      description:
        "Allowed: `new` → `in_progress`, `completed` or `cancelled`; `in_progress` → `completed` or `cancelled`; `completed` → `in_progress` and `cancelled` → `in_progress` (to correct a mistake; never back to `new`). `completed` = manual handling finished — not a payment confirmation or an issued card; `cancelled` = mistaken, duplicate or withdrawn, kept in the list. Setting the current status again answers `changed: false` and adds no history entry. Every change, a reopening too, is recorded with its time and administrator; none creates a request or sends an email. No deleting or editing of requests. Verified administrator only.",
      security: PROTECTED,
      parameters: [giftCardRequestIdParam],
      requestBody: { required: true, content: json(input(updateGiftCardStatusSchema), { status: "in_progress" }) },
      responses: withAuth(
        {
          "200": ok("Status set (or already that status)", object({ giftCardRequest: ref("AdminGiftCardRequest"), changed: { type: "boolean" } }), {
            giftCardRequest: ADMIN_GIFT_CARD_EXAMPLE,
            changed: true,
          }),
          "400": errors("Invalid body", [validation("status"), INVALID_JSON]),
          "404": errors("Not found", [{ message: "Gift card request not found", code: "GIFT_CARD_REQUEST_NOT_FOUND" }]),
          "409": errors("Not allowed from the current status", [
            {
              message: "This status change is not allowed",
              code: "GIFT_CARD_STATUS_TRANSITION_NOT_ALLOWED",
              from: "completed",
              to: "new",
              allowed: ["in_progress"],
            },
          ]),
        },
        { ...adminOnly(), "503": [{ message: "Gift card requests are busy; retry shortly", code: "GIFT_CARD_REQUEST_BUSY", retryAfterSeconds: 2 }] },
      ),
    }),
  },
});

function adminOnly(): Record<string, ErrorExample[]> {
  return { "403": [{ message: "Forbidden", code: "FORBIDDEN" }] };
}

function blockConflict(): ErrorExample {
  return {
    message: "The block would overlap confirmed bookings or their breaks; resolve them first",
    code: "BLOCK_CONFLICT",
    conflicts: [{ bookingId: BOOKING_ID, startsAt: "2027-03-03T12:00:00.000Z", endsAt: "2027-03-03T12:50:00.000Z", serviceName: "Massage example" }],
  };
}

function scheduleConflict(): ErrorExample {
  // Repeat the same request with keepBookings to save it anyway.
  return {
    message: "The change would leave active bookings outside the working hours; resolve them first",
    code: "SCHEDULE_CONFLICT",
    conflicts: [{ bookingId: BOOKING_ID, startsAt: "2027-03-08T09:00:00.000Z", endsAt: "2027-03-08T10:00:00.000Z", serviceName: "Massage example" }],
  };
}

export const buildOpenApiDocument = (): OpenApiDocument => ({
  openapi: "3.1.0",
  info: { title: "Massage booking API", version: "1.0.0", description: DESCRIPTION },
  // Relative: Swagger UI sends "Try it out" requests to the origin it was opened from.
  servers: [{ url: "/", description: "This server (the origin of this page)" }],
  tags: [
    { name: "Health", description: "Liveness and readiness (public)" },
    { name: "Catalogue", description: "Fixed catalogue of services (public)" },
    { name: "Availability", description: "Free starts (public)" },
    { name: "Profile", description: "The caller's own profile (Firebase ID token)" },
    { name: "Marketing", description: "Offers subscription with double opt-in" },
    { name: "Bookings", description: "The caller's own bookings (Firebase ID token)" },
    { name: "Admin: schedule", description: "Working hours, closures and blocks of the calendar (verified administrator)" },
    { name: "Admin: bookings", description: "All bookings (verified administrator)" },
    { name: "Gift card requests", description: "A client asks the studio for a gift card, handled by hand (Firebase ID token)" },
    { name: "Admin: gift card requests", description: "Gift card requests and their status (verified administrator)" },
    { name: "Admin: seasonal sales", description: "Services with their regular prices and seasonal sales (verified administrator)" },
    { name: "Admin: gift cards", description: "Gift cards sold outside the site, emailed to the giver and the receiver (verified administrator)" },
    { name: "Admin: offers emails", description: "Seasonal offers emails to confirmed subscribers (verified administrator; marketing enabled)" },
  ],
  paths: paths(),
  components: {
    securitySchemes: {
      [SECURITY_SCHEME]: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "Firebase ID token (JWT)",
        description: "A Firebase ID token of your own session (frontend: `await auth.currentUser.getIdToken()`). Not issued by this API.",
      },
    },
    schemas: responseComponents(),
  },
});
