// Reads replies to the invite and decides what each one is: a clear "no thanks", another reply for a
// person to read, an auto-reply or a bounce. No webmail access here: webmail.mjs fetches the raw
// emails and server.mjs applies the labels. Run `node replies.test.mjs` after changing anything.
import { simpleParser } from 'mailparser';

/** Personal mailbox providers: a reply from one of these never matches a firm by domain. */
export const FREE_MAIL = /^(gmail\.com|googlemail\.com|yahoo\.[a-z.]+|ymail\.com|rocketmail\.com|hotmail\.[a-z.]+|outlook\.[a-z.]+|live\.[a-z.]+|msn\.com|icloud\.com|me\.com|mac\.com|aol\.com|proton\.me|protonmail\.com|zoho\.com|gmx\.[a-z.]+|yandex\.[a-z.]+|streamyx\.com|tm\.net\.my)$/i;
const BOUNCE_FROM = /mailer-daemon|postmaster/i;
const BOUNCE_SUBJECT = /undeliver|delivery status notification|delivery (has )?failed|failure notice|returned mail|mail delivery failed|returned to sender|could not be delivered|non-?delivery|message not delivered/i;
const AUTO_SUBJECT = /^\s*(auto(matic)?[\s_-]*(reply|response|answer)|autoreply|auto:|out of (the )?office|ooo\b|away from (the )?office|on (annual )?leave|balasan automatik)/i;

export const norm = (s) => String(s || '').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

// ---------- the person's own words, without the quoted original ----------
export function htmlToText(h) {
  return String(h || '')
    .replace(/<(style|script|head|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d|table|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/gi, '&');
}
/** Where an HTML reply's quoted part starts (Gmail, Outlook, Apple Mail, Yahoo). */
function cutHtml(h) {
  const markers = [/<div[^>]*class="[^"]*gmail_quote/i, /<blockquote\b/i, /id="?divRplyFwdMsg/i, /id="?appendonsend/i, /class="[^"]*yahoo_quoted/i,
    /id="?mail-editor-reference-message-container/i, /<div[^>]*border-top:\s*solid[^>]*>/i, /<hr\b/i];
  let cut = h.length;
  for (const re of markers) { const m = re.exec(h); if (m && m.index < cut) cut = m.index; }
  return h.slice(0, cut);
}
/** Cuts a plain-text reply where the quoted original starts. `ourLines` are sentences of our own
 *  email: the first line that repeats one of them is quoted, even without quote marks. */
export function cutText(text, ourLines = []) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const pats = [
    /^[ \t]*>/m,
    /^[ \t]*On\b[^\n]{0,300}(?:\n[^\n]{0,300})?\bwrote:[ \t]*$/m,
    /^[ \t]*Pada\b[^\n]{0,300}(?:\n[^\n]{0,300})?\bmenulis:[ \t]*$/m,
    /^[ \t]*-{2,}[ \t]*(Original Message|Mesej Asal|Forwarded message)[ \t]*-{2,}/mi,
    /^[ \t]*_{8,}[ \t]*$/m,
    /^[ \t]*\*?(From|Daripada|Dari)\*?:[^\n]*\n(?:[^\n]*\n){0,3}?[ \t]*\*?(Sent|Date|Dihantar|Tarikh|To|Kepada|Subject|Subjek)\*?:/mi,
  ];
  let cut = t.length;
  for (const re of pats) { const m = re.exec(t); if (m && m.index < cut) cut = m.index; }
  const ours = [...new Set(ourLines.map(norm).filter((l) => l.length >= 25).map((l) => l.slice(0, 25)))];
  if (ours.length) {
    let pos = 0;
    for (const line of t.slice(0, cut).split('\n')) {
      const n = norm(line.replace(/^[\s>]+/, ''));
      if (n.length >= 25 && ours.includes(n.slice(0, 25))) { cut = pos; break; }
      pos += line.length + 1;
    }
  }
  return t.slice(0, cut).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** Sentences of our own email (from a saved preview), used to spot it when quoted without marks. */
export const linesFromHtml = (html) => htmlToText(html).split('\n').map((l) => l.trim()).filter((l) => l.split(/\s+/).length >= 5);

