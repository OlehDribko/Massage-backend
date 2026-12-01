import type { PrismaClient, Prisma } from "../../../generated/prisma/client.js";
import { formatDuration, formatPrice } from "../../../notifications/templates.js";
import { renderEmailLayout, type RenderedEmail } from "../../../shared/email/layout.js";
import { saleDatesOf } from "../../catalog/service-sale.service.js";
import { localDateTimeToInstant, type LocalDate } from "../../schedule/zoned-time.js";

/**
 * Content of a seasonal offers email (French): the admin's subject and
 * intro, the block "Offre de saison" with the campaign's offers that still
 * run or are to come, a "Réserver" button, the signature of the studio and
 * the subscriber's own unsubscribe link (docs/marketing-campaigns.md).
 */

/** An offer of a campaign as shown: a seasonal sale that has not ended. */
export type CampaignOffer = {
  saleId: string;
  serviceId: string;
  serviceName: string;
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
    durationMinutes: sale.service.durationMinutes,
    regularPriceCents: sale.service.priceCents,
    salePriceCents: sale.salePriceCents,
    ...saleDatesOf(sale, timeZone),
    startsAt: sale.startsAt.toISOString(),
    endsAt: sale.endsAt.toISOString(),
  }));
};

const dayMonth = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", day: "numeric", month: "long" });
const dayMonthYear = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

/** A local date as a calendar day (formatted in UTC: the date itself, no shift). */
const asDay = (date: LocalDate): Date => localDateTimeToInstant(date, 12 * 60, "UTC");

/** "du 3 mars au 15 mars 2027", "du 28 décembre 2026 au 4 janvier 2027", "le 3 mars 2027". */
export const formatPeriod = (startsOn: LocalDate, endsOn: LocalDate): string => {
  if (startsOn === endsOn) {
    return `le ${dayMonthYear.format(asDay(startsOn))}`;
  }
  const sameYear = startsOn.slice(0, 4) === endsOn.slice(0, 4);
  return `du ${(sameYear ? dayMonth : dayMonthYear).format(asDay(startsOn))} au ${dayMonthYear.format(asDay(endsOn))}`;
};

/** The fixed name shown to clients (no campaign name of its own). */
export const OFFER_TITLE = "Offre de saison";

export type CampaignSender = {
  /** EMAIL_FROM_NAME: the studio's name. */
  name: string;
  postalAddress: string;
  contact: string;
};

export const renderCampaignEmail = ({
  subject,
  intro,
  offers,
  bookingUrl,
  unsubscribeUrl,
  sender,
}: {
  subject: string;
  intro: string;
  offers: CampaignOffer[];
  bookingUrl: string;
  unsubscribeUrl: string;
  sender: CampaignSender;
}): RenderedEmail =>
  renderEmailLayout({
    subject,
    preheader: `${OFFER_TITLE} : ${intro}`.slice(0, 140),
    title: OFFER_TITLE,
    // Paragraphs of the intro are separated by blank lines.
    paragraphs: ["Bonjour,", ...intro.split(/\n\s*\n/).map((part) => part.trim()).filter((part) => part !== "")],
    offers: {
      title: OFFER_TITLE,
      items: offers.map((offer) => ({
        name: offer.serviceName,
        meta: formatDuration(offer.durationMinutes),
        regularPrice: formatPrice(offer.regularPriceCents),
        salePrice: formatPrice(offer.salePriceCents),
        period: formatPeriod(offer.startsOn, offer.endsOn),
      })),
    },
    action: { label: "Réserver", url: bookingUrl },
    signature: ["À bientôt,", sender.name, sender.postalAddress, sender.contact],
    footer: [
      {
        text: "Vous recevez cet e-mail car vous êtes inscrit·e aux offres. Les e-mails liés à vos rendez-vous ne sont pas concernés.",
        link: { label: "Se désinscrire", url: unsubscribeUrl },
      },
    ],
  });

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
