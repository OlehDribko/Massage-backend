import type { PrismaClient, Prisma } from "../../../generated/prisma/client.js";
import { BRAND, formatEuros, formatHours, img, renderBrandEmail, SANS, SERIF, type Brand, type BrandBlock } from "../../../shared/email/brand-layout.js";
import { escapeHtml, oneLine, type RenderedEmail } from "../../../shared/email/layout.js";
import { saleDatesOf } from "../../catalog/service-sale.service.js";
import { localDateTimeToInstant, type LocalDate } from "../../schedule/zoned-time.js";

/**
 * A seasonal offers email, variant A of the Figma "Email" page (1052:2747):
 * the dark ticker with the period, the admin's subject as title, a personal
 * greeting, the admin's intro, ONE offer card for the whole campaign (photo,
 * period, title, the massage(s) and prices, a discount stamp), "Places
 * limitées", the button to the promotions of the booking page, the
 * signature and the personal unsubscribe link (docs/marketing-campaigns.md).
 */

/** An offer of a campaign as shown: a seasonal sale that has not ended. */
export type CampaignOffer = {
  saleId: string;
  serviceId: string;
  serviceName: string;
  /** The service's client-facing description (catalogue), or null. */
  serviceDescription: string | null;
  durationMinutes: number;
  /** The service's regular price now (shown crossed out). */
  regularPriceCents: number;
  salePriceCents: number;
  startsOn: LocalDate;
  endsOn: LocalDate;
  startsAt: string;
  endsAt: string;
};

/**
 * Offers of a campaign at `now`, in the campaign's order: its sales whose
 * period has not ended (an ended-early sale has endsAt = the moment it was
 * ended; a deleted sale is no longer linked). Re-read before every batch.
 */
export const liveOffers = async (
  db: PrismaClient | Prisma.TransactionClient,
  campaignId: string,
  now: Date,
  timeZone: string,
): Promise<CampaignOffer[]> => {
  const links = await db.marketingCampaignSale.findMany({
    where: { campaignId, sale: { endsAt: { gt: now } } },
    include: { sale: { include: { service: true } } },
    orderBy: { position: "asc" },
  });
  return links.map(({ sale }) => ({
    saleId: sale.id,
    serviceId: sale.serviceId,
    serviceName: sale.service.name,
    serviceDescription: sale.service.description,
    durationMinutes: sale.service.durationMinutes,
    regularPriceCents: sale.service.priceCents,
    salePriceCents: sale.salePriceCents,
    ...saleDatesOf(sale, timeZone),
    startsAt: sale.startsAt.toISOString(),
    endsAt: sale.endsAt.toISOString(),
  }));
};

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const key = JSON.stringify(options);
  let found = formatters.get(key);
  if (found === undefined) {
    found = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", ...options });
    formatters.set(key, found);
  }
  return found;
};

/** A local date as a calendar day (formatted in UTC: the date itself, no shift). */
const asDay = (date: LocalDate): Date => localDateTimeToInstant(date, 12 * 60, "UTC");
/** "1er", "2", … */
const dayOf = (date: LocalDate): string => (date.slice(8) === "01" ? "1er" : String(Number(date.slice(8))));
const monthOf = (date: LocalDate): string => formatter({ month: "long" }).format(asDay(date));
const yearOf = (date: LocalDate): string => date.slice(0, 4);

/**
 * "du 1er au 24 décembre 2026", "du 28 novembre au 4 décembre 2026",
 * "du 28 décembre 2026 au 4 janvier 2027", "le 3 mars 2027"; without the
 * year (the offer card): "du 1er au 24 décembre".
 */
