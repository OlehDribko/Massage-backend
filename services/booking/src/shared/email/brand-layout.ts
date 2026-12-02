import { escapeHtml, oneLine, type RenderedEmail } from "./layout.js";

/**
 * Layout of client emails after the Figma "Email" page (file
 * mQ2RSD8mWe4Jr1Pw0FvjCd): welcome and confirmation of the offers
 * subscription, seasonal offers, gift cards. 600 px wide, body #fdfdfd,
 * Montserrat / Faustina with fallbacks; images from the frontend
 * (EMAIL_ASSETS_URL), every <img> with width, height and alt, no SVG. Every
 * email has a plain-text twin with the same content. The studio's own
 * notification emails keep layout.ts.
 */

/** Colour tokens of the design. */
export const BRAND = {
  body: "#fdfdfd",
  panel: "#f4efe8",
  border: "#d7c5aa",
  gold: "#cd984f",
  terracotta: "#cc7753",
  ink: "#131212",
  dark: "#1c1914",
  band: "#2e2720",
  text: "#414141",
  muted: "#868686",
  footer: "#6e655d",
  soft: "#636363",
};

export const SERIF = "Faustina, Georgia, 'Times New Roman', serif";
export const SANS = "Montserrat, Arial, Helvetica, sans-serif";

/** Where the email images live and what the studio shows in the footer. */
export type Brand = {
  /** FRONTEND_URL without a trailing slash. */
  frontendUrl: string;
  /** EMAIL_ASSETS_URL without a trailing slash. */
  assetsUrl: string;
  studio: { phone: string | null; email: string | null; address: string | null; hours: string | null };
};

/** A block of its own markup (offer card, gift card) with its plain-text twin. */
export type BrandBlock = { html: string; text: string };

export type BrandEmailContent = {
  subject: string;
  /** Hidden line shown by mail clients next to the subject. */
  preheader: string;
  /**
   * Top of the email: the header photo with the logo (header.jpg), the dark
   * ticker of offers, or the thin dark band of gift cards.
   */
  top: { kind: "header" } | { kind: "ticker"; text: string } | { kind: "band" };
  /** Small uppercase line above the title. */
  eyebrow: string;
  title: string;
  /** Emoji after the title (30 px). */
  emoji?: string;
  /** 16 px intro. */
  intro?: string;
  /** 14 px paragraphs. */
  paragraphs?: string[];
  blocks?: BrandBlock[];
  /** 16 px semibold line. */
  highlight?: string;
  button?: { label: string; url: string };
  /** 12 px grey text after the button. */
  smallPrint?: string;
  /**
   * Marketing emails only: the personal unsubscribe link; the footer then
   * says why the email was received. Gift card emails have none.
   */
  unsubscribeUrl?: string;
};

export const img = (src: string, width: number, height: number, alt: string, style = ""): string =>
  `<img src="${escapeHtml(src)}" width="${String(width)}" height="${String(height)}" alt="${escapeHtml(alt)}" style="display:block;border:0;outline:none;text-decoration:none;${style}">`;

const p = (text: string, style: string): string => `<p style="margin:0;${style}">${escapeHtml(text)}</p>`;

/** One row of the body table with the gap of the design between blocks. */
const row = (html: string, gap = 28): string => `<tr><td style="padding:0 0 ${String(gap)}px">${html}</td></tr>`;

const topHtml = (content: BrandEmailContent, brand: Brand): string => {
  switch (content.top.kind) {
    case "header":
      return `<tr><td>${img(`${brand.assetsUrl}/header.jpg`, 600, 267, "Massage by Stefania Ben", "width:100%;max-width:600px;height:auto")}</td></tr>`;
    case "ticker":
      return (
        `<tr><td class="ticker" align="center" bgcolor="${BRAND.dark}" style="background-color:${BRAND.dark};height:36px;padding:0 16px;` +
        `font-family:${SANS};font-size:12px;line-height:36px;font-weight:500;letter-spacing:.96px;text-transform:uppercase;color:${BRAND.gold};white-space:nowrap;overflow:hidden">` +
        `${escapeHtml(oneLine(content.top.text))}</td></tr>`
      );
    case "band":
      return `<tr><td bgcolor="${BRAND.band}" style="background-color:${BRAND.band};height:28px;line-height:28px;font-size:0">&nbsp;</td></tr>`;
  }
};

const footerLines = (brand: Brand): string[] => {
  const first = [brand.studio.phone, brand.studio.email].filter((value): value is string => value !== null);
  const second = [brand.studio.address, brand.studio.hours].filter((value): value is string => value !== null);
  return [first.join(" · "), second.join(" · ")].filter((line) => line !== "");
};

