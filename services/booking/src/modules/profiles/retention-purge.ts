import { z } from "zod";
import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";

/**
 * Retention of personal data of deleted accounts (docs/auth-and-profiles.md,
 * "Строк зберігання"). 731 days, so that the period is never shorter than
 * two calendar years (a leap day included).
 */
export const DEFAULT_DELETED_ACCOUNT_RETENTION_DAYS = 731;
/** Upper bound of the setting (10 years); a larger value is a typo. */
export const MAX_DELETED_ACCOUNT_RETENTION_DAYS = 3_650;

const DAY_MS = 24 * 60 * 60_000;

export type PurgeOptions = {
  /** Days after deletedAt after which the contacts are erased. */
  retentionDays?: number;
  /** Count only; change nothing. */
  dryRun?: boolean;
};

export type PurgeResult = {
  /** Profiles deleted at or before this moment are past their retention. */
  cutoff: Date;
  /** Deleted profiles past their retention (whether or not anything was left to erase). */
  expiredProfiles: number;
  /** Bookings whose contact snapshot (and cancellation reason) was erased now (dry run: would be). */
  bookings: number;
  /** Gift card requests whose contacts and description were erased now (dry run: would be). */
  giftCardRequests: number;
  /** Outbox events (booking and gift card emails) whose payload lost the client's contacts now (dry run: would). */
  outboxEvents: number;
  /** Emails to the client whose recipient address was erased now (dry run: would be). */
  notificationDeliveries: number;
};

const countSchema = z.array(z.object({ n: z.number().int() }));

/**
 * Bookings and gift card requests of profiles past their retention, as
 * `(kind, aggregate id)` pairs: the aggregates of the outbox events to
 * scrub. Uses the indexes on clientProfileId and deletedAt.
 */
const expiredAggregates = (cutoff: Date) => Prisma.sql`
  SELECT 'booking' AS "aggregateType", b.id AS "aggregateId"
  FROM "Booking" b JOIN "UserProfile" p ON p.id = b."clientProfileId"
  WHERE p."deletedAt" IS NOT NULL AND p."deletedAt" <= ${cutoff}
  UNION ALL
  SELECT 'gift_card_request', g.id
  FROM "GiftCardRequest" g JOIN "UserProfile" p ON p.id = g."clientProfileId"
  WHERE p."deletedAt" IS NOT NULL AND p."deletedAt" <= ${cutoff}`;

/**
 * An event whose emails are still being sent (a delivery pending or leased)
 * is left for a later run: the worker reads the payload while it sends, and
 * the gift card consumer contract requires the contacts. With the default
 * period this never happens (retries end within hours).
 */
