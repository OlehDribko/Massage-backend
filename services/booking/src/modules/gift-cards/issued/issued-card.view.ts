import type { GiftCard } from "../../../generated/prisma/client.js";
import { localDateFromDb, type LocalDate } from "../../schedule/zoned-time.js";
import type { GiftCardEmails, GiftCardWithEmails } from "./issued-card.service.js";

type Person = { firstName: string; lastName: string; email: string };

/** An issued gift card as the admin sees it. */
export type GiftCardView = {
  id: string;
  serialNumber: string;
  kind: "service" | "amount";
  /** service cards: the service at issue (snapshot); null for amount cards. */
  service: { id: string; name: string; durationMinutes: number } | null;
  /** amount cards: integer euro cents; null for service cards. */
  amountCents: number | null;
  sender: Person;
  recipient: Person;
  issuedOn: LocalDate;
  validUntil: LocalDate;
  giftCardRequestId: string | null;
  createdByProfileId: string;
  createdAt: string;
  /** The latest email of each recipient. */
  emails: GiftCardEmails;
};

const serviceOf = (card: GiftCard): GiftCardView["service"] =>
  card.serviceId !== null && card.serviceName !== null && card.durationMinutes !== null
    ? { id: card.serviceId, name: card.serviceName, durationMinutes: card.durationMinutes }
    : null;

export const toGiftCardView = ({ card, emails }: GiftCardWithEmails): GiftCardView => ({
  id: card.id,
  serialNumber: card.serialNumber,
  kind: card.kind,
  service: serviceOf(card),
  amountCents: card.amountCents,
  sender: { firstName: card.senderFirstName, lastName: card.senderLastName, email: card.senderEmail },
  recipient: { firstName: card.recipientFirstName, lastName: card.recipientLastName, email: card.recipientEmail },
  issuedOn: localDateFromDb(card.issuedOn),
  validUntil: localDateFromDb(card.validUntil),
  giftCardRequestId: card.giftCardRequestId,
  createdByProfileId: card.createdByProfileId,
  createdAt: card.createdAt.toISOString(),
  emails,
});
