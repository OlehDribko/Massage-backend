-- Account deletion by the client and contact snapshots of bookings
-- (docs/auth-and-profiles.md, "Видалення облікового запису";
-- docs/booking.md, "Знімок контактів клієнта").
--
-- Compatibility: additive for the API. Older versions neither read nor write
-- "deletedAt" or the booking snapshot; bookings they create (during a
-- rollback) get no snapshot, and the admin view then falls back to the
-- profile. The gift card contacts become nullable but stay filled until the
-- retention purge of a deleted account.

-- AlterTable
ALTER TABLE "UserProfile" ADD COLUMN "deletedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "Booking"
    ADD COLUMN "clientName" TEXT,
    ADD COLUMN "clientEmail" TEXT,
    ADD COLUMN "clientPhoneE164" TEXT;

-- AlterTable
ALTER TABLE "GiftCardRequest"
    ALTER COLUMN "clientName" DROP NOT NULL,
    ALTER COLUMN "clientEmail" DROP NOT NULL,
    ALTER COLUMN "clientPhone" DROP NOT NULL;

-- A deleted profile keeps no contacts, is a client and is no longer linked
-- to a Firebase identity (the uid is a tombstone, never a real uid: those
-- never contain ':').
ALTER TABLE "UserProfile"
    ADD CONSTRAINT "UserProfile_deleted_cleared" CHECK (
        "deletedAt" IS NULL
        OR ("name" IS NULL AND "email" IS NULL AND "phoneE164" IS NULL AND NOT "emailVerified"
            AND "role" = 'client' AND "firebaseUid" LIKE 'deleted:%')
    );

-- Snapshot values have the profile's own formats.
ALTER TABLE "Booking"
    ADD CONSTRAINT "Booking_client_name_length" CHECK ("clientName" IS NULL OR char_length("clientName") BETWEEN 1 AND 80),
    ADD CONSTRAINT "Booking_client_phone_e164" CHECK ("clientPhoneE164" IS NULL OR "clientPhoneE164" ~ '^\+[1-9][0-9]{6,14}$');

-- Contacts of a gift card request: all present (as before) or, after the
-- retention purge, all null.
ALTER TABLE "GiftCardRequest"
    DROP CONSTRAINT "GiftCardRequest_contacts_present",
    ADD CONSTRAINT "GiftCardRequest_contacts_present" CHECK (
        ("clientName" IS NULL AND "clientEmail" IS NULL AND "clientPhone" IS NULL)
        OR (char_length("clientName") >= 1 AND char_length("clientEmail") >= 3 AND char_length("clientPhone") >= 2)
    );

-- Existing bookings: the snapshot is taken from the current profiles (the
-- best information available; until now the admin view showed exactly these
-- values). No profile is deleted yet, so nothing is lost.
UPDATE "Booking" AS b
SET "clientName" = p."name",
    "clientEmail" = p."email",
    "clientPhoneE164" = p."phoneE164"
FROM "UserProfile" AS p
WHERE p."id" = b."clientProfileId";