const notInFlight = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM "NotificationDelivery" d
  WHERE d."eventId" = o.id AND d.status IN ('pending', 'in_progress'))`;

/** The payload still holds something to erase (JSON null reads as SQL NULL with ->>). */
const payloadHasPersonalData = Prisma.sql`(
  o.payload -> 'client' ->> 'name' IS NOT NULL
  OR o.payload -> 'client' ->> 'email' IS NOT NULL
  OR o.payload -> 'client' ->> 'phone' IS NOT NULL
  OR o.payload ->> 'description' IS NOT NULL
  OR o.payload -> 'cancellation' ->> 'reason' IS NOT NULL)`;

const outboxWhere = (cutoff: Date) => Prisma.sql`
  (o."aggregateType", o."aggregateId") IN (${expiredAggregates(cutoff)})
  AND ${payloadHasPersonalData}
  AND ${notInFlight}`;

/**
 * The client's contacts become JSON null; ids, type, dates, service, price,
 * amount and status stay. Booking events also lose the cancellation reason
 * (free text that may describe the client), gift card events the
 * description, like the rows themselves. Keys that the payload does not have
 * are not added.
 */
const scrubbedPayload = Prisma.sql`
  CASE WHEN jsonb_typeof(o.payload -> 'cancellation') = 'object'
       THEN jsonb_set(
              o.payload || jsonb_build_object('client', (o.payload -> 'client') || '{"name":null,"email":null,"phone":null}'::jsonb),
              '{cancellation,reason}', 'null'::jsonb)
       ELSE o.payload || jsonb_build_object('client', (o.payload -> 'client') || '{"name":null,"email":null,"phone":null}'::jsonb)
  END
  || CASE WHEN o.payload ? 'description' THEN '{"description":null}'::jsonb ELSE '{}'::jsonb END`;

/** Finished (accepted, failed, skipped) emails to the client about these aggregates. */
const deliveriesWhere = (cutoff: Date) => Prisma.sql`
  d."recipientRole" = 'client'
  AND d."recipientEmail" IS NOT NULL
  AND d.status IN ('accepted', 'failed', 'skipped')
  AND d."eventId" IN (
    SELECT o.id FROM "OutboxEvent" o
    WHERE (o."aggregateType", o."aggregateId") IN (${expiredAggregates(cutoff)}))`;

/**
 * Erases the personal data kept in the history of accounts deleted more than
 * `retentionDays` ago:
 * - the contact snapshot of their bookings (clientName, clientEmail,
 *   clientPhoneE164) and the cancellation reason (free text);
 * - the contacts of their gift card requests (clientName, clientEmail,
 *   clientPhone) and the free-text description, which may name people;
 * - the client's name, email and phone (and the free texts above) in the
 *   payload of the outbox events of those bookings and requests;
 * - the recipient address of the emails sent to the client about them
 *   (NotificationDelivery.recipientEmail, nullable).
 * Dates, ids, event types, service, price, amount and statuses stay for the
 * studio's statistics. The profile itself was already erased by the deletion.
 *
 * Idempotent: only rows with something left to erase are written, so a
 * repeated run (or one that overlaps another) changes nothing more and
 * reports 0. Touches nothing of profiles that are not deleted or are
 * deleted more recently than the cutoff, and no email still being sent.
 */
export const purgeExpiredDeletedProfiles = async (
  prisma: PrismaClient,
  now: Date,
  { retentionDays = DEFAULT_DELETED_ACCOUNT_RETENTION_DAYS, dryRun = false }: PurgeOptions = {},
): Promise<PurgeResult> => {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > MAX_DELETED_ACCOUNT_RETENTION_DAYS) {
    throw new RangeError(`retentionDays must be an integer from 1 to ${String(MAX_DELETED_ACCOUNT_RETENTION_DAYS)}`);
  }
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const expired = { deletedAt: { not: null, lte: cutoff } } satisfies Prisma.UserProfileWhereInput;

  const bookingsWhere = {
    client: expired,
    OR: [
      { clientName: { not: null } },
      { clientEmail: { not: null } },
      { clientPhoneE164: { not: null } },
      { cancellationReason: { not: null } },
    ],
  } satisfies Prisma.BookingWhereInput;
  const giftCardsWhere = {
    client: expired,
    OR: [
      { clientName: { not: null } },
      { clientEmail: { not: null } },
      { clientPhone: { not: null } },
      { description: { not: null } },
    ],
  } satisfies Prisma.GiftCardRequestWhereInput;

  if (dryRun) {
    const [expiredProfiles, bookings, giftCardRequests, outbox, deliveries] = await prisma.$transaction([
      prisma.userProfile.count({ where: expired }),
      prisma.booking.count({ where: bookingsWhere }),
      prisma.giftCardRequest.count({ where: giftCardsWhere }),
      prisma.$queryRaw`SELECT count(*)::int AS n FROM "OutboxEvent" o WHERE ${outboxWhere(cutoff)}`,
      prisma.$queryRaw`SELECT count(*)::int AS n FROM "NotificationDelivery" d WHERE ${deliveriesWhere(cutoff)}`,
    ]);
    return {
      cutoff,
      expiredProfiles,
      bookings,
      giftCardRequests,
      outboxEvents: countSchema.parse(outbox)[0]?.n ?? 0,
      notificationDeliveries: countSchema.parse(deliveries)[0]?.n ?? 0,
    };
  }

  // One transaction: a run either erases everything it found or nothing.
  // The outbox and the deliveries are matched through the bookings and
  // requests (aggregateId), never through the snapshot being erased.
  const [expiredProfiles, bookings, giftCardRequests, outboxEvents, notificationDeliveries] = await prisma.$transaction([
    prisma.userProfile.count({ where: expired }),
    prisma.booking.updateMany({
      where: bookingsWhere,
      data: { clientName: null, clientEmail: null, clientPhoneE164: null, cancellationReason: null },
    }),
    prisma.giftCardRequest.updateMany({
      where: giftCardsWhere,
      data: { clientName: null, clientEmail: null, clientPhone: null, description: null },
    }),
    prisma.$executeRaw`UPDATE "OutboxEvent" o SET payload = ${scrubbedPayload} WHERE ${outboxWhere(cutoff)}`,
    prisma.$executeRaw`UPDATE "NotificationDelivery" d SET "recipientEmail" = NULL WHERE ${deliveriesWhere(cutoff)}`,
  ]);
  return {
    cutoff,
    expiredProfiles,
    bookings: bookings.count,
    giftCardRequests: giftCardRequests.count,
    outboxEvents,
    notificationDeliveries,
  };
};