const UNSUBSCRIBE_BEFORE = "Vous recevez cet e-mail car vous vous êtes inscrit(e) à nos offres. Vous pouvez vous";
const UNSUBSCRIBE_LINK = "désinscrire";
const UNSUBSCRIBE_AFTER = "à tout moment.";

export const renderBrandEmail = (content: BrandEmailContent, brand: Brand): RenderedEmail => {
  const intro = `font-family:${SANS};font-size:16px;line-height:1.5;color:${BRAND.text}`;
  const body = `font-family:${SANS};font-size:14px;line-height:1.5;color:${BRAND.text}`;
  const paragraphs = content.paragraphs ?? [];
  const blocks = content.blocks ?? [];
  const footer = footerLines(brand);

  const heading =
    `<div style="font-family:${SANS};font-size:12px;line-height:1.4;font-weight:500;letter-spacing:.96px;text-transform:uppercase;color:${BRAND.terracotta};padding:0 0 12px">${escapeHtml(oneLine(content.eyebrow))}</div>` +
    `<h1 class="title" style="margin:0;font-family:${SERIF};font-size:36px;line-height:1.15;font-weight:400;color:${BRAND.ink}">${escapeHtml(oneLine(content.title))}` +
    (content.emoji === undefined ? "" : ` <span style="font-size:30px;line-height:1">${escapeHtml(content.emoji)}</span>`) +
    `</h1>`;

  const signature =
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="border-top:1px solid rgba(0,0,0,.07);padding:24px 0 0">` +
    `<table role="presentation" cellspacing="0" cellpadding="0"><tr>` +
    `<td width="64" style="width:64px;padding:0 16px 0 0;vertical-align:middle">${img(`${brand.assetsUrl}/avatar-stefaniia.jpg`, 64, 64, "Stefaniia", "border-radius:50%")}</td>` +
    `<td style="vertical-align:middle;font-family:${SANS}">` +
    `<div style="font-size:14px;line-height:1.5;font-weight:500;color:${BRAND.muted}">À très bientôt,</div>` +
    `<div style="font-size:16px;line-height:1.5;font-weight:500;color:${BRAND.text}">Votre spécialiste, Stefaniia</div>` +
    `</td></tr></table></td></tr></table>`;

  const unsubscribe =
    content.unsubscribeUrl === undefined
      ? ""
      : `<p style="margin:12px 0 0;font-family:${SANS};font-size:10px;line-height:1.5;color:${BRAND.muted}">${escapeHtml(UNSUBSCRIBE_BEFORE)} ` +
        `<a href="${escapeHtml(content.unsubscribeUrl)}" style="color:${BRAND.terracotta};text-decoration:underline">${UNSUBSCRIBE_LINK}</a> ${escapeHtml(UNSUBSCRIBE_AFTER)}</p>`;

  const rows = [
    row(heading),
    ...(content.intro === undefined ? [] : [row(p(content.intro, intro))]),
    ...(paragraphs.length === 0 ? [] : [row(paragraphs.map((text, index) => `<p style="margin:${index === 0 ? "0" : "12px"} 0 0;${body}">${escapeHtml(text)}</p>`).join(""))]),
    ...blocks.map((block) => row(block.html, 32)),
    ...(content.highlight === undefined ? [] : [row(p(content.highlight, `${intro};font-weight:600`))]),
    ...(content.button === undefined
      ? []
      : [
          row(
            `<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="${BRAND.gold}" style="border-radius:999px;background-color:${BRAND.gold}">` +
              `<a href="${escapeHtml(content.button.url)}" style="display:inline-block;padding:12px 32px;font-family:${SANS};font-size:12px;line-height:1.4;font-weight:500;letter-spacing:.96px;text-transform:uppercase;color:${BRAND.ink};text-decoration:none;border-radius:999px">${escapeHtml(content.button.label)}</a>` +
              `</td></tr></table>`,
          ),
        ]),
    ...(content.smallPrint === undefined ? [] : [row(p(content.smallPrint, `font-family:${SANS};font-size:12px;line-height:1.5;color:${BRAND.muted}`))]),
    `<tr><td>${signature}</td></tr>`,
  ];

  const html = [
    "<!doctype html>",
    '<html lang="fr">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    `<title>${escapeHtml(oneLine(content.subject))}</title>`,
    "<style>",
    "@media (max-width:600px){",
    ".body-pad{padding:24px 20px !important}",
    ".title{font-size:30px !important}",
    ".foot-pad{padding:20px !important}",
    ".stack{display:block !important;width:100% !important;max-width:100% !important}",
    ".photo-cell{height:200px !important}",
    ".offer-details{padding:56px 20px 24px !important}",
    // The stamp sits on the lower edge of the photo, centred (its box is 92 px with the border).
    ".stamp-wrap{left:50% !important;top:-46px !important;bottom:auto !important;margin:0 0 0 -46px !important}",
    // The ticker wraps instead of widening the email.
    ".ticker{white-space:normal !important;height:auto !important;line-height:1.5 !important;padding:8px 16px !important}",
    ".gift-card{width:100% !important}",
    ".pair-right{padding-top:14px !important}",
    "}",
    "</style>",
    "</head>",
    `<body style="margin:0;padding:0;background-color:${BRAND.panel}">`,
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(oneLine(content.preheader))}</div>`,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${BRAND.panel}" style="background-color:${BRAND.panel}"><tr><td align="center">`,
    `<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background-color:${BRAND.body}">`,
    topHtml(content, brand),
    `<tr><td class="body-pad" style="padding:40px 60px">`,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0">`,
    ...rows,
    "</table>",
    "</td></tr>",
    `<tr><td class="foot-pad" align="center" bgcolor="${BRAND.panel}" style="background-color:${BRAND.panel};padding:20px 60px;text-align:center">`,
    ...footer.map((line) => `<p style="margin:0;font-family:${SANS};font-size:12px;line-height:1.6;color:${BRAND.footer}">${escapeHtml(line)}</p>`),
    unsubscribe,
    "</td></tr>",
    "</table>",
    "</td></tr></table>",
    "</body>",
    "</html>",
  ].join("\n");

  const text = [
    ...(content.top.kind === "ticker" ? [oneLine(content.top.text), ""] : []),
    oneLine(content.eyebrow).toUpperCase(),
    `${oneLine(content.title)}${content.emoji === undefined ? "" : ` ${content.emoji}`}`,
    "",
    ...(content.intro === undefined ? [] : [content.intro, ""]),
    ...paragraphs.flatMap((text) => [text, ""]),
    ...blocks.flatMap((block) => [block.text, ""]),
    ...(content.highlight === undefined ? [] : [content.highlight, ""]),
    ...(content.button === undefined ? [] : [`${content.button.label} : ${content.button.url}`, ""]),
    ...(content.smallPrint === undefined ? [] : [content.smallPrint, ""]),
    "À très bientôt,",
    "Votre spécialiste, Stefaniia",
    ...(footer.length === 0 ? [] : ["", "--", ...footer]),
    ...(content.unsubscribeUrl === undefined
      ? []
      : ["", `${UNSUBSCRIBE_BEFORE} ${UNSUBSCRIBE_LINK} ${UNSUBSCRIBE_AFTER}`, `Se désinscrire : ${content.unsubscribeUrl}`]),
  ].join("\n");

  return { subject: oneLine(content.subject), html, text };
};

