// Local HTML previews of every email, without sending anything:
//   npm run email:preview -w services/booking            (→ services/booking/tmp/email-previews)
//   npm run email:preview -w services/booking -- <dir>
// Sample data only (test fixtures); open index.html in a browser.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { emailTemplates } from "../../src/modules/email/templates/email.templates.js";
import { renderGiftCardRequestEmail } from "../../src/notifications/gift-card-template.js";
import { renderEmail, type RenderedEmail } from "../../src/notifications/templates.js";
import { escapeHtml } from "../../src/shared/email/layout.js";
import { renderCampaignEmail, type CampaignOffer } from "../../src/modules/marketing/campaigns/campaign-email.js";
import { renderIssuedGiftCardEmail } from "../../src/notifications/gift-card-issued-template.js";
import { renderGiftCardReceivedEmail } from "../../src/notifications/gift-card-received-template.js";
import type { IssuedGiftCardPayload } from "../../src/notifications/gift-card-issued-contract.js";
import type { Brand } from "../../src/shared/email/brand-layout.js";
import { cancelledPayload, createdPayload, eventOf, rescheduledPayload } from "../helpers/booking-event.js";

const SENDER = process.env.EMAIL_FROM_NAME ?? "Стефанія Бень";
const FRONTEND = "https://massage-e9zb.vercel.app";
const outDir = resolve(process.argv[2] ?? "tmp/email-previews");
const studioOptions = { senderName: SENDER };
// Images from the production frontend; sample studio details.
const BRAND: Brand = {
  frontendUrl: FRONTEND,
  assetsUrl: `${FRONTEND}/email`,
  studio: { phone: "06 12 34 56 78", email: "contact@example.invalid", address: "12 rue de l’Exemple, 75011 Paris", hours: "Mar – Dim, 10h – 19h" },
};
// Client emails in the client layout; studio emails keep theirs.
const options = { senderName: SENDER, brand: BRAND };
const offer = (overrides: Partial<CampaignOffer> = {}): CampaignOffer => ({
  saleId: "s1",
  serviceId: "v1",
  serviceName: "Massage Tuina",
  serviceDescription: "Un massage chinois tonique qui libère les tensions et relance l’énergie du corps.",
  durationMinutes: 60,
  regularPriceCents: 8500,
  salePriceCents: 7200,
  startsOn: "2026-12-01",
  endsOn: "2026-12-24",
  startsAt: "2026-11-30T23:00:00.000Z",
  endsAt: "2026-12-24T23:00:00.000Z",
  ...overrides,
});
const campaign = (offers: CampaignOffer[], offerTitle: string | null) =>
  renderCampaignEmail({
    subject: "Les fêtes au studio",
    intro: "Pour finir l’année en douceur, profitez de nos tarifs de saison.",
    offerTitle,
    offers,
    firstName: "Anna",
    unsubscribeUrl: `${FRONTEND}/unsubscribe?token=preview`,
    brand: BRAND,
  });
const card = (overrides: Partial<IssuedGiftCardPayload> = {}): IssuedGiftCardPayload => ({
  giftCardId: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d",
  serialNumber: "CC-2026-0004",
  kind: "service",
  service: { name: "Massage Tuina", durationMinutes: 60 },
  amountCents: null,
  abonnement: null,
  sender: { firstName: "Marie", lastName: "Dupont", email: "marie@example.invalid" },
  recipient: { firstName: "Paul", lastName: "Martin", email: "paul@example.invalid" },
  issuedOn: "2026-12-02",
  validUntil: "2027-06-02",
  audience: "recipient",
  reason: "issued",
  ...overrides,
});

const created = eventOf("booking.created", createdPayload());
const rescheduled = eventOf("booking.rescheduled", rescheduledPayload());

