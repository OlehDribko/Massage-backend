import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/config.js";
import { formatPeriod, renderCampaignEmail, unsubscribeLinks, type CampaignOffer } from "../src/modules/marketing/campaigns/campaign-email.js";
import { parisDay } from "../src/modules/marketing/campaigns/campaign-sender.js";

const offer = (overrides: Partial<CampaignOffer> = {}): CampaignOffer => ({
  saleId: "s1",
  serviceId: "v1",
  serviceName: "Tuina",
  durationMinutes: 60,
  regularPriceCents: 8500,
  salePriceCents: 6900,
  startsOn: "2027-03-03",
  endsOn: "2027-03-15",
  startsAt: "2027-03-02T23:00:00.000Z",
  endsAt: "2027-03-15T23:00:00.000Z",
  ...overrides,
});

const render = (offers: CampaignOffer[], intro = "Profitez de nos offres.") =>
  renderCampaignEmail({
    subject: "Offres de mars",
    intro,
    offers,
    bookingUrl: "https://front.example.invalid/reserver",
    unsubscribeUrl: "https://front.example.invalid/unsubscribe?token=abc",
    sender: { name: "Studio", postalAddress: "1 rue X, Paris", contact: "01 23 45 67 89" },
  });

describe("campaign email (French)", () => {
  it("periods: same year, across years, one day", () => {
    expect(formatPeriod("2027-03-03", "2027-03-15")).toBe("du 3 mars au 15 mars 2027");
    expect(formatPeriod("2026-12-28", "2027-01-04")).toBe("du 28 décembre 2026 au 4 janvier 2027");
    expect(formatPeriod("2027-03-03", "2027-03-03")).toBe("le 3 mars 2027");
  });

  it("subject and intro of the admin, the fixed title, crossed-out regular price, booking button, signature and unsubscribe link", () => {
    const email = render([offer(), offer({ serviceName: "Shiatsu", durationMinutes: 90, regularPriceCents: 9000, salePriceCents: 7500 })], "Premier paragraphe.\n\nSecond paragraphe.");
    expect(email.subject).toBe("Offres de mars");
    expect(email.html).toContain("<h1");
    expect(email.html).toContain("Offre de saison");
    expect(email.html).toContain("<s>85,00 €</s>");
    expect(email.html).toContain('href="https://front.example.invalid/reserver"');
    expect(email.html).toContain('href="https://front.example.invalid/unsubscribe?token=abc"');
    expect(email.text).toContain("Premier paragraphe.\n\nSecond paragraphe.");
    expect(email.text).toContain("Shiatsu · 90 min\n75,00 € au lieu de 90,00 €\ndu 3 mars au 15 mars 2027");
    expect(email.text).toContain("Réserver : https://front.example.invalid/reserver");
    expect(email.text).toContain("Studio\n1 rue X, Paris\n01 23 45 67 89");
    expect(email.text).toContain("Se désinscrire : https://front.example.invalid/unsubscribe?token=abc");
  });

  it("escapes the admin's text in HTML", () => {
    const email = render([offer()], "<script>alert(1)</script> & co");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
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

describe("campaign configuration", () => {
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

  it("defaults: 150 a day, booking button to FRONTEND_URL, sender details not set", () => {
    const loaded = loadConfig(base);
    expect(loaded.ok && loaded.config.marketing?.campaigns).toEqual({
      dailyLimit: 150,
      postalAddress: null,
      contact: null,
      publicApiUrl: null,
      bookingUrl: "https://front.example.invalid",
    });
  });

  it("reads the limit (1–300) and the sender details; refuses a limit over the provider's day and a non-https API URL", () => {
    const loaded = loadConfig({
      ...base,
      MARKETING_CAMPAIGN_DAILY_LIMIT: "120",
      MARKETING_SENDER_ADDRESS: "1 rue X, Paris",
      MARKETING_SENDER_CONTACT: "01 23 45 67 89",
      PUBLIC_API_URL: "https://api.example.invalid",
    });
    expect(loaded.ok && loaded.config.marketing?.campaigns).toMatchObject({ dailyLimit: 120, publicApiUrl: "https://api.example.invalid" });
    for (const [name, value] of [
      ["MARKETING_CAMPAIGN_DAILY_LIMIT", "301"],
      ["MARKETING_CAMPAIGN_DAILY_LIMIT", "0"],
      ["PUBLIC_API_URL", "http://api.example.invalid"],
    ] satisfies [string, string][]) {
      const refused = loadConfig({ ...base, [name]: value });
      expect(refused.ok, name).toBe(false);
    }
  });
});
