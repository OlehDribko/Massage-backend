-- Seasonal sales of services (docs/booking.md, "Сезонні акції"): a sale
-- price of one service for a period, managed by the admin API. Additive:
-- two new tables. The old single sale (Service.salePriceCents / saleEndsAt)
-- is copied into ServiceSale and left in place (deprecated) for older API
-- versions during rollout and after a rollback; this version no longer reads it.

-- CreateTable
CREATE TABLE "ServiceSale" (
    "id" UUID NOT NULL,
    "serviceId" UUID NOT NULL,
    "salePriceCents" INTEGER NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "endedEarlyAt" TIMESTAMPTZ(3),
    "createdByProfileId" UUID,
    "updatedByProfileId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ServiceSale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceSaleRequest" (
    "adminProfileId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "saleIds" UUID[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ServiceSaleRequest_pkey" PRIMARY KEY ("adminProfileId","idempotencyKey")
);

-- CreateIndex
CREATE INDEX "ServiceSale_serviceId_startsAt_idx" ON "ServiceSale"("serviceId", "startsAt");

-- CreateIndex
CREATE INDEX "ServiceSale_endsAt_idx" ON "ServiceSale"("endsAt");

-- AddForeignKey
ALTER TABLE "ServiceSale" ADD CONSTRAINT "ServiceSale_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceSale" ADD CONSTRAINT "ServiceSale_createdByProfileId_fkey" FOREIGN KEY ("createdByProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceSale" ADD CONSTRAINT "ServiceSale_updatedByProfileId_fkey" FOREIGN KEY ("updatedByProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceSaleRequest" ADD CONSTRAINT "ServiceSaleRequest_adminProfileId_fkey" FOREIGN KEY ("adminProfileId") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A positive price in whole cents and a positive period. That the price is
-- below the regular one and that the periods of a service never overlap is
-- checked by the API in the writing transaction, under a row lock of the
-- service (an exclusion constraint on (serviceId, period) would need the
-- btree_gist extension, which the migration role cannot create).
ALTER TABLE "ServiceSale"
    ADD CONSTRAINT "ServiceSale_price_positive" CHECK ("salePriceCents" > 0),
    ADD CONSTRAINT "ServiceSale_period" CHECK ("endsAt" > "startsAt"),
    ADD CONSTRAINT "ServiceSale_ended_early" CHECK ("endedEarlyAt" IS NULL OR "endedEarlyAt" = "endsAt");

-- Copy of the old single sale of a service. Only sales still running when
-- the migration is applied (saleEndsAt in the future) with a positive price:
-- an expired one no longer changes any price, and a price of 0 is not a
-- sale price any more (ServiceSale_price_positive).
-- startsAt = the moment of the migration: the old sale had no start (it
-- applied from whenever it was set, by the moment of booking), and with the
-- price now decided by the date of the visit only visits from now on matter;
-- visits before the migration already happened. Author: none (null), the
-- old sale was set by a data migration, not by an admin.
INSERT INTO "ServiceSale" ("id", "serviceId", "salePriceCents", "startsAt", "endsAt", "endedEarlyAt",
                           "createdByProfileId", "updatedByProfileId", "createdAt", "updatedAt")
SELECT gen_random_uuid(), s."id", s."salePriceCents", now(), s."saleEndsAt", NULL, NULL, NULL, now(), now()
FROM "Service" s
WHERE s."salePriceCents" IS NOT NULL
  AND s."salePriceCents" > 0
  AND s."saleEndsAt" > now();
