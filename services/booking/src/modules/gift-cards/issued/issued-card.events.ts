import type { GiftCard, Prisma } from "../../../generated/prisma/client.js";
import { localDateFromDb } from "../../schedule/zoned-time.js";
import type { GiftCardSender } from "./issued-card.schema.js";

/**
 * Outbox events of an issued gift card, for the Notifications component (the
 * card emailed to the giver and the receiver, src/notifications). One event
 * per recipient, written in the same transaction as the card (or the
 * resend), so the intent to email exists if and only if the write committed.
 * Not under the calendar lock (like gift card requests).
 *
 * Contract (schemaVersion 1), consumer: src/notifications/gift-card-issued-contract.ts.
 * The payload is the card as it is now; the consumer reads no other table.
 *
 * Written as gift_card.sent since the giver became optional (2026-12-02):
 * releases before it handle only gift_card.issued (giver required) and so
 * skip these events instead of failing them during a rolling deploy.
 * gift_card.issued events of earlier releases are still read.
 */
export const ISSUED_GIFT_CARD_EVENT = "gift_card.sent";
/**
 * The emails of an abonnement card (2026-12-18): their own type, which
 * releases before it skip (they know only service and amount cards) instead
 * of marking the event invalid during a rolling deploy.
 */
export const ABONNEMENT_GIFT_CARD_EVENT = "gift_card.abonnement_sent";
/**
 * The emails of a card without the receiver's address (2026-12-21: sent to
 * the giver only, any kind): releases before it require that address in the
 * payload, so they skip the type instead of marking the event invalid.
 */
export const GIVER_ONLY_GIFT_CARD_EVENT = "gift_card.sent_to_giver";
/** Every event type of the card's emails (earlier releases wrote gift_card.issued). */
export const GIFT_CARD_EMAIL_EVENT_TYPES = ["gift_card.issued", "gift_card.sent", "gift_card.abonnement_sent", "gift_card.sent_to_giver"];
export const ISSUED_GIFT_CARD_AGGREGATE = "gift_card";
export const ISSUED_GIFT_CARD_SCHEMA_VERSION = 1;

export type GiftCardAudience = "sender" | "recipient";

export type IssuedGiftCardPayloadV1 = {
  giftCardId: string;
  serialNumber: string;
  kind: "service" | "amount" | "abonnement";
  service: { name: string; durationMinutes: number } | null;
  amountCents: number | null;
  /** abonnement cards (gift_card.abonnement_sent only); null otherwise. */
  abonnement: { name: string; sessions: number; durationMinutes: number } | null;
  /** null when no giver was given; any field may be null. */
  sender: GiftCardSender | null;
  /** email null only in gift_card.sent_to_giver (the receiver has no address). */
  recipient: { firstName: string; lastName: string; email: string | null };
  issuedOn: string;
  validUntil: string;
  /** Whom this email is for. */
  audience: GiftCardAudience;
  /** issued: the first emails; resent: the admin asked again. */
  reason: "issued" | "resent";
};

/**
 * Who gets an email for `to`: the giver and/or the receiver, each only with
 * an address of their own. Without the receiver's, only the giver's email is
 * sent; without the giver's, or when it is the receiver's, only the
 * receiver's (once). `to` naming someone without an address is refused
 * before (GIFT_CARD_SENDER_EMAIL_MISSING, GIFT_CARD_RECIPIENT_EMAIL_MISSING).
 */
export const audiencesFor = (card: { senderEmail: string | null; recipientEmail: string | null }, to: "sender" | "recipient" | "both"): GiftCardAudience[] => {
  if (card.recipientEmail === null) {
    return ["sender"];
  }
  if (card.senderEmail === null || card.senderEmail === card.recipientEmail) {
    return ["recipient"];
  }
  return to === "both" ? ["sender", "recipient"] : [to];
};

type Person = { firstName: string; lastName: string; email: string | null };

/** The package of an abonnement card (snapshot); null for the other kinds. */
export const abonnementOf = (card: GiftCard): { name: string; sessions: number; durationMinutes: number } | null =>
  card.kind === "abonnement" && card.abonnementName !== null && card.sessions !== null && card.durationMinutes !== null
    ? { name: card.abonnementName, sessions: card.sessions, durationMinutes: card.durationMinutes }
    : null;

/** The giver (null when none was given) and the receiver; null once the retention purge erased them. */
export const peopleOf = (card: GiftCard): { sender: GiftCardSender | null; recipient: Person } | null => {
  if (card.personalDataErasedAt !== null || card.recipientFirstName === null || card.recipientLastName === null) {
    return null;
  }
  const sender = { firstName: card.senderFirstName, lastName: card.senderLastName, email: card.senderEmail };
  return {
    sender: sender.firstName === null && sender.lastName === null && sender.email === null ? null : sender,
    recipient: { firstName: card.recipientFirstName, lastName: card.recipientLastName, email: card.recipientEmail },
  };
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
  const type =
    people.recipient.email === null ? GIVER_ONLY_GIFT_CARD_EVENT : card.kind === "abonnement" ? ABONNEMENT_GIFT_CARD_EVENT : ISSUED_GIFT_CARD_EVENT;
  for (const audience of audiences) {
    const payload: IssuedGiftCardPayloadV1 = {
      giftCardId: card.id,
      serialNumber: card.serialNumber,
      kind: card.kind,
      service: card.kind === "service" && card.serviceName !== null && card.durationMinutes !== null ? { name: card.serviceName, durationMinutes: card.durationMinutes } : null,
      amountCents: card.amountCents,
      abonnement: abonnementOf(card),
      sender: people.sender,
      recipient: people.recipient,
      issuedOn: localDateFromDb(card.issuedOn),
      validUntil: localDateFromDb(card.validUntil),
      audience,
      reason,
    };
    await tx.outboxEvent.create({
      data: {
        type,
        schemaVersion: ISSUED_GIFT_CARD_SCHEMA_VERSION,
        aggregateType: ISSUED_GIFT_CARD_AGGREGATE,
        aggregateId: card.id,
        // One event per write and recipient: a repeated request adds none.
        dedupeKey: `${type}:${card.id}:${key}:${audience}`,
        payload,
        occurredAt: at,
      },
    });
  }
};