const previews: [name: string, email: RenderedEmail][] = [
  ["client-created", renderEmail(created, "client", options)],
  ["client-rescheduled", renderEmail(rescheduled, "client", options)],
  ["client-cancelled-by-client", renderEmail(eventOf("booking.cancelled", cancelledPayload("client", null)), "client", options)],
  ["client-cancelled-by-studio", renderEmail(eventOf("booking.cancelled", cancelledPayload("admin", "Fermeture exceptionnelle")), "client", options)],
  ["studio-new", renderEmail(created, "studio", studioOptions)],
  ["studio-new-after-moves", renderEmail(rescheduled, "studio", { ...studioOptions, studio: { kind: "new" } })],
  ["studio-moved", renderEmail(rescheduled, "studio", studioOptions)],
  ["studio-cancelled", renderEmail(eventOf("booking.cancelled", cancelledPayload("client", null)), "studio", studioOptions)],
  [
    "studio-gift-card-request",
    renderGiftCardRequestEmail({
      type: "gift_card_request.created",
      payload: {
        requestId: "5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d",
        number: 42,
        timeZone: "Europe/Paris",
        amountCents: 15000,
        currency: "EUR",
        description: "Pour l’anniversaire de ma sœur, si possible avant samedi.",
        preferredContactChannel: "whatsapp",
        client: { profileId: "1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f", name: "Anna Example", email: "anna@example.invalid", phone: "+33612345678" },
        createdAt: "2027-03-01T07:00:00.000Z",
      },
    }),
  ],
  ["marketing-confirmation-request", emailTemplates.marketingConfirmationRequest(`${FRONTEND}/marketing/confirm?token=preview`, BRAND)],
  ["marketing-subscription-confirmed", emailTemplates.offersSubscriptionConfirmation(`${FRONTEND}/unsubscribe?token=preview`, BRAND)],
  ["campaign-one-massage", campaign([offer()], "Massage Tuina")],
  ["campaign-one-massage-durations", campaign([offer(), offer({ saleId: "s2", durationMinutes: 90, regularPriceCents: 11000, salePriceCents: 8800 })], "Massage Tuina")],
  ["campaign-several-massages", campaign([offer(), offer({ saleId: "s3", serviceId: "v2", serviceName: "Shiatsu", serviceDescription: null, regularPriceCents: 9000, salePriceCents: 7650 })], "Massages énergétiques")],
  ["gift-card-request-received", renderGiftCardReceivedEmail(BRAND)],
  ["gift-card-to-recipient-service", renderIssuedGiftCardEmail(card(), BRAND)],
  // No giver given (owner's decision 2026-12-02): the giver is not mentioned.
  ["gift-card-to-recipient-no-giver", renderIssuedGiftCardEmail(card({ sender: null }), BRAND)],
  ["gift-card-to-sender-no-name", renderIssuedGiftCardEmail(card({ audience: "sender", sender: { firstName: null, lastName: null, email: "marie@example.invalid" } }), BRAND)],
  ["gift-card-to-recipient-abonnement", renderIssuedGiftCardEmail(card({ kind: "abonnement", service: null, abonnement: { name: "Abonnement Massage Tuina", sessions: 5, durationMinutes: 60 } }), BRAND)],
  ["gift-card-to-sender-amount", renderIssuedGiftCardEmail(card({ audience: "sender", kind: "amount", service: null, amountCents: 12000 }), BRAND)],
];

mkdirSync(outDir, { recursive: true });
for (const [name, email] of previews) {
  writeFileSync(join(outDir, `${name}.html`), email.html);
  writeFileSync(join(outDir, `${name}.txt`), `Subject: ${email.subject}\n\n${email.text}\n`);
}
const rows = previews
  .map(
    ([name, email]) =>
      `<li><a href="${name}.html">${escapeHtml(name)}</a> · <a href="${name}.txt">text</a> — ${escapeHtml(email.subject)}</li>`,
  )
  .join("\n");
writeFileSync(
  join(outDir, "index.html"),
  `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Email previews</title><body style="font-family:sans-serif"><h1>Email previews</h1><ul>${rows}</ul></body></html>`,
);
console.log(`${String(previews.length)} previews written to ${outDir}`);
