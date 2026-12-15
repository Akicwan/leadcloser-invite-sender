// Self-test for replies.mjs with made-up emails (no webmail needed): node replies.test.mjs
import { readMessage, classify, matchContact, rowMayMatter, linesFromHtml } from './replies.mjs';

const SUBJECT = 'An AI sales agent that signs up clients for your firm';
const OUR_HTML = `<p>Hi Lumbung Group team,</p><p>More clients usually means hiring more staff. LeadCloser is an AI sales agent that helps your firm take on more clients without adding headcount.</p>
<p>Places are limited. To join, message us on WhatsApp or reply to this email.</p><p>We found this address on your public listing. If you'd rather not hear from us, reply "no thanks" and we won't email you again.</p>`;
const OUR_LINES = linesFromHtml(OUR_HTML);
const QUOTE_TEXT = OUR_HTML.replace(/<[^>]+>/g, '\n').split('\n').filter(Boolean);
const SENT = [
  { email: 'lumbung.co@gmail.com', name: 'Lumbung Group', at: '2026-12-14T05:28:00Z' },
  { email: 'info@abcsec.com.my', name: 'ABC Secretarial', at: '2026-12-14T03:00:00Z' },
  { email: 'general@sampleadv.com.my', name: 'Sample Advisory', at: '2026-12-14T05:00:00Z' },
  { email: 'info@xyz-services.com.my', name: 'XYZ Services', at: '2026-12-14T03:30:00Z' },
];
const OPTS = { inviteSubject: SUBJECT, greeting: 'Hi {name} team,' };

const mime = ({ from, subject = 'Re: ' + SUBJECT, date = 'Tue, 15 Dec 2026 10:00:00 +0800', headers = '', text, html }) => {
  const head = `From: ${from}\r\nTo: Your Name <your.name@getleadcloser.app>\r\nSubject: ${subject}\r\nDate: ${date}\r\nMessage-ID: <${Math.random().toString(36).slice(2)}@test>\r\nMIME-Version: 1.0\r\n${headers}`;
  if (text != null && html != null) {
    return `${head}Content-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n--b1\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n--b1--\r\n`;
  }
  if (html != null) return `${head}Content-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n`;
  return `${head}Content-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n`;
};
const gmailQuote = `On Mon, 14 Dec 2026 at 13:28, Your Name <your.name@getleadcloser.app>\nwrote:\n\n` + QUOTE_TEXT.map((l) => '> ' + l).join('\n');

