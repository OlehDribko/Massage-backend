import type { GiftCard } from "../../../generated/prisma/client.js";
import { localDateFromDb, type LocalDate } from "../../schedule/zoned-time.js";
import { abonnementOf, peopleOf } from "./issued-card.events.js";
import type { GiftCardSender } from "./issued-card.schema.js";
import type { GiftCardEmails, GiftCardWithEmails } from "./issued-card.service.js";

/** email null when none was given (optional since 2026-12-21). */
type Person = { firstName: string; lastName: string; email: string | null };

/** An issued gift card as the admin sees it. */
export type GiftCardView = {
  id: string;
  serialNumber: string;
  kind: "service" | "amount" | "abonnement";
  /** service cards: the service at issue (snapshot); null for amount cards. */
  service: { id: string; name: string; durationMinutes: number } | null;
  /** amount cards: integer euro cents; null for the other kinds. */
  amountCents: number | null;
  /** abonnement cards: the package as chosen (snapshot); null for the other kinds. */
  abonnement: { name: string; sessions: number; durationMinutes: number } | null;
  /**
   * The giver: null when none was given, or once the retention purge erased
   * the names and emails (personalDataErasedAt tells which); any field may be null.
   */
  sender: GiftCardSender | null;
  /** null once the retention purge erased the names and emails (12 months after validUntil). */
  recipient: Person | null;
  issuedOn: LocalDate;
  validUntil: LocalDate;
  giftCardRequestId: string | null;
  createdByProfileId: string;
  createdAt: string;
  /** When the names and emails were erased (retention); null while kept. */
  personalDataErasedAt: string | null;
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
  abonnement: abonnementOf(card),
  sender: peopleOf(card)?.sender ?? null,
  recipient: peopleOf(card)?.recipient ?? null,
  issuedOn: localDateFromDb(card.issuedOn),
  validUntil: localDateFromDb(card.validUntil),
  giftCardRequestId: card.giftCardRequestId,
  createdByProfileId: card.createdByProfileId,
  createdAt: card.createdAt.toISOString(),
  personalDataErasedAt: card.personalDataErasedAt?.toISOString() ?? null,
  emails,
});
