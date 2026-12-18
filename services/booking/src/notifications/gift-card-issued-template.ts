import { BRAND, formatDateFr, formatEuros, formatHours, img, renderBrandEmail, SANS, SERIF, type Brand, type BrandBlock } from "../shared/email/brand-layout.js";
import { escapeHtml, oneLine, type RenderedEmail } from "../shared/email/layout.js";
import { giverName, type IssuedGiftCardPayload } from "./gift-card-issued-contract.js";

/**
 * The gift card emails of the Figma "Email" page (1040:1748 for a massage,
 * 1040:1824 for an amount): to the giver and to the receiver, with the card
 * itself (component 1040:1747, style Photo) 480 px wide. Client layout with
 * the thin dark band on top; no unsubscribe sentence (not a marketing email).
 */

const fullName = (person: { firstName: string; lastName: string }): string => oneLine(`${person.firstName} ${person.lastName}`);

const label = (text: string): string =>
  `<div style="font-family:${SANS};font-size:11px;line-height:1.4;font-weight:600;letter-spacing:.66px;text-transform:uppercase;color:${BRAND.muted}">${escapeHtml(text)}</div>`;
const value = (text: string): string =>
  `<div style="padding:4px 0 0;font-family:${SANS};font-size:16px;line-height:1.4;font-weight:500;color:${BRAND.dark}">${escapeHtml(text)}</div>`;

/** Two fields side by side (one under the other on a phone). */
const pair = (left: [string, string], right: [string, string]): string =>
  `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>` +
  `<td class="stack" valign="top" style="padding:0 12px 0 0">${label(left[0])}${value(left[1])}</td>` +
  `<td class="stack pair-right" valign="top" style="padding:0">${label(right[0])}${value(right[1])}</td>` +
  `</tr></table>`;

const contactLine = (icon: string, alt: string, text: string, brand: Brand): string =>
  `<tr><td width="16" valign="middle" style="width:16px;padding:6px 8px 0 0">${img(`${brand.assetsUrl}/${icon}`, 16, 16, alt)}</td>` +
  `<td valign="middle" style="padding:6px 0 0;font-family:${SANS};font-size:12px;line-height:1.4;color:${BRAND.text}">${escapeHtml(text)}</td></tr>`;

/** The card's fields: [label, value] pairs as shown. */
const cardFields = (payload: IssuedGiftCardPayload): { what: [string, string]; worth: [string, string] } =>
  payload.abonnement !== null
    ? // No mock-up for a package (2026-12-18): the massage card's layout, the
      // number of sessions × their duration in place of the duration.
      {
        what: ["Abonnement", oneLine(payload.abonnement.name)],
        worth: ["Séances", `${payload.abonnement.sessions} × ${formatHours(payload.abonnement.durationMinutes)}`],
      }
    : payload.service === null
      ? { what: ["À utiliser pour", "Le soin de votre choix"], worth: ["Valeur", formatEuros(payload.amountCents ?? 0)] }
      : { what: ["Massage", oneLine(payload.service.name)], worth: ["Durée", formatHours(payload.service.durationMinutes)] };

