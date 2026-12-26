import { Cron } from "croner";
import type { Schedule } from "./config.ts";

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * Whether an entry's version updates fall on the given day, in the entry's own time zone.
 *
 * Only the day counts. The caller's own schedule decides the time, so it has to run once a day.
 */
export function isDue(schedule: Schedule, now: Date): boolean {
  const zoned = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(
    schedule.timezone,
  );
  // Temporal numbers the days of the week from Monday as 1 to Sunday as 7.
  const weekday = zoned.dayOfWeek % 7;
  switch (schedule.interval) {
    case "daily":
      return weekday >= 1 && weekday <= 5;
    case "weekly":
      return weekdays[weekday] === schedule.day;
    case "monthly":
      return zoned.day === 1;
    case "quarterly":
      return zoned.day === 1 && zoned.month % 3 === 1;
    case "semiannually":
      return zoned.day === 1 && zoned.month % 6 === 1;
    case "yearly":
      return zoned.day === 1 && zoned.month === 1;
    case "cron": {
      if (schedule.cronjob === undefined) throw new Error("schedule.cronjob is required for cron");
      const start = zoned.startOfDay();
      const cron = new Cron(schedule.cronjob, { timezone: schedule.timezone, paused: true });
      // nextRun looks strictly after the time it is given.
      const next = cron.nextRun(new Date(start.epochMilliseconds - 1));
      return next !== null && next.getTime() < start.add({ days: 1 }).epochMilliseconds;
    }
  }
}
