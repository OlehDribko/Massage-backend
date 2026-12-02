import { z } from "zod";

/** At most this many offers (seasonal sales) in one email. */
export const MAX_CAMPAIGN_OFFERS = 30;
export const SUBJECT_MAX_LENGTH = 150;
export const INTRO_MAX_LENGTH = 2000;
export const OFFER_TITLE_MAX_LENGTH = 80;

const subjectSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be empty" })
  .max(SUBJECT_MAX_LENGTH, { error: `at most ${String(SUBJECT_MAX_LENGTH)} characters` })
  .refine((value) => !/[\r\n]/.test(value), { error: "must be a single line" });

const introSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be empty" })
  .max(INTRO_MAX_LENGTH, { error: `at most ${String(INTRO_MAX_LENGTH)} characters` });

/** Title of the offer card; empty or absent = "Offre de saison". */
const offerTitleSchema = z
  .string()
  .trim()
  .max(OFFER_TITLE_MAX_LENGTH, { error: `at most ${String(OFFER_TITLE_MAX_LENGTH)} characters` })
  .refine((value) => !/[\r\n]/.test(value), { error: "must be a single line" })
  .transform((value) => (value === "" ? null : value))
  .nullable();

const saleIdsSchema = z
  .array(z.uuid({ error: "must be a sale id" }))
  .min(1, { error: "at least one sale" })
  .max(MAX_CAMPAIGN_OFFERS, { error: `at most ${String(MAX_CAMPAIGN_OFFERS)} sales` })
  .refine((ids) => new Set(ids).size === ids.length, { error: "each sale at most once" });

export const campaignIdSchema = z.uuid();

/** POST /api/admin/marketing-campaigns: a draft. */
export const createCampaignSchema = z.strictObject({
  subject: subjectSchema,
  intro: introSchema,
  offerTitle: offerTitleSchema.optional(),
  saleIds: saleIdsSchema,
});

/** PATCH /api/admin/marketing-campaigns/:id: a draft only. */
export const updateCampaignSchema = z
  .strictObject({
    subject: subjectSchema.optional(),
    intro: introSchema.optional(),
    offerTitle: offerTitleSchema.optional(),
    saleIds: saleIdsSchema.optional(),
  })
  .refine((body) => body.subject !== undefined || body.intro !== undefined || body.offerTitle !== undefined || body.saleIds !== undefined, {
    error: "change at least one of subject, intro, offerTitle, saleIds",
  });

export type CreateCampaignRequest = z.output<typeof createCampaignSchema>;
export type UpdateCampaignRequest = z.output<typeof updateCampaignSchema>;
