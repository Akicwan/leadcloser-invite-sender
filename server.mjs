// Tester-invite sender: a page on THIS PC only (127.0.0.1) that sends the LeadCloser tester invite
// from the webmail logged in to the Chrome window. Start with start.cmd. See README.md.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeWebmail } from './webmail.mjs';
import { readMessage, classify, matchContact, rowMayMatter, linesFromHtml, FREE_MAIL } from './replies.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(DIR, 'data');
const PREVIEWS = path.join(DATA, 'previews');
fs.mkdirSync(PREVIEWS, { recursive: true });
function loadConfig() {
  const stop = (msg) => { console.error(`\n  ${msg}\n`); process.exit(1); };
  const file = path.join(DIR, 'config.json');
  if (!fs.existsSync(file)) stop('No config.json yet. Run setup.cmd, then open config.json and fill in your mailbox and invite.');
  let c;
  try { c = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { stop(`config.json is not valid JSON: ${e.message}`); }
  if (!c.sender || /your\.name/i.test(c.sender)) stop('Set "sender" in config.json to your own mailbox address.');
  if (!c.invite?.subject || /PUT THE/i.test(c.invite.subject)) stop('Set "invite.subject" in config.json to the exact subject of the invite in your inbox.');
  if (!c.invite.placeholder) stop('Set "invite.placeholder" in config.json, e.g. "[Firm name]".');
  c.invite.greeting ||= 'Hi {name} team,';
  c.invite.mailbox ||= 'INBOX';
  c.defaults = { dailyCap: 30, gapMin: 60, gapMax: 120, batchSize: 10, ...c.defaults };
  // Chrome can be in either Program Files or the user's own folder
  const chromes = [c.chrome, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`];
  c.chrome = chromes.find((p) => p && fs.existsSync(p)) || c.chrome;
  return c;
}
const cfg = loadConfig();
if (process.argv.includes('--check')) { console.log(`Config OK: sending "${cfg.invite.subject}" from ${cfg.sender}`); process.exit(0); }
const openPage = () => { if (process.argv.includes('--open')) spawn('explorer.exe', [`http://localhost:${cfg.port}/`], { detached: true, stdio: 'ignore' }).unref(); };
const TOKEN = crypto.randomBytes(18).toString('hex');
const webmail = makeWebmail(cfg, PREVIEWS.replace(/\\/g, '/'));

// ---------- storage (plain files in data/) ----------
const fp = (n) => path.join(DATA, n);
const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(fp(n), 'utf8')); } catch { return d; } };
const writeJson = (n, v) => { fs.writeFileSync(fp(n) + '.tmp', JSON.stringify(v, null, 1)); fs.renameSync(fp(n) + '.tmp', fp(n)); };
const getContacts = () => readJson('contacts.json', []);
const getNoThanks = () => readJson('no-thanks.json', []);
const getReplies = () => readJson('replies.json', { since: {}, messages: {} });
/** email -> the newest reply about that firm (replied, no-thanks or bounced) */
function replyIndex(store = getReplies()) {
  const idx = new Map();
  for (const r of Object.values(store.messages || {})) {
    if (!r.email || !['replied', 'no-thanks', 'bounced'].includes(r.kind)) continue;
    const cur = idx.get(norm(r.email));
    if (!cur || String(r.date || '') > String(cur.date || '')) idx.set(norm(r.email), r);
  }
  return idx;
}
const getSettings = () => ({ checkRepliesEvery: 30, ...cfg.defaults, ...readJson('settings.json', {}) });
const readLog = () => { try { return fs.readFileSync(fp('log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const appendLog = (e) => fs.appendFileSync(fp('log.jsonl'), JSON.stringify({ at: new Date().toISOString(), atMyt: myt(), ...e }) + '\n');
const norm = (e) => String(e || '').trim().toLowerCase();
/** Turns a raw browser-automation error into one plain sentence. */
function friendly(msg) {
  const m = String(msg || '').replace(/\u001b\[[0-9;]*m/g, '').split(/\n\s*Call log:/)[0].trim();
  if (/Timeout \d+ms exceeded/i.test(m)) return 'The webmail took too long to respond (over 30 seconds), so nothing was sent to this firm. It is usually a short slowdown: try again in a minute.';
  if (/net::ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION_\w+|TIMED_OUT|ADDRESS_UNREACHABLE)/i.test(m)) return 'This PC lost its internet connection for a moment and could not reach the webmail. Nothing was sent. Check the internet, then try again.';
  if (/Target (page, context or browser )?(has been )?closed|Browser has been closed/i.test(m)) return 'The webmail Chrome window was closed. Press "Open webmail", log in, and try again. Nothing was sent to this firm.';
  return m.split('\n')[0];
}
const EMAIL_RE = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[a-z]{2,}$/i;
const myt = (d = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const mytDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
const stemFor = (c) => `${new Date().toISOString().replace(/[:.]/g, '-')}-${norm(c.email).replace(/[^a-z0-9]+/g, '_')}`;

function sentToday(log = readLog()) {
  const today = mytDay();
  return log.filter((e) => e.result === 'sent' && !e.test && mytDay(new Date(e.at)) === today).length;
}
function statusOf(c, log, noThanks, replies = new Map()) {
  const e = norm(c.email);
  const mine = log.filter((x) => norm(x.email) === e);
  const sent = mine.find((x) => x.result === 'sent');
  const sentAt = sent?.atMyt || null;
  const r = replies.get(e);
  const reply = r ? { kind: r.kind, text: r.text, unsure: !!r.unsure, why: r.why || '', from: r.from, at: r.date ? myt(new Date(r.date)) : r.checkedAt } : null;
  const nt = noThanks.find((n) => norm(n.email) === e);
  if (nt) return { status: 'no-thanks', at: nt.at, sentAt, reply, by: nt.by || 'button' };
  if (r?.kind === 'bounced') return { status: 'bounced', at: reply.at, sentAt, detail: r.text, reply };
  if (r) return { status: 'replied', at: reply.at, sentAt, reply };
  if (sent) return { status: 'sent', at: sent.atMyt, confirmed: sent.confirmed, sentAt };
  const last = mine.filter((x) => ['failed', 'uncertain', 'cleared'].includes(x.result)).pop();
  if (last?.result === 'uncertain') return { status: 'uncertain', at: last.atMyt, detail: last.detail };
  if (last?.result === 'failed') return { status: 'failed', at: last.atMyt, detail: last.detail };
  return { status: 'ready' };
}
/** Why this contact must not be sent to right now (null = OK). */
function blockerFor(c, log = readLog(), replies = replyIndex()) {
  if (!c) return 'Contact not found.';
  if (!EMAIL_RE.test(c.email)) return `"${c.email}" is not a valid email address.`;
  if (!c.name || /[[\]]/.test(c.name)) return 'The greeting name is empty or still has brackets.';
  const st = statusOf(c, log, getNoThanks(), replies).status;
  if (st === 'bounced' && !c.test) return `${c.email} bounced: that address does not work.`;
  if ((st === 'sent' || st === 'replied') && !c.test) return `${c.email} was already sent the invite.`;
  if (st === 'no-thanks') return `${c.email} said "no thanks".`;
  if (st === 'uncertain') return `The last send to ${c.email} may have gone out. Check the Sent folder, then press "It was sent" or "It wasn't sent".`;
  if (!c.test && sentToday(log) >= getSettings().dailyCap) return `Today's limit of ${getSettings().dailyCap} emails is reached.`;
  return null;
}

// ---------- one webmail job at a time ----------
let busy = null;
async function exclusive(label, fn) {
  if (busy) throw new Error(`Busy: ${busy}. Try again in a moment.`);
  busy = label;
  try { return await fn(); } finally { busy = null; }
}
let lastDryRun = null;
let batch = { running: false };

// ---------- replies ----------
let replyCheck = { running: false, at: null, atMs: 0, summary: null, error: null, trigger: null };
let ourLinesCache = { file: null, lines: [] };
/** Sentences of our own email (newest saved preview): used to cut it out of replies that quote it. */
function ourEmailLines() {
  try {
    const f = fs.readdirSync(PREVIEWS).filter((n) => n.endsWith('.html')).sort().pop();
    if (f && f !== ourLinesCache.file) ourLinesCache = { file: f, lines: linesFromHtml(fs.readFileSync(path.join(PREVIEWS, f), 'utf8')) };
  } catch {}
  return ourLinesCache.lines;
}
const GREETING = cfg.invite.greeting || 'Hi {name} team,';
const LOGGED_KINDS = ['no-thanks', 'replied', 'bounced', 'auto-reply', 'unmatched'];
const isReplySubject = (s) => /^\s*(re|aw|balas|sv|fw|fwd)\b/i.test(s || '') || String(s || '').toLowerCase().includes(String(cfg.invite.subject || '').toLowerCase());

/** Reads new mail and labels replies about firms we emailed: a clear "no thanks" is marked No thanks,
 *  any other reply Replied (for a person to read), a bounce Bounced. Never sends anything. */
async function checkReplies(trigger) {
  return exclusive('checking replies', async () => {
    replyCheck = { ...replyCheck, running: true, trigger };
    try {
      const store = getReplies(); store.since ||= {}; store.messages ||= {};
      const log = readLog(); const contacts = getContacts();
      const first = new Map();
      for (const e of log) if (e.result === 'sent' && !first.has(norm(e.email))) first.set(norm(e.email), e);
      const sent = [...first.values()].map((e) => ({ email: norm(e.email), at: e.at, name: contacts.find((c) => norm(c.email) === norm(e.email))?.name || e.name || '' }));
      const emails = new Set(sent.map((s) => s.email));
      const domains = new Set(sent.map((s) => s.email.split('@')[1]).filter((d) => d && !FREE_MAIL.test(d)));
      // Mail from our own team (same domain as the sender) is never a firm's reply.
      const ownDomain = norm(cfg.sender).split('@')[1] || '';
      const ours = (from) => { const f = norm(from); return !!ownDomain && f.split('@')[1] === ownDomain && !emails.has(f); };
      const firstSendMs = Math.min(...sent.map((s) => new Date(s.at).getTime()).filter(Number.isFinite));
      const scan = await webmail.scanMail({ since: store.since, mayMatter: (row, mbox) => !store.messages[`${mbox}:${row.uid}`] && !ours(row.from) && rowMayMatter(row, emails, domains, cfg.invite.subject) });
      const lines = ourEmailLines();
      const sum = { looked: Object.values(scan.folders).reduce((n, f) => n + f.seen, 0), noThanks: 0, replied: 0, bounced: 0, other: 0 };
      const unreadable = {};
      const noThanks = getNoThanks();
      for (const p of scan.picked) {
        let msg = null;
        try { if (p.raw) msg = await readMessage(p.raw, lines); } catch {}
        if (!msg) { (unreadable[p.mbox] ||= []).push(p.uid); continue; } // tried again next time
        const hit = matchContact(msg, sent, { inviteSubject: cfg.invite.subject, greeting: GREETING });
        let kind; let c = { unsure: false, why: '' };
        if (msg.isBounce) kind = msg.delayed ? 'delayed' : hit ? 'bounced' : 'bounce-other';
        else if (!hit) kind = isReplySubject(msg.subject) && !ours(msg.from) && !(new Date(msg.date).getTime() < firstSendMs - 10 * 60000) ? 'unmatched' : 'other';
        else if (msg.isAuto) kind = 'auto-reply';
        else { c = classify(msg.text); kind = c.kind; }
        const rec = { mbox: p.mbox, uid: p.uid, date: msg.date, from: msg.from, fromName: msg.fromName, subject: msg.subject, kind,
          email: hit?.contact.email || null, name: hit?.contact.name || '', how: hit?.how || '', unsure: c.unsure, why: c.why,
          text: (msg.isBounce ? msg.reason : msg.text).slice(0, 800), checkedAt: myt() };
        store.messages[`${p.mbox}:${p.uid}`] = rec;
        if (kind === 'no-thanks' && !noThanks.some((n) => norm(n.email) === rec.email)) {
          noThanks.push({ email: rec.email, at: myt(), by: 'reply', from: rec.from });
          writeJson('no-thanks.json', noThanks);
        }
        if (LOGGED_KINDS.includes(kind)) {
          const words = rec.text.replace(/\s+/g, ' ').slice(0, 160) + (rec.text.length > 160 ? '…' : '');
          const detail = kind === 'bounced' ? `Bounced: ${words || 'no reason given'}`
            : kind === 'unmatched' ? `From ${rec.from}, not matched to a firm: "${words}"`
            : kind === 'no-thanks' ? `Labelled No thanks (${c.why}): "${words}"`
            : `${c.unsure ? c.why + ' ' : ''}"${words || '(no text)'}"`;
          appendLog({ result: 'reply', kind, email: rec.email || rec.from, name: rec.name, detail });
          if (kind === 'no-thanks') sum.noThanks++; else if (kind === 'bounced') sum.bounced++; else if (kind === 'replied') sum.replied++; else sum.other++;
        }
      }
      for (const [mbox, f] of Object.entries(scan.folders)) store.since[mbox] = unreadable[mbox]?.length ? Math.min(...unreadable[mbox]) - 1 : f.top;
      writeJson('replies.json', store);
      replyCheck = { running: false, at: myt(), atMs: Date.now(), summary: sum, error: null, trigger };
      return sum;
    } catch (e) {
      replyCheck = { ...replyCheck, running: false, at: myt(), atMs: Date.now(),
        error: /Timeout/i.test(e.message) ? 'The webmail took too long to respond. Replies will be checked again later.' : friendly(e.message) };
      throw e;
    }
  });
}
// Automatic check while the tool runs: never during a batch, and only with the webmail logged in.
const startedMs = Date.now();
function nextReplyCheckAt() {
  const every = Number(getSettings().checkRepliesEvery) || 0;
  if (!every) return null;
  return replyCheck.atMs ? replyCheck.atMs + every * 60000 : startedMs + 90 * 1000;
}
setInterval(async () => {
  const next = nextReplyCheckAt();
  if (!next || Date.now() < next || busy || batch.running || replyCheck.running) return;
  if ((await webmail.status()).webmail !== 'ready' || busy || batch.running) return;
  checkReplies('auto').catch(() => {});
}, 20 * 1000);

async function sendOne(c) {
  const why = blockerFor(c);
  if (why) throw new Error(why);
  return exclusive(`sending to ${c.email}`, async () => {
    try {
      // only a Sent copy newer than every one logged so far can confirm this send
      const afterUid = Math.max(0, ...readLog().map((x) => Number(x.sentUid) || 0));
      const r = await webmail.send(c, stemFor(c), { afterUid });
      appendLog({ result: 'sent', test: !!c.test, email: c.email, name: c.name, sentUid: r.sentUid, confirmed: r.confirmed, preview: r.preview, detail: r.note || (r.confirmed ? 'Copy found in Sent' : 'Sent, but no copy found in Sent yet; check Sent') });
      return r;
    } catch (e) {
      const detail = friendly(e.message);
      appendLog({ result: e.uncertain ? 'uncertain' : 'failed', email: c.email, name: c.name, detail, preview: e.preview || null });
      const err = new Error(detail); err.uncertain = e.uncertain; throw err;
    }
  });
}

async function runBatch(ids, gapMin, gapMax) {
  batch = { running: true, stop: false, total: ids.length, done: 0, sent: 0, current: null, nextAt: null, error: null, startedAt: myt() };
  try {
    for (let i = 0; i < ids.length; i++) {
      if (batch.stop) break;
      const c = getContacts().find((x) => x.id === ids[i]);
      batch.current = c?.email || null;
      try {
        await sendOne(c);
        batch.sent++;
      } catch (e) {
        batch.error = `${c?.email}: ${e.message}`;
        break; // stop the batch on the first problem
      } finally {
        batch.done++;
        batch.current = null;
      }
      if (i < ids.length - 1 && !batch.stop) {
        const wait = Math.round((gapMin + Math.random() * (gapMax - gapMin)) * 1000);
        batch.nextAt = Date.now() + wait;
        while (Date.now() < batch.nextAt && !batch.stop) await new Promise((r) => setTimeout(r, 500));
        batch.nextAt = null;
      }
    }
  } finally {
    batch.running = false;
    batch.stopped = batch.stop;
    batch.finishedAt = myt();
  }
}

// ---------- CSV import ----------
function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (ch !== '\r') f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.map((r) => r.map((c) => c.replace(/[​-‍﻿]/g, '').trim())).filter((r) => r.some(Boolean));
}
function importCsv(text, replace) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('Nothing to import.');
  const head = rows[0].map((h) => h.toLowerCase());
  const hasHeader = head.some((h) => /e-?mail/.test(h));
  const col = (...res) => { for (const re of res) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
  let iEmail, iName, iFooter, iNote, iTest = -1;
  if (hasHeader) {
    iEmail = col(/e-?mail/); iName = col(/greeting/, /firm/, /company/, /name/); iFooter = col(/footer/); iNote = col(/note/, /contact/); iTest = head.findIndex((h) => h === 'test');
  } else {
    iEmail = rows[0].findIndex((c) => c.includes('@')); iName = rows[0].findIndex((c, i) => i !== iEmail && c); iFooter = -1; iNote = -1;
  }
  if (iEmail < 0 || iName < 0) throw new Error('Need an email column and a firm-name column (header row like: firm,email).');
  const existing = replace ? [] : getContacts();
  const seen = new Set(existing.map((c) => norm(c.email)));
  const rankFrom = existing.filter((c) => !c.test).length + 1;
  const added = []; const skipped = [];
  for (const r of rows.slice(hasHeader ? 1 : 0)) {
    const email = (r[iEmail] || '').split(/[\s/;,]+/).find((x) => x.includes('@')) || '';
    const name = (r[iName] || '').trim();
    if (!EMAIL_RE.test(email)) { skipped.push(`${name || '?'}: no valid email`); continue; }
    if (seen.has(norm(email))) { skipped.push(`${email}: already in the list`); continue; }
    if (!name) { skipped.push(`${email}: no firm name`); continue; }
    seen.add(norm(email));
    const test = iTest >= 0 && /^(y|yes|true|1)$/i.test(r[iTest] || '');
    added.push({ id: crypto.randomUUID(), rank: test ? 'TEST' : String(rankFrom + added.filter((a) => !a.test).length), ...(test ? { test: true } : {}), name, firm: name, email, footer: iFooter >= 0 ? r[iFooter] || '' : '', note: iNote >= 0 ? r[iNote] || '' : '' });
  }
  writeJson('contacts.json', [...existing, ...added]);
  return { added: added.length, skipped };
}

// ---------- HTTP ----------
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok, bad) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 5e6) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } }); });
const okHost = (h) => h === `localhost:${cfg.port}` || h === `127.0.0.1:${cfg.port}`;

