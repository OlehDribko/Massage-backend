import { z } from "zod";

/**
 * Response schemas of the HTTP API, for the OpenAPI document only (requests
 * reuse the validation schemas of the modules). They mirror the view types
 * of the modules: test/openapi-types.test.ts checks them against those types
 * at compile time, and the contract tests parse real responses with them
 * (strict objects: an undocumented field fails the test). Examples use
 * invented data only.
 */

const instant = z.iso.datetime().meta({ description: "Moment in UTC, ISO 8601 with Z", examples: ["2027-03-02T08:00:00.000Z"] });
const localDate = z.iso.date().meta({ description: "Local date of the studio (Europe/Paris), YYYY-MM-DD", examples: ["2027-03-02"] });
const localTime = z.string().meta({ description: "Local time of the studio, HH:MM (00:00–24:00)", examples: ["09:00"] });
const uuid = z.uuid();
const cents = z.int().min(0).meta({ description: "Integer euro cents" });

const giftCardStatus = z
  .enum(["new", "in_progress", "completed", "cancelled"])
  .meta({
    description:
      "completed = manual handling finished (not a payment or an issued card); cancelled = closed (kept); both can be reopened to in_progress",
  });

// --- Errors -----------------------------------------------------------------

export const bookingBlockerSchema = z.enum([
  "anonymous_session",
  "email_not_verified",
  "name_missing",
  "phone_missing",
  "not_a_client",
]);

/** Error blockers: the booking ones, plus phone_invalid (GIFT_CARD_REQUEST_NOT_READY only: the stored phone no longer passes the format rules). */
const errorBlockerSchema = z.enum([...bookingBlockerSchema.options, "phone_invalid"]);

export const errorSchema = z
  .strictObject({
    message: z.string().meta({ description: "Human-readable, English; do not parse" }),
    code: z.string().optional().meta({ description: "Stable machine-readable code (see each operation)" }),
    errors: z
      .array(z.strictObject({ field: z.array(z.union([z.string(), z.number()])), message: z.string() }))
      .optional()
      .meta({ description: "VALIDATION_FAILED: one entry per invalid field" }),
    blockers: z
      .array(errorBlockerSchema)
      .optional()
      .meta({ description: "BOOKING_NOT_READY, GIFT_CARD_REQUEST_NOT_READY: what still prevents booking or a gift card request (phone_invalid: gift card requests only)" }),
    reason: z
      .enum(["too_soon", "beyond_horizon", "outside_schedule", "taken"])
      .optional()
      .meta({ description: "SLOT_UNAVAILABLE: why the start is not available" }),
    retryAfterSeconds: z
      .int()
      .optional()
      .meta({
        description:
          "When to retry (also sent as the Retry-After header): AUTH_UNAVAILABLE, ACCOUNT_DELETION_BUSY, CALENDAR_BUSY, CONFIRMATION_EMAIL_NOT_SENT, GIFT_CARD_REQUEST_BUSY, GIFT_CARD_REQUEST_LIMIT_REACHED, SALE_BUSY",
      }),
    currentConsentTextVersion: z.string().optional().meta({ description: "CONSENT_TEXT_OUTDATED: the version to show instead" }),
    saleConflicts: z
      .array(
        z.strictObject({
          itemIndex: z.int().nullable().meta({ description: "Index of the item in the batch (POST); null for PATCH" }),
          serviceId: uuid,
          serviceName: z.string(),
          sale: z.strictObject({ id: uuid, salePriceCents: cents, startsOn: localDate, endsOn: localDate, startsAt: instant, endsAt: instant }),
        }),
      )
      .optional()
      .meta({ description: "SALE_OVERLAP: existing sales whose period overlaps the requested one (at most one sale per service at any moment)" }),
    campaignStatus: z
      .enum(["draft", "sending", "sent", "cancelled", "stopped_no_offers"])
      .optional()
      .meta({ description: "CAMPAIGN_NOT_DRAFT, CAMPAIGN_ALREADY_FINISHED: the campaign's current status" }),
    missingSettings: z
      .array(z.string())
      .optional()
      .meta({ description: "CAMPAIGN_SENDER_DETAILS_MISSING: server settings to set (STUDIO_PHONE, STUDIO_EMAIL, STUDIO_ADDRESS, PUBLIC_API_URL)" }),
    providerCode: z.string().optional().meta({ description: "CAMPAIGN_TEST_NOT_SENT: fixed code of the provider failure" }),
    saleStatus: z
      .enum(["scheduled", "active", "finished"])
      .optional()
      .meta({ description: "SALE_NOT_ACTIVE, SALE_ALREADY_STARTED (change or delete of a sale that has started): the sale's current status" }),
    conflicts: z
      .array(z.strictObject({ bookingId: uuid, startsAt: instant, endsAt: instant, serviceName: z.string() }))
      .optional()
      .meta({ description: "SCHEDULE_CONFLICT: active bookings the change would leave outside working hours" }),
    activeBookings: z
      .array(
        z.strictObject({
          id: uuid,
          startsAt: instant,
          endsAt: instant,
          serviceName: z.string(),
          phase: z.enum(["upcoming", "in_progress"]),
        }),
      )
      .optional()
      .meta({ description: "ACCOUNT_DELETION_BLOCKED: confirmed bookings that have not ended (upcoming or in progress), earliest first; may be empty" }),
    openGiftCardRequests: z
      .array(z.strictObject({ id: uuid, status: z.enum(["new", "in_progress"]), createdAt: instant }))
      .optional()
      .meta({ description: "ACCOUNT_DELETION_BLOCKED: gift card requests still being handled, oldest first; may be empty" }),
    from: giftCardStatus.optional().meta({ description: "GIFT_CARD_STATUS_TRANSITION_NOT_ALLOWED: the current status" }),
    to: giftCardStatus.optional().meta({ description: "GIFT_CARD_STATUS_TRANSITION_NOT_ALLOWED: the requested status" }),
    allowed: z
      .array(giftCardStatus)
      .optional()
      .meta({ description: "GIFT_CARD_STATUS_TRANSITION_NOT_ALLOWED: statuses that may be set from the current one" }),
  })
  .meta({ id: "Error", examples: [{ message: "Validation failed", code: "VALIDATION_FAILED", errors: [{ field: ["startsAt"], message: "Invalid ISO datetime" }] }] });