/** Label-above-value rows in a light panel (booking details), with the text twin "Label : value". */
export const detailsBlock = (details: [label: string, value: string][]): BrandBlock => ({
  html:
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${BRAND.panel}" style="background-color:${BRAND.panel};border-radius:12px"><tr><td style="padding:20px 24px">` +
    details
      .map(
        ([label, value], index) =>
          `<div style="padding:${index === 0 ? "0" : "14px"} 0 0">` +
          `<div style="font-family:${SANS};font-size:11px;line-height:1.4;font-weight:600;letter-spacing:.66px;text-transform:uppercase;color:${BRAND.muted}">${escapeHtml(oneLine(label))}</div>` +
          `<div style="padding:4px 0 0;font-family:${SANS};font-size:16px;line-height:1.4;font-weight:500;color:${BRAND.dark}">${escapeHtml(oneLine(value))}</div>` +
          `</div>`,
      )
      .join("") +
    `</td></tr></table>`,
  text: details.map(([label, value]) => `${oneLine(label)} : ${oneLine(value)}`).join("\n"),
});

const euroGroups = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

/** Integer cents → "72 €" (whole euros) or "72,50 €" (integer arithmetic only). */
export const formatEuros = (cents: number): string => {
  const euros = Math.floor(cents / 100);
  const rest = cents - euros * 100;
  return `${euroGroups.format(euros)}${rest === 0 ? "" : `,${String(rest).padStart(2, "0")}`}\u00a0€`;
};

/** Minutes → "1 h", "1 h 30", "45 min". */
export const formatHours = (minutes: number): string => {
  if (minutes < 60) {
    return `${String(minutes)}\u00a0min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes - hours * 60;
  return `${String(hours)}\u00a0h${rest === 0 ? "" : `\u00a0${String(rest).padStart(2, "0")}`}`;
};

/** "YYYY-MM-DD" → "dd/mm/yyyy". */
export const formatDateFr = (date: string): string => {
  const [year = "", month = "", day = ""] = date.split("-");
  return `${day}/${month}/${year}`;
};
