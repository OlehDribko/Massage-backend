import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";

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
  /** Bookings whose contact snapshot was erased now (dry run: would be). */
  bookings: number;
  /** Gift card requests whose contacts and description were erased now (dry run: would be). */
  giftCardRequests: number;
};

/**
 * Erases the personal data kept in the history of accounts deleted more than
 * `retentionDays` ago: the contact snapshot of their bookings (clientName,
 * clientEmail, clientPhoneE164) and of their gift card requests (clientName,
 * clientEmail, clientPhone, and the free-text description, which may name
 * people). Dates, service, price, amount and statuses stay for the studio's
 * statistics. The profile itself was already erased by the deletion.
 *
 * Idempotent: only rows with something left to erase are written, so a
 * repeated run (or one that overlaps another) changes nothing more and
 * reports 0. Touches nothing of profiles that are not deleted or are
 * deleted more recently than the cutoff.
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
    OR: [{ clientName: { not: null } }, { clientEmail: { not: null } }, { clientPhoneE164: { not: null } }],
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
    const [expiredProfiles, bookings, giftCardRequests] = await prisma.$transaction([
      prisma.userProfile.count({ where: expired }),
      prisma.booking.count({ where: bookingsWhere }),
      prisma.giftCardRequest.count({ where: giftCardsWhere }),
    ]);
    return { cutoff, expiredProfiles, bookings, giftCardRequests };
  }

  const [expiredProfiles, bookings, giftCardRequests] = await prisma.$transaction([
    prisma.userProfile.count({ where: expired }),
    prisma.booking.updateMany({
      where: bookingsWhere,
      data: { clientName: null, clientEmail: null, clientPhoneE164: null },
    }),
    prisma.giftCardRequest.updateMany({
      where: giftCardsWhere,
      data: { clientName: null, clientEmail: null, clientPhone: null, description: null },
    }),
  ]);
  return { cutoff, expiredProfiles, bookings: bookings.count, giftCardRequests: giftCardRequests.count };
};