export const formatPeriod = (startsOn: LocalDate, endsOn: LocalDate, { year = true }: { year?: boolean } = {}): string => {
  const y = (date: LocalDate) => (year ? ` ${yearOf(date)}` : "");
  if (startsOn === endsOn) {
    return `le ${dayOf(startsOn)} ${monthOf(startsOn)}${y(startsOn)}`;
  }
  if (yearOf(startsOn) !== yearOf(endsOn)) {
    return `du ${dayOf(startsOn)} ${monthOf(startsOn)} ${yearOf(startsOn)} au ${dayOf(endsOn)} ${monthOf(endsOn)} ${yearOf(endsOn)}`;
  }
  const sameMonth = startsOn.slice(0, 7) === endsOn.slice(0, 7);
  return sameMonth
    ? `du ${dayOf(startsOn)} au ${dayOf(endsOn)} ${monthOf(endsOn)}${y(endsOn)}`
    : `du ${dayOf(startsOn)} ${monthOf(startsOn)} au ${dayOf(endsOn)} ${monthOf(endsOn)}${y(endsOn)}`;
};

/** The fixed name shown to clients. */
export const OFFER_TITLE = "Offre de saison";

/** Small print under the button (agreed with the owner, 2026-12-02). */
export const OFFER_SMALL_PRINT = "Offre valable sur réservation, dans la limite des créneaux disponibles.";

const DESCRIPTION_MAX = 140;

