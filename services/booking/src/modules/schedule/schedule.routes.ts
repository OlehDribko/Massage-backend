import { Router, type Request } from "express";
import { AppError } from "../../shared/errors/app-error.js";
import { idempotencyKeyFrom } from "../../shared/http/idempotency-key.js";
import { withValidatedBody } from "../../shared/http/validated-body.js";
import { requireActor } from "../access/require-access.js";
import type { BookingRules } from "./booking-rules.js";
import { blockIdSchema, createBlockSchema, updateBlockSchema } from "./schedule-block.schema.js";
import { blockNotFound, type ScheduleBlockService } from "./schedule-block.service.js";
import { toBlockView } from "./schedule-block.view.js";
import {
  dayRangeSchema,
  formatLocalTime,
  keepBookingsQuerySchema,
  scheduleClosuresSchema,
  scheduleDaysSchema,
  scheduleExceptionSchema,
  weeklyScheduleSchema,
  type WeeklyInterval,
} from "./schedule.schema.js";
import type { DayView, ScheduleService } from "./schedule.service.js";
import type { MinuteInterval } from "./slots.js";
import { localDateSchema, localDateTimeOf, type LocalDate } from "./zoned-time.js";

const intervalView = (interval: MinuteInterval) => ({
  start: formatLocalTime(interval.startMinute),
  end: formatLocalTime(interval.endMinute),
});

const weeklyView = (intervals: WeeklyInterval[]) =>
  intervals.map((interval) => ({ weekday: interval.weekday, ...intervalView(interval) }));

const exceptionsView = (exceptions: Map<LocalDate, MinuteInterval[]>) =>
  [...exceptions].map(([date, intervals]) => ({
    date,
    closed: intervals.length === 0,
    intervals: intervals.map(intervalView),
  }));

// closed / source / intervals: the date's schedule (unchanged meaning; what a
// reopened date returns to). closure: a ScheduleClosure. effective: what can
// be booked now (working hours). blocks: blocks overlapping the date.
const daysView = (days: DayView[], timeZone: string) =>
  days.map((day) => ({
    date: day.date,
    weekday: day.weekday,
    closed: day.intervals.length === 0,
    source: day.source,
    intervals: day.intervals.map(intervalView),
    closure: day.closure === null ? null : { closedAt: day.closure.closedAt.toISOString() },
    effective: { open: day.effective.length > 0, intervals: day.effective.map(intervalView) },
    blocks: day.blocks.map((block) => toBlockView(block, timeZone)),
  }));

const dateParam = (req: Request): LocalDate => {
  const parsed = localDateSchema.safeParse(req.params.date);
  if (!parsed.success) {
    throw new AppError(400, "Validation failed", {
      code: "VALIDATION_FAILED",
      details: { errors: [{ field: ["date"], message: "must be a calendar date YYYY-MM-DD" }] },
    });
  }
  return parsed.data;
};

const optionalDateQuery = (req: Request, name: "from" | "to"): LocalDate | undefined => {
  const value = req.query[name];
  if (value === undefined) {
    return undefined;
  }
  const parsed = localDateSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError(400, "Validation failed", {
      code: "VALIDATION_FAILED",
      details: { errors: [{ field: [name], message: "must be a calendar date YYYY-MM-DD" }] },
    });
  }
  return parsed.data;
};

const keepBookingsQuery = (req: Request): boolean => {
  const parsed = keepBookingsQuerySchema.safeParse(req.query.keepBookings);
  if (!parsed.success) {
    throw new AppError(400, "Validation failed", {
      code: "VALIDATION_FAILED",
      details: { errors: [{ field: ["keepBookings"], message: "must be true or false" }] },
    });
  }
  return parsed.data;
};

const blockIdParam = (req: Request): string => {
  const parsed = blockIdSchema.safeParse(req.params.blockId);
  if (!parsed.success) {
    throw blockNotFound();
  }
  return parsed.data;
};

