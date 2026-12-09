import {
  MAIL_LOGIN_CONFIRM_NOTE,
  MAIL_LOGIN_DETAIL_NOTE,
  renderTransportAlert,
} from './transport-alert.template';

describe('renderTransportAlert', () => {
  it('adds the italic login note to text and HTML mails', () => {
    const rendered = renderTransportAlert({
      title: 'New tour assignment',
      message: 'Tour details',
      note: MAIL_LOGIN_CONFIRM_NOTE,
    });

    expect(rendered.text).toContain(`*${MAIL_LOGIN_CONFIRM_NOTE}*`);
    expect(rendered.html).toContain('font-style:italic');
    expect(rendered.html).toContain(MAIL_LOGIN_CONFIRM_NOTE);
  });

  it('uses the login reminder and includes no action link', () => {
    const rendered = renderTransportAlert({
      title: 'Transport request update',
      message: 'A route is waiting for your confirmation.',
      note: MAIL_LOGIN_DETAIL_NOTE,
      reference: 'GRP-DEMO-1',
      details: [
        { label: 'Tour', value: 'City tour', highlight: true },
        { label: 'Departure', value: '01 Dec 2026, 08:00' },
        { label: 'Guests', value: '10 pax' },
        { label: 'Deadline', value: '30 Nov 2026, 21:00' },
      ],
    });

    expect(rendered.subject).toContain('GRP-DEMO-1');
    expect(rendered.text).toContain('Trip details:');
    expect(rendered.text).toContain('  Tour: City tour');
    expect(rendered.text).toContain('  Deadline: 30 Nov 2026, 21:00');
    expect(rendered.html).toContain('Trip details');
    expect(rendered.html).toContain('City tour');
    expect(rendered.text).toContain(`*${MAIL_LOGIN_DETAIL_NOTE}*`);
    expect(rendered.html).toContain('font-style:italic');
    expect(rendered.text).not.toContain('http://');
    expect(rendered.text).not.toMatch(
      /Open (my trips|transport requests|dispatch board)/i,
    );
    expect(rendered.html).not.toContain('href=');
    expect(rendered.html).not.toContain('<a ');
    expect(rendered.html).not.toMatch(
      /Open (my trips|transport requests|dispatch board)/i,
    );
  });
});
