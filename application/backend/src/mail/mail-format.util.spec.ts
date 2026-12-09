import { formatMailDateTime, formatMailPickup } from './mail-format.util';

describe('mail-format util', () => {
  it('formats dates in Asia/Ho_Chi_Minh', () => {
    expect(formatMailDateTime('2026-12-01T01:00:00.000Z')).toContain(
      '01 Dec 2026, 08:00',
    );
  });

  it('builds one readable pickup line per booking', () => {
    expect(
      formatMailPickup(null, [
        {
          bookingRef: 'GR-1',
          customerName: 'Anna',
          hotelName: 'Hotel A',
        },
        { address: '123 Street' },
        { address: '123 Street' },
      ]),
    ).toBe('Hotel A (GR-1 · Anna); 123 Street');
  });

  it('ignores non-text pickup values', () => {
    expect(formatMailPickup([{ pickup: { unexpected: true } }])).toBe('');
  });
});
