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

/* Figma « Email / Carte cadeau (e-carte) » 1040:1747, style Photo
 * (instances 1046:7134 massage, 1040:1856 amount), 480 × 561: built as rows
 * of one table, each with its own side borders, so that the notches of the
 * dashed line (1048:1748/1749) can replace the border there. */

const CARD_WIDTH = 480;
const PAD = 28;
const INNER = CARD_WIDTH - 2 * PAD;
const LINE = `1px solid ${BRAND.border}`;
const SIDES = `border-left:${LINE};border-right:${LINE}`;

const label = (text: string): string =>
  `<div style="font-family:${SANS};font-size:11px;line-height:1.5;font-weight:600;letter-spacing:.66px;text-transform:uppercase;color:${BRAND.muted}">${escapeHtml(text)}</div>`;
const value = (text: string): string =>
  `<div style="padding:4px 0 0;font-family:${SANS};font-size:16px;line-height:1.5;font-weight:500;letter-spacing:.16px;color:${BRAND.dark}">${escapeHtml(text)}</div>`;
const field = ([name, text]: [string, string]): string => `${label(name)}${value(text)}`;

/** « Gift »: the first field takes the room, the second its own width at the right (24 px apart). */
const giftRow = (left: [string, string], right: [string, string]): string =>
  `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>` +
  `<td valign="top" width="100%" style="padding:0 24px 0 0">${field(left)}</td>` +
  `<td valign="top" style="padding:0;white-space:nowrap">${field(right)}</td>` +
  `</tr></table>`;