async function api(req, res, url) {
  const m = `${req.method} ${url.pathname}`;
  const body = req.method === 'POST' ? await readBody(req) : {};
  const find = (id) => getContacts().find((c) => c.id === id);

  if (m === 'GET /api/state') {
    const log = readLog(); const noThanks = getNoThanks(); const replies = replyIndex();
    return json(res, 200, {
      sender: cfg.sender, invite: cfg.invite.label || 'Tester invite', subject: cfg.invite.subject, greeting: cfg.invite.greeting, placeholder: cfg.invite.placeholder, footerLine: cfg.footerLine,
      webmail: await webmail.status(), busy, batch, lastDryRun, settings: getSettings(), replyCheck: { ...replyCheck, nextAt: nextReplyCheckAt() },
      sentToday: sentToday(log), today: mytDay(),
      contacts: getContacts().map((c) => ({ ...c, ...statusOf(c, log, noThanks, replies) })),
      log: log.slice(-40).reverse(),
    });
  }
  if (m === 'POST /api/open-webmail') {
    const how = await webmail.open(path.join(DIR, 'chrome-profile'), (exe, args) => spawn(exe, args, { detached: true, stdio: 'ignore' }).unref());
    return json(res, 200, { how });
  }
  if (batch.running && /^POST \/api\/(send|dry-run|batch\/start|import|check-replies)$/.test(m)) return json(res, 409, { error: 'A batch is running. Stop it first.' });

  if (m === 'POST /api/dry-run') {
    const c = find(body.id); if (!c) return json(res, 404, { error: 'Contact not found.' });
    const r = await exclusive(`checking the email for ${c.email}`, () => webmail.dryRun(c, stemFor(c)));
    lastDryRun = { email: c.email, name: c.name, at: myt(), ...r };
    appendLog({ result: 'dry-run', email: c.email, name: c.name, detail: r.problems.length ? 'Problems: ' + r.problems.join('; ') : 'All checks passed (not sent)', preview: r.preview });
    return json(res, 200, lastDryRun);
  }
  if (m === 'POST /api/send') {
    const c = find(body.id);
    const r = await sendOne(c);
    return json(res, 200, { email: c.email, ...r });
  }
  if (m === 'POST /api/check-replies') return json(res, 200, await checkReplies('button'));
  if (m === 'POST /api/batch/start') {
    if (busy) return json(res, 409, { error: `Busy: ${busy}. Try again in a moment.` });
    const s = getSettings();
    const count = Math.max(1, Math.min(Number(body.count) || s.batchSize, 100));
    const gapMin = Math.max(30, Number(body.gapMin) || s.gapMin); const gapMax = Math.max(gapMin, Number(body.gapMax) || s.gapMax);
    writeJson('settings.json', { ...readJson('settings.json', {}), batchSize: count, gapMin, gapMax });
    const log = readLog();
    const room = s.dailyCap - sentToday(log);
    if (room <= 0) return json(res, 400, { error: `Today's limit of ${s.dailyCap} emails is reached.` });
    const replies = replyIndex();
    const ids = getContacts().filter((c) => !c.test && !blockerFor(c, log, replies)).slice(0, Math.min(count, room)).map((c) => c.id);
    if (!ids.length) return json(res, 400, { error: 'No firms are ready to send.' });
    if (body.expect && JSON.stringify(body.expect) !== JSON.stringify(ids)) return json(res, 409, { error: 'The list changed since you confirmed. Press Start again.' });
    if (!body.expect) return json(res, 200, { confirm: ids, emails: ids.map((id) => find(id).email) });
    runBatch(ids, gapMin, gapMax);
    return json(res, 200, { started: ids.length });
  }
  if (m === 'POST /api/batch/stop') { batch.stop = true; return json(res, 200, { stopping: true }); }
  if (m === 'POST /api/import') return json(res, 200, importCsv(String(body.csv || ''), !!body.replace));
  if (m === 'POST /api/contact/add') {
    // One firm typed in by hand, e.g. another address for a firm whose first one bounced.
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const email = String(body.email || '').trim(); const e = norm(email);
    if (!name || /[[\]]/.test(name)) return json(res, 400, { error: 'Type the firm name used in the greeting (no brackets).' });
    if (!EMAIL_RE.test(email)) return json(res, 400, { error: `"${email}" is not a valid email address.` });
    const all = getContacts(); const log = readLog(); const nt = getNoThanks(); const rp = replyIndex();
    const dupe = all.find((c) => norm(c.email) === e);
    if (dupe) return json(res, 400, { error: `${email} is already on the list, as ${dupe.name}.` });
    if (nt.some((n) => norm(n.email) === e)) return json(res, 400, { error: `${email} said "no thanks" before, so it can't be added.` });
    const dom = e.split('@')[1];
    const sameCo = FREE_MAIL.test(dom) ? [] : all.filter((c) => !c.test && norm(c.email).split('@')[1] === dom)
      .map((c) => ({ name: c.name, email: c.email, status: statusOf(c, log, nt, rp).status }));
    const out = sameCo.find((c) => c.status === 'no-thanks');
    if (out) return json(res, 400, { error: `${out.name} (${out.email}) said "no thanks", so no one else at ${dom} can be added.` });
    if (sameCo.length && !body.sameCompanyOk) return json(res, 409, { sameCompany: sameCo });
    const nums = all.map((c) => Number(c.rank)).filter((n) => Number.isInteger(n) && n > 0);
    const c = { id: crypto.randomUUID(), rank: String(nums.length ? Math.max(...nums) + 1 : all.filter((x) => !x.test).length + 1),
      name, firm: name, email, footer: String(body.footer || '').trim(), note: String(body.note || '').trim() };
    writeJson('contacts.json', [...all, c]);
    appendLog({ result: 'added', email, name, detail: 'Added by hand' + (sameCo.length ? `; same company as ${sameCo.map((x) => `${x.name} (${x.status})`).join(', ')}` : '') });
    return json(res, 200, c);
  }
  if (m === 'POST /api/contact/update') {
    const all = getContacts(); const c = all.find((x) => x.id === body.id); if (!c) return json(res, 404, { error: 'Contact not found.' });
    if (typeof body.name === 'string') { const n = body.name.trim(); if (!n || /[[\]]/.test(n)) return json(res, 400, { error: 'Greeting name cannot be empty or contain brackets.' }); c.name = n; }
    if (typeof body.footer === 'string') c.footer = body.footer.trim();
    writeJson('contacts.json', all); return json(res, 200, c);
  }
  if (m === 'POST /api/contact/delete') { writeJson('contacts.json', getContacts().filter((c) => c.id !== body.id)); return json(res, 200, {}); }
  if (m === 'POST /api/no-thanks') {
    const e = norm(body.email); let list = getNoThanks().filter((n) => norm(n.email) !== e);
    if (body.on) list.push({ email: e, at: myt() });
    writeJson('no-thanks.json', list); appendLog({ result: body.on ? 'no-thanks' : 'no-thanks-cleared', email: e }); return json(res, 200, {});
  }
  if (m === 'POST /api/clear-uncertain') { appendLog({ result: 'cleared', email: norm(body.email), detail: 'Marked NOT sent after checking the Sent folder' }); return json(res, 200, {}); }
  if (m === 'POST /api/mark-sent') { appendLog({ result: 'sent', email: norm(body.email), confirmed: true, detail: 'Marked sent by hand after checking the Sent folder' }); return json(res, 200, {}); }
  if (m === 'POST /api/settings') {
    const cur = readJson('settings.json', {});
    if (body.dailyCap !== undefined) cur.dailyCap = Math.max(1, Math.min(Number(body.dailyCap) || cfg.defaults.dailyCap, 200));
    if (body.checkRepliesEvery !== undefined) cur.checkRepliesEvery = [0, 15, 30, 60].includes(Number(body.checkRepliesEvery)) ? Number(body.checkRepliesEvery) : 30;
    writeJson('settings.json', cur); return json(res, 200, getSettings());
  }
  return json(res, 404, { error: 'Unknown request.' });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!okHost(req.headers.host)) { res.writeHead(403); return res.end('Forbidden'); }
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(DIR, 'index.html'), 'utf8').replace('__TOKEN__', TOKEN));
    }
    if (url.pathname.startsWith('/preview/')) {
      if (url.searchParams.get('t') !== TOKEN) { res.writeHead(403); return res.end(); }
      const name = path.basename(url.pathname);
      const f = path.join(PREVIEWS, name);
      if (!/^[\w.-]+\.html$/.test(name) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      // the saved email is shown with no scripts and no outside loads
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox allow-popups allow-popups-to-escape-sandbox" });
      return fs.createReadStream(f).pipe(res);
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.headers['x-token'] !== TOKEN) return json(res, 403, { error: 'Reload the page.' });
      return await api(req, res, url);
    }
    res.writeHead(404); res.end();
  } catch (e) {
    json(res, 500, { error: friendly(e.message) });
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`Already running on port ${cfg.port}; opening it.`); openPage(); setTimeout(() => process.exit(0), 500); return; }
  console.error(e); process.exit(1);
});
server.listen(cfg.port, '127.0.0.1', () => { console.log(`Tester invite sender on http://localhost:${cfg.port}/ (this PC only). Keep this window open while sending.`); openPage(); });
