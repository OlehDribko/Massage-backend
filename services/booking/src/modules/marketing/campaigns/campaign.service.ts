import { randomUUID } from "node:crypto";
import type { MarketingCampaign, Prisma, PrismaClient, UserProfile } from "../../../generated/prisma/client.js";
import type { EmailProvider } from "../../../notifications/provider.js";
import { AppError } from "../../../shared/errors/app-error.js";
import type { ActionTokenService } from "../../email/tokens/action-token.service.js";
import type { Brand } from "../../../shared/email/brand-layout.js";
import { firstNameOf, liveOffers, renderCampaignEmail, unsubscribeLinks, type CampaignOffer } from "./campaign-email.js";
import { usedToday } from "./campaign-sender.js";
import type { CreateCampaignRequest, UpdateCampaignRequest } from "./campaign.schema.js";

/**
 * Seasonal offers emails, admin side (docs/marketing-campaigns.md): drafts,
 * preview, a test email to the admin, launch (once) and cancellation.
 * Sending itself is campaign-sender.ts, inside the notifications pass.
 */

export type CampaignStats = { queued: number; sent: number; failed: number; skipped: number };

export type CampaignWithDetails = {
  campaign: MarketingCampaign;
  saleIds: string[];
  offers: CampaignOffer[];
  stats: CampaignStats;
};

/** What sending needs beyond marketing: missing pieces make test emails and launches 409. */
export type CampaignSendingSettings = {
  dailyLimit: number;
  /** Layout of the email: images, buttons, the studio's footer (STUDIO_*). */
  brand: Brand;
  publicApiUrl: string | null;
  recipientAllowlist: ReadonlySet<string> | null;
  timeZone: string;
};

export const campaignNotFound = () => new AppError(404, "Campaign not found", { code: "CAMPAIGN_NOT_FOUND" });

const invalid = (field: string, message: string) =>
  new AppError(400, "Validation failed", { code: "VALIDATION_FAILED", details: { errors: [{ field: [field], message }] } });

const notDraft = (campaign: MarketingCampaign) =>
  new AppError(409, "Only a draft campaign can be changed or launched", {
    code: "CAMPAIGN_NOT_DRAFT",
    details: { campaignStatus: campaign.status },
  });

/**
 * What every campaign email needs beyond marketing: the studio's phone,
 * email and address (footer, required in marketing emails) and the public
 * API origin (one-click unsubscribe). The names of those missing otherwise.
 */
export const missingSendingSettings = (settings: { brand: Brand; publicApiUrl: string | null }): string[] => [
  ...(settings.brand.studio.phone === null ? ["STUDIO_PHONE"] : []),
  ...(settings.brand.studio.email === null ? ["STUDIO_EMAIL"] : []),
  ...(settings.brand.studio.address === null ? ["STUDIO_ADDRESS"] : []),
  ...(settings.publicApiUrl === null ? ["PUBLIC_API_URL"] : []),
];

const senderOf = (settings: CampaignSendingSettings): { ok: true; publicApiUrl: string } | { ok: false; missing: string[] } => {
  const missing = missingSendingSettings(settings);
  if (missing.length > 0 || settings.publicApiUrl === null) {
    return { ok: false, missing };
  }
  return { ok: true, publicApiUrl: settings.publicApiUrl };
};

const senderDetailsMissing = (missing: string[]) =>
  new AppError(409, "Campaign emails are not configured on this server", {
    code: "CAMPAIGN_SENDER_DETAILS_MISSING",
    details: { missingSettings: missing },
  });

/** A placeholder subscription id for previews and test emails: its unsubscribe link changes nothing. */
const NO_SUBSCRIPTION = "00000000-0000-0000-0000-000000000000";

export type CampaignService = ReturnType<typeof createCampaignService>;

