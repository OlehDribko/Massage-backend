import { z } from "zod";
import type { InvalidEventReason } from "./event-contract.js";

/**
 * Consumer side of the issued gift card outbox contract (producer:
 * src/modules/gift-cards/issued/issued-card.events.ts, schemaVersion 1). One
 * event per recipient (the giver or the receiver); sent at once, never
 * superseded.
 */
export const ISSUED_GIFT_CARD_AGGREGATE = "gift_card";
export const ISSUED_GIFT_CARD = "gift_card.issued";
const SUPPORTED_SCHEMA_VERSION = 1;

const localDate = z.iso.date();
const person = z.object({ firstName: z.string().min(1), lastName: z.string().min(1), email: z.string().min(1) });

export const issuedGiftCardPayloadSchema = z.object({
  giftCardId: z.uuid(),
  serialNumber: z.string().min(1),
  kind: z.enum(["service", "amount"]),
  service: z.object({ name: z.string().min(1), durationMinutes: z.int().positive() }).nullable(),
  amountCents: z.int().positive().nullable(),
  sender: person,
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
  if (row.type !== ISSUED_GIFT_CARD) {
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
    (payload.kind === "service" ? payload.service !== null && payload.amountCents === null : payload.service === null && payload.amountCents !== null);
  return consistent ? { ok: true, payload } : { ok: false, reason: "inconsistent_payload" };
};

/** The address of this event's recipient. */
export const audienceEmail = (payload: IssuedGiftCardPayload): string =>
  (payload.audience === "sender" ? payload.sender.email : payload.recipient.email).toLowerCase();
