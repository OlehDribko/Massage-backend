-- Seasonal offers emails to confirmed subscribers (docs/marketing-campaigns.md).
-- Additive only: two enums and three new tables; existing tables are untouched
-- and older API versions neither read nor write them.

-- CreateEnum
CREATE TYPE "MarketingCampaignStatus" AS ENUM ('draft', 'sending', 'sent', 'cancelled', 'stopped_no_offers');

-- CreateEnum
CREATE TYPE "MarketingCampaignDeliveryStatus" AS ENUM ('queued', 'sent', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "MarketingCampaign" (
    "id" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "intro" TEXT NOT NULL,
    "status" "MarketingCampaignStatus" NOT NULL DEFAULT 'draft',
    "createdByProfileId" UUID NOT NULL,
    "launchedByProfileId" UUID,
    "launchedAt" TIMESTAMPTZ(3),
    "recipientsTotal" INTEGER NOT NULL DEFAULT 0,
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MarketingCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingCampaignSale" (
    "campaignId" UUID NOT NULL,
    "saleId" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "MarketingCampaignSale_pkey" PRIMARY KEY ("campaignId","saleId")
);

-- CreateTable
CREATE TABLE "MarketingCampaignDelivery" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "status" "MarketingCampaignDeliveryStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL,
    "leaseOwner" TEXT,
    "leaseToken" UUID,
    "leaseExpiresAt" TIMESTAMPTZ(3),
    "lastErrorCode" TEXT,
    "resultCode" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MarketingCampaignDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarketingCampaign_status_idx" ON "MarketingCampaign"("status");

-- CreateIndex
CREATE INDEX "MarketingCampaignSale_saleId_idx" ON "MarketingCampaignSale"("saleId");

-- CreateIndex
CREATE INDEX "MarketingCampaignDelivery_status_nextAttemptAt_idx" ON "MarketingCampaignDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "MarketingCampaignDelivery_sentAt_idx" ON "MarketingCampaignDelivery"("sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketingCampaignDelivery_campaignId_subscriptionId_key" ON "MarketingCampaignDelivery"("campaignId", "subscriptionId");

-- AddForeignKey
ALTER TABLE "MarketingCampaign" ADD CONSTRAINT "MarketingCampaign_createdByProfileId_fkey" FOREIGN KEY ("createdByProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaign" ADD CONSTRAINT "MarketingCampaign_launchedByProfileId_fkey" FOREIGN KEY ("launchedByProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaignSale" ADD CONSTRAINT "MarketingCampaignSale_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MarketingCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaignSale" ADD CONSTRAINT "MarketingCampaignSale_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "ServiceSale"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaignDelivery" ADD CONSTRAINT "MarketingCampaignDelivery_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MarketingCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingCampaignDelivery" ADD CONSTRAINT "MarketingCampaignDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "MarketingSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Subject a single line of 1–150 characters, intro 1–2000 characters; the
-- launch fields go together; a finished campaign has its end time.
ALTER TABLE "MarketingCampaign"
    ADD CONSTRAINT "MarketingCampaign_subject_length" CHECK (char_length("subject") BETWEEN 1 AND 150),
    ADD CONSTRAINT "MarketingCampaign_intro_length" CHECK (char_length("intro") BETWEEN 1 AND 2000),
    ADD CONSTRAINT "MarketingCampaign_launch" CHECK (("launchedAt" IS NULL) = ("launchedByProfileId" IS NULL)),
    ADD CONSTRAINT "MarketingCampaign_finished" CHECK (
        ("status" IN ('sent', 'cancelled', 'stopped_no_offers')) = ("finishedAt" IS NOT NULL)
    ),
    ADD CONSTRAINT "MarketingCampaign_recipients" CHECK ("recipientsTotal" >= 0);

-- Lease fields together; only a queued delivery is leased; a sent one has its time.
ALTER TABLE "MarketingCampaignDelivery"
    ADD CONSTRAINT "MarketingCampaignDelivery_attempts" CHECK ("attempts" >= 0),
    ADD CONSTRAINT "MarketingCampaignDelivery_lease" CHECK (
        ("leaseOwner" IS NULL) = ("leaseToken" IS NULL)
        AND ("leaseOwner" IS NULL) = ("leaseExpiresAt" IS NULL)
        AND ("leaseOwner" IS NULL OR "status" = 'queued')
    ),
    ADD CONSTRAINT "MarketingCampaignDelivery_sent" CHECK (("status" = 'sent') = ("sentAt" IS NOT NULL)),
    ADD CONSTRAINT "MarketingCampaignDelivery_result" CHECK ("status" = 'queued' OR "resultCode" IS NOT NULL);