// --- Health -----------------------------------------------------------------

export const liveSchema = z.strictObject({ status: z.literal("ok") }).meta({ id: "Live" });
export const readySchema = z
  .strictObject({ status: z.literal("ready"), version: z.string().optional().meta({ description: "Deployed commit (APP_VERSION), when set" }) })
  .meta({ id: "Ready" });
export const notReadySchema = z
  .strictObject({ status: z.literal("unavailable"), reason: z.enum(["shutting_down", "database_unavailable"]) })
  .meta({ id: "NotReady" });

// --- Catalogue and availability ---------------------------------------------

export const publicServiceSchema = z
  .strictObject({
    id: uuid.meta({ description: "Stable service id; the frontend keys photos by it" }),
    name: z.string(),
    description: z.string().nullable().meta({ description: "Client-facing text (French, plain text); null when the service has none" }),
    features: z.array(z.string()).meta({ description: "Client-facing features (French, plain text) shown as a list, in order; empty when none" }),
    durationMinutes: z.int().meta({ description: "Length of the session, minutes" }),
    priceCents: cents.meta({ description: "Regular price, integer euro cents" }),
    effectivePriceCents: cents.meta({ description: "Price of a visit starting now: the sale price while a seasonal sale is active, otherwise priceCents" }),
    salePriceCents: cents.nullable().meta({ description: "Only while a sale is active now; otherwise null" }),
    saleEndsAt: instant.nullable().meta({ description: "End of the sale active now (UTC, exclusive); otherwise null" }),
    currency: z.literal("EUR"),
    sales: z
      .array(
        z.strictObject({
          salePriceCents: cents,
          startsAt: instant.meta({ description: "Start of the period, inclusive: 00:00 Paris of its first date, or the moment the sale was written when that date was today" }),
          endsAt: instant.meta({ description: "End of the period (24:00 Paris of its last date, or the moment it was ended early), exclusive" }),
        }),
      )
      .meta({
        description:
          "Active and upcoming seasonal sales (\"Offre de saison\") overlapping the booking horizon, by start. A booking created now for a visit whose start lies in [startsAt, endsAt) gets salePriceCents; use it to show the price of the chosen day",
      }),
  })
  .meta({
    id: "Service",
    examples: [
      {
        id: "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f",
        name: "Massage example",
        description: "Un massage d’exemple pour illustrer la réponse.",
        features: ["Première particularité.", "Seconde particularité."],
        durationMinutes: 60,
        priceCents: 8500,
        effectivePriceCents: 6900,
        salePriceCents: 6900,
        saleEndsAt: "2026-12-31T23:00:00.000Z",
        currency: "EUR",
        sales: [
          { salePriceCents: 6900, startsAt: "2026-11-30T23:00:00.000Z", endsAt: "2026-12-31T23:00:00.000Z" },
          { salePriceCents: 7500, startsAt: "2027-01-09T23:00:00.000Z", endsAt: "2027-01-12T23:00:00.000Z" },
        ],
      },
    ],
  });

