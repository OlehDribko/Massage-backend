import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { PublicServiceView } from "../src/modules/catalog/catalog.service.js";
import type { AdminSaleView, AdminServiceView } from "../src/modules/catalog/service-sale.view.js";
import type { CampaignOffer } from "../src/modules/marketing/campaigns/campaign-email.js";
import type { CampaignView } from "../src/modules/marketing/campaigns/campaign.view.js";
import type { GiftCardView } from "../src/modules/gift-cards/issued/issued-card.view.js";
import type { AdminBookingView, ClientBookingView } from "../src/modules/bookings/booking.view.js";
import type { AdminGiftCardRequestView, ClientGiftCardRequestView } from "../src/modules/gift-cards/gift-card.view.js";
import type { MarketingStatus } from "../src/modules/marketing/consent.js";
import type { ProfileView } from "../src/modules/profiles/profile.service.js";
import type { AdminNotificationStatus, ClientNotificationStatus } from "../src/notifications/status.js";
import type {
  adminBookingSchema,
  adminGiftCardRequestSchema,
  adminNotificationSchema,
  adminSaleSchema,
  adminServiceSchema,
  campaignOfferSchema,
  campaignSchema,
  giftCardSchema,
  clientGiftCardRequestSchema,
  clientBookingSchema,
  clientNotificationSchema,
  marketingStatusSchema,
  profileViewSchema,
  publicServiceSchema,
} from "../src/openapi/schemas.js";

// Compile-time check (npm run typecheck): the documented response schemas
// describe exactly the view types the routes send. A field added, removed or
// retyped on one side only fails the type check.

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const checks: true[] = [
  true satisfies Same<z.output<typeof publicServiceSchema>, PublicServiceView>,
  true satisfies Same<z.output<typeof clientBookingSchema>, ClientBookingView>,
  true satisfies Same<z.output<typeof adminBookingSchema>, AdminBookingView>,
  true satisfies Same<z.output<typeof profileViewSchema>, ProfileView>,
  true satisfies Same<z.output<typeof marketingStatusSchema>, MarketingStatus>,
  true satisfies Same<z.output<typeof clientNotificationSchema>, ClientNotificationStatus>,
  true satisfies Same<z.output<typeof adminNotificationSchema>, AdminNotificationStatus>,
  true satisfies Same<z.output<typeof clientGiftCardRequestSchema>, ClientGiftCardRequestView>,
  true satisfies Same<z.output<typeof adminGiftCardRequestSchema>, AdminGiftCardRequestView>,
  true satisfies Same<z.output<typeof adminSaleSchema>, AdminSaleView>,
  true satisfies Same<z.output<typeof adminServiceSchema>, AdminServiceView>,
  true satisfies Same<z.output<typeof campaignSchema>, CampaignView>,
  true satisfies Same<z.output<typeof campaignOfferSchema>, CampaignOffer>,
  true satisfies Same<z.output<typeof giftCardSchema>, GiftCardView>,
];

describe("documented response schemas", () => {
  it("match the view types of the modules (checked by the compiler)", () => {
    expect(checks.every(Boolean)).toBe(true);
  });
});
