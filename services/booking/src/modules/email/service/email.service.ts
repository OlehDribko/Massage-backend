import { BrevoClient } from "@getbrevo/brevo";
import { classifyBrevoError } from "../../../integrations/brevo/brevo-errors.js";
import type { Brand } from "../../../shared/email/brand-layout.js";
import type { RenderedEmail } from "../../../shared/email/layout.js";
import { emailTemplates } from "../templates/email.templates.js";
import type { SendTransactionalEmailType } from "../types/email.types.js";

export type EmailServiceConfig = {
  brevoApiKey: string;
  fromName: string;
  fromEmail: string;
  /** Layout of client emails: images, buttons, studio footer. */
  brand: Brand;
  /** Tests only: a fake transport (no network, no real email). */
  fetchImpl?: typeof fetch;
};

/**
 * Result of one marketing email, sent inside an HTTP request:
 * - accepted: accepted by Brevo for sending (also when Brevo recognises the
 *   idempotency key of an earlier accepted attempt); not "delivered";
 * - not_sent: certainly not accepted (rejected, configuration); safe to try
 *   again;
 * - rate_limited (429): refused and not processed; retry only after the
 *   provider's Retry-After (retryAfterMs, when given);
 * - uncertain: timeout, network error or 5xx: Brevo may have accepted it.
 */
export type MailOutcome =
  | { kind: "accepted" }
  | { kind: "not_sent"; code: "provider_rejected" | "provider_auth" | "provider_forbidden" | "provider_account" }
  | { kind: "rate_limited"; retryAfterMs: number | null }
  | { kind: "uncertain"; code: "provider_unavailable" | "timeout" | "network" };

/** Marketing emails; links and idempotency keys are built by the caller. */
export type MarketingMailer = {
  sendConfirmationRequest: (email: string, confirmUrl: string, idempotencyKey: string) => Promise<MailOutcome>;
  sendSubscriptionConfirmed: (email: string, unsubscribeUrl: string, idempotencyKey: string) => Promise<MailOutcome>;
};

/**
 * Limit of one Brevo call. It bounds only this call, not the whole HTTP
 * request (database, Firebase and the network to the client add to it).
 */
export const MARKETING_BREVO_TIMEOUT_MS = 10_000;

/**
 * Brevo transactional API. Created only when marketing is enabled.
 * No SDK retries (maxRetries 0): a retry inside the HTTP request would make it
 * long and could send a second email; repeats are decided by the caller.
 */
export const createBrevoMarketingMailer = ({
  brevoApiKey,
  fromName,
  fromEmail,
  brand,
  fetchImpl,
}: EmailServiceConfig): MarketingMailer => {
  const brevo = new BrevoClient({
    apiKey: brevoApiKey,
    timeoutInSeconds: MARKETING_BREVO_TIMEOUT_MS / 1000,
    maxRetries: 0,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });

  const send = async (
    { to, subject, htmlContent, textContent }: SendTransactionalEmailType,
    idempotencyKey: string,
  ): Promise<MailOutcome> => {
    try {
      await brevo.transactionalEmails.sendTransacEmail({
        subject,
        htmlContent,
        textContent,
        sender: { name: fromName, email: fromEmail },
        to,
        headers: { idempotencyKey },
      });
      return { kind: "accepted" };
    } catch (error) {
      const failure = classifyBrevoError(error);
      switch (failure.kind) {
        case "duplicate":
          return { kind: "accepted" };
        case "rejected":
        case "configuration":
          return { kind: "not_sent", code: failure.code };
        case "retryable":
          return failure.code === "rate_limited"
            ? { kind: "rate_limited", retryAfterMs: failure.retryAfterMs }
            : { kind: "uncertain", code: failure.code };
      }
    }
  };

  const message = (email: string, rendered: RenderedEmail): SendTransactionalEmailType => ({
    to: [{ email }],
    subject: rendered.subject,
    htmlContent: rendered.html,
    textContent: rendered.text,
  });

  return {
    sendConfirmationRequest: (email, confirmUrl, idempotencyKey) =>
      send(message(email, emailTemplates.marketingConfirmationRequest(confirmUrl, brand)), idempotencyKey),
    sendSubscriptionConfirmed: (email, unsubscribeUrl, idempotencyKey) =>
      send(message(email, emailTemplates.offersSubscriptionConfirmation(unsubscribeUrl, brand)), idempotencyKey),
  };
};
