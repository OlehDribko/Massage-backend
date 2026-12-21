import { z } from "zod";
import { Prisma, type PrismaClient } from "../../../generated/prisma/client.js";
import { localDateTimeOf, type LocalDate } from "../../schedule/zoned-time.js";

/**
 * Retention of the personal data of issued gift cards (owner's decision
 * 2026-12-02, docs/gift-card-requests.md, "Строк зберігання"): 12 months
 * after validUntil the names and emails of the giver and the receiver are
 * erased, with their copies in the outbox payloads and the email
 * deliveries. Kept: number, kind, service or amount, dates, who issued it.
 */
export const GIFT_CARD_RETENTION_MONTHS = 12;

export type GiftCardPurgeResult = {
  /** Cards whose validUntil + 12 months is before this date (Paris) are past their retention. */
  today: LocalDate;
  /** Cards erased now (dry run: would be). */
  giftCards: number;
  /** Outbox events (gift_card.issued, .sent, .abonnement_sent, .sent_to_giver) whose payload lost the names and emails now. */
  outboxEvents: number;
  /** Emails whose recipient address was erased now. */
  notificationDeliveries: number;
};

const countSchema = z.array(z.object({ n: z.number().int() }));

/** Past retention: the day after validUntil + 12 calendar months (PostgreSQL clamps to the month's end like the API). */
const expiredCards = (today: LocalDate) => Prisma.sql`
  SELECT g.id FROM "GiftCard" g
  WHERE (g."validUntil" + make_interval(months => ${GIFT_CARD_RETENTION_MONTHS}))::date < ${today}::date`;

const cardsWhere = (today: LocalDate) => Prisma.sql`
  g.id IN (${expiredCards(today)}) AND g."personalDataErasedAt" IS NULL`;

/** Events whose email is still being sent are left for a later run (the worker reads the payload). */
const eventsWhere = (today: LocalDate) => Prisma.sql`
  o.type IN ('gift_card.issued', 'gift_card.sent', 'gift_card.abonnement_sent', 'gift_card.sent_to_giver')
  AND o."aggregateId" IN (${expiredCards(today)})
  AND (o.payload -> 'sender' <> 'null'::jsonb OR o.payload -> 'recipient' <> 'null'::jsonb)
  AND NOT EXISTS (SELECT 1 FROM "NotificationDelivery" d WHERE d."eventId" = o.id AND d.status IN ('pending', 'in_progress'))`;

const deliveriesWhere = (today: LocalDate) => Prisma.sql`
  d."recipientEmail" IS NOT NULL
  AND d.status IN ('accepted', 'failed', 'skipped')
  AND d."eventId" IN (SELECT o.id FROM "OutboxEvent" o WHERE o.type IN ('gift_card.issued', 'gift_card.sent', 'gift_card.abonnement_sent', 'gift_card.sent_to_giver') AND o."aggregateId" IN (${expiredCards(today)}))`;

/**
 * Idempotent: only rows with something left to erase are written, so a
 * repeated run changes nothing and reports 0. One transaction.
 */
export const purgeExpiredGiftCards = async (
  prisma: PrismaClient,
  now: Date,
  { timeZone, dryRun = false }: { timeZone: string; dryRun?: boolean },
): Promise<GiftCardPurgeResult> => {
  const today = localDateTimeOf(now, timeZone).date;
  if (dryRun) {
    const [cards, events, deliveries] = await prisma.$transaction([
      prisma.$queryRaw`SELECT count(*)::int AS n FROM "GiftCard" g WHERE ${cardsWhere(today)}`,
      prisma.$queryRaw`SELECT count(*)::int AS n FROM "OutboxEvent" o WHERE ${eventsWhere(today)}`,
      prisma.$queryRaw`SELECT count(*)::int AS n FROM "NotificationDelivery" d WHERE ${deliveriesWhere(today)}`,
    ]);
    return {
      today,
      giftCards: countSchema.parse(cards)[0]?.n ?? 0,
      outboxEvents: countSchema.parse(events)[0]?.n ?? 0,
      notificationDeliveries: countSchema.parse(deliveries)[0]?.n ?? 0,
    };
  }
  const [giftCards, outboxEvents, notificationDeliveries] = await prisma.$transaction([
    prisma.$executeRaw`
      UPDATE "GiftCard" g
         SET "senderFirstName" = NULL, "senderLastName" = NULL, "senderEmail" = NULL,
             "recipientFirstName" = NULL, "recipientLastName" = NULL, "recipientEmail" = NULL,
             "personalDataErasedAt" = ${now}
       WHERE ${cardsWhere(today)}`,
    prisma.$executeRaw`
      UPDATE "OutboxEvent" o
         SET payload = o.payload || '{"sender": null, "recipient": null}'::jsonb
       WHERE ${eventsWhere(today)}`,
    prisma.$executeRaw`UPDATE "NotificationDelivery" d SET "recipientEmail" = NULL WHERE ${deliveriesWhere(today)}`,
  ]);
  return { today, giftCards, outboxEvents, notificationDeliveries };
};
