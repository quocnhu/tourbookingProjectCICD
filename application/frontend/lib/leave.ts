import dayjs, { Dayjs } from "dayjs";

/** Normal leave must be requested this many calendar days before the first day off. */
export const LEAVE_NOTICE_DAYS = 2;

/** Default dispatch seal cutoff (HCM) when policy is unavailable. */
export const EMERGENCY_CUTOFF_HOUR = 21;
export const DEFAULT_AUTO_DISPATCH_CUTOFF_TIME = "21:00";

export function parseCutoffHourMinute(cutoffTime?: string) {
  const [hourRaw, minuteRaw] = (cutoffTime ?? DEFAULT_AUTO_DISPATCH_CUTOFF_TIME)
    .split(":")
    .map((part) => Number(part));
  const hour =
    Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23
      ? hourRaw
      : EMERGENCY_CUTOFF_HOUR;
  const minute =
    Number.isInteger(minuteRaw) && minuteRaw >= 0 && minuteRaw <= 59
      ? minuteRaw
      : 0;
  return { hour, minute };
}

/** Inclusive calendar days covered by a leave range. */
export function leaveDayCount(start: string | Date, end: string | Date) {
  const s = dayjs(start).startOf("day");
  const e = dayjs(end).startOf("day");
  return Math.max(0, e.diff(s, "day") + 1);
}

export function formatLeaveDayCount(count: number) {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

export function earliestNormalLeaveDate(now: Dayjs = dayjs()) {
  return now.startOf("day").add(LEAVE_NOTICE_DAYS, "day");
}

export function emergencyCutoffFor(
  date: Dayjs,
  now: Dayjs = dayjs(),
  cutoffTime = DEFAULT_AUTO_DISPATCH_CUTOFF_TIME,
) {
  const { hour, minute } = parseCutoffHourMinute(cutoffTime);
  return dayjs(date)
    .startOf("day")
    .subtract(1, "day")
    .hour(hour)
    .minute(minute)
    .second(0)
    .millisecond(0)
    .valueOf();
}

/**
 * Dates that can never be picked, or cannot be picked unless the request is
 * marked as an emergency.
 */
export function isLeaveDateDisabled(
  date: Dayjs,
  isEmergency: boolean,
  now: Dayjs = dayjs(),
  cutoffTime = DEFAULT_AUTO_DISPATCH_CUTOFF_TIME,
) {
  const day = date.startOf("day");
  const today = now.startOf("day");
  if (day.isBefore(today)) return true;

  if (isEmergency) {
    return now.valueOf() >= emergencyCutoffFor(day, now, cutoffTime);
  }
  return day.isBefore(earliestNormalLeaveDate(now));
}

export function leaveTimingHint(
  isEmergency: boolean,
  cutoffTime = DEFAULT_AUTO_DISPATCH_CUTOFF_TIME,
) {
  return isEmergency
    ? `Emergency requests are for last-minute leave. Submit before ${cutoffTime} HCM on the day before the first day off, when dispatch is sealed.`
    : `Normal requests must start at least ${LEAVE_NOTICE_DAYS} days from today. Tick Emergency only for last-minute leave.`;
}