export const availabilitySchema = z
  .strictObject({
    serviceId: uuid,
    durationMinutes: z.int(),
    timeZone: z.literal("Europe/Paris"),
    from: localDate,
    to: localDate,
    days: z.array(
      z.strictObject({
        date: localDate,
        slots: z.array(z.strictObject({ startsAt: instant, endsAt: instant })).meta({ description: "Free starts of that day, in order" }),
      }),
    ),
  })
  .meta({ id: "Availability" });

// --- Profiles and marketing -------------------------------------------------

export const marketingStatusSchema = z
  .strictObject({
    subscribed: z.boolean(),
    pendingConfirmation: z.boolean().meta({ description: "A confirmation email is outstanding" }),
    consentGivenAt: instant.nullable(),
    consentSource: z.enum(["signup_checkbox", "subscription_form", "account_request"]).nullable(),
    consentTextVersion: z.string().nullable(),
    unsubscribedAt: instant.nullable(),
  })
  .meta({ id: "MarketingStatus" });

export const profileViewSchema = z
  .strictObject({
    profile: z.strictObject({
      id: uuid,
      role: z.enum(["client", "admin"]),
      authState: z.enum(["anonymous", "registered"]).meta({ description: "anonymous = Firebase anonymous sign-in (guest)" }),
      name: z.string().nullable(),
      email: z.string().nullable(),
      emailVerified: z.boolean(),
      phone: z.string().nullable().meta({ description: "E.164", examples: ["+33612345678"] }),
      signInProvider: z.string().meta({ examples: ["password", "google.com", "anonymous"] }),
      createdAt: instant,
      updatedAt: instant,
    }),
    bookingReadiness: z
      .strictObject({ ready: z.boolean(), blockers: z.array(bookingBlockerSchema) })
      .meta({ description: "Informational; booking routes re-check on the server" }),
    marketing: marketingStatusSchema.nullable().meta({ description: "null unless the profile has a verified email" }),
    marketingAvailable: z.boolean().meta({
      description:
        "The server offers the marketing subscription (sign-up checkbox, subscribe button, public form). Availability of the feature, not the user's subscription (see marketing)",
    }),
  })
  .meta({ id: "ProfileView" });

export const optInOutcomeSchema = z.enum([
  "subscribed",
  "already_subscribed",
  "confirmation_sent",
  "delivery_failed",
  "no_action",
  "unavailable",
  "consent_text_outdated",
  "failed",
  "test_recipient_not_allowed",
]);

export const syncResponseSchema = profileViewSchema
  .extend({
    marketingOptIn: z
      .strictObject({
        outcome: optInOutcomeSchema,
        welcomeEmail: z
          .enum(["sent", "not_sent", "unknown"])
          .optional()
          .meta({ description: "Only with outcome subscribed: whether the 'you are subscribed' email was accepted by the provider; the subscription is active either way" }),
        currentConsentTextVersion: z.string(),
      })
      .optional()
      .meta({ description: "Only when the request had marketingOptIn: true; the sync itself succeeded in every case" }),
  })
  .meta({ id: "SyncResponse" });

export const ownSubscriptionRequestedSchema = z
  .strictObject({
    outcome: z.enum(["subscribed", "already_subscribed", "confirmation_sent", "no_action"]).meta({
      description:
        "subscribed / already_subscribed (200): verified email, active at once or already active. confirmation_sent / no_action (202): unverified email, double opt-in",
    }),
    welcomeEmail: z
      .enum(["sent", "not_sent", "unknown"])
      .optional()
      .meta({ description: "Only with subscribed: whether the 'you are subscribed' email was accepted by the provider; the subscription is active either way" }),
    marketing: marketingStatusSchema.optional().meta({ description: "With subscribed / already_subscribed: the current subscription status" }),
    retryAfterSeconds: z
      .int()
      .positive()
      .optional()
      .meta({ description: "no_action while a confirmation was sent recently (or after a provider rate limit): seconds until 'send again' may send" }),
  })
  .meta({ id: "OwnSubscriptionRequested" });

// --- Notifications (separate from the booking status) -----------------------

const notificationState = z
  .enum(["pending", "sending", "accepted", "failed", "skipped", "interrupted"])
  .meta({ description: "accepted = accepted by the email provider for sending, NOT delivered to the mailbox" });
