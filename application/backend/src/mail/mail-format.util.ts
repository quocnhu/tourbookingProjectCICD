export const MAIL_TIME_ZONE = 'Asia/Ho_Chi_Minh';

export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mailText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  return '';
}

export function formatMailDate(value?: Date | string | null): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: MAIL_TIME_ZONE,
  }).format(date);
}

export function formatMailDateTime(value?: Date | string | null): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: MAIL_TIME_ZONE,
  }).format(date);
}

type MailPickupItem = {
  bookingRef?: unknown;
  customerName?: unknown;
  pickup?: unknown;
  hotelName?: unknown;
  address?: unknown;
};

export function formatMailPickup(
  pickupInfo: unknown,
  bookings?: MailPickupItem[] | null,
): string {
  const source = (
    Array.isArray(pickupInfo) && pickupInfo.length > 0
      ? pickupInfo
      : (bookings ?? [])
  ).filter(
    (item): item is MailPickupItem => !!item && typeof item === 'object',
  );
  const parts = source
    .map((item) => {
      const place = mailText(
        item.pickup ?? item.hotelName ?? item.address ?? '',
      );
      if (!place) return '';
      const ref = mailText(item.bookingRef);
      const name = mailText(item.customerName);
      const who = [ref, name].filter(Boolean).join(' · ');
      return who ? `${place} (${who})` : place;
    })
    .filter(Boolean);
  return [...new Set(parts)].join('; ');
}

export function formatMoney(
  value: number | string | null | undefined,
  currency: string,
): string {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return '-';
  const code = (currency || 'VND').toUpperCase();
  if (code === 'VND') {
    return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(amount)} ₫`;
  }
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
    }).format(amount);
  } catch {
    return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount)} ${code}`;
  }
}

export function formatDuration(days?: number | null): string {
  const value = Number(days ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '-';
  return value === 1 ? '1 day' : `${value} days`;
}

/** Avoid "Company.." when the profile name already ends with punctuation. */
export function asSentence(name: string): string {
  return /[.!?]$/.test(name) ? name : `${name}.`;
}
