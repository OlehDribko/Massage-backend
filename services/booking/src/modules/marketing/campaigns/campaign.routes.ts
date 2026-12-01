import { Router, type Request } from "express";
import { withValidatedBody } from "../../../shared/http/validated-body.js";
import { requireActor } from "../../access/require-access.js";
import { campaignIdSchema, createCampaignSchema, updateCampaignSchema } from "./campaign.schema.js";
import { campaignNotFound, type CampaignService } from "./campaign.service.js";
import { toCampaignView } from "./campaign.view.js";

const campaignIdFrom = (req: Request): string => {
  const parsed = campaignIdSchema.safeParse(req.params.campaignId);
  if (!parsed.success) {
    throw campaignNotFound();
  }
  return parsed.data;
};

/** /api/admin/marketing-campaigns: seasonal offers emails. Mount behind authenticate + requireAdmin. */
export const createAdminCampaignRouter = (campaigns: CampaignService): Router => {
  const router = Router();

  router.get("/", async (_req, res) => {
    const result = await campaigns.list();
    res.status(200).json({ dailyLimit: result.dailyLimit, usedToday: result.usedToday, campaigns: result.campaigns.map(toCampaignView) });
  });

  router.post(
    "/",
    withValidatedBody(createCampaignSchema, async (body, res, _next, req) => {
      res.status(201).json({ campaign: toCampaignView(await campaigns.create(requireActor(req), body)) });
    }),
  );

  router.get("/:campaignId", async (req, res) => {
    res.status(200).json({ campaign: toCampaignView(await campaigns.get(campaignIdFrom(req))) });
  });

  router.patch(
    "/:campaignId",
    withValidatedBody(updateCampaignSchema, async (body, res, _next, req) => {
      res.status(200).json({ campaign: toCampaignView(await campaigns.update(campaignIdFrom(req), body)) });
    }),
  );

  router.get("/:campaignId/preview", async (req, res) => {
    res.status(200).json(await campaigns.preview(campaignIdFrom(req)));
  });

  router.post("/:campaignId/test", async (req, res) => {
    res.status(200).json(await campaigns.sendTest(requireActor(req), campaignIdFrom(req)));
  });

  router.post("/:campaignId/launch", async (req, res) => {
    res.status(200).json({ campaign: toCampaignView(await campaigns.launch(requireActor(req), campaignIdFrom(req))) });
  });

  router.post("/:campaignId/cancel", async (req, res) => {
    res.status(200).json({ campaign: toCampaignView(await campaigns.cancel(campaignIdFrom(req))) });
  });

  return router;
};