const notificationEvent = z.enum(["created", "rescheduled", "cancelled"]);

export const clientNotificationSchema = z
  .strictObject({
    event: notificationEvent,
    status: notificationState,
    reason: z
      .enum(["retry_scheduled", "superseded", "session_already_started", "test_environment", "no_valid_address", "not_sent"])
      .nullable(),
  })
  .meta({ id: "ClientNotification", description: "The client's own email about the latest change of the booking" });

const adminRecipient = z.strictObject({
  status: notificationState,
  reason: z
    .enum([
      "scheduled",
      "retry_scheduled",
      "superseded",
      "unchanged",
      "session_already_started",
      "test_environment",
      "no_valid_address",
      "temporary_errors",
      "provider_retry_after_too_long",
      "provider_rejected",
      "provider_configuration",
      "invalid_event",
      "processing_interrupted",
      "processing_delayed",
      "other",
    ])
    .nullable(),
  attempts: z.int().min(0).meta({ description: "At most 3 per recipient" }),
  // scheduled: the studio's email about a new or moved booking waits 30 min after the change;
  // unchanged: moved and back before it went out, the studio's last email is still right.
  lastAttemptAt: instant.nullable(),
  acceptedAt: instant.nullable(),
});

export const adminNotificationSchema = z
  .strictObject({ event: notificationEvent, occurredAt: instant, client: adminRecipient, studio: adminRecipient })
  .meta({ id: "AdminNotification" });

// --- Bookings -----------------------------------------------------------------

const timeRange = z.strictObject({ startsAt: instant, endsAt: instant });

const bookingBase = {
  id: uuid,
  status: z.enum(["confirmed", "cancelled"]),
  phase: z.enum(["upcoming", "in_progress", "finished", "cancelled"]).meta({ description: "Derived from the server clock" }),
  timeZone: z.string().meta({ examples: ["Europe/Paris"] }),
  startsAt: instant,
  endsAt: instant,
  service: z
    .strictObject({
      id: uuid,
      name: z.string(),
      durationMinutes: z.int(),
      priceCents: cents.meta({ description: "What the visit costs, fixed when the booking was created: the seasonal sale price if a sale covered startsAt then, otherwise the regular price. Rescheduling and later changes of sales never change it. Paid on site" }),
      regularPriceCents: cents.meta({ description: "Regular price when the booking was created; show it crossed out when salePriceCents is set" }),
      salePriceCents: cents.nullable().meta({ description: "The sale price applied when the booking was created (= priceCents); null when none" }),
      currency: z.string(),
    })
    .meta({ description: "Snapshot taken when the booking was created; never changed afterwards (rescheduling, changes of sales or of the catalogue)" }),
  payment: z.literal("on_site").meta({ description: "Paid at the studio; no online payment" }),
  cancellation: z.strictObject({ by: z.enum(["client", "admin"]), at: instant, reason: z.string().nullable() }).nullable(),
  allowedActions: z
    .strictObject({ reschedule: z.boolean(), cancel: z.boolean() })
    .meta({ description: "UI hints only; the server re-checks every request" }),
  history: z.array(
    z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("created"), at: instant }),
      z.strictObject({ type: z.literal("rescheduled"), at: instant, from: timeRange, to: timeRange }),
      z.strictObject({ type: z.literal("cancelled"), at: instant, by: z.enum(["client", "admin"]) }),
    ]),
  ),
  createdAt: instant,
};

export const clientBookingSchema = z
  .strictObject({
    ...bookingBase,
    deadlines: z
      .strictObject({
        rescheduleUntil: instant
          .nullable()
          .meta({ description: "Last moment at which rescheduling is possible, INCLUSIVE (possible while now <= it): the current start could still be booked as a new one, i.e. at least 2 working hours (working intervals of the current schedule minus closed dates and blocks) remain before startsAt. Exact instant, UTC; null when cancelled" }),
        cancelUntil: instant
          .nullable()
          .meta({ description: "Last moment at which the client can cancel online, INCLUSIVE (possible while now <= it): the same instant as rescheduleUntil (2 working hours before startsAt). Exact instant, UTC; null when cancelled" }),
      })
      .meta({ description: "Time limits of the client's own actions, for display. May lie in the past; allowedActions and the server decide" }),
    notification: clientNotificationSchema.nullable().meta({ description: "null when booking emails are off on this server" }),
  })
  .meta({ id: "Booking" });

