import type { MarketingCampaignStatus } from "../../../generated/prisma/client.js";
import type { CampaignOffer } from "./campaign-email.js";
import type { CampaignStats, CampaignWithDetails } from "./campaign.service.js";

export type CampaignView = {
  id: string;
  subject: string;
  intro: string;
  /** Title of the offer card; null: "Offre de saison". */
  offerTitle: string | null;
  status: MarketingCampaignStatus;
  /** The linked sales, in the email's order (ended ones included). */
  saleIds: string[];
  /** What the email shows now: the linked sales that have not ended. */
  offers: CampaignOffer[];
  /** Recipients queued at launch (0 before). */
  recipientsTotal: number;
  /** Deliveries by status. */
  stats: CampaignStats;
  createdByProfileId: string;
  createdAt: string;
  updatedAt: string;
  launchedByProfileId: string | null;
  launchedAt: string | null;
  finishedAt: string | null;
};

export const toCampaignView = ({ campaign, saleIds, offers, stats }: CampaignWithDetails): CampaignView => ({
  id: campaign.id,
  subject: campaign.subject,
  intro: campaign.intro,
  offerTitle: campaign.offerTitle,
  status: campaign.status,
  saleIds,
  offers,
  recipientsTotal: campaign.recipientsTotal,
  stats,
  createdByProfileId: campaign.createdByProfileId,
  createdAt: campaign.createdAt.toISOString(),
  updatedAt: campaign.updatedAt.toISOString(),
  launchedByProfileId: campaign.launchedByProfileId,
  launchedAt: campaign.launchedAt?.toISOString() ?? null,
  finishedAt: campaign.finishedAt?.toISOString() ?? null,
});
