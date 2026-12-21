import { z } from "zod";
import { localDateSchema, type LocalDate } from "../../schedule/zoned-time.js";

/** Serial as typed by the admin: trimmed, 1–40 letters, digits, "-", "/" or spaces. */
export const serialNumberSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be empty" })
  .max(40, { error: "at most 40 characters" })
  .regex(/^[\p{L}\p{N}/ -]+$/u, { error: "only letters, digits, -, / and spaces" });

const nameSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be empty" })
  .max(80, { error: "at most 80 characters" })
  .refine((value) => !/[\r\n]/.test(value), { error: "must be a single line" });

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email({ error: "must be an email address" }));

/** A package of sessions (« abonnement », « cure »), as the admin chose it on the site's list. */
const abonnementSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, { error: "must not be empty" })
    .max(120, { error: "at most 120 characters" })
    .refine((value) => !/[\r\n]/.test(value), { error: "must be a single line" }),
  sessions: z.int({ error: "must be a whole number" }).min(2, { error: "at least 2" }).max(50, { error: "at most 50" }),
  durationMinutes: z.int({ error: "must be a whole number of minutes" }).min(15, { error: "at least 15" }).max(240, { error: "at most 240" }),
});

/** Optional field: "" and blanks mean the same as a missing one (null); otherwise `schema` applies. */
const optionalField = <T extends z.ZodType<string, string>>(schema: T) =>
  z
    .string()
    .transform((value) => (value.trim() === "" ? null : value))
    .pipe(schema.nullable())
    .optional();

export type GiftCardSender = { firstName: string | null; lastName: string | null; email: string | null };

/**
 * The receiver: names required; the email optional since 2026-12-21 (the
 * card goes to the buyer, who hands it on). "" or blanks mean none (null).
 */
const recipientSchema = z.strictObject({
  firstName: nameSchema,
  lastName: nameSchema,
  email: optionalField(emailSchema).transform((value) => value ?? null),
});

/**
 * The giver is optional (owner's decision 2026-12-02): absent, null, {} or
 * only blanks mean no giver (null); otherwise each field is optional.
 */
const senderSchema = z
  .strictObject({ firstName: optionalField(nameSchema), lastName: optionalField(nameSchema), email: optionalField(emailSchema) })
  .nullish()
  .transform((value): GiftCardSender | null => {
    const sender = { firstName: value?.firstName ?? null, lastName: value?.lastName ?? null, email: value?.email ?? null };
    return sender.firstName === null && sender.lastName === null && sender.email === null ? null : sender;
  });

const common = {
  serialNumber: serialNumberSchema,
  sender: senderSchema,
  recipient: recipientSchema,
  /** Local date (Europe/Paris); default today. */
  issuedOn: localDateSchema.optional(),
  /** Default issuedOn + 6 calendar months (the last day of the month when that day does not exist). */
  validUntil: localDateSchema.optional(),
  giftCardRequestId: z.uuid({ error: "must be a gift card request id" }).optional(),
};

/** At least one address to send the card to: the giver's or the receiver's. */
const withAnEmail = <T extends { sender: GiftCardSender | null; recipient: { email: string | null } }>(value: T, context: z.RefinementCtx): void => {
  if ((value.sender?.email ?? null) === null && value.recipient.email === null) {
    context.addIssue({ code: "custom", path: ["sender", "email"], message: "must be an email address (the receiver has none)" });
  }
};

/** POST /api/admin/gift-cards. */
export const issueGiftCardSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("service"), serviceId: z.uuid({ error: "must be a service id" }), ...common }),
  z.strictObject({
    kind: z.literal("amount"),
    amountCents: z.int({ error: "must be a whole number of cents" }).min(1, { error: "must be more than 0" }).max(10_000_000, { error: "is too large" }),
    ...common,
  }),
  z.strictObject({ kind: z.literal("abonnement"), abonnement: abonnementSchema, ...common }),
]).superRefine(withAnEmail);

export type IssueGiftCardRequest = z.output<typeof issueGiftCardSchema>;

/** POST /api/admin/gift-cards/:id/resend. */
export const resendGiftCardSchema = z.strictObject({ to: z.enum(["sender", "recipient", "both"]) });
export type ResendGiftCardRequest = z.output<typeof resendGiftCardSchema>;

export const giftCardIdSchema = z.uuid();

/** Default validity: the same day 6 calendar months later, or the last day of that month ("2026-08-31" → "2027-02-28"). */
export const addMonthsClamped = (date: LocalDate, months: number): LocalDate => {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const index = (y * 12 + (m - 1)) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

export const DEFAULT_VALIDITY_MONTHS = 6;