export const adminBookingSchema = z
  .strictObject({
    ...bookingBase,
    client: z
      .strictObject({
        profileId: uuid,
        name: z.string().nullable(),
        email: z.string().nullable(),
        phone: z.string().nullable(),
        deleted: z.boolean().meta({ description: "The client has deleted their account (the snapshot stays until the retention purge)" }),
      })
      .meta({
        description:
          "Contacts from the snapshot taken when the booking was created (not the current profile): later profile changes, rescheduling and cancelling do not touch it. null after the retention purge of a deleted account (2 years after deletion)",
      }),
    notifications: z.array(adminNotificationSchema).meta({ description: "Client and studio results for every change, oldest first; empty when emails are off" }),
  })
  .meta({ id: "AdminBooking" });

// --- Gift card requests -----------------------------------------------------------

const giftCardBase = {
  id: uuid,
  number: z.int().min(1).meta({ description: "Short request number for people (n° 42), shown in the studio email" }),
  status: giftCardStatus,
  amountCents: z.int().min(1).meta({ description: "Integer euro cents, chosen by the client (no fixed values)" }),
  currency: z.string().meta({ examples: ["EUR"], description: "Always EUR, set by the server" }),
  description: z.string().nullable().meta({ description: "The client's text (1–1000 characters) or null" }),
  preferredContactChannel: z
    .enum(["email", "phone", "whatsapp"])
    .meta({ description: "How the client prefers to be contacted by hand; no messaging integration" }),
  createdAt: instant,
};

const giftCardClientNotification = z
  .strictObject({
    status: notificationState,
    reason: z
      .enum(["retry_scheduled", "superseded", "session_already_started", "test_environment", "no_valid_address", "not_sent"])
      .nullable(),
  })
  .meta({ description: "The studio's email about the request (the client gets none). Separate from status: a failed email never changes the request" });

export const clientGiftCardRequestSchema = z
  .strictObject({
    ...giftCardBase,
    notification: giftCardClientNotification.nullable().meta({ description: "null when emails are off on this server" }),
  })
  .meta({ id: "GiftCardRequest" });

export const adminGiftCardRequestSchema = z
  .strictObject({
    ...giftCardBase,
    client: z
      .strictObject({ profileId: uuid, name: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable() })
      .meta({
        description:
          "Snapshot at submission (email from the verified identity; phone format-checked, NOT verified). Later profile changes do not touch it. All null (and description null) after the retention purge of a deleted account (2 years after deletion)",
      }),
    updatedAt: instant,
    allowedStatuses: z.array(giftCardStatus).meta({ description: "Statuses that may be set next (UI hint; the server re-checks)" }),
    history: z
      .array(
        z.strictObject({
          fromStatus: giftCardStatus.nullable().meta({ description: "null: the submission" }),
          toStatus: giftCardStatus,
          at: instant,
          by: z
            .strictObject({ profileId: uuid, role: z.enum(["client", "admin"]), name: z.string().nullable(), email: z.string().nullable() })
            .meta({ description: "Who made the change (current name and email of that profile)" }),
        }),
      )
      .meta({ description: "Oldest first: the submission, then every status change" }),
    notification: adminRecipient
      .nullable()
      .meta({ description: "The studio's email about the request; null when emails are off on this server" }),
  })
  .meta({ id: "AdminGiftCardRequest" });

export const adminGiftCardRequestListSchema = z
  .strictObject({
    timeZone: z.string().meta({ examples: ["Europe/Paris"], description: "Time zone of createdFrom / createdTo" }),
    page: z.int().min(1),
    pageSize: z.int().min(1).max(100),
    total: z.int().min(0).meta({ description: "Requests matching the filters, all pages" }),
    giftCardRequests: z.array(adminGiftCardRequestSchema).meta({ description: "Newest first" }),
  })
  .meta({ id: "AdminGiftCardRequestList" });

// --- Admin issued gift cards ------------------------------------------------------

const giftCardPerson = z.strictObject({
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable().meta({ description: "null when none was given (optional since 2026-12-21)" }),
});
const giftCardSender = z.strictObject({ firstName: z.string().nullable(), lastName: z.string().nullable(), email: z.string().nullable() });
const giftCardEmailState = z
  .strictObject({
    status: z.enum(["pending", "sent", "failed"]).meta({ description: "pending: queued or retried (also while emails are off on the server); sent: accepted by the provider (not delivered); failed: not sent" }),
    reason: z.string().nullable().meta({ description: "Fixed code when failed (e.g. recipient_not_allowed in a test environment, attempts_exhausted); otherwise null" }),
    requestedAt: instant.meta({ description: "When this email was requested (issue or the last resend)" }),
  })
  .nullable();