/** « Meta »: two equal columns 24 px apart. */
const metaRow = (left: [string, string], right: [string, string]): string => {
  const half = (INNER - 24) / 2;
  return (
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>` +
    `<td valign="top" width="${String(half + 24)}" style="width:50%;padding:0 24px 0 0">${field(left)}</td>` +
    `<td valign="top" width="${String(half)}" style="width:50%;padding:0">${field(right)}</td>` +
    `</tr></table>`
  );
};

const gap = (height: number): string => `<div style="height:${String(height)}px;line-height:${String(height)}px;font-size:0">&nbsp;</div>`;

const contactLine = (icon: string, alt: string, text: string, brand: Brand, first: boolean): string =>
  `<tr><td width="16" valign="middle" style="width:16px;padding:${first ? "0" : "8px"} 8px 0 0">${img(`${brand.assetsUrl}/${icon}`, 16, 16, alt)}</td>` +
  `<td valign="middle" style="padding:${first ? "0" : "8px"} 0 0;font-family:${SANS};font-size:12px;line-height:1.5;letter-spacing:.12px;color:${BRAND.text}">${escapeHtml(text)}</td></tr>`;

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
  const lines: [string, string, string | null][] = [
    ["icon-phone.png", "Téléphone", studio.phone],
    ["icon-mail.png", "E-mail", studio.email],
    ["icon-pin.png", "Adresse", studio.address],
  ];
  const contacts = lines
    .flatMap(([icon, alt, text]) => (text === null ? [] : [{ icon, alt, text }]))
    .map(({ icon, alt, text }, index) => contactLine(icon, alt, text, brand, index === 0));
  const photo = escapeHtml(`${brand.assetsUrl}/gift-card.jpg`);
  const notch = (side: "left" | "right"): string =>
    `<td width="8" style="width:8px;padding:0;font-size:0;line-height:0">${img(`${brand.assetsUrl}/notch-${side}.png`, 8, 16, "")}</td>`;
  const html =
    `<table class="gift-card" role="presentation" width="${String(CARD_WIDTH)}" cellspacing="0" cellpadding="0" align="center" style="width:${String(CARD_WIDTH)}px;max-width:100%;margin:0 auto;border-collapse:separate">` +
    // Visual: the photo with its dark overlay baked in (#1c1914 at 80 %), 190 px.
    `<tr><td height="190" valign="top" bgcolor="${BRAND.dark}" background="${photo}" style="height:190px;padding:24px ${String(PAD)}px;border:${LINE};border-bottom:0;border-radius:16px 16px 0 0;background-color:${BRAND.dark};background-image:url('${photo}');background-size:cover;background-position:center top">` +
    `<table role="presentation" width="100%" height="142" cellspacing="0" cellpadding="0" style="height:142px">` +
    `<tr><td valign="top"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>` +
    `<td valign="middle" style="font-family:${SANS};font-size:11px;line-height:1.5;font-weight:600;letter-spacing:.66px;text-transform:uppercase;color:${BRAND.body};white-space:nowrap">Massage by Stefania Ben</td>` +
    `<td align="right" valign="middle"><span style="display:inline-block;padding:4px 10px;border:1px solid rgba(253,253,253,.9);border-radius:8px;font-family:${SANS};font-size:11px;line-height:1.5;font-weight:600;letter-spacing:.66px;text-transform:uppercase;color:rgba(253,253,253,.9);white-space:nowrap">N° ${escapeHtml(oneLine(payload.serialNumber))}</span></td>` +
    `</tr></table></td></tr>` +
    // The title block sits at the bottom (justify-between in the mock-up).
    `<tr><td valign="bottom">` +
    `<div style="font-family:${SERIF};font-size:40px;line-height:1.2;font-weight:400;color:${BRAND.body}">Carte <span style="font-style:italic;font-weight:300;color:${BRAND.gold}">cadeau</span></div>` +
    // Without a giver's name the line is left out (owner's decision 2026-12-02).
    (giver === null ? "" : `<div style="padding:6px 0 0;font-family:${SANS};font-size:14px;line-height:1.5;letter-spacing:.14px;color:#b7b4b0">Un moment de détente offert par ${escapeHtml(giver)}</div>`) +
    `</td></tr></table>` +
    `</td></tr>` +
    // Details: 22 px above; 14 px below plus the notch row's upper half (8 px) = 22 px.
    `<tr><td bgcolor="${BRAND.body}" style="padding:22px ${String(PAD)}px 14px;background-color:${BRAND.body};${SIDES}">` +
    field(["Bénéficiaire", receiver]) +
    gap(18) +
    giftRow(what, worth) +
    gap(18) +
    `<div style="height:1px;line-height:1px;font-size:0;background-color:${BRAND.border}">&nbsp;</div>` +
    gap(18) +
    metaRow(["Date d’émission", formatDateFr(payload.issuedOn)], ["Valable jusqu’au", formatDateFr(payload.validUntil)]) +
    `</td></tr>` +
    // The dashed line with its two notches (16 px: 8 white above, 8 beige below).
    `<tr><td style="padding:0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>` +
    notch("left") +
    `<td style="padding:0;font-size:0;line-height:0">` +
    `<div style="height:8px;line-height:8px;font-size:0;background-color:${BRAND.body}">&nbsp;</div>` +
    `<div style="height:7px;line-height:7px;font-size:0;background-color:${BRAND.panel};border-top:1px dashed ${BRAND.border}">&nbsp;</div>` +
    `</td>` +
    notch("right") +
    `</tr></table></td></tr>` +
    // « Sur rendez-vous »: 18 px above the dashed line, of which 7 are in the notch row.
    `<tr><td bgcolor="${BRAND.panel}" style="padding:11px ${String(PAD)}px 20px;background-color:${BRAND.panel};${SIDES};border-bottom:${LINE};border-radius:0 0 16px 16px">` +
    `<div style="font-family:${SANS};font-size:12px;line-height:1.5;font-weight:500;letter-spacing:.96px;text-transform:uppercase;color:${BRAND.terracotta}">Sur rendez-vous</div>` +
    (contacts.length === 0 ? "" : `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:8px 0 0">${contacts.join("")}</table>`) +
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