// ---------- what the reply says ----------
const OPT_OUT = [
  /\bno,?\s+thanks?\b/, /\bno,?\s+thank\s+you\b/, /\bthanks?,?\s+but\s+no\b/, /\bnot\s+interested\b/, /\bnot\s+keen\b/, /\bno\s+interest\b/,
  /\bunsubscribe\b/, /\bopt\s*-?\s*out\b/, /\bremove\s+(me|us|my|our|this)\b/, /\btake\s+(me|us)\s+off\b/, /\bplease\s+stop\b/,
  /\b(stop|cease)\s+(e-?mailing|sending|contacting|messaging)\b/, /\b(do\s+not|don'?t|dont)\s+(e-?mail|contact|send|message|reach)\b/,
  /\bnot\s+for\s+us\b/, /\bnot\s+a\s+(good\s+)?fit\b/,
  // Malay
  /\b(tidak|tak|tdk|tk|x)\s+(ber)?minat\b/, /\b(tidak|tak|tdk)\s*,?\s+terima\s*kasih\b/, /\bjangan\s+(hantar|e-?mel|e-?mail|ganggu|hubungi)\b/,
  /\bberhenti\s+(hantar|menghantar|e-?mel)\b/, /\bbuang\s+(nama|e-?mel|e-?mail)\b/,
];
const OPT_OUT_CJK = /不需要|没兴趣|沒興趣|不感兴趣|不感興趣|不用了|谢谢不用|謝謝不用/g;
// Anything that might be interest or a question: then a person reads it, even if it also says "no".
const INTEREST = /[?？]|\b(interested|keen|demo|call\s+me|more\s+(info|information|details)|how\s+much|price|pricing|cost|fees?|meeting|schedule|tell\s+me\s+more|sign\s+(me|us)\s+up|join|register|trial|whatsapp\s+me|contact\s+me|maybe|later|next\s+(year|month))\b|\b(berminat|nak\s+tahu|harga|berapa|boleh\s+terangkan|daftar|sertai|mungkin)\b|有兴趣|有興趣|多少钱|價格|价格/;
// Signatures and legal footers say nothing about the answer.
const SIGNATURE = /^\s*--\s*$|^\s*(sent from my|dikirim dari|this (e-?mail|message) (and any|is|may)|confidential|privileged|disclaimer|notice:|the information (contained|in this))/mi;

/** 'no-thanks' only for a short, clear opt-out with nothing else in it; everything else is 'replied'. */
export function classify(text) {
  let t = String(text || '');
  const sig = SIGNATURE.exec(t); if (sig) t = t.slice(0, sig.index);
  // our own footer, in case any of it survived the cut
  t = norm(t).replace(/if you'?d rather not hear from us[^.]*\.?/g, ' ').replace(/reply\s+"?no thanks"?\s+and we won'?t email you again\.?/g, ' ').trim();
  if (!t) return { kind: 'replied', unsure: false, why: 'The reply has no text of its own: please open it.' };
  const hits = [];
  let rest = t;
  for (const re of OPT_OUT) rest = rest.replace(new RegExp(re.source, 'g'), (m) => { hits.push(m); return ' '; });
  rest = rest.replace(OPT_OUT_CJK, (m) => { hits.push(m); return ' '; });
  if (!hits.length) return { kind: 'replied', unsure: false, why: '' };
  if (INTEREST.test(rest) || t.split(/\s+/).length > 80) {
    return { kind: 'replied', unsure: true, why: `Says "${hits[0]}" but also more: please read it and decide.` };
  }
  return { kind: 'no-thanks', unsure: false, why: `Said "${hits[0]}"` };
}

// ---------- one raw email ----------
export async function readMessage(raw, ourLines = []) {
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextLinks: true, skipTextToHtml: true });
  const h = m.headers;
  const hv = (k) => { const v = h.get(k); return v == null ? '' : typeof v === 'string' ? v : String(v.value ?? v.text ?? ''); };
  const from = m.from?.value?.[0] || {};
  const fromAddr = String(from.address || '').toLowerCase();
  const subject = m.subject || '';
  const reportType = h.get('content-type')?.params?.['report-type'] || '';
  const isBounce = /delivery-status/i.test(reportType) || BOUNCE_FROM.test(fromAddr) || /mail delivery (system|subsystem)/i.test(from.name || '') || BOUNCE_SUBJECT.test(subject);
  let report = '';
  if (isBounce) {
    report = [m.text || '', ...(m.attachments || []).filter((a) => /^(message|text)\//i.test(a.contentType || '')).map((a) => a.content.toString('utf8'))].join('\n');
  }
  const action = ((/^\s*Action:\s*(\w+)/mi.exec(report) || [])[1] || '').toLowerCase();
  const autoSubmitted = hv('auto-submitted');
  const isAuto = !isBounce && ((autoSubmitted && !/^no$/i.test(autoSubmitted)) || h.has('x-autoreply') || h.has('x-autorespond') || /auto_?reply/i.test(hv('precedence')) || AUTO_SUBJECT.test(subject));
  const body = m.text && m.text.trim() ? m.text : htmlToText(cutHtml(m.html || ''));
  return {
    messageId: m.messageId || null,
    date: m.date ? m.date.toISOString() : null,
    from: fromAddr, fromName: from.name || '', subject,
    isBounce, delayed: isBounce && (action === 'delayed' || (!action && /delay/i.test(subject))),
    reason: isBounce ? ((/Diagnostic-Code:\s*(?:smtp;|X-Postfix;)?\s*([^\n]+)/i.exec(report) || /^\s*(5\d\d[ -][^\n]{10,200})$/m.exec(report) || [])[1] || '').trim() : '',
    addresses: isBounce ? [...new Set((report.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((a) => a.toLowerCase()))] : [],
    isAuto,
    text: isBounce ? '' : cutText(body, ourLines),
    full: m.text || htmlToText(m.html || ''),
  };
}

// ---------- which firm it is about ----------
const isReplyTo = (subject, inviteSubject) => !!inviteSubject && norm(subject).includes(norm(inviteSubject));
/** Cheap test on a list row (before downloading anything): could this be about a firm we emailed? */
export function rowMayMatter(row, sentEmails, sentDomains, inviteSubject) {
  const from = String(row.from || '').toLowerCase();
  const dom = from.split('@')[1] || '';
  return sentEmails.has(from) || (!!dom && sentDomains.has(dom)) || BOUNCE_FROM.test(from) || BOUNCE_SUBJECT.test(row.subject || '') || isReplyTo(row.subject, inviteSubject);
}
/** sent: [{ email, name, at }] with `at` = when the invite first went to that address.
 *  Returns { contact, how } or null. A message from before the invite went out never matches. */
export function matchContact(msg, sent, { inviteSubject = '', greeting = 'Hi {name} team,' } = {}) {
  const byEmail = new Map(sent.map((s) => [s.email.toLowerCase(), s]));
  const afterSend = (s) => !msg.date || !s.at || new Date(msg.date).getTime() >= new Date(s.at).getTime() - 10 * 60000;
  const pick = (s, how) => (s && afterSend(s) ? { contact: s, how } : null);
  if (msg.isBounce) {
    for (const a of msg.addresses) { const r = pick(byEmail.get(a), 'bounce'); if (r) return r; }
    return null;
  }
  const exact = pick(byEmail.get(msg.from), 'same address');
  if (exact) return exact;
  const dom = msg.from.split('@')[1] || '';
  if (dom && !FREE_MAIL.test(dom)) {
    const same = sent.filter((s) => s.email.toLowerCase().endsWith('@' + dom)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    for (const s of same) { const r = pick(s, 'same company domain'); if (r) return r; }
  }
  if (isReplyTo(msg.subject, inviteSubject)) {
    // a reply from an address we never wrote to: find our greeting in the quoted original
    const body = norm(msg.full);
    const hits = sent.filter((s) => s.name && body.includes(norm(greeting.split('{name}').join(s.name))));
    hits.sort((a, b) => b.name.length - a.name.length);
    for (const s of hits) { const r = pick(s, 'our greeting in the quoted email'); if (r) return r; }
  }
  return null;
}
