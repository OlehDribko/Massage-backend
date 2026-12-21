import { z } from "zod";
import type { InvalidEventReason } from "./event-contract.js";

/**
 * Consumer side of the issued gift card outbox contract (producer:
 * src/modules/gift-cards/issued/issued-card.events.ts, schemaVersion 1). One
 * event per recipient (the giver or the receiver); sent at once, never
 * superseded.
 *
 * Two event types, one payload shape:
 * - gift_card.sent (2026-12-02): the giver is optional (`sender` null, or
 *   each field null). Releases before it skip the type, so they never mark
 *   such an event invalid during a rolling deploy.
 * - gift_card.issued: written by earlier releases, always with a complete
 *   giver; still read so that events in the outbox at the deploy are sent.
 */
export const ISSUED_GIFT_CARD_AGGREGATE = "gift_card";
/** Earlier releases (giver required). */
export const ISSUED_GIFT_CARD = "gift_card.issued";
/** Giver optional (2026-12-02): service and amount cards. */
export const SENT_GIFT_CARD = "gift_card.sent";
/** Abonnement cards (2026-12-18); releases before it skip the type. */
export const ABONNEMENT_GIFT_CARD = "gift_card.abonnement_sent";
/** Cards without the receiver's address, any kind (2026-12-21): to the giver only. */
export const GIVER_ONLY_GIFT_CARD = "gift_card.sent_to_giver";
export const GIFT_CARD_EMAIL_EVENT_TYPES: readonly string[] = [ISSUED_GIFT_CARD, SENT_GIFT_CARD, ABONNEMENT_GIFT_CARD, GIVER_ONLY_GIFT_CARD];
const SUPPORTED_SCHEMA_VERSION = 1;

const localDate = z.iso.date();
/** The receiver: the email is null only in gift_card.sent_to_giver. */
const person = z.object({ firstName: z.string().min(1), lastName: z.string().min(1), email: z.string().min(1).nullable() });
const optionalText = z.string().min(1).nullable();
/** The giver: null when nothing was given; any field may be missing. */
const sender = z.object({ firstName: optionalText, lastName: optionalText, email: optionalText }).nullable();

export const issuedGiftCardPayloadSchema = z.object({
  giftCardId: z.uuid(),
  serialNumber: z.string().min(1),
  kind: z.enum(["service", "amount", "abonnement"]),
  service: z.object({ name: z.string().min(1), durationMinutes: z.int().positive() }).nullable(),
  amountCents: z.int().positive().nullable(),
  /** Absent in events of earlier releases (service and amount cards only). */
  abonnement: z
    .object({ name: z.string().min(1), sessions: z.int().positive(), durationMinutes: z.int().positive() })
    .nullable()
    .default(null),
  sender,
  recipient: person,
  issuedOn: localDate,
  validUntil: localDate,
  audience: z.enum(["sender", "recipient"]),
  reason: z.enum(["issued", "resent"]),
});

export type IssuedGiftCardPayload = z.output<typeof issuedGiftCardPayloadSchema>;

export type ParsedIssuedGiftCardEvent = { ok: true; payload: IssuedGiftCardPayload } | { ok: false; reason: InvalidEventReason };

export const parseIssuedGiftCardEvent = (row: {
  type: string;
  schemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
}): ParsedIssuedGiftCardEvent => {
  if (row.aggregateType !== ISSUED_GIFT_CARD_AGGREGATE) {
    return { ok: false, reason: "unsupported_aggregate" };
  }
  if (!GIFT_CARD_EMAIL_EVENT_TYPES.includes(row.type)) {
    return { ok: false, reason: "unsupported_event_type" };
  }
  if (row.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    return { ok: false, reason: "unsupported_schema_version" };
  }
  const parsed = issuedGiftCardPayloadSchema.safeParse(row.payload);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_payload" };
  }
  const payload = parsed.data;
  const consistent =
    payload.giftCardId === row.aggregateId &&
    // An email needs its recipient's address (the giver's or the receiver's).
    (payload.audience === "recipient" ? payload.recipient.email !== null : (payload.sender?.email ?? null) !== null) &&
    // Without the receiver's address: its own type, to the giver only.
    (row.type === GIVER_ONLY_GIFT_CARD) === (payload.recipient.email === null) &&
    (row.type === GIVER_ONLY_GIFT_CARD || (row.type === ABONNEMENT_GIFT_CARD) === (payload.kind === "abonnement")) &&
    (payload.kind === "service"
      ? payload.service !== null && payload.amountCents === null && payload.abonnement === null
      : payload.kind === "amount"
        ? payload.service === null && payload.amountCents !== null && payload.abonnement === null
        : payload.service === null && payload.amountCents === null && payload.abonnement !== null);
  return consistent ? { ok: true, payload } : { ok: false, reason: "inconsistent_payload" };
};

/** The address of this event's recipient ("" for someone without one; never parsed as consistent). */
export const audienceEmail = (payload: IssuedGiftCardPayload): string =>
  ((payload.audience === "sender" ? payload.sender?.email : payload.recipient.email) ?? "").toLowerCase();

/** The giver's name as given (first, last or both), or null when none was given. */
export const giverName = (payload: IssuedGiftCardPayload): string | null => {
  const parts = [payload.sender?.firstName ?? null, payload.sender?.lastName ?? null].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" ");
};