const cases = [
  { name: 'Gmail "No thanks" with our footer quoted', raw: mime({ from: 'Lumbung <lumbung.co@gmail.com>', text: 'No thanks.\n\nRegards,\nLim\n\n' + gmailQuote }),
    want: { kind: 'no-thanks', email: 'lumbung.co@gmail.com' } },
  { name: 'Reply that only quotes us (footer says "no thanks")', raw: mime({ from: 'lumbung.co@gmail.com', text: '\n\n' + gmailQuote }),
    want: { kind: 'replied', unsure: false } },
  { name: 'Interested, asks a question', raw: mime({ from: 'lumbung.co@gmail.com', text: 'Hi there, sounds interesting. How much is it after the 3 months?\n\n' + gmailQuote }),
    want: { kind: 'replied', unsure: false } },
  { name: 'Outlook HTML-only "Not interested"', raw: mime({ from: 'Admin <info@abcsec.com.my>', html: '<div>Not interested, thank you.</div><div>ABC Secretarial Sdn Bhd</div><div id="divRplyFwdMsg"><b>From:</b> Your Name<br><b>Sent:</b> Monday<br><b>Subject:</b> ' + SUBJECT + '</div>' + OUR_HTML }),
    want: { kind: 'no-thanks', email: 'info@abcsec.com.my' } },
  { name: 'Outlook plain text with From/Sent block', raw: mime({ from: 'info@abcsec.com.my', text: 'Please remove us from your list.\n\n________________________________\nFrom: Your Name <your.name@getleadcloser.app>\nSent: Monday, 14 December 2026 11:00\nTo: info@abcsec.com.my\nSubject: ' + SUBJECT + '\n\n' + QUOTE_TEXT.join('\n') }),
    want: { kind: 'no-thanks' } },
  { name: 'Malay "tak berminat"', raw: mime({ from: 'lumbung.co@gmail.com', text: 'Tak berminat, terima kasih.\n\nPada Isnin, 14 Dis 2026 pada 1:28 PTG Your Name menulis:\n' + QUOTE_TEXT.map((l) => '> ' + l).join('\n') }),
    want: { kind: 'no-thanks' } },
  { name: 'Chinese "不需要"', raw: mime({ from: 'lumbung.co@gmail.com', text: '不需要，谢谢\n\n' + gmailQuote }), want: { kind: 'no-thanks' } },
  { name: 'Mixed: not interested in trial but asks for a call', raw: mime({ from: 'lumbung.co@gmail.com', text: 'Not interested in the trial, but could you call me about the WhatsApp part?\n\n' + gmailQuote }),
    want: { kind: 'replied', unsure: true } },
  { name: '"No thanks, maybe next year" goes to a person', raw: mime({ from: 'lumbung.co@gmail.com', text: 'No thanks for now, maybe next year.\n\n' + gmailQuote }),
    want: { kind: 'replied', unsure: true } },
  { name: 'Phone reply quoting us without quote marks', raw: mime({ from: 'lumbung.co@gmail.com', text: 'No thanks\n\nSent from my iPhone\n\n' + QUOTE_TEXT.join('\n') }),
    want: { kind: 'no-thanks' } },
  { name: 'Quote with no marks and no separator: cut at our own sentence', raw: mime({ from: 'lumbung.co@gmail.com', text: 'Thanks, will have a look\n\n' + QUOTE_TEXT.join('\n') }),
    want: { kind: 'replied', unsure: false, text: 'Thanks, will have a look\n\nHi Lumbung Group team,' } },
  { name: '"Delivery delayed" warning is not a bounce', raw: `From: Mail Delivery System <MAILER-DAEMON@mailchannels.net>\r\nTo: your.name@getleadcloser.app\r\nSubject: Delivery Status Notification (Delay)\r\nDate: Mon, 14 Dec 2026 06:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/report; report-type=delivery-status; boundary="r2"\r\n\r\n--r2\r\nContent-Type: text/plain\r\n\r\nStill trying.\r\n--r2\r\nContent-Type: message/delivery-status\r\n\r\nFinal-Recipient: rfc822; info@abcsec.com.my\r\nAction: delayed\r\nStatus: 4.4.1\r\n--r2--\r\n`,
    want: { kind: 'delayed' } },
  { name: 'Short "not interested" + long legal disclaimer', raw: mime({ from: 'info@abcsec.com.my', text: 'Not interested.\n\nBest regards,\nTan\n\nCONFIDENTIAL: This e-mail and any attachments are intended only for the named recipient and may contain privileged information. If you are not the intended recipient, please delete it. Any review, copying or distribution is prohibited. Is this clear?\n\n' + gmailQuote }),
    want: { kind: 'no-thanks' } },
  { name: 'Someone else at the same company replies', raw: mime({ from: 'Director <tan@abcsec.com.my>', text: 'Please send me more details about the pricing.\n\n' + gmailQuote }),
    want: { kind: 'replied', email: 'info@abcsec.com.my', how: 'same company domain' } },
  { name: 'Reply forwarded from a personal Gmail, found by our greeting', raw: mime({ from: 'Ali <ali.personal@gmail.com>', text: 'Not interested.\n\n---------- Forwarded message ---------\n' + 'Hi Sample Advisory team,\n' + QUOTE_TEXT.slice(1).join('\n') }),
    want: { kind: 'no-thanks', email: 'general@sampleadv.com.my', how: 'our greeting in the quoted email' } },
  { name: 'Out-of-office auto-reply', raw: mime({ from: 'info@abcsec.com.my', subject: 'Automatic reply: ' + SUBJECT, headers: 'Auto-Submitted: auto-replied\r\n', text: 'I am out of the office until 4 January. No thanks needed.' }),
    want: { kind: 'auto-reply' } },
  { name: 'Email from a firm sent BEFORE the invite is not a reply', raw: mime({ from: 'info@abcsec.com.my', subject: 'Our fees', date: 'Fri, 11 Dec 2026 09:00:00 +0800', text: 'Not interested.' }),
    want: { kind: 'unmatched' } },
  { name: 'Delivery report bounce (MailChannels style)', raw: `From: Mail Delivery System <MAILER-DAEMON@mailchannels.net>\r\nTo: your.name@getleadcloser.app\r\nSubject: Undelivered Mail Returned to Sender\r\nDate: Mon, 14 Dec 2026 03:03:41 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/report; report-type=delivery-status; boundary="r1"\r\n\r\n--r1\r\nContent-Type: text/plain\r\n\r\nI'm sorry to have to inform you that your message could not be delivered.\r\n--r1\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; relay.mailchannels.net\r\n\r\nFinal-Recipient: rfc822; info@abcsec.com.my\r\nAction: failed\r\nStatus: 5.0.0\r\nDiagnostic-Code: smtp; 550 <info@abcsec.com.my> No such user here\r\n--r1\r\nContent-Type: text/rfc822-headers\r\n\r\nFrom: Your Name <your.name@getleadcloser.app>\r\nTo: info@abcsec.com.my\r\nSubject: ${SUBJECT}\r\n--r1--\r\n`,
    want: { kind: 'bounced', email: 'info@abcsec.com.my', reason: /No such user/ } },
  { name: 'Forwarding bounce (Exim style): matched by the original To', raw: `From: Mail Delivery System <Mailer-Daemon@spfilter-2.example.com>\r\nTo: your.name@getleadcloser.app\r\nSubject: Mail delivery failed: returning message to sender\r\nDate: Mon, 14 Dec 2026 11:33:02 +0800\r\nContent-Type: text/plain\r\n\r\nThis message was created automatically by mail delivery software.\r\n\r\nA message that you sent could not be delivered to one or more of its recipients.\r\n\r\n  xyz1234@yahoo.com\r\n    host mta.yahoo.com\r\n    552 5.2.2 This message could not be delivered because the recipient's mailbox is full.\r\n\r\n------ This is a copy of the message, including all the headers. ------\r\n\r\nFrom: Your Name <your.name@getleadcloser.app>\r\nTo: info@xyz-services.com.my\r\nSubject: ${SUBJECT}\r\n`,
    want: { kind: 'bounced', email: 'info@xyz-services.com.my', reason: /mailbox is full/ } },
];