export const giftCardSchema = z
  .strictObject({
    id: uuid,
    serialNumber: z.string().meta({ description: "As typed by the admin (trimmed); unique regardless of case" }),
    kind: z.enum(["service", "amount", "abonnement"]),
    service: z
      .strictObject({ id: uuid, name: z.string(), durationMinutes: z.int() })
      .nullable()
      .meta({ description: "service cards: the service at issue (snapshot); null for the other kinds" }),
    amountCents: cents.nullable().meta({ description: "amount cards: integer euro cents; null for the other kinds" }),
    abonnement: z
      .strictObject({ name: z.string(), sessions: z.int(), durationMinutes: z.int() })
      .nullable()
      .meta({ description: "abonnement cards: the package as the admin chose it (name, number of sessions, duration of one session); null for the other kinds" }),
    sender: giftCardSender.nullable().meta({
      description:
        "Who gives the card (optional): null when no giver was given, or once erased (retention: 12 months after validUntil; personalDataErasedAt tells which); any field may be null",
    }),
    recipient: giftCardPerson.nullable().meta({ description: "Who receives it; null once erased (retention)" }),
    issuedOn: localDate,
    validUntil: localDate,
    giftCardRequestId: uuid.nullable().meta({ description: "The client's request this card answers, if any" }),
    createdByProfileId: uuid,
    createdAt: instant,
    personalDataErasedAt: instant
      .nullable()
      .meta({ description: "When the names and emails were erased (12 months after validUntil); null while kept. Show as \"données supprimées\"" }),
    emails: z
      .strictObject({
        sender: giftCardEmailState.meta({ description: "The giver's latest email; null when the giver gets none (no giver's address, or the same as the receiver's)" }),
        recipient: giftCardEmailState.meta({ description: "The receiver's latest email" }),
      })
      .meta({ description: "State of the latest email of each recipient" }),
  })
  .meta({ id: "GiftCard" });

export const giftCardResultSchema = z.strictObject({ giftCard: giftCardSchema }).meta({ id: "GiftCardResult" });

export const giftCardResendResultSchema = z
  .strictObject({ giftCard: giftCardSchema, changed: z.boolean().meta({ description: "false: a repeat of an earlier request, nothing queued" }) })
  .meta({ id: "GiftCardResendResult" });

export const giftCardListSchema = z
  .strictObject({ page: z.int(), pageSize: z.int(), total: z.int(), giftCards: z.array(giftCardSchema).meta({ description: "Newest first" }) })
  .meta({ id: "GiftCardList" });

// --- Admin seasonal offers emails ------------------------------------------------

export const campaignOfferSchema = z
  .strictObject({
    saleId: uuid,
    serviceId: uuid,
    serviceName: z.string(),
    serviceDescription: z.string().nullable().meta({ description: "The service's client-facing description (catalogue), shortened in the email; null when none" }),
    durationMinutes: z.int(),
    regularPriceCents: cents.meta({ description: "The service's regular price now (crossed out in the email)" }),
    salePriceCents: cents,
    startsOn: localDate,
    endsOn: localDate,
    startsAt: instant,
    endsAt: instant,
  })
  .meta({ id: "CampaignOffer" });

export const campaignSchema = z
  .strictObject({
    id: uuid,
    subject: z.string().meta({ description: "Subject of the email (the admin's text, one line, 1–150 characters)" }),
    intro: z.string().meta({ description: "Introduction (the admin's text, 1–2000 characters; blank lines separate paragraphs)" }),
    offerTitle: z
      .string()
      .nullable()
      .meta({ description: "Title of the offer card (up to 80 characters, e.g. the massage or its category); null: \"Offre de saison\"" }),
    status: z.enum(["draft", "sending", "sent", "cancelled", "stopped_no_offers"]),
    saleIds: z.array(uuid).meta({ description: "Linked seasonal sales, in the email's order (ended ones included)" }),
    offers: z.array(campaignOfferSchema).meta({ description: "What the email shows now: the linked sales that have not ended" }),
    recipientsTotal: z.int().meta({ description: "Confirmed subscribers queued at launch (0 before)" }),
    stats: z
      .strictObject({ queued: z.int(), sent: z.int(), failed: z.int(), skipped: z.int() })
      .meta({ description: "Deliveries by status (sent = accepted by the provider, not delivered)" }),
    createdByProfileId: uuid,
    createdAt: instant,
    updatedAt: instant,
    launchedByProfileId: uuid.nullable(),
    launchedAt: instant.nullable(),
    finishedAt: instant.nullable(),
  })
  .meta({ id: "Campaign" });

