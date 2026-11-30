import { createHash } from "node:crypto";
import { AppError } from "../../shared/errors/app-error.js";

/**
 * firebaseUid of a deleted profile: "deleted:" + SHA-256 (hex) of the old
 * uid. Unique like the uid itself, never a real Firebase uid (those contain
 * no ':'), and not the uid in clear. It lets the server recognise the old
 * identity (a retried DELETE /api/me, a sync with a token issued before the
 * Firebase user was removed) without ever linking it to a profile again.
 */
export const deletedFirebaseUid = (uid: string): string =>
  `deleted:${createHash("sha256").update(uid, "utf8").digest("hex")}`;

/** The identity belongs to an account deleted through DELETE /api/me. */
export const accountDeleted = () =>
  new AppError(403, "This account has been deleted; sign out", { code: "ACCOUNT_DELETED" });