export const createCampaignService = ({
  prisma,
  provider,
  tokens,
  settings,
  sendingAvailable,
  wake,
  now = () => new Date(),
}: {
  prisma: PrismaClient;
  /** Provider of the test email (the queue uses the notifications worker's). */
  provider: EmailProvider;
  tokens: ActionTokenService;
  settings: CampaignSendingSettings;
  /** The notifications worker runs in this process (ENABLE_BOOKING_NOTIFICATIONS): the queue can be sent. */
  sendingAvailable: boolean;
  /** Starts a sending pass after a launch. */
  wake: () => void;
  now?: () => Date;
}) => {
  /** The sales exist and have not ended; in the given order. */
  const checkSales = async (db: PrismaClient | Prisma.TransactionClient, saleIds: string[]): Promise<void> => {
    const sales = await db.serviceSale.findMany({ where: { id: { in: saleIds } }, select: { id: true, endsAt: true } });
    const found = new Map(sales.map((sale) => [sale.id, sale]));
    const current = now();
    for (const [index, id] of saleIds.entries()) {
      const sale = found.get(id);
      if (sale === undefined) {
        throw new AppError(400, "Validation failed", {
          code: "VALIDATION_FAILED",
          details: { errors: [{ field: ["saleIds", index], message: "no such sale" }] },
        });
      }
      if (sale.endsAt.getTime() <= current.getTime()) {
        throw new AppError(400, "Validation failed", {
          code: "VALIDATION_FAILED",
          details: { errors: [{ field: ["saleIds", index], message: "this sale has ended" }] },
        });
      }
    }
  };

  const statsOf = async (ids: string[]): Promise<Map<string, CampaignStats>> => {
    const groups = await prisma.marketingCampaignDelivery.groupBy({ by: ["campaignId", "status"], where: { campaignId: { in: ids } }, _count: { _all: true } });
    const stats = new Map<string, CampaignStats>(ids.map((id) => [id, { queued: 0, sent: 0, failed: 0, skipped: 0 }]));
    for (const group of groups) {
      const entry = stats.get(group.campaignId);
      if (entry !== undefined) {
        entry[group.status] = group._count._all;
      }
    }
    return stats;
  };

  const details = async (campaigns: MarketingCampaign[]): Promise<CampaignWithDetails[]> => {
    const stats = await statsOf(campaigns.map((campaign) => campaign.id));
    const current = now();
    const result: CampaignWithDetails[] = [];
    for (const campaign of campaigns) {
      const links = await prisma.marketingCampaignSale.findMany({ where: { campaignId: campaign.id }, orderBy: { position: "asc" }, select: { saleId: true } });
      result.push({
        campaign,
        saleIds: links.map((link) => link.saleId),
        offers: await liveOffers(prisma, campaign.id, current, settings.timeZone),
        stats: stats.get(campaign.id) ?? { queued: 0, sent: 0, failed: 0, skipped: 0 },
      });
    }
    return result;
  };

  const load = async (id: string): Promise<MarketingCampaign> => {
    const campaign = await prisma.marketingCampaign.findUnique({ where: { id } });
    if (campaign === null) {
      throw campaignNotFound();
    }
    return campaign;
  };

  const one = async (id: string): Promise<CampaignWithDetails> => {
    const [result] = await details([await load(id)]);
    if (result === undefined) {
      throw campaignNotFound();
    }
    return result;
  };

  /** Campaigns (newest first) with their statistics, and today's use of the daily limit. */
  const list = async (): Promise<{ dailyLimit: number; usedToday: number; campaigns: CampaignWithDetails[] }> => ({
    dailyLimit: settings.dailyLimit,
    usedToday: await usedToday(prisma, now(), settings.timeZone),
    campaigns: await details(await prisma.marketingCampaign.findMany({ orderBy: [{ createdAt: "desc" }, { id: "asc" }] })),
  });

  const create = async (admin: UserProfile, request: CreateCampaignRequest): Promise<CampaignWithDetails> => {
    const id = await prisma.$transaction(async (tx) => {
      await checkSales(tx, request.saleIds);
      const current = now();
      const campaign = await tx.marketingCampaign.create({
        data: {
          subject: request.subject,
          intro: request.intro,
          offerTitle: request.offerTitle ?? null,
          createdByProfileId: admin.id,
          createdAt: current,
          updatedAt: current,
        },
      });
      await tx.marketingCampaignSale.createMany({
        data: request.saleIds.map((saleId, position) => ({ campaignId: campaign.id, saleId, position })),
      });
      return campaign.id;
    });
    return one(id);
  };

  /** Locks the campaign row for the rest of the transaction. */
  const lock = async (tx: Prisma.TransactionClient, id: string): Promise<MarketingCampaign> => {
    await tx.$queryRaw<unknown[]>`SELECT 1 AS locked FROM "MarketingCampaign" WHERE id = ${id}::uuid FOR UPDATE`;
    const campaign = await tx.marketingCampaign.findUnique({ where: { id } });
    if (campaign === null) {
      throw campaignNotFound();
    }
    return campaign;
  };

  const update = async (id: string, request: UpdateCampaignRequest): Promise<CampaignWithDetails> => {
    await prisma.$transaction(async (tx) => {
      const campaign = await lock(tx, id);
      if (campaign.status !== "draft") {
        throw notDraft(campaign);
      }
      if (request.saleIds !== undefined) {
        await checkSales(tx, request.saleIds);
        await tx.marketingCampaignSale.deleteMany({ where: { campaignId: id } });
        await tx.marketingCampaignSale.createMany({ data: request.saleIds.map((saleId, position) => ({ campaignId: id, saleId, position })) });
      }
      await tx.marketingCampaign.update({
        where: { id },
        data: {
          ...(request.subject === undefined ? {} : { subject: request.subject }),
          ...(request.intro === undefined ? {} : { intro: request.intro }),
          ...(request.offerTitle === undefined ? {} : { offerTitle: request.offerTitle }),
          updatedAt: now(),
        },
      });
    });
    return one(id);
  };

  /** The email as subscribers would get it now (with a placeholder unsubscribe link). */
  const preview = async (id: string): Promise<{ subject: string; html: string; text: string; headers: Record<string, string>; offers: CampaignOffer[] }> => {
    const campaign = await load(id);
    const offers = await liveOffers(prisma, id, now(), settings.timeZone);
    const links = unsubscribeLinks({
      token: tokens.createToken("marketing_unsubscribe", NO_SUBSCRIPTION),
      frontendUrl: settings.brand.frontendUrl,
      publicApiUrl: settings.publicApiUrl ?? "https://api.example.invalid",
    });
    const studio = settings.brand.studio;
    const rendered = renderCampaignEmail({
      subject: campaign.subject,
      intro: campaign.intro,
      offerTitle: campaign.offerTitle,
      offers,
      firstName: null,
      unsubscribeUrl: links.pageUrl,
      // Missing studio settings show as placeholders in the preview only.
      brand: {
        ...settings.brand,
        studio: {
          ...studio,
          phone: studio.phone ?? "[STUDIO_PHONE]",
          email: studio.email ?? "[STUDIO_EMAIL]",
          address: studio.address ?? "[STUDIO_ADDRESS]",
        },
      },
    });
    return { ...rendered, headers: links.headers, offers };
  };

  /**
   * Sends the email as it is now to the admin's own address (subject
   * prefixed "[Test]"), right away, outside the queue and the daily limit.
   * Its unsubscribe link changes nothing.
   */
  const sendTest = async (admin: UserProfile, id: string): Promise<{ sentTo: string }> => {
    const sender = senderOf(settings);
    if (!sender.ok) {
      throw senderDetailsMissing(sender.missing);
    }
    const to = admin.email;
    if (to === null) {
      throw invalid("email", "the admin profile has no email");
    }
    if (settings.recipientAllowlist !== null && !settings.recipientAllowlist.has(to.toLowerCase())) {
      throw new AppError(403, "This test environment sends marketing emails to approved test addresses only", {
        code: "TEST_RECIPIENT_NOT_ALLOWED",
      });
    }
    const campaign = await load(id);
    const offers = await liveOffers(prisma, id, now(), settings.timeZone);
    const links = unsubscribeLinks({
      token: tokens.createToken("marketing_unsubscribe", NO_SUBSCRIPTION),
      frontendUrl: settings.brand.frontendUrl,
      publicApiUrl: sender.publicApiUrl,
    });
    const rendered = renderCampaignEmail({
      subject: `[Test] ${campaign.subject}`,
      intro: campaign.intro,
      offerTitle: campaign.offerTitle,
      offers,
      firstName: firstNameOf(admin.name),
      unsubscribeUrl: links.pageUrl,
      brand: settings.brand,
    });
    const outcome = await provider.send({
      to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: randomUUID(),
      tags: ["marketing.campaign.test"],
      headers: links.headers,
    });
    if (outcome.kind !== "accepted" && outcome.kind !== "duplicate") {
      throw new AppError(502, "The test email could not be sent; retry", {
        code: "CAMPAIGN_TEST_NOT_SENT",
        details: { providerCode: outcome.code },
      });
    }
    return { sentTo: to };
  };

  /**
   * Launches a draft, once: queues one delivery per confirmed subscription
   * (at most one per address, a database key) in the same transaction that
   * changes the status, under a row lock of the campaign. A second launch
   * (double click, another tab) finds the campaign no longer draft: 409,
   * nothing more queued. With no subscriber the campaign is sent at once.
   */
  const launch = async (admin: UserProfile, id: string): Promise<CampaignWithDetails> => {
    if (!sendingAvailable) {
      throw new AppError(409, "Campaign emails cannot be sent from this server (booking notifications are off)", {
        code: "CAMPAIGN_SENDING_UNAVAILABLE",
      });
    }
    const sender = senderOf(settings);
    if (!sender.ok) {
      throw senderDetailsMissing(sender.missing);
    }
    await prisma.$transaction(async (tx) => {
      const campaign = await lock(tx, id);
      if (campaign.status !== "draft") {
        throw notDraft(campaign);
      }
      const current = now();
      if ((await liveOffers(tx, id, current, settings.timeZone)).length === 0) {
        throw new AppError(409, "The campaign has no running or upcoming offer", { code: "CAMPAIGN_NO_OFFERS" });
      }
      const queued = await tx.$executeRaw`
        INSERT INTO "MarketingCampaignDelivery" (id, "campaignId", "subscriptionId", status, attempts, "nextAttemptAt", "createdAt", "updatedAt")
        SELECT gen_random_uuid(), ${id}::uuid, s.id, 'queued', 0, ${current}, ${current}, ${current}
          FROM "MarketingSubscription" s
         WHERE s.subscribed = true
        ON CONFLICT ("campaignId", "subscriptionId") DO NOTHING`;
      await tx.marketingCampaign.update({
        where: { id },
        data: {
          status: queued === 0 ? "sent" : "sending",
          launchedAt: current,
          launchedByProfileId: admin.id,
          recipientsTotal: queued,
          ...(queued === 0 ? { finishedAt: current } : {}),
          updatedAt: current,
        },
      });
    });
    wake();
    return one(id);
  };

  /**
   * Cancels a draft or the rest of a campaign being sent: queued deliveries
   * not being sent at this moment are skipped (campaign_cancelled); an email
   * already handed to the provider stays sent.
   */
  const cancel = async (id: string): Promise<CampaignWithDetails> => {
    await prisma.$transaction(async (tx) => {
      const campaign = await lock(tx, id);
      if (campaign.status !== "draft" && campaign.status !== "sending") {
        throw new AppError(409, "This campaign is already finished", {
          code: "CAMPAIGN_ALREADY_FINISHED",
          details: { campaignStatus: campaign.status },
        });
      }
      const current = now();
      await tx.marketingCampaign.update({ where: { id }, data: { status: "cancelled", finishedAt: current, updatedAt: current } });
      await tx.$executeRaw`
        UPDATE "MarketingCampaignDelivery"
           SET status = 'skipped', "resultCode" = 'campaign_cancelled', "leaseOwner" = NULL, "leaseToken" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = ${current}
         WHERE "campaignId" = ${id}::uuid AND status = 'queued' AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= ${current})`;
    });
    return one(id);
  };

  return { list, get: one, create, update, preview, sendTest, launch, cancel };
};