// the same decision the server makes
async function decide(raw) {
  const msg = await readMessage(Buffer.from(raw), OUR_LINES);
  const hit = matchContact(msg, SENT, OPTS);
  if (msg.isBounce) return { kind: msg.delayed ? 'delayed' : hit ? 'bounced' : 'bounce-unmatched', email: hit?.contact.email, how: hit?.how, reason: msg.reason };
  if (!hit) return { kind: 'unmatched' };
  if (msg.isAuto) return { kind: 'auto-reply', email: hit.contact.email };
  const c = classify(msg.text);
  return { kind: c.kind, unsure: c.unsure, email: hit.contact.email, how: hit.how, text: msg.text, why: c.why };
}

let failed = 0;
for (const t of cases) {
  const got = await decide(t.raw);
  const bad = Object.entries(t.want).filter(([k, v]) => (v instanceof RegExp ? !v.test(got[k] || '') : got[k] !== v));
  if (bad.length) failed++;
  console.log(`${bad.length ? 'FAIL' : 'ok  '}  ${t.name}${bad.length ? `\n      wanted ${JSON.stringify(t.want, (k, v) => (v instanceof RegExp ? String(v) : v))}\n      got    ${JSON.stringify(got)}` : `  -> ${got.kind}${got.unsure ? ' (please read)' : ''}`}`);
}
// the cheap list-row filter
const emails = new Set(SENT.map((s) => s.email)); const domains = new Set(['abcsec.com.my', 'sampleadv.com.my', 'xyz-services.com.my']);
const rowChecks = [
  [{ from: 'lumbung.co@gmail.com', subject: 'hello' }, true], [{ from: 'tan@abcsec.com.my', subject: 'x' }, true],
  [{ from: 'someone@gmail.com', subject: 'Re: ' + SUBJECT }, true], [{ from: 'mailer-daemon@x.net', subject: 'Undelivered Mail' }, true],
  [{ from: 'team@getleadcloser.app', subject: 'Platform daily summary' }, false], [{ from: 'hey@posthog.com', subject: 'digest' }, false],
];
for (const [row, want] of rowChecks) {
  const got = rowMayMatter(row, emails, domains, SUBJECT);
  if (got !== want) failed++;
  console.log(`${got === want ? 'ok  ' : 'FAIL'}  row filter ${row.from} "${row.subject}" -> ${got}`);
}
console.log(failed ? `\n${failed} FAILED` : `\nall ${cases.length + rowChecks.length} passed`);
process.exit(failed ? 1 : 0);
