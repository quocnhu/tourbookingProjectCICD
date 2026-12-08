import { renderDispatchReadiness } from './dispatch-readiness.template';

describe('renderDispatchReadiness', () => {
  it('reminds admins to login without rendering an action link', () => {
    const rendered = renderDispatchReadiness({
      dateKey: '2026-12-01',
      dateLabel: '01 Dec 2026',
      rows: [
        {
          bus: 'Group Bus - 1',
          tour: 'City tour',
          departure: '08:00',
          pax: 10,
          guide: '-',
          driver: 'Hoang Van Nam',
          vehicle: 'DEM-1',
          provider: 'Company Fleet',
          issues: ['Guide missing'],
        },
      ],
    });

    expect(rendered.text).toContain(
      'Please login the system to check in detail.',
    );
    expect(rendered.html).toContain(
      'Please login the system to check in detail.',
    );
    expect(rendered.text).not.toContain('http://');
    expect(rendered.html).not.toContain('href=');
    expect(rendered.html).not.toContain('<a ');
    expect(rendered.html).not.toContain('Open dispatch board');
  });
});