/** At most ~140 characters, cut at a word, with "…". */
export const shortDescription = (text: string): string => {
  const flat = oneLine(text);
  if (flat.length <= DESCRIPTION_MAX) {
    return flat;
  }
  const cut = flat.slice(0, DESCRIPTION_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > 80 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?–-]+$/, "")}…`;
};

type PriceLine = { durationMinutes: number; salePriceCents: number; regularPriceCents: number };

/** What the single offer card shows, decided from the campaign's offers. */
export type OfferCard = {
  /** Whole span: earliest start to latest end. */
  startsOn: LocalDate;
  endsOn: LocalDate;
  title: string;
  content:
    | { kind: "one_massage"; description: string | null; prices: PriceLine[] }
    | { kind: "several_massages"; massages: { name: string; prices: PriceLine[] }[] };
  /** The largest discount in whole percent; upTo when the offers differ. */
  discount: { percent: number; upTo: boolean };
};

const percentOff = (offer: PriceLine): number =>
  offer.regularPriceCents <= 0 ? 0 : Math.round(((offer.regularPriceCents - offer.salePriceCents) * 100) / offer.regularPriceCents);

const byDuration = (a: PriceLine, b: PriceLine): number => a.durationMinutes - b.durationMinutes;

export const offerCard = (offers: CampaignOffer[], offerTitle: string | null): OfferCard | null => {
  const [first] = offers;
  if (first === undefined) {
    return null;
  }
  const startsOn = offers.map((offer) => offer.startsOn).reduce((a, b) => (b < a ? b : a));
  const endsOn = offers.map((offer) => offer.endsOn).reduce((a, b) => (b > a ? b : a));
  const line = (offer: CampaignOffer): PriceLine => ({
    durationMinutes: offer.durationMinutes,
    salePriceCents: offer.salePriceCents,
    regularPriceCents: offer.regularPriceCents,
  });
  const names = [...new Set(offers.map((offer) => offer.serviceName))];
  const percents = offers.map((offer) => percentOff(line(offer)));
  const maxPercent = Math.max(...percents);
  return {
    startsOn,
    endsOn,
    title: offerTitle ?? OFFER_TITLE,
    content:
      names.length === 1
        ? { kind: "one_massage", description: first.serviceDescription === null ? null : shortDescription(first.serviceDescription), prices: offers.map(line).sort(byDuration) }
        : {
            kind: "several_massages",
            massages: names.map((name) => ({ name, prices: offers.filter((offer) => offer.serviceName === name).map(line).sort(byDuration) })),
          },
    discount: { percent: maxPercent, upTo: percents.some((percent) => percent !== maxPercent) },
  };
};

const stampHtml = (discount: OfferCard["discount"]): string =>
  `<div class="stamp-wrap" style="position:absolute;left:-46px;top:50%;margin-top:-46px;width:84px;height:84px">` +
  `<table role="presentation" width="84" height="84" cellspacing="0" cellpadding="0" style="width:84px;height:84px;border-radius:50%;background-color:${BRAND.terracotta};border:4px solid #ffffff;box-shadow:0 4px 12px rgba(0,0,0,.15)"><tr>` +
  `<td align="center" valign="middle" style="text-align:center;color:${BRAND.body};font-family:${SERIF};line-height:1">` +
  (discount.upTo ? `<div style="font-size:11px;font-style:italic">jusqu’à</div>` : "") +
  `<div style="font-size:26px">−${String(discount.percent)}\u00a0%</div>` +
  (discount.upTo ? "" : `<div style="font-size:13px;font-style:italic">de remise</div>`) +
  `</td></tr></table></div>`;

const priceRowsHtml = (prices: PriceLine[], single: boolean): string => {
  const [only] = prices;
  if (single && prices.length === 1 && only !== undefined) {
    return (
      `<span style="font-family:${SERIF};font-size:30px;line-height:1.1;color:${BRAND.dark}">${escapeHtml(formatEuros(only.salePriceCents))}</span> ` +
      `<span style="font-family:${SANS};font-size:12px;color:${BRAND.muted}">au lieu de</span> ` +
      `<s style="font-family:${SANS};font-size:14px;color:${BRAND.muted}">${escapeHtml(formatEuros(only.regularPriceCents))}</s>`
    );
  }
  return prices
    .map(
      (price) =>
        `<div style="padding:4px 0 0"><span style="font-family:${SANS};font-size:14px;color:${BRAND.text}">${escapeHtml(formatHours(price.durationMinutes))}</span> ` +
        `<span style="font-family:${SERIF};font-size:22px;color:${BRAND.dark}">${escapeHtml(formatEuros(price.salePriceCents))}</span> ` +
        `<span style="font-family:${SANS};font-size:12px;color:${BRAND.muted}">au lieu de</span> ` +
        `<s style="font-family:${SANS};font-size:14px;color:${BRAND.muted}">${escapeHtml(formatEuros(price.regularPriceCents))}</s></div>`,
    )
    .join("");
};

const priceText = (price: PriceLine): string =>
  `${formatHours(price.durationMinutes)} : ${formatEuros(price.salePriceCents)} au lieu de ${formatEuros(price.regularPriceCents)}`;

export const offerCardBlock = (card: OfferCard, brand: Brand): BrandBlock => {
  const period = formatPeriod(card.startsOn, card.endsOn, { year: false }).toUpperCase();
  const body =
    card.content.kind === "one_massage"
      ? (card.content.description === null
          ? ""
          : `<p style="margin:12px 0 0;font-family:${SANS};font-size:12px;line-height:1.5;color:${BRAND.soft}">${escapeHtml(card.content.description)}</p>`) +
        `<div style="margin:16px 0 0;padding:16px 0 0;border-top:1px solid ${BRAND.border}">${priceRowsHtml(card.content.prices, true)}</div>`
      : card.content.massages
          .map(
            (massage) =>
              `<div style="padding:12px 0 0"><div style="font-family:${SANS};font-size:14px;font-weight:500;color:${BRAND.dark}">${escapeHtml(oneLine(massage.name))}</div>` +
              massage.prices.map((price) => `<div style="font-family:${SANS};font-size:12px;line-height:1.5;color:${BRAND.text}">${escapeHtml(priceText(price))}</div>`).join("") +
              `</div>`,
          )
          .join("");
  const html =
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid ${BRAND.border};border-radius:16px;border-collapse:separate;overflow:hidden"><tr>` +
    `<td class="stack photo-cell" width="190" valign="top" style="width:190px;padding:0;background-color:${BRAND.dark}">${img(`${brand.assetsUrl}/offer.jpg`, 190, 276, "Offre de saison", "width:100%;height:100%;object-fit:cover")}</td>` +
    `<td class="stack" valign="top" style="position:relative;padding:0">` +
    stampHtml(card.discount) +
    `<div class="offer-details" style="padding:28px 28px 28px 60px">` +
    `<div style="font-family:${SANS};font-size:11px;font-weight:600;letter-spacing:.88px;text-transform:uppercase;color:${BRAND.terracotta}">${escapeHtml(period)}</div>` +
    `<div style="padding:8px 0 0;font-family:${SERIF};font-size:24px;line-height:1.2;color:${BRAND.dark}">${escapeHtml(oneLine(card.title))}</div>` +
    body +
    `</div></td></tr></table>`;
  const discount = `${card.discount.upTo ? "Jusqu’à " : ""}−${String(card.discount.percent)} %${card.discount.upTo ? "" : " de remise"}`;
  const lines =
    card.content.kind === "one_massage"
      ? [...(card.content.description === null ? [] : [card.content.description]), ...card.content.prices.map(priceText)]
      : card.content.massages.flatMap((massage) => [oneLine(massage.name), ...massage.prices.map((price) => `  ${priceText(price)}`)]);
  return { html, text: [period, oneLine(card.title), discount, ...lines].join("\n") };
};

