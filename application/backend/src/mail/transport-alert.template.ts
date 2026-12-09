/** Operational mail template for guide, driver and transport-provider updates. */
import { escapeHtml } from './mail-format.util';

export const MAIL_LOGIN_DETAIL_NOTE =
  'Please login the system to check in detail.';
export const MAIL_LOGIN_CONFIRM_NOTE = 'Please login the system to confirm.';

export interface TransportAlertCompany {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
}

export interface TransportAlertDetail {
  label: string;
  value?: string | null;
  highlight?: boolean;
}

export interface TransportAlertData {
  title: string;
  message: string;
  note?: string | null;
  reference?: string | null;
  details?: TransportAlertDetail[];
  company?: TransportAlertCompany | null;
}

export interface RenderedTransportAlert {
  subject: string;
  text: string;
  html: string;
}

export function renderTransportAlert(
  data: TransportAlertData,
): RenderedTransportAlert {
  const title = data.title.trim() || 'Trip update';
  const message = data.message.trim();
  const reference = (data.reference ?? '').trim();
  const note = (data.note ?? MAIL_LOGIN_DETAIL_NOTE).trim();
  const details = (data.details ?? [])
    .filter((item) => !!item?.label?.trim())
    .map((item) => ({
      label: item.label.trim(),
      value: (item.value ?? '').trim() || '-',
      highlight: !!item.highlight,
    }));
  const companyName = data.company?.name?.trim() || 'Hana Tourist';
  const subject = reference ? `[${reference}] ${title}` : title;

  const textLines: string[] = [title];
  if (reference) textLines.push(`Reference: ${reference}`);
  textLines.push('', message);
  if (details.length > 0) {
    textLines.push('', 'Trip details:');
    for (const item of details) {
      textLines.push(`  ${item.label}: ${item.value}`);
    }
  }
  if (note) textLines.push('', `*${note}*`);
  textLines.push('', `— ${companyName}`);
  const text = textLines.join('\n');

  const detailRows = details
    .map((item) => {
      const color =
        item.value === '-' ? '#dc2626' : item.highlight ? '#0c4a6e' : '#0f172a';
      return `<tr>
        <td style="width:34%;padding:9px 12px;border-bottom:1px solid #e8eef3;font-size:12px;color:#64748b;vertical-align:top">${escapeHtml(item.label)}</td>
        <td style="padding:9px 12px;border-bottom:1px solid #e8eef3;font-size:13px;font-weight:600;color:${color};vertical-align:top">${escapeHtml(item.value)}</td>
      </tr>`;
    })
    .join('');

  const detailsHtml = details.length
    ? `<div style="margin-top:18px">
        <div style="font-size:11px;letter-spacing:0.8px;text-transform:uppercase;color:#64748b;font-weight:700;margin-bottom:8px">Trip details</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e8eef3;border-radius:10px;overflow:hidden">
          ${detailRows}
        </table>
      </div>`
    : '';

  const noteHtml = note
    ? `<div style="margin-top:18px;padding:12px 14px;background:#fff7ed;border-left:4px solid #f59e0b;border-radius:8px;font-size:13px;line-height:1.55;font-style:italic;color:#9a3412">${escapeHtml(note)}</div>`
    : '';

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;color:#0f172a">
    <div style="background:linear-gradient(135deg,#22d3ee,#3b82f6);padding:18px 22px;border-radius:14px 14px 0 0;color:#fff">
      <h2 style="margin:0;font-size:19px">${escapeHtml(title)}</h2>
      ${reference ? `<div style="margin-top:6px;font-size:12px;opacity:.9">Reference: ${escapeHtml(reference)}</div>` : ''}
    </div>
    <div style="border:1px solid #e2e8f0;border-top:0;border-radius:0 0 14px 14px;padding:20px 22px">
      <p style="margin:0;font-size:14px;line-height:1.6;white-space:pre-line">${escapeHtml(message)}</p>
      ${detailsHtml}
      ${noteHtml}
      <p style="margin:22px 0 0;font-size:12px;color:#64748b">${escapeHtml(companyName)}${data.company?.phone ? ` · ${escapeHtml(data.company.phone)}` : ''}${data.company?.email ? ` · ${escapeHtml(data.company.email)}` : ''}</p>
    </div>
  </div>`;

  return { subject, text, html };
}