export const giftCardBlock = (payload: IssuedGiftCardPayload, brand: Brand): BrandBlock => {
  const giverRaw = giverName(payload);
  const giver = giverRaw === null ? null : oneLine(giverRaw);
  const receiver = fullName(payload.recipient);
  const { what, worth } = cardFields(payload);
  const studio = brand.studio;
  const contacts = [
    ...(studio.phone === null ? [] : [contactLine("icon-phone.png", "Téléphone", studio.phone, brand)]),
    ...(studio.email === null ? [] : [contactLine("icon-mail.png", "E-mail", studio.email, brand)]),
    ...(studio.address === null ? [] : [contactLine("icon-pin.png", "Adresse", studio.address, brand)]),
  ];
  const html =
    `<table class="gift-card" role="presentation" width="480" cellspacing="0" cellpadding="0" align="center" style="width:480px;max-width:100%;margin:0 auto;border:1px solid ${BRAND.border};border-radius:16px;border-collapse:separate;overflow:hidden">` +
    // Top: the photo background (dimming baked in), dark fallback colour.
    `<tr><td height="190" valign="top" bgcolor="${BRAND.dark}" background="${escapeHtml(`${brand.assetsUrl}/gift-card.jpg`)}" style="height:190px;padding:24px 28px;background-color:${BRAND.dark};background-image:url('${escapeHtml(`${brand.assetsUrl}/gift-card.jpg`)}');background-size:cover;background-position:center">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>` +
    `<td valign="top" style="font-family:${SANS};font-size:11px;font-weight:600;letter-spacing:.66px;text-transform:uppercase;color:${BRAND.body}">Massage by Stefania Ben</td>` +
    `<td align="right" valign="top"><span style="display:inline-block;padding:4px 8px;border:1px solid ${BRAND.body};border-radius:8px;font-family:${SANS};font-size:11px;font-weight:600;color:${BRAND.body};white-space:nowrap">N° ${escapeHtml(oneLine(payload.serialNumber))}</span></td>` +
    `</tr></table>` +
    `<div style="padding:52px 0 0;font-family:${SERIF};font-size:40px;line-height:1.1;color:${BRAND.body}">Carte <span style="font-style:italic;font-weight:300;color:${BRAND.gold}">cadeau</span></div>` +
    // Without a giver's name the line is left out (owner's decision 2026-12-02).
    (giver === null ? "" : `<div style="padding:6px 0 0;font-family:${SANS};font-size:14px;line-height:1.4;color:#b7b4b0">Un moment de détente offert par ${escapeHtml(giver)}</div>`) +
    `</td></tr>` +
    // Details.
    `<tr><td bgcolor="${BRAND.body}" style="padding:22px 28px;background-color:${BRAND.body}">` +
    `${label("Bénéficiaire")}${value(receiver)}` +
    `<div style="height:18px;line-height:18px;font-size:0">&nbsp;</div>${pair(what, worth)}` +
    `<div style="margin:18px 0;border-top:1px solid ${BRAND.border};font-size:0;line-height:0">&nbsp;</div>` +
    pair(["Date d’émission", formatDateFr(payload.issuedOn)], ["Valable jusqu’au", formatDateFr(payload.validUntil)]) +
    `</td></tr>` +
    // Bottom: how to book.
    `<tr><td bgcolor="${BRAND.panel}" style="padding:18px 28px 20px;background-color:${BRAND.panel};border-top:1px dashed ${BRAND.border}">` +
    `<div style="font-family:${SANS};font-size:12px;font-weight:500;letter-spacing:.96px;text-transform:uppercase;color:${BRAND.terracotta}">Sur rendez-vous</div>` +
    (contacts.length === 0 ? "" : `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:6px 0 0">${contacts.join("")}</table>`) +
    `</td></tr></table>`;
  const text = [
    `CARTE CADEAU — N° ${oneLine(payload.serialNumber)}`,
    ...(giver === null ? [] : [`Un moment de détente offert par ${giver}`]),
    `Bénéficiaire : ${receiver}`,
    `${what[0]} : ${what[1]}`,
    `${worth[0]} : ${worth[1]}`,
    `Date d’émission : ${formatDateFr(payload.issuedOn)}`,
    `Valable jusqu’au : ${formatDateFr(payload.validUntil)}`,
    "Sur rendez-vous",
    ...[studio.phone, studio.email, studio.address].filter((line): line is string => line !== null),
  ].join("\n");
  return { html, text };
};

export const renderIssuedGiftCardEmail = (payload: IssuedGiftCardPayload, brand: Brand): RenderedEmail => {
  const giverRaw = giverName(payload);
  const giver = giverRaw === null ? null : oneLine(giverRaw);
  const receiver = fullName(payload.recipient);
  const forGiver = payload.audience === "sender";
  const giverFirstName = payload.sender?.firstName ?? null;
  // Without a giver's name the giver is not mentioned at all (no "Un proche…").
  const offered = giver === null ? "un moment de détente vous est offert." : `${giver} vous offre un moment de détente.`;
  return renderBrandEmail(
    {
      subject: forGiver ? `Votre carte cadeau pour ${receiver} est prête` : giver === null ? "Une carte cadeau pour vous" : `${giver} vous offre une carte cadeau`,
      preheader: forGiver ? `La carte cadeau pour ${receiver} est prête.` : giver === null ? "Un moment de détente vous est offert." : offered,
      top: { kind: "band" },
      eyebrow: "Votre carte cadeau",
      title: forGiver ? "Votre carte est prête" : "Un cadeau pour vous",
      emoji: "🎁",
      intro: forGiver
        ? giverFirstName === null
          ? "Bonjour, merci pour votre confiance !"
          : `Bonjour ${oneLine(giverFirstName)}, merci pour votre confiance !`
        : `Bonjour ${oneLine(payload.recipient.firstName)}, ${offered}`,
      paragraphs: [
        forGiver
          ? `Voici la carte cadeau pour ${receiver}. Nous l’avons également envoyée par e-mail à ${receiver}. La carte peut aussi être imprimée et présentée lors du rendez-vous.`
          : "Présentez cette carte, sur votre téléphone ou imprimée, lors du rendez-vous.",
      ],
      blocks: [giftCardBlock(payload, brand)],
      highlight: "Pour réserver, indiquez simplement le numéro de la carte.",
      button: { label: "Réserver une séance", url: `${brand.frontendUrl}/reserver` },
    },
    brand,
  );
};
