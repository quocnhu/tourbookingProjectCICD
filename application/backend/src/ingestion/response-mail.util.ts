export type ResponseMailHeaders = {
  subject?: string | null;
  autoSubmitted?: string | null;
  inReplyTo?: string | null;
  xAutoreply?: string | null;
  xAutorespond?: string | null;
};

const REPLY_SUBJECT = /^\s*(re|aw|sv|res|odp)\s*:/i;
const FWD_SUBJECT = /^\s*(fwd?|fw)\s*:/i;

function strippedForwardSubject(subject: string): string {
  let s = subject ?? '';
  while (FWD_SUBJECT.test(s)) s = s.replace(FWD_SUBJECT, '');
  return s.trim();
}

function isForwardedOriginal(subject: string): boolean {
  if (!FWD_SUBJECT.test(subject ?? '')) return false;
  return !REPLY_SUBJECT.test(strippedForwardSubject(subject ?? ''));
}

export function isResponseEmail(mail: ResponseMailHeaders): boolean {
  const autoSubmitted = (mail.autoSubmitted ?? '').trim().toLowerCase();
  if (autoSubmitted.startsWith('auto-replied')) return true;
  if ((mail.xAutoreply ?? '').trim()) return true;
  if ((mail.xAutorespond ?? '').trim()) return true;
  if (REPLY_SUBJECT.test(mail.subject ?? '')) return true;
  // In-Reply-To usually means a real OTA reply, but Gmail also keeps it on
  // forwarded booking mails sent inside an existing thread. Allow obvious
  // forwards (Fwd/Fw, not Fwd:Re:) so operators can test/fake parsed mails.
  if ((mail.inReplyTo ?? '').trim() && !isForwardedOriginal(mail.subject ?? '')) {
    return true;
  }
  return false;
}

export function isSentMailOnly(mail: { labelIds?: string[] | null }): boolean {
  const labels = mail.labelIds ?? [];
  return labels.includes('SENT') && !labels.includes('INBOX');
}
