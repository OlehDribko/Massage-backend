import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/config.js";
import {
  firstNameOf,
  formatPeriod,
  offerCard,
  renderCampaignEmail,
  shortDescription,
  unsubscribeLinks,
  type CampaignOffer,
} from "../src/modules/marketing/campaigns/campaign-email.js";
import { parisDay } from "../src/modules/marketing/campaigns/campaign-sender.js";
import { TEST_BRAND } from "./helpers/brand.js";

const offer = (overrides: Partial<CampaignOffer> = {}): CampaignOffer => ({
  saleId: "s1",
  serviceId: "v1",
  serviceName: "Tuina",
  serviceDescription: "Un massage chinois tonique qui libère les tensions.",
  durationMinutes: 60,
  regularPriceCents: 8500,
  salePriceCents: 7200,
  startsOn: "2026-12-01",
  endsOn: "2026-12-24",
  startsAt: "2026-11-30T23:00:00.000Z",
  endsAt: "2026-12-24T23:00:00.000Z",
  ...overrides,
});

type RenderOptions = { firstName?: string | null; offerTitle?: string | null; intro?: string };
const render = (offers: CampaignOffer[], { firstName = null, offerTitle = null, intro = "Profitez de nos offres." }: RenderOptions = {}) =>
  renderCampaignEmail({
    subject: "Les fêtes au studio",
    intro,
    offerTitle,
    offers,
    firstName,
    unsubscribeUrl: "https://front.example.invalid/unsubscribe?token=abc",
    brand: TEST_BRAND,
  });

describe("periods in French", () => {
  it("same month, months, years, one day; 1er; without the year for the card", () => {
    expect(formatPeriod("2026-12-01", "2026-12-24")).toBe("du 1er au 24 décembre 2026");
    expect(formatPeriod("2026-12-01", "2026-12-24", { year: false })).toBe("du 1er au 24 décembre");
    expect(formatPeriod("2027-03-03", "2027-04-15")).toBe("du 3 mars au 15 avril 2027");
    expect(formatPeriod("2026-12-28", "2027-01-04")).toBe("du 28 décembre 2026 au 4 janvier 2027");
    expect(formatPeriod("2027-03-03", "2027-03-03")).toBe("le 3 mars 2027");
  });
});

describe("the single offer card (variant A, Figma 1052:2747)", () => {
  it("one massage, one duration: description, sale price, crossed-out regular price, the discount stamp", () => {
    const card = offerCard([offer()], null);
    expect(card).toMatchObject({
      title: "Offre de saison",
      startsOn: "2026-12-01",
      endsOn: "2026-12-24",
      content: { kind: "one_massage", description: "Un massage chinois tonique qui libère les tensions.", prices: [{ durationMinutes: 60, salePriceCents: 7200 }] },
      discount: { percent: 15, upTo: false },
    });
    const email = render([offer()]);
    expect(email.html).toContain("DU 1ER AU 24 DÉCEMBRE");
    expect(email.html).toContain("72 €");
    expect(email.html).toContain("85 €</s>");
    expect(email.html).toContain("−15 %");
    expect(email.html).toContain("de remise");
    expect(email.text).toContain("DU 1ER AU 24 DÉCEMBRE\nOffre de saison\n−15 % de remise\nUn massage chinois");
    expect(email.text).toContain("1 h : 72 € au lieu de 85 €");
  });

  it("one massage, several durations: a price row per duration, shortest first; the largest discount with jusqu’à", () => {
    const offers = [offer({ saleId: "s2", durationMinutes: 90, regularPriceCents: 11000, salePriceCents: 8800 }), offer()];
    expect(offerCard(offers, "Massages chinois")).toMatchObject({
      title: "Massages chinois",
      content: { kind: "one_massage", prices: [{ durationMinutes: 60 }, { durationMinutes: 90 }] },
      discount: { percent: 20, upTo: true },
    });
    const email = render(offers, { offerTitle: "Massages chinois" });
    expect(email.text).toContain("1 h : 72 € au lieu de 85 €\n1 h 30 : 88 € au lieu de 110 €");
    expect(email.html).toContain("jusqu’à");
    expect(email.text).toContain("Jusqu’à −20 %");
  });

  it("several massages: a list by massage instead of the description; the whole span of the periods", () => {
    const offers = [
      offer(),
      offer({ saleId: "s3", serviceId: "v2", serviceName: "Shiatsu", serviceDescription: null, startsOn: "2026-12-10", endsOn: "2027-01-05", regularPriceCents: 9000, salePriceCents: 7650 }),
    ];
    expect(offerCard(offers, null)).toMatchObject({
      startsOn: "2026-12-01",
      endsOn: "2027-01-05",
      content: { kind: "several_massages", massages: [{ name: "Tuina" }, { name: "Shiatsu" }] },
      discount: { percent: 15, upTo: false },
    });
    const email = render(offers);
    expect(email.text).toContain("Tuina\n  1 h : 72 € au lieu de 85 €\nShiatsu\n  1 h : 76,50 € au lieu de 90 €");
    expect(email.text).not.toContain("Un massage chinois");
    expect(email.text).toContain("OFFRE DE SAISON • DU 1ER DÉCEMBRE 2026 AU 5 JANVIER 2027 • OFFRE DE SAISON");
  });

  it("long descriptions are cut at a word with …", () => {
    const long = "Un massage profond et enveloppant qui associe des pressions lentes, des étirements doux et un travail précis des points d’acupression pour relâcher.";
    const cut = shortDescription(long);
    expect(cut.length).toBeLessThanOrEqual(141);
    expect(cut.endsWith("…")).toBe(true);
    expect(long.startsWith(cut.slice(0, -1))).toBe(true);
  });
});

