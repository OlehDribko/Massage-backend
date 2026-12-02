import { Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../../shared/errors/app-error.js";
import { idempotencyKeyFrom } from "../../../shared/http/idempotency-key.js";
import { withValidatedBody } from "../../../shared/http/validated-body.js";
import { requireActor } from "../../access/require-access.js";
import { giftCardIdSchema, issueGiftCardSchema, resendGiftCardSchema } from "./issued-card.schema.js";
import { giftCardNotFound, type IssuedGiftCardService } from "./issued-card.service.js";
import { toGiftCardView } from "./issued-card.view.js";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const positiveInt = (max: number) =>
  z
    .string()
    .regex(/^[1-9][0-9]{0,8}$/, "must be a positive whole number")
    .transform(Number)
    .pipe(z.int().max(max, `must be at most ${String(max)}`));

const listQuerySchema = z.strictObject({ page: positiveInt(10_000_000).optional(), pageSize: positiveInt(MAX_PAGE_SIZE).optional() });

const giftCardIdFrom = (req: Request): string => {
  const parsed = giftCardIdSchema.safeParse(req.params.giftCardId);
  if (!parsed.success) {
    throw giftCardNotFound();
  }
  return parsed.data;
};

/** /api/admin/gift-cards: cards sold outside the site, emailed by the system. Mount behind authenticate + requireAdmin. */
export const createAdminIssuedGiftCardRouter = (cards: IssuedGiftCardService): Router => {
  const router = Router();

  router.post(
    "/",
    withValidatedBody(issueGiftCardSchema, async (body, res, _next, req) => {
      const key = idempotencyKeyFrom(req);
      const { result, changed } = await cards.issue(requireActor(req), body, key);
      if (!changed) {
        res.setHeader("Idempotent-Replayed", "true");
      }
      res.status(changed ? 201 : 200).json({ giftCard: toGiftCardView(result) });
    }),
  );

  // Newest first; page / pageSize (1–100, default 20), like gift card requests.
  router.get("/", async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, "Validation failed", {
        code: "VALIDATION_FAILED",
        details: { errors: parsed.error.issues.map((issue) => ({ field: issue.path.map(String), message: issue.message })) },
      });
    }
    const page = parsed.data.page ?? 1;
    const pageSize = parsed.data.pageSize ?? DEFAULT_PAGE_SIZE;
    const { total, items } = await cards.list({ page, pageSize });
    res.status(200).json({ page, pageSize, total, giftCards: items.map(toGiftCardView) });
  });

  router.get("/:giftCardId", async (req, res) => {
    res.status(200).json({ giftCard: toGiftCardView(await cards.get(giftCardIdFrom(req))) });
  });

  router.post(
    "/:giftCardId/resend",
    withValidatedBody(resendGiftCardSchema, async (body, res, _next, req) => {
      const key = idempotencyKeyFrom(req);
      const { result, changed } = await cards.resend(requireActor(req), giftCardIdFrom(req), body, key);
      if (!changed) {
        res.setHeader("Idempotent-Replayed", "true");
      }
      res.status(200).json({ giftCard: toGiftCardView(result), changed });
    }),
  );

  return router;
};