/** "Bonjour Anna, une offre rien que pour vous." or without a name. */
export const greeting = (firstName: string | null): string =>
  firstName === null ? "Bonjour, une offre rien que pour vous." : `Bonjour ${oneLine(firstName)}, une offre rien que pour vous.`;

/** The first word of a profile name ("Anna Martin" → "Anna"), or null. */
export const firstNameOf = (name: string | null): string | null => {
  const first = name?.trim().split(/\s+/)[0];
  return first === undefined || first === "" ? null : first;
};

export const renderCampaignEmail = ({
  subject,
  intro,
  offerTitle,
  offers,
  firstName,
  unsubscribeUrl,
  brand,
}: {
  subject: string;
  intro: string;
  offerTitle: string | null;
  offers: CampaignOffer[];
  firstName: string | null;
  unsubscribeUrl: string;
  brand: Brand;
}): RenderedEmail => {
  const card = offerCard(offers, offerTitle);
  const ticker =
    card === null
      ? OFFER_TITLE
      : `${OFFER_TITLE} • ${formatPeriod(card.startsOn, card.endsOn)} • ${OFFER_TITLE}`.toUpperCase();
  return renderBrandEmail(
    {
      subject,
      preheader: `${OFFER_TITLE} : ${intro}`.slice(0, 140),
      top: { kind: "ticker", text: ticker },
      eyebrow: OFFER_TITLE,
      title: subject,
      emoji: "✨",
      intro: greeting(firstName),
      // Paragraphs of the admin's intro are separated by blank lines.
      paragraphs: intro.split(/\n\s*\n/).map((part) => part.trim()).filter((part) => part !== ""),
      blocks: card === null ? [] : [offerCardBlock(card, brand)],
      highlight: "Places limitées : réservez votre créneau dès aujourd’hui.",
      button: { label: "Profiter de l’offre", url: `${brand.frontendUrl}/reserver#sec-promotions` },
      smallPrint: OFFER_SMALL_PRINT,
      unsubscribeUrl,
    },
    brand,
  );
};

/** Links of one subscriber: the unsubscribe page and the one-click URL (RFC 8058). */
export const unsubscribeLinks = ({
  token,
  frontendUrl,
  publicApiUrl,
}: {
  token: string;
  frontendUrl: string;
  publicApiUrl: string;
}): { pageUrl: string; oneClickUrl: string; headers: Record<string, string> } => {
  const pageUrl = `${frontendUrl.replace(/\/+$/, "")}/unsubscribe?token=${encodeURIComponent(token)}`;
  const oneClickUrl = `${publicApiUrl}/api/marketing/subscriptions/unsubscribe/one-click?token=${encodeURIComponent(token)}`;
  return {
    pageUrl,
    oneClickUrl,
    headers: { "List-Unsubscribe": `<${oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
};