export const campaignListSchema = z
  .strictObject({
    dailyLimit: z.int().meta({ description: "Campaign emails per Paris day, all campaigns (MARKETING_CAMPAIGN_DAILY_LIMIT)" }),
    usedToday: z.int().meta({ description: "Accepted today plus being sent now" }),
    campaigns: z.array(campaignSchema).meta({ description: "Newest first" }),
  })
  .meta({ id: "CampaignList" });

export const campaignResultSchema = z.strictObject({ campaign: campaignSchema }).meta({ id: "CampaignResult" });

export const campaignPreviewSchema = z
  .strictObject({
    subject: z.string(),
    html: z.string(),
    text: z.string(),
    headers: z.record(z.string(), z.string()).meta({ description: "List-Unsubscribe and List-Unsubscribe-Post" }),
    offers: z.array(campaignOfferSchema),
  })
  .meta({ id: "CampaignPreview" });

// --- Admin seasonal sales -------------------------------------------------------

export const adminSaleSchema = z
  .strictObject({
    id: uuid,
    serviceId: uuid,
    salePriceCents: cents.meta({ description: "Sale price, integer euro cents (> 0 and below the regular price when set)" }),
    startsOn: localDate.meta({ description: "First date (Europe/Paris), inclusive: from 00:00; today or later when set" }),
    endsOn: localDate.meta({ description: "Last date (Europe/Paris), inclusive: until 24:00 (the date of the early end when ended early)" }),
    startsAt: instant.meta({ description: "Start of the period, inclusive: 00:00 Paris of startsOn, or the moment the sale was written (created or moved to start today) when startsOn was today" }),
    endsAt: instant.meta({ description: "End of the period, exclusive (the moment of the early end when ended early)" }),
    status: z.enum(["scheduled", "active", "finished"]).meta({ description: "By the server clock: not started, running, over" }),
    endedEarlyAt: instant.nullable().meta({ description: "When the admin ended it early; otherwise null" }),
    createdByProfileId: uuid.nullable().meta({ description: "Admin who created it; null for a sale copied from the old service sale fields by the migration" }),
    updatedByProfileId: uuid.nullable().meta({ description: "Admin who last changed it; null as above" }),
    createdAt: instant,
    updatedAt: instant,
  })
  .meta({ id: "AdminSale" });

export const adminServiceSchema = z
  .strictObject({
    id: uuid,
    name: z.string(),
    durationMinutes: z.int(),
    priceCents: cents.meta({ description: "Regular price, integer euro cents" }),
    currency: z.literal("EUR"),
    sales: z.array(adminSaleSchema).meta({ description: "All sales of the service (active, scheduled, finished), oldest first" }),
  })
  .meta({ id: "AdminService" });

export const adminServiceListSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), services: z.array(adminServiceSchema).meta({ description: "Bookable (not archived) services by name" }) })
  .meta({ id: "AdminServiceList" });

export const adminSaleBatchResultSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), sales: z.array(adminSaleSchema).meta({ description: "In the order of the items" }) })
  .meta({ id: "AdminSaleBatchResult" });

export const adminSaleResultSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), sale: adminSaleSchema })
  .meta({ id: "AdminSaleResult" });

export const adminSaleUpdateResultSchema = z
  .strictObject({
    timeZone: z.literal("Europe/Paris"),
    sale: adminSaleSchema,
    changed: z.boolean().meta({ description: "false: the sale already had these values, nothing was written" }),
  })
  .meta({ id: "AdminSaleUpdateResult" });

export const adminSaleDeletedSchema = z
  .strictObject({ id: uuid, deleted: z.literal(true) })
  .meta({ id: "AdminSaleDeleted" });

// --- Admin schedule -------------------------------------------------------------

const interval = z.strictObject({ start: localTime, end: localTime });

const localDateTime = z
  .string()
  .meta({ description: "Local date and time of the studio (Europe/Paris), YYYY-MM-DDTHH:MM, no offset", examples: ["2027-03-02T14:00"] });

export const scheduleBlockSchema = z
  .strictObject({
    id: z.uuid(),
    title: z.string().meta({ description: "Shown to the admin only (1–100 characters)" }),
    note: z.string().nullable().meta({ description: "Optional, admin only (up to 500 characters); null: none" }),
    start: localDateTime,
    end: localDateTime.meta({ description: "Local end; a block ending at midnight shows the next date at 00:00" }),
    startsAt: instant,
    endsAt: instant,
    createdAt: instant,
    updatedAt: instant,
  })
  .meta({ id: "ScheduleBlock" });

export const scheduleBlockResultSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), block: scheduleBlockSchema })
  .meta({ id: "ScheduleBlockResult" });

