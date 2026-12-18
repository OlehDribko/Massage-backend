-- A gift card for a package of sessions (« abonnement », owner's decision
-- 2026-12-18): kind abonnement with the package's name and number of
-- sessions; the duration of one session in "durationMinutes". The packages
-- are listed by the site, not in this database: the card keeps them as given.
-- Its emails are the outbox type gift_card.abonnement_sent, which releases
-- before this one skip, so the type CHECKs are widened. Existing rows satisfy
-- the new constraints; every column a branch tests is required NOT NULL in it
-- (a NULL comparison would make the CHECK pass). The new enum value is compared as text: it cannot be
-- used as an enum literal in the transaction that adds it.

ALTER TYPE "GiftCardKind" ADD VALUE 'abonnement';

ALTER TABLE "GiftCard"
    ADD COLUMN "abonnementName" TEXT,
    ADD COLUMN "sessions" INTEGER,
    DROP CONSTRAINT "GiftCard_kind",
    ADD CONSTRAINT "GiftCard_kind" CHECK (
        ("kind"::text = 'service' AND "serviceId" IS NOT NULL AND "serviceName" IS NOT NULL AND "durationMinutes" IS NOT NULL AND "durationMinutes" > 0 AND "amountCents" IS NULL
            AND "abonnementName" IS NULL AND "sessions" IS NULL)
        OR ("kind"::text = 'amount' AND "serviceId" IS NULL AND "serviceName" IS NULL AND "durationMinutes" IS NULL AND "amountCents" IS NOT NULL AND "amountCents" > 0
            AND "abonnementName" IS NULL AND "sessions" IS NULL)
        OR ("kind"::text = 'abonnement' AND "serviceId" IS NULL AND "serviceName" IS NULL AND "amountCents" IS NULL
            AND "abonnementName" IS NOT NULL AND char_length("abonnementName") BETWEEN 1 AND 120
            AND "sessions" IS NOT NULL AND "sessions" BETWEEN 2 AND 50
            AND "durationMinutes" IS NOT NULL AND "durationMinutes" BETWEEN 15 AND 240)
    );

ALTER TABLE "OutboxEvent"
    DROP CONSTRAINT "OutboxEvent_type_known",
    ADD CONSTRAINT "OutboxEvent_type_known" CHECK (
        "type" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued', 'gift_card.sent', 'gift_card.abonnement_sent')
    );

ALTER TABLE "NotificationDelivery"
    DROP CONSTRAINT "NotificationDelivery_event_type",
    ADD CONSTRAINT "NotificationDelivery_event_type" CHECK (
        "eventType" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card_request.received', 'gift_card.issued', 'gift_card.sent', 'gift_card.abonnement_sent')
    );
