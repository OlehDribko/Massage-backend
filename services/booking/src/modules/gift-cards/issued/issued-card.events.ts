import type { GiftCard, Prisma } from "../../../generated/prisma/client.js";
import { localDateFromDb } from "../../schedule/zoned-time.js";

/**
 * Outbox events of an issued gift card, for the Notifications component (the
 * card emailed to the giver and the receiver, src/notifications). One event
 * per recipient, written in the same transaction as the card (or the
 * resend), so the intent to email exists if and only if the write committed.
 * Not under the calendar lock (like gift card requests).
 *
 * Contract (schemaVersion 1), consumer: src/notifications/gift-card-issued-contract.ts.
 * The payload is the card as it is now; the consumer reads no other table.
 */
export const ISSUED_GIFT_CARD_EVENT = "gift_card.issued";
export const ISSUED_GIFT_CARD_AGGREGATE = "gift_card";
export const ISSUED_GIFT_CARD_SCHEMA_VERSION = 1;

export type GiftCardAudience = "sender" | "recipient";

export type IssuedGiftCardPayloadV1 = {
  giftCardId: string;
  serialNumber: string;
  kind: "service" | "amount";
  service: { name: string; durationMinutes: number } | null;
  amountCents: number | null;
  sender: { firstName: string; lastName: string; email: string };
  recipient: { firstName: string; lastName: string; email: string };
  issuedOn: string;
  validUntil: string;
  /** Whom this email is for. */
  audience: GiftCardAudience;
  /** issued: the first emails; resent: the admin asked again. */
  reason: "issued" | "resent";
};

/**
 * Who gets an email for `to`: the giver and/or the receiver. When both
 * addresses are the same, only the receiver's email is sent (once).
 */
export const audiencesFor = (card: { senderEmail: string | null; recipientEmail: string | null }, to: "sender" | "recipient" | "both"): GiftCardAudience[] => {
  if (card.senderEmail === card.recipientEmail) {
    return ["recipient"];
  }
  return to === "both" ? ["sender", "recipient"] : [to];
};

type Person = { firstName: string; lastName: string; email: string };

/** The giver and the receiver, or null once the retention purge erased them. */
export const peopleOf = (card: GiftCard): { sender: Person; recipient: Person } | null =>
  card.senderFirstName === null || card.senderLastName === null || card.senderEmail === null ||
  card.recipientFirstName === null || card.recipientLastName === null || card.recipientEmail === null
    ? null
    : {
        sender: { firstName: card.senderFirstName, lastName: card.senderLastName, email: card.senderEmail },
        recipient: { firstName: card.recipientFirstName, lastName: card.recipientLastName, email: card.recipientEmail },
      };

/** Writes one event per audience; the card must still have its people (not erased). */
export const recordIssuedGiftCardEvents = async (
  tx: Prisma.TransactionClient,
  card: GiftCard,
  { audiences, reason, key, at }: { audiences: GiftCardAudience[]; reason: "issued" | "resent"; key: string; at: Date },
): Promise<void> => {
  const people = peopleOf(card);
  if (people === null) {
    throw new Error("gift card personal data erased: nothing to email");
  }
  for (const audience of audiences) {
    const payload: IssuedGiftCardPayloadV1 = {
      giftCardId: card.id,
      serialNumber: card.serialNumber,
      kind: card.kind,
      service: card.kind === "service" && card.serviceName !== null && card.durationMinutes !== null ? { name: card.serviceName, durationMinutes: card.durationMinutes } : null,
      amountCents: card.amountCents,
      sender: people.sender,
      recipient: people.recipient,
      issuedOn: localDateFromDb(card.issuedOn),
      validUntil: localDateFromDb(card.validUntil),
      audience,
      reason,
    };
    await tx.outboxEvent.create({
      data: {
        type: ISSUED_GIFT_CARD_EVENT,
        schemaVersion: ISSUED_GIFT_CARD_SCHEMA_VERSION,
        aggregateType: ISSUED_GIFT_CARD_AGGREGATE,
        aggregateId: card.id,
        // One event per write and recipient: a repeated request adds none.
        dedupeKey: `${ISSUED_GIFT_CARD_EVENT}:${card.id}:${key}:${audience}`,
        payload,
        occurredAt: at,
      },
    });
  }
};