export const scheduleBlockUpdateResultSchema = z
  .strictObject({
    timeZone: z.literal("Europe/Paris"),
    block: scheduleBlockSchema,
    changed: z.boolean().meta({ description: "false: the block already had these values, nothing was written" }),
  })
  .meta({ id: "ScheduleBlockUpdateResult" });

export const scheduleBlockListSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), blocks: z.array(scheduleBlockSchema).meta({ description: "By start" }) })
  .meta({ id: "ScheduleBlockList" });
export const scheduleExceptionViewSchema = z
  .strictObject({ date: localDate, closed: z.boolean(), intervals: z.array(interval) })
  .meta({ id: "ScheduleException" });

export const scheduleDayViewSchema = z
  .strictObject({
    date: localDate,
    weekday: z.int().min(1).max(7).meta({ description: "ISO weekday, 1 = Monday … 7 = Sunday" }),
    closed: z.boolean().meta({ description: "The date's schedule (exception or weekly rule) has no working hours. Not about closures: see `closure`" }),
    source: z.enum(["weekly", "exception"]).meta({ description: "`weekly`: the weekly rule applies; `exception`: hours set for this date" }),
    intervals: z.array(interval).meta({ description: "The date's schedule — also what the date returns to when its closure is removed" }),
    closure: z
      .strictObject({ closedAt: instant })
      .nullable()
      .meta({ description: "The date is closed for new bookings and moves (existing bookings stay); null: not closed" }),
    effective: z
      .strictObject({
        open: z.boolean().meta({ description: "Something can be booked on this date (subject to booking rules and other bookings)" }),
        intervals: z.array(interval).meta({ description: "Hours open for booking: none while closed, else the schedule" }),
      })
      .meta({ description: "What can be booked now: the working hours. Blocks are not cut out of them: see `blocks`" }),
    blocks: z
      .array(scheduleBlockSchema)
      .meta({ description: "Blocks of the calendar overlapping this date, by start; their time (plus a break on each side) takes no bookings" }),
  })
  .meta({ id: "ScheduleDay" });

export const scheduleDaysViewSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), days: z.array(scheduleDayViewSchema) })
  .meta({ id: "ScheduleDays" });

const bookingOnDateSchema = z.strictObject({ bookingId: z.uuid(), date: localDate, startsAt: instant, endsAt: instant, serviceName: z.string() });

export const scheduleClosureResultSchema = z
  .strictObject({
    timeZone: z.literal("Europe/Paris"),
    days: z.array(scheduleDayViewSchema),
    bookings: z
      .array(bookingOnDateSchema)
      .meta({ description: "Confirmed bookings, not yet ended, on the closed dates: they stay valid (nothing is cancelled)" }),
  })
  .meta({ id: "ScheduleClosureResult" });

/** `bookings` of a saved schedule change: always present, [] when no booking is left outside. */
const outsideBookingsField = z
  .array(bookingOnDateSchema)
  .meta({
    description:
      "Always present. Active bookings (not yet ended) of the changed dates left outside the new working hours (only with keepBookings; [] otherwise or when none): they stay valid, unchanged, and no email is sent; contact the clients",
  });

export const scheduleDaysChangeResultSchema = z
  .strictObject({ timeZone: z.literal("Europe/Paris"), days: z.array(scheduleDayViewSchema), bookings: outsideBookingsField })
  .meta({ id: "ScheduleDaysChangeResult" });

export const scheduleExceptionChangeResultSchema = z
  .strictObject({ date: localDate, closed: z.boolean(), intervals: z.array(interval), bookings: outsideBookingsField })
  .meta({ id: "ScheduleExceptionChangeResult" });

export const scheduleExceptionRemovedSchema = z
  .strictObject({ date: localDate, removed: z.boolean().meta({ description: "false when the date had no exception" }), bookings: outsideBookingsField })
  .meta({ id: "ScheduleExceptionRemoved" });

export const scheduleViewSchema = z
  .strictObject({
    timeZone: z.literal("Europe/Paris"),
    weekly: z.array(z.strictObject({ weekday: z.int().min(1).max(7).meta({ description: "ISO weekday, 1 = Monday … 7 = Sunday" }), start: localTime, end: localTime })),
    exceptions: z.array(scheduleExceptionViewSchema).meta({ description: "Exceptions from today on" }),
  })
  .meta({ id: "Schedule" });

export const scheduleChangeResultSchema = scheduleViewSchema.extend({ bookings: outsideBookingsField }).meta({ id: "ScheduleChangeResult" });