describe("the campaign email", () => {
  it("ticker, eyebrow, subject + ✨ as title, the greeting with or without a name, the intro, Places limitées, the button and small print, unsubscribe footer", () => {
    const email = render([offer()], { firstName: "Anna", intro: "Premier paragraphe.\n\nSecond paragraphe." });
    expect(email.subject).toBe("Les fêtes au studio");
    expect(email.text.startsWith("OFFRE DE SAISON • DU 1ER AU 24 DÉCEMBRE 2026 • OFFRE DE SAISON\n\nOFFRE DE SAISON\nLes fêtes au studio ✨")).toBe(true);
    expect(email.text).toContain("Bonjour Anna, une offre rien que pour vous.\n\nPremier paragraphe.\n\nSecond paragraphe.");
    expect(render([offer()]).text).toContain("Bonjour, une offre rien que pour vous.");
    expect(email.text).toContain("Places limitées : réservez votre créneau dès aujourd’hui.");
    expect(email.text).toContain("Profiter de l’offre : https://front.example.invalid/reserver#sec-promotions");
    expect(email.text).toContain("Offre valable sur réservation, dans la limite des créneaux disponibles.");
    expect(email.text).toContain("Se désinscrire : https://front.example.invalid/unsubscribe?token=abc");
    expect(email.html).toContain('offer.jpg" width="190" height="276"');
    expect(email.html).not.toContain("header.jpg");
  });

  it("escapes the admin's text and the name", () => {
    const email = render([offer()], { firstName: "<b>Anna</b>", intro: "<script>alert(1)</script> & co" });
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<b>Anna</b>");
    expect(email.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
  });

  it("first names from profile names", () => {
    expect(firstNameOf("Anna Martin")).toBe("Anna");
    expect(firstNameOf("  ")).toBeNull();
    expect(firstNameOf(null)).toBeNull();
  });

  it("one-click unsubscribe headers point at the API (POST, RFC 8058); the page link at the frontend", () => {
    const links = unsubscribeLinks({ token: "a.b.c", frontendUrl: "https://front.example.invalid/", publicApiUrl: "https://api.example.invalid" });
    expect(links.pageUrl).toBe("https://front.example.invalid/unsubscribe?token=a.b.c");
    expect(links.headers).toEqual({
      "List-Unsubscribe": "<https://api.example.invalid/api/marketing/subscriptions/unsubscribe/one-click?token=a.b.c>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("the Paris day of the daily limit follows summer time", () => {
    expect(parisDay(new Date("2027-03-28T12:00:00Z"), "Europe/Paris")).toEqual({
      start: new Date("2027-03-27T23:00:00Z"),
      end: new Date("2027-03-28T22:00:00Z"),
    });
  });
});

describe("configuration of campaigns and client emails", () => {
  const base = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    DATABASE_SSL_MODE: "disable",
    ENABLE_MARKETING_SUBSCRIPTION: "true",
    BREVO_API_KEY: "k",
    EMAIL_FROM_NAME: "Studio",
    EMAIL_FROM_EMAIL: "studio@example.invalid",
    ACTION_TOKEN_SECRET: "x".repeat(32),
    FRONTEND_URL: "https://front.example.invalid",
  };

  it("defaults: 150 a day; studio details not set; images under FRONTEND_URL/email", () => {
    const loaded = loadConfig(base);
    expect(loaded.ok && loaded.config.marketing?.campaigns).toEqual({ dailyLimit: 150, publicApiUrl: null });
    expect(loaded.ok && loaded.config.emailBrand).toEqual({
      frontendUrl: "https://front.example.invalid",
      assetsUrl: "https://front.example.invalid/email",
      studio: { phone: null, email: null, address: null, hours: "Mar – Dim, 10h – 19h" },
    });
  });

  it("reads the limit (1–300), the studio details and the images URL; refuses bad values", () => {
    const loaded = loadConfig({
      ...base,
      MARKETING_CAMPAIGN_DAILY_LIMIT: "120",
      PUBLIC_API_URL: "https://api.example.invalid",
      STUDIO_PHONE: "06 12 34 56 78",
      STUDIO_EMAIL: "Contact@Example.invalid",
      STUDIO_ADDRESS: "1 rue X, Paris",
      STUDIO_HOURS: "Lun – Sam, 9h – 20h",
      EMAIL_ASSETS_URL: "https://cdn.example.invalid/mail/",
    });
    expect(loaded.ok && loaded.config.marketing?.campaigns).toEqual({ dailyLimit: 120, publicApiUrl: "https://api.example.invalid" });
    expect(loaded.ok && loaded.config.emailBrand).toEqual({
      frontendUrl: "https://front.example.invalid",
      assetsUrl: "https://cdn.example.invalid/mail",
      studio: { phone: "06 12 34 56 78", email: "contact@example.invalid", address: "1 rue X, Paris", hours: "Lun – Sam, 9h – 20h" },
    });
    for (const [name, value] of [
      ["MARKETING_CAMPAIGN_DAILY_LIMIT", "301"],
      ["MARKETING_CAMPAIGN_DAILY_LIMIT", "0"],
      ["PUBLIC_API_URL", "http://api.example.invalid"],
      ["STUDIO_EMAIL", "not-an-email"],
    ] satisfies [string, string][]) {
      const refused = loadConfig({ ...base, [name]: value });
      expect(refused.ok, name).toBe(false);
    }
  });
});
