import type { UserProfile } from "../../generated/prisma/client.js";
import { bookingReadiness, type BookingReadiness } from "../access/policies.js";
import type { MarketingStatus } from "../marketing/consent.js";
import type { VerifiedIdentity } from "../auth/identity.js";
import { AppError } from "../../shared/errors/app-error.js";
import { accountDeleted } from "./deleted-identity.js";
import type { OwnProfileChanges, ProfileRepository } from "./profile.repository.js";
import { defaultNameFrom, type UpdateOwnProfileRequest } from "./profile.schema.js";

export type ProfileView = {
  profile: {
    id: string;
    role: UserProfile["role"];
    authState: "anonymous" | "registered";
    name: string | null;
    email: string | null;
    emailVerified: boolean;
    phone: string | null;
    signInProvider: string;
    createdAt: string;
    updatedAt: string;
  };
  /** Informational for the UI; booking routes re-check on the server. */
  bookingReadiness: BookingReadiness;
  /**
   * Marketing subscription of the profile's email (source of truth:
   * MarketingSubscription). null while the email is missing or unverified,
   * so nobody learns the status of an address they have not proven.
   */
  marketing: MarketingStatus | null;
  /**
   * Whether this server offers the marketing subscription at all
   * (ENABLE_MARKETING_SUBSCRIPTION): the frontend shows the sign-up checkbox
   * and the account's subscribe button only when true. Not the user's
   * subscription (that is `marketing`).
   */
  marketingAvailable: boolean;
};

// The Firebase UID and internal timestamps stay server-side.
export const toProfileView = (
  profile: UserProfile,
  marketing: MarketingStatus | null,
  marketingAvailable: boolean,
): ProfileView => ({
  profile: {
    id: profile.id,
    role: profile.role,
    authState: profile.isAnonymous ? "anonymous" : "registered",
    name: profile.name,
    email: profile.email,
    emailVerified: profile.emailVerified,
    phone: profile.phoneE164,
    signInProvider: profile.signInProvider,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  },
  bookingReadiness: bookingReadiness(profile),
  marketing,
  marketingAvailable,
});

const profileNotFound = () =>
  new AppError(404, "Profile not found; call POST /api/me/sync first", { code: "PROFILE_NOT_FOUND" });

export type ProfileService = ReturnType<typeof createProfileService>;

export const createProfileService = (repository: ProfileRepository) => {
  /** 403 ACCOUNT_DELETED for the identity of a deleted account; otherwise 404. */
  const missingProfile = async (identity: VerifiedIdentity): Promise<AppError> =>
    (await repository.isDeletedIdentity(identity.uid)) ? accountDeleted() : profileNotFound();

  /** Creates or refreshes the profile; never for a deleted account (403 ACCOUNT_DELETED). */
  const sync = async (identity: VerifiedIdentity): Promise<UserProfile> => {
    const profile = await repository.syncIdentity(identity, defaultNameFrom(identity.name));
    if (profile === null) {
      throw accountDeleted();
    }
    return profile;
  };

  const getOwn = async (identity: VerifiedIdentity): Promise<UserProfile> => {
    const profile = await repository.findByFirebaseUid(identity.uid);
    if (profile === null) {
      throw await missingProfile(identity);
    }
    return profile;
  };

  // Always the caller's own profile, located by the verified identity; the
  // request cannot name another profile.
  const updateOwn = async (
    identity: VerifiedIdentity,
    request: UpdateOwnProfileRequest,
  ): Promise<UserProfile> => {
    const changes: OwnProfileChanges = {};
    if (request.name !== undefined) {
      changes.name = request.name;
    }
    if (request.phone !== undefined) {
      changes.phoneE164 = request.phone;
    }

    const profile = await repository.updateOwnFields(identity.uid, changes);
    if (profile === null) {
      throw await missingProfile(identity);
    }
    return profile;
  };

  return { sync, getOwn, updateOwn };
};
