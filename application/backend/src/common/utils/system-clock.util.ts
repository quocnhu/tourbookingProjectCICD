const OFFSET_MS_KEY = 'SYSTEM_CLOCK_OFFSET_MS';
let offsetMs = 0;

const envNow = process.env.FAKE_NOW?.trim();
if (envNow) {
  const parsed = Date.parse(envNow);
  if (Number.isFinite(parsed)) {
    offsetMs = parsed - Date.now();
  }
}

export function systemNow(): Date {
  return new Date(Date.now() + offsetMs);
}

export function systemNowMs(): number {
  return Date.now() + offsetMs;
}

export function setSystemClock(iso: string | null): Date {
  if (!iso) {
    offsetMs = 0;
    return systemNow();
  }
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid date: ${iso}`);
  }
  offsetMs = parsed - Date.now();
  return systemNow();
}

export function getSystemClockOffsetMs(): number {
  return offsetMs;
}
