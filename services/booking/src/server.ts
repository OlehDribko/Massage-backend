import { campaignSettings, createApplication } from "./bootstrap.js";
import { loadConfig, type AppConfig, type EmailBrandConfig, type MarketingConfig } from "./config/config.js";
import { createShutdownState, runHttpServer } from "./lifecycle/http-server.js";
import { createLogger, type Logger } from "./logging/logger.js";
import { createBrevoProvider } from "./notifications/brevo-provider.js";
import { DEFAULT_TUNING, tuningErrors, type NotificationConfig } from "./notifications/config.js";
import { createDispatcher, type Dispatcher } from "./notifications/dispatcher.js";
import { newWorkerId, nextWorkAt } from "./notifications/store.js";
import { createWorker } from "./notifications/worker.js";
import { createDatabase, type Database } from "./shared/database/database.js";
import { brandOf } from "./shared/email/brand-config.js";
import { createActionTokenService } from "./modules/email/tokens/action-token.service.js";
import { createCampaignSender, type CampaignSenderRuntime } from "./modules/marketing/campaigns/campaign-sender.js";
import { missingSendingSettings } from "./modules/marketing/campaigns/campaign.service.js";
import { DEFAULT_BOOKING_RULES } from "./modules/schedule/booking-rules.js";

/**
 * Seasonal offers emails (docs/marketing-campaigns.md): the same pass and
 * timer as booking emails. Only when marketing is on and the sender details
 * are configured; otherwise launches are refused and nothing is queued.
 */
const createCampaigns = (
  marketing: MarketingConfig | undefined,
  emailBrand: EmailBrandConfig,
  database: Database,
  logger: Logger,
  workerId: string,
): CampaignSenderRuntime | undefined => {
  if (marketing === undefined) {
    return undefined;
  }
  const settings = campaignSettings(marketing, emailBrand, DEFAULT_BOOKING_RULES.timeZone);
  const { publicApiUrl } = settings;
  if (missingSendingSettings(settings).length > 0 || publicApiUrl === null) {
    return undefined;
  }
  return createCampaignSender({
    prisma: database.prisma,
    provider: createBrevoProvider({
      apiKey: marketing.brevoApiKey,
      senderName: marketing.emailFromName,
      senderEmail: marketing.emailFromEmail,
      requestTimeoutMs: DEFAULT_TUNING.requestTimeoutMs,
    }),
    tokens: createActionTokenService(marketing.actionTokenSecret),
    logger,
    workerId,
    config: {
      dailyLimit: settings.dailyLimit,
      brand: settings.brand,
      publicApiUrl,
      recipientAllowlist: settings.recipientAllowlist,
      timeZone: settings.timeZone,
    },
  });
};

/**
 * Booking emails inside this process: no polling loop. Passes run after
 * booking writes, once at start-up (work left by a stopped process) and at
 * the time of the next concrete retry (docs/notifications.md). Campaign
 * emails share the pass and the single timer: its next time is also the
 * next due campaign delivery, or the next Paris midnight once the daily
 * limit is used up.
 */
const createNotifications = (app: AppConfig, database: Database, logger: Logger): Dispatcher | undefined => {
  const config: NotificationConfig = app.notifications;
  if (!config.enabled) {
    return undefined;
  }
  const workerId = newWorkerId();
  const campaigns = createCampaigns(app.marketing, app.emailBrand, database, logger, workerId);
  const worker = createWorker({
    prisma: database.prisma,
    provider: createBrevoProvider({
      apiKey: config.brevo.apiKey,
      senderName: config.brevo.senderName,
      senderEmail: config.brevo.senderEmail,
      requestTimeoutMs: DEFAULT_TUNING.requestTimeoutMs,
    }),
    logger,
    workerId,
    studioEmail: config.studioEmail,
    senderName: config.brevo.senderName,
    recipientAllowlist: config.recipientAllowlist,
    brand: brandOf(app.emailBrand),
    tuning: DEFAULT_TUNING,
  });
  return createDispatcher({
    tick: async () => {
      const result = await worker.tick();
      const campaign = campaigns === undefined ? { handled: 0 } : await campaigns.tick();
      return { planned: result.planned, handled: result.handled + campaign.handled };
    },
    nextWorkAt: async () => {
      const next = await nextWorkAt(database.prisma);
      const campaignAt = campaigns === undefined ? null : await campaigns.nextWorkAt();
      const at = next.at === null ? campaignAt : campaignAt === null || next.at.getTime() <= campaignAt.getTime() ? next.at : campaignAt;
      return { at, unplanned: next.unplanned };
    },
    stopWorker: () => {
      worker.stop();
      campaigns?.stop();
    },
    logger,
  });
};

// Production entry point. Reads only process.env; no .env file is loaded here
// (the dev script passes the root .env via Node's --env-file-if-exists).
const main = () => {
  const loaded = loadConfig(process.env);

  if (!loaded.ok) {
    // Errors name variables and rules only, never values.
    createLogger({ level: "info" }).fatal(
      { errors: loaded.errors },
      "invalid configuration",
    );
    process.exitCode = 1;
    return;
  }

  const { config } = loaded;
  const logger = createLogger({ level: config.logLevel, appVersion: config.appVersion });
  const tuningProblems = tuningErrors(DEFAULT_TUNING);
  if (config.notifications.enabled && tuningProblems.length > 0) {
    logger.fatal({ errors: tuningProblems }, "invalid notifications tuning");
    process.exitCode = 1;
    return;
  }
  const database = createDatabase(
    {
      url: config.databaseUrl,
      sslMode: config.databaseSslMode,
      poolMax: config.databasePoolMax,
      connectTimeoutMs: config.databaseConnectTimeoutMs,
      queryTimeoutMs: config.databaseQueryTimeoutMs,
    },
    logger,
  );
  const shutdownState = createShutdownState();
  const notifications = createNotifications(config, database, logger);

  logger.info(
    {
      nodeEnv: config.nodeEnv,
      port: config.port,
      authEnabled: config.firebase !== undefined,
      authRequired: config.authRequired,
      authEmulator: config.firebase?.credentials.kind === "emulator",
      marketingEnabled: config.marketing !== undefined,
      apiDocsEnabled: config.apiDocs,
      corsEnabled: config.cors !== undefined,
      corsOrigins: config.cors?.origins.length ?? 0,
      corsOriginPatterns: config.cors?.patterns.length ?? 0,
      databaseSslMode: config.databaseSslMode,
      databasePoolMax: config.databasePoolMax,
      notificationsEnabled: config.notifications.enabled,
      notificationsEnvironment: config.notifications.enabled ? config.notifications.environment : null,
      notificationsAllowlistSize: config.notifications.enabled ? (config.notifications.recipientAllowlist?.size ?? null) : null,
      notificationsAllowAnyRecipient: config.notifications.enabled ? config.notifications.allowAnyRecipient : null,
    },
    "starting booking service",
  );

  const app = createApplication({
    config,
    logger,
    database,
    isShuttingDown: shutdownState.isShuttingDown,
    notifications,
  });

  runHttpServer({
    app,
    port: config.port,
    host: "0.0.0.0",
    logger,
    shutdownState,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    // The email in flight (if any) is finished before the pool closes; the
    // shutdown deadline still applies (an unfinished attempt resumes after
    // the next start, with the same idempotency key).
    onClose: async () => {
      await notifications?.stop();
      await database.close();
    },
  });

  // Start-up recovery: work left by a stopped process (unplanned events,
  // pending retries, expired leases).
  notifications?.start();
};

main();