/** Admin: /api/admin/schedule. Mount behind authenticate + requireAdmin. */
export const createAdminScheduleRouter = ({
  schedule,
  blocks,
  rules,
  now,
}: {
  schedule: ScheduleService;
  blocks: ScheduleBlockService;
  rules: BookingRules;
  now: () => Date;
}): Router => {
  const router = Router();
  const today = () => localDateTimeOf(now(), rules.timeZone).date;

  const fullView = async () => ({
    timeZone: rules.timeZone,
    weekly: weeklyView(await schedule.getWeekly()),
    exceptions: exceptionsView(await schedule.listExceptions({ from: today() })),
  });

  // Weekly rules and every exception from today on.
  router.get("/", async (_req, res) => {
    res.status(200).json(await fullView());
  });

  router.put(
    "/weekly",
    withValidatedBody(weeklyScheduleSchema, async ({ intervals, keepBookings }, res) => {
      const bookings = await schedule.setWeekly(intervals, keepBookings);
      res.status(200).json({ ...(await fullView()), bookings });
    }),
  );

  router.get("/exceptions", async (req, res) => {
    const from = optionalDateQuery(req, "from") ?? today();
    const to = optionalDateQuery(req, "to");
    res.status(200).json({
      timeZone: rules.timeZone,
      exceptions: exceptionsView(await schedule.listExceptions(to === undefined ? { from } : { from, to })),
    });
  });

  router.put(
    "/exceptions/:date",
    withValidatedBody(scheduleExceptionSchema, async ({ intervals, keepBookings }, res, _next, req) => {
      const date = dateParam(req);
      const bookings = await schedule.setException(date, intervals, keepBookings);
      res.status(200).json({ date, closed: intervals.length === 0, intervals: intervals.map(intervalView), bookings });
    }),
  );

  // Hours in effect on each date of a range (a week, a month).
  router.get("/days", async (req, res) => {
    const parsed = dayRangeSchema.safeParse({ from: req.query.from, to: req.query.to });
    if (!parsed.success) {
      throw new AppError(400, "Validation failed", {
        code: "VALIDATION_FAILED",
        details: { errors: parsed.error.issues.map((issue) => ({ field: issue.path.map(String), message: issue.message })) },
      });
    }
    res.status(200).json({ timeZone: rules.timeZone, days: daysView(await schedule.getDays(parsed.data), rules.timeZone) });
  });

  // Several dates at once, all or nothing.
  router.put(
    "/days",
    withValidatedBody(scheduleDaysSchema, async ({ changes, keepBookings }, res) => {
      const result = await schedule.setDays(changes, keepBookings);
      res.status(200).json({ timeZone: rules.timeZone, days: daysView(result.days, rules.timeZone), bookings: result.bookings });
    }),
  );

  // Close dates for new bookings and moves; existing bookings stay and are listed.
  router.post(
    "/closures",
    withValidatedBody(scheduleClosuresSchema, async (dates, res) => {
      const result = await schedule.closeDates(dates);
      res.status(200).json({ timeZone: rules.timeZone, days: daysView(result.days, rules.timeZone), bookings: result.bookings });
    }),
  );

  // Remove the closures only; the dates' schedule applies again.
  router.post(
    "/closures/reopen",
    withValidatedBody(scheduleClosuresSchema, async (dates, res) => {
      res.status(200).json({ timeZone: rules.timeZone, days: daysView(await schedule.reopenDates(dates), rules.timeZone) });
    }),
  );

  // Blocks of the calendar overlapping the dates from–to (both required).
  router.get("/blocks", async (req, res) => {
    const parsed = dayRangeSchema.safeParse({ from: req.query.from, to: req.query.to });
    if (!parsed.success) {
      throw new AppError(400, "Validation failed", {
        code: "VALIDATION_FAILED",
        details: { errors: parsed.error.issues.map((issue) => ({ field: issue.path.map(String), message: issue.message })) },
      });
    }
    res.status(200).json({
      timeZone: rules.timeZone,
      blocks: (await blocks.list(parsed.data)).map((block) => toBlockView(block, rules.timeZone)),
    });
  });

  router.post(
    "/blocks",
    withValidatedBody(createBlockSchema, async (body, res, _next, req) => {
      const idempotencyKey = idempotencyKeyFrom(req);
      const result = await blocks.create(requireActor(req), body, idempotencyKey);
      if (!result.changed) {
        res.setHeader("Idempotent-Replayed", "true");
      }
      res.status(result.changed ? 201 : 200).json({ timeZone: rules.timeZone, block: toBlockView(result.block, rules.timeZone) });
    }),
  );

  router.get("/blocks/:blockId", async (req, res) => {
    const block = await blocks.get(blockIdParam(req));
    res.status(200).json({ timeZone: rules.timeZone, block: toBlockView(block, rules.timeZone) });
  });

  router.patch(
    "/blocks/:blockId",
    withValidatedBody(updateBlockSchema, async (body, res, _next, req) => {
      const result = await blocks.update(blockIdParam(req), body);
      res.status(200).json({ timeZone: rules.timeZone, block: toBlockView(result.block, rules.timeZone), changed: result.changed });
    }),
  );

  // Hard delete; deleting a missing block again answers deleted: false.
  router.delete("/blocks/:blockId", async (req, res) => {
    const id = blockIdParam(req);
    res.status(200).json({ id, deleted: await blocks.remove(id) });
  });

  // Back to the weekly rule for that date.
  router.delete("/exceptions/:date", async (req, res) => {
    const date = dateParam(req);
    const { removed, bookings } = await schedule.removeException(date, keepBookingsQuery(req));
    res.status(200).json({ date, removed, bookings });
  });

  return router;
};
