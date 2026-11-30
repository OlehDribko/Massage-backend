import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { describeError, type Logger } from "../../logging/logger.js";
import { classifyTransactionFailure, isRetryableTransactionFailure } from "../../shared/database/transaction-failure.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { DeleteUserOutcome, IdentityProvider, VerifiedIdentity } from "../auth/identity.js";
import { phaseOf } from "../bookings/booking.rules.js";
import { deletedFirebaseUid } from "./deleted-identity.js";

/** What keeps the account from being deleted (409 ACCOUNT_DELETION_BLOCKED). */
export type AccountDeletionBlockers = {
  /** Confirmed bookings that have not ended yet (upcoming or in progress), earliest first. */
  activeBookings: {
    id: string;
    startsAt: string;
    endsAt: string;
    serviceName: string;
    phase: "upcoming" | "in_progress";
  }[];
  /** Gift card requests still being handled (new or in_progress), oldest first. */
  openGiftCardRequests: { id: string; status: "new" | "in_progress"; createdAt: string }[];
};

/** Row lock waits at most this long; transaction limits are explicit (Neon may be waking up). */
const LOCK_TIMEOUT_MS = 5_000;

const forbidden = () =>
  new AppError(403, "This account cannot be deleted here", { code: "ACCOUNT_DELETION_FORBIDDEN" });

const blocked = (blockers: AccountDeletionBlockers) =>
  new AppError(409, "The account has active bookings or open gift card requests", {
    code: "ACCOUNT_DELETION_BLOCKED",
    details: blockers,
  });

const busy = (cause: unknown) =>
  new AppError(503, "The account is busy; retry shortly", {
    code: "ACCOUNT_DELETION_BUSY",
    details: { retryAfterSeconds: 2 },
    cause,
  });

const providerFailed = () =>
  new AppError(502, "The account could not be deleted; retry", { code: "ACCOUNT_DELETION_FAILED" });

/** Database part of the deletion. */
type DatabaseOutcome =
  /** The profile was cleared now. */
  | { kind: "deleted"; profileId: string }
  /** Cleared by an earlier call whose Firebase step may have failed. */
  | { kind: "already_deleted"; profileId: string }
  /** The identity never synced a profile: only the Firebase user exists. */
  | { kind: "no_profile" };

export type AccountDeletionService = {
  /**
   * Deletes the caller's own account: refuses guests and admins (403) and
   * accounts with active bookings or open gift card requests (409, nothing
   * changed). Otherwise clears the profile, then removes the Firebase user.
   * Safe to repeat: a call after a failed Firebase step finishes it.
   */
  deleteOwn: (identity: VerifiedIdentity, requestId?: string) => Promise<void>;
};

/**
 * Account deletion by the client (DELETE /api/me), docs/auth-and-profiles.md.
 *
 * Concurrency: the profile row is locked FOR UPDATE before the checks.
 * Creating a booking or a gift card request locks the same row (FOR KEY
 * SHARE / FOR UPDATE) and refuses a deleted profile, so a booking made in
 * another tab either commits first (and blocks the deletion) or waits and
 * is refused; it never slips in between the check and the deletion.
 */
export const createAccountDeletionService = ({
  prisma,
  identityProvider,
  now,
  logger,
}: {
  prisma: PrismaClient;
  identityProvider: IdentityProvider;
  now: () => Date;
  logger: Logger;
}): AccountDeletionService => {
  const transaction = async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${String(LOCK_TIMEOUT_MS)}ms`}, true)`;
          return work(tx);
        },
        { maxWait: LOCK_TIMEOUT_MS, timeout: 3 * LOCK_TIMEOUT_MS },
      );
    } catch (error) {
      // Only waits for a lock or a connection (nothing committed) answer "busy, retry".
      if (isRetryableTransactionFailure(classifyTransactionFailure(error))) {
        throw busy(error);
      }
      throw error;
    }
  };

  const clearProfile = (identity: VerifiedIdentity): Promise<DatabaseOutcome> =>
    transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>`SELECT 1 AS locked FROM "UserProfile" WHERE "firebaseUid" = ${identity.uid} FOR UPDATE`;
      const profile = locked.length === 0 ? null : await tx.userProfile.findUnique({ where: { firebaseUid: identity.uid } });
      if (profile === null) {
        const tombstone = await tx.userProfile.findUnique({
          where: { firebaseUid: deletedFirebaseUid(identity.uid) },
          select: { id: true },
        });
        return tombstone === null ? { kind: "no_profile" } : { kind: "already_deleted", profileId: tombstone.id };
      }
      // An admin account is never deleted this way (it would leave the studio without its admin).
      if (profile.role !== "client") {
        throw forbidden();
      }

      const current = now();
      const [bookings, requests] = await Promise.all([
        tx.booking.findMany({
          where: { clientProfileId: profile.id, status: "confirmed", endsAt: { gt: current } },
          orderBy: [{ startsAt: "asc" }, { id: "asc" }],
          select: { id: true, status: true, startsAt: true, endsAt: true, serviceName: true },
        }),
        tx.giftCardRequest.findMany({
          where: { clientProfileId: profile.id, status: { in: ["new", "in_progress"] } },
          orderBy: [{ createdAt: "asc" }, { number: "asc" }],
          select: { id: true, status: true, createdAt: true },
        }),
      ]);
      if (bookings.length > 0 || requests.length > 0) {
        throw blocked({
          activeBookings: bookings.map((booking) => ({
            id: booking.id,
            startsAt: booking.startsAt.toISOString(),
            endsAt: booking.endsAt.toISOString(),
            serviceName: booking.serviceName,
            // endsAt > now and confirmed: never finished or cancelled.
            phase: phaseOf(booking, current) === "upcoming" ? "upcoming" : "in_progress",
          })),
          openGiftCardRequests: requests.map((request) => ({
            id: request.id,
            status: request.status === "new" ? "new" : "in_progress",
            createdAt: request.createdAt.toISOString(),
          })),
        });
      }

      // Bookings, gift card requests (with their snapshots) and the marketing
      // subscription of the address are left as they are.
      await tx.userProfile.update({
        where: { id: profile.id },
        data: {
          name: null,
          email: null,
          phoneE164: null,
          emailVerified: false,
          deletedAt: current,
          firebaseUid: deletedFirebaseUid(identity.uid),
        },
      });
      return { kind: "deleted", profileId: profile.id };
    });

  const deleteOwn = async (identity: VerifiedIdentity, requestId?: string): Promise<void> => {
    if (identity.isAnonymous) {
      throw forbidden();
    }
    const outcome = await clearProfile(identity);
    const profileId = outcome.kind === "no_profile" ? null : outcome.profileId;

    // Only after the database commit: if this fails, the profile is already
    // cleared and a repeated call (same token) retries just this step.
    const removed = await identityProvider.deleteUser(identity.uid).catch((error: unknown): DeleteUserOutcome => {
      logger.error({ requestId, error: describeError(error) }, "failed to delete the Firebase user");
      return "unavailable";
    });
    if (removed === "unavailable") {
      logger.error({ requestId, profileId, database: outcome.kind }, "account deletion incomplete: Firebase user not removed");
      throw providerFailed();
    }
    logger.info({ requestId, profileId, database: outcome.kind }, "account deleted");
  };

  return { deleteOwn };
};
