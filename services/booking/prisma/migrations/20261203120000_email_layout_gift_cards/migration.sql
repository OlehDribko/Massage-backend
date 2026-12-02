-- Client email layout (Figma "Email" page) and gift cards issued by the admin
-- (docs/gift-card-requests.md, "Видача карти"; docs/marketing-campaigns.md).
-- Additive: one nullable column, one enum, two tables; the CHECK constraints
-- of the outbox and of notification deliveries are widened (DROP + ADD) to
-- the new event type gift_card.issued. Older API versions never write that
-- type and their worker takes only the types it handles.

-- Title of the offer card of a campaign (variant A); NULL: "Offre de saison".
ALTER TABLE "MarketingCampaign" ADD COLUMN "offerTitle" TEXT;
ALTER TABLE "MarketingCampaign"
    ADD CONSTRAINT "MarketingCampaign_offer_title_length" CHECK ("offerTitle" IS NULL OR char_length("offerTitle") BETWEEN 1 AND 80);

-- CreateEnum
CREATE TYPE "GiftCardKind" AS ENUM ('service', 'amount');

-- CreateTable
CREATE TABLE "GiftCard" (
    "id" UUID NOT NULL,
    "serialNumber" TEXT NOT NULL,
    "serialKey" TEXT NOT NULL,
    "kind" "GiftCardKind" NOT NULL,
    "serviceId" UUID,
    "serviceName" TEXT,
    "durationMinutes" INTEGER,
    "amountCents" INTEGER,
    "senderFirstName" TEXT,
    "senderLastName" TEXT,
    "senderEmail" TEXT,
    "recipientFirstName" TEXT,
    "recipientLastName" TEXT,
    "recipientEmail" TEXT,
    "personalDataErasedAt" TIMESTAMPTZ(3),
    "issuedOn" DATE NOT NULL,
    "validUntil" DATE NOT NULL,
    "giftCardRequestId" UUID,
    "createdByProfileId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "GiftCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GiftCardWriteRequest" (
    "adminProfileId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "giftCardId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "GiftCardWriteRequest_pkey" PRIMARY KEY ("adminProfileId","idempotencyKey")
);

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_serialKey_key" ON "GiftCard"("serialKey");

-- CreateIndex
CREATE INDEX "GiftCard_createdAt_idx" ON "GiftCard"("createdAt");

-- CreateIndex
CREATE INDEX "GiftCard_giftCardRequestId_idx" ON "GiftCard"("giftCardRequestId");

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_giftCardRequestId_fkey" FOREIGN KEY ("giftCardRequestId") REFERENCES "GiftCardRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_createdByProfileId_fkey" FOREIGN KEY ("createdByProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardWriteRequest" ADD CONSTRAINT "GiftCardWriteRequest_adminProfileId_fkey" FOREIGN KEY ("adminProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Serial 1–40 characters of letters, digits, "-", "/" and spaces, trimmed;
-- its key is the lowercase form (unique regardless of case). A service card
-- keeps the service and its snapshot and has no amount; an amount card the
-- reverse. Names 1–80 characters, emails lowercase, all six present until
-- the retention purge erases them together (personalDataErasedAt set, 12
-- months after validUntil); valid until on or after the issue date.
ALTER TABLE "GiftCard"
    ADD CONSTRAINT "GiftCard_serial" CHECK (
        "serialNumber" ~ '^[[:alnum:]/ -]{1,40}$' AND "serialNumber" = btrim("serialNumber") AND "serialKey" = lower("serialNumber")
    ),
    ADD CONSTRAINT "GiftCard_kind" CHECK (
        ("kind" = 'service' AND "serviceId" IS NOT NULL AND "serviceName" IS NOT NULL AND "durationMinutes" > 0 AND "amountCents" IS NULL)
        OR ("kind" = 'amount' AND "serviceId" IS NULL AND "serviceName" IS NULL AND "durationMinutes" IS NULL AND "amountCents" > 0)
    ),
    ADD CONSTRAINT "GiftCard_people" CHECK (
        ("personalDataErasedAt" IS NULL
            AND char_length("senderFirstName") BETWEEN 1 AND 80 AND char_length("senderLastName") BETWEEN 1 AND 80
            AND char_length("recipientFirstName") BETWEEN 1 AND 80 AND char_length("recipientLastName") BETWEEN 1 AND 80
            AND "senderEmail" = lower("senderEmail") AND "recipientEmail" = lower("recipientEmail"))
        OR ("personalDataErasedAt" IS NOT NULL
            AND "senderFirstName" IS NULL AND "senderLastName" IS NULL AND "senderEmail" IS NULL
            AND "recipientFirstName" IS NULL AND "recipientLastName" IS NULL AND "recipientEmail" IS NULL)
    ),
    ADD CONSTRAINT "GiftCard_validity" CHECK ("validUntil" >= "issuedOn");

ALTER TABLE "GiftCardWriteRequest"
    ADD CONSTRAINT "GiftCardWriteRequest_operation" CHECK ("operation" IN ('issue', 'resend'));

-- The outbox and deliveries accept the new event type.
ALTER TABLE "OutboxEvent"
    DROP CONSTRAINT "OutboxEvent_type_known",
    DROP CONSTRAINT "OutboxEvent_aggregate_type",
    ADD CONSTRAINT "OutboxEvent_type_known" CHECK (
        "type" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card.issued')
    ),
    ADD CONSTRAINT "OutboxEvent_aggregate_type" CHECK (
        ("aggregateType" = 'booking' AND "type" LIKE 'booking.%')
        OR ("aggregateType" = 'gift_card_request' AND "type" LIKE 'gift\_card\_request.%')
        OR ("aggregateType" = 'gift_card' AND "type" LIKE 'gift\_card.%')
    );

ALTER TABLE "NotificationDelivery"
    DROP CONSTRAINT "NotificationDelivery_event_type",
    ADD CONSTRAINT "NotificationDelivery_event_type" CHECK (
        "eventType" IN ('booking.created', 'booking.rescheduled', 'booking.cancelled', 'gift_card_request.created', 'gift_card.issued')
    );
