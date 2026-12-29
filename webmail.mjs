// Drives the Roundcube webmail tab in the Chrome window started with --remote-debugging-port.
// Connects only for the length of one operation, then disconnects (Chrome and the tab stay open).
import fs from 'node:fs';
import { chromium } from 'playwright-core';

export function makeWebmail(cfg, previewsDir) {
  const greetingFor = (name) => (cfg.invite.greeting || 'Hi {name} team,').split('{name}').join(name);
  const cdp = `http://127.0.0.1:${cfg.cdpPort}`;
  const needPicture = cfg.invite.requirePicture !== false;
  const inviteLinks = cfg.invite.links || {};
  const addresses = (v) => String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const replyTo = addresses((cfg.invite.replyTo || []).join(',')); // who gets a firm's reply (empty = the sender, as before)

  /** Cheap status from Chrome's own tab list: no Playwright connection, no navigation. */
  async function status() {
    try {
      const r = await fetch(`${cdp}/json/list`, { signal: AbortSignal.timeout(1500) });
      const tabs = (await r.json()).filter((t) => t.type === 'page');
      const host = new URL(cfg.webmailUrl).host;
      const rc = tabs.find((t) => t.url.includes('/3rdparty/roundcube/') && !t.url.includes('_task=login'));
      if (rc) return { chrome: true, webmail: 'ready', title: rc.title };
      return { chrome: true, webmail: tabs.some((t) => t.url.includes(host)) ? 'login' : 'closed' };
    } catch {
      return { chrome: false, webmail: 'closed' };
    }
  }

  async function withPage(fn) {
    let browser;
    try {
      browser = await chromium.connectOverCDP(cdp, { timeout: 8000 });
    } catch {
      throw new Error('Chrome is not open. Press "Open webmail", log in, then try again.');
    }
    try {
      const pages = browser.contexts().flatMap((c) => c.pages());
      let page = pages.find((p) => p.url().includes('/3rdparty/roundcube/'));
      // A short internet drop leaves the webmail tab on Chrome's error page; reloading it retries the webmail.
      const errorTab = !page && pages.find((p) => p.url().startsWith('chrome-error://'));
      if (errorTab) {
        await errorTab.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        if (errorTab.url().includes('/3rdparty/roundcube/')) page = errorTab;
        else if (errorTab.url().startsWith('chrome-error://')) throw new Error('This PC cannot reach the webmail right now (the internet may be down). Nothing was sent. Check the internet, then try again.');
      }
      if (!page) throw new Error('The webmail is not logged in. Press "Open webmail", log in, then try again.');
      const onDialog = (d) => d.accept().catch(() => {}); // e.g. "leave this page?" when discarding a dry run
      page.on('dialog', onDialog);
      try {
        return await fn(page);
      } finally {
        page.off('dialog', onDialog);
      }
    } finally {
      await browser.close().catch(() => {}); // disconnects only
    }
  }

  // The webmail's own address, remembered so a retry still works from Chrome's error page.
  let lastBase = null;
  const base = (page) => {
    const u = page.url().split('?')[0];
    if (u.includes('/3rdparty/roundcube/')) lastBase = u;
    return lastBase || u;
  };
  // Navigations wait for the HTML only; each step then waits (on a timer, not on Chrome drawing frames)
  // for exactly what it needs. This keeps working when the window is minimized, covered or the screen is off.
  const NAV = { waitUntil: 'domcontentloaded' };

  // Waits by asking the page from here every 300 ms, not with a timer inside the page: Chrome slows a hidden
  // page's own timers (to once a minute after a while), but answers these questions straight away.
  async function waitFor(page, fn, arg, { timeout = 30000 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      // a page that is mid-navigation (or stuck) just gets asked again; a closed page or connection ends the wait
      const ask = page.evaluate(fn, arg).catch((e) => { if (/has been closed|Target closed|disconnected/i.test(e.message)) throw e; return null; });
      ask.catch(() => {}); // if the 5 s timer wins, a late "closed" must not crash the server
      const v = await Promise.race([ask, new Promise((r) => setTimeout(() => r(null), 5000))]);
      if (v) return v;
      if (Date.now() >= end) throw new Error(`Timeout ${timeout}ms exceeded while waiting for the webmail page.`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  async function assertLoggedIn(page) {
    const loginForm = await page.locator('#rcmloginuser, input#user, input[name=user]').count();
    if (!page.url().includes('/3rdparty/roundcube/') || page.url().includes('_task=login') || loginForm) {
      throw new Error('The webmail session has ended. Log in again in the Chrome window, then try again.');
    }
  }

  // The invite's message number differs in every mailbox, so it is found by its exact subject
  // (newest match wins) and remembered until it stops matching.
  let inviteUid = cfg.invite.uid || null;

  async function findInviteUid(page) {
    const { mailbox, subject } = cfg.invite;
    for (let p = 1; p <= 20; p++) {
      await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(mailbox)}&_page=${p}`, NAV);
      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      await assertLoggedIn(page);
      await waitFor(page, () => !!document.querySelector('#messagelist tbody tr') || window.rcmail?.env?.messagecount === 0, null, { timeout: 15000 }).catch(() => {});
      const found = await page.evaluate((subj) => {
        const uids = [];
        for (const tr of document.querySelectorAll('#messagelist tbody tr')) {
          const a = tr.querySelector('span.subject a, td.subject a[href*="_uid="]');
          if (!a || a.textContent.replace(/\s+/g, ' ').trim() !== subj) continue;
          const m = (a.getAttribute('href') || '').match(/_uid=(\d+)/);
          let uid = m ? Number(m[1]) : 0;
          if (!uid) { try { uid = Number(atob(tr.id.replace('rcmrow', '').replace(/-/g, '+').replace(/_/g, '/'))); } catch { /* ignore */ } }
          if (uid) uids.push(uid);
        }
        return { uids, pages: window.rcmail?.env?.pagecount || 1 };
      }, subject);
      if (found.uids.length) return Math.max(...found.uids);
      if (p >= found.pages) break;
    }
    await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(mailbox)}&_page=1`, NAV).catch(() => {});
    return null;
  }

  async function showInvite(page, uid) {
    await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(cfg.invite.mailbox)}&_uid=${uid}&_action=show`, NAV);
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await assertLoggedIn(page);
    return (await page.locator('h2.subject, .subject').first().innerText().catch(() => '')).trim().includes(cfg.invite.subject);
  }

  async function openInvite(page) {
    if (inviteUid && (await showInvite(page, inviteUid))) return;
    inviteUid = await findInviteUid(page);
    if (!inviteUid || !(await showInvite(page, inviteUid))) {
      inviteUid = null;
      throw new Error(`No email with the subject "${cfg.invite.subject}" was found in ${cfg.invite.mailbox}. Check invite.subject in config.json matches the invite in this mailbox exactly.`);
    }
  }

  /** Opening the invite or the compose window happens before anything can be sent, so a slow
   *  webmail page load there is retried once after 5 s instead of stopping a batch. */
  async function retryOnTimeout(fn) {
    try {
      return await fn();
    } catch (e) {
      // a slow page or a short internet drop: nothing has been sent yet, so wait and try once more
      if (!/timeout|net::ERR_/i.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, /net::ERR_/.test(e.message) ? 10000 : 5000));
      return fn();
    }
  }

  async function editAsNew(page) {
    // Roundcube's own "More > Edit as new" item, clicked inside the page: no mouse, no scrolling.
    await waitFor(page, () => [...document.querySelectorAll('a')].some((a) => /^\s*edit as new\s*$/i.test(a.textContent) && /\bactive\b/.test(a.className)), null, { timeout: 30000 });
    await page.evaluate(() => [...document.querySelectorAll('a')].find((a) => /^\s*edit as new\s*$/i.test(a.textContent) && /\bactive\b/.test(a.className)).click());
    await page.waitForURL(/_action=compose/, { timeout: 30000, waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.tinymce?.get('composebody')?.initialized, null, { timeout: 30000 })
      .catch(() => { throw new Error('The compose window did not finish loading its editor (timeout). Nothing was sent.'); });
  }

  async function fill(page, contact) {
    // "Edit as new" keeps the invite's original To (the sender's own mailbox): remove every box first
    // Everything here runs inside the page (no mouse), so it works while the window is not drawn.
    for (let i = 0; i < 10; i++) {
      const left = await page.evaluate(() => {
        const li = document.querySelector('#compose_to li.recipient');
        if (li) [...li.querySelectorAll('a, button')].pop()?.click();
        return document.querySelectorAll('#compose_to li.recipient').length;
      });
      if (!left) break;
      await page.waitForTimeout(250);
    }
    if ((await page.evaluate(() => document.querySelector('#_to')?.value || '')).trim()) throw new Error('Could not clear the To field.');
    const to = await page.evaluate(async (email) => {
      const inp = document.querySelector('#compose_to .recipient-input input') || document.querySelector('#compose_to input[type=text]');
      inp.focus();
      inp.value = email + ', ';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
      return document.querySelector('#_to')?.value || '';
    }, contact.email);
    if (!to.toLowerCase().includes(contact.email.toLowerCase())) {
      // fallback: type it and a comma, keyboard only
      const toInput = page.locator('#compose_to .recipient-input input').first();
      await toInput.fill(contact.email);
      await toInput.press(',');
      await page.waitForTimeout(400);
    }

    await page.evaluate(([ph, name, footerLine, footer]) => {
      const ed = window.tinymce.get('composebody');
      const walker = ed.getDoc().createTreeWalker(ed.getBody(), NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const t = walker.currentNode;
        if (t.nodeValue.includes(ph)) t.nodeValue = t.nodeValue.split(ph).join(name);
        if (footer && t.nodeValue.includes(footerLine)) t.nodeValue = t.nodeValue.split(footerLine).join(footer);
      }
      ed.setDirty(true);
    }, [cfg.invite.placeholder, contact.name, cfg.footerLine, contact.footer || '']);

    // "Edit as new" cuts a mailto link down to its address (subject and body are lost), so links named in
    // invite.links (link text -> address) are put back in full.
    await page.evaluate((links) => {
      const ed = window.tinymce.get('composebody');
      for (const a of ed.getBody().querySelectorAll('a')) {
        const href = links[a.textContent.replace(/\s+/g, ' ').trim()];
        if (href) { a.setAttribute('href', href); a.setAttribute('data-mce-href', href); }
      }
    }, inviteLinks);

    await page.evaluate((v) => { const sel = document.querySelector('select[name=_priority]'); sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); }, cfg.priority);

    // Reply-To, when invite.replyTo names addresses. A missing field is caught by problemsWith before anything is sent.
    if (replyTo.length) await page.evaluate((v) => { const f = document.querySelector('[name=_replyto]'); if (f) f.value = v; }, replyTo.join(', '));
  }

  async function readCompose(page) {
    // The editor's picture loads after the page itself (and slowly after an internet drop): give it time,
    // and reload a broken one once, before counting it.
    const settled = (needLoaded) => waitFor(page, (needLoaded) => {
      const imgs = [...(window.tinymce?.get('composebody')?.getBody()?.querySelectorAll('img') || [])];
      return imgs.length > 0 && imgs.every((i) => i.complete && (!needLoaded || i.naturalWidth > 0));
    }, needLoaded, { timeout: 15000 }).catch(() => {});
    // a plain invite (invite.requirePicture: false in config.json) has no picture to wait for
    const hasPicture = await page.evaluate(() => !!window.tinymce?.get('composebody')?.getBody()?.querySelector('img'));
    if (needPicture || hasPicture) await settled(false);
    const broken = await page.evaluate(() => {
      const bad = [...(window.tinymce?.get('composebody')?.getBody()?.querySelectorAll('img') || [])].filter((i) => i.complete && i.naturalWidth === 0);
      for (const i of bad) i.src = i.getAttribute('src');
      return bad.length;
    });
    if (broken) await settled(true);
    return page.evaluate(() => {
      const ed = window.tinymce?.get('composebody');
      const sel = document.querySelector('#_from');
      const pr = document.querySelector('select[name=_priority]');
      return {
        from: sel ? sel.options[sel.selectedIndex].text : '',
        to: document.querySelector('#_to')?.value || '',
        cc: document.querySelector('#_cc')?.value || '',
        bcc: document.querySelector('#_bcc')?.value || '',
        replyTo: document.querySelector('[name=_replyto]')?.value || '',
        subject: document.querySelector('input[name=_subject]')?.value || '',
        priority: pr ? pr.value : '',
        priorityLabel: pr ? pr.options[pr.selectedIndex].text : '',
        text: ed ? ed.getBody().innerText.replace(/\s+/g, ' ') : '',
        links: ed ? [...new DOMParser().parseFromString(ed.getContent(), 'text/html').querySelectorAll('a')].map((a) => [a.textContent.replace(/\s+/g, ' ').trim(), a.getAttribute('href')]) : [],
        imgs: ed ? [...ed.getBody().querySelectorAll('img')].filter((i) => i.naturalWidth > 0).length : 0,
      };
    });
  }

  /** Every reason this compose must not be sent. Empty array = safe. */
  function problemsWith(s, contact) {
    const p = [];
    const to = s.to.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (to.length !== 1 || to[0] !== contact.email.toLowerCase()) p.push(`To is "${s.to}" instead of only ${contact.email}`);
    if (s.cc.trim() || s.bcc.trim()) p.push('Cc or Bcc is not empty');
    if (replyTo.length && addresses(s.replyTo).sort().join() !== [...replyTo].sort().join()) p.push(`Reply-To is "${s.replyTo}" instead of ${replyTo.join(', ')}`);
    if (!s.from.toLowerCase().includes(cfg.sender.toLowerCase())) p.push(`From is "${s.from}" instead of ${cfg.sender}`);
    if (s.subject !== cfg.invite.subject) p.push(`Subject is "${s.subject}"`);
    if (s.priority !== cfg.priority) p.push(`Priority is ${s.priorityLabel}`);
    if (s.text.includes(cfg.invite.placeholder) || /\[[^\]]*name\]/i.test(s.text)) p.push(`A ${cfg.invite.placeholder} placeholder is still in the email`);
    const greeting = greetingFor(contact.name);
    if (!s.text.includes(greeting.replace(/\s+/g, ' '))) p.push(`Greeting is not "${greeting}"`);
    if (contact.footer && !s.text.includes(contact.footer.replace(/\s+/g, ' '))) p.push('Custom footer line is missing');
    if (needPicture && s.imgs < 1) p.push('The header picture is missing');
    for (const [text, href] of Object.entries(inviteLinks)) {
      if (!s.links.some(([t, h]) => t === text && h === href)) p.push(`The "${text}" link is missing or wrong`);
    }
    return p;
  }

  /** Saves the email exactly as built in the editor (picture inlined) to <previewsDir>/<stem>.html. */
  async function savePreview(page, stem) {
    const html = await page.evaluate(async () => {
      const ed = window.tinymce.get('composebody');
      const doc = new DOMParser().parseFromString(ed.getContent(), 'text/html');
      for (const img of doc.querySelectorAll('img')) {
        try {
          const blob = await (await fetch(img.getAttribute('src'), { credentials: 'include' })).blob();
          img.setAttribute('src', await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); }));
        } catch { /* leave as is */ }
      }
      for (const a of doc.querySelectorAll('a')) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
      return '<!DOCTYPE html>' + doc.documentElement.outerHTML;
    });
    const name = `${stem}.html`;
    fs.writeFileSync(`${previewsDir}/${name}`, html);
    return name;
  }

  async function backToInbox(page) {
    await page.goto(`${base(page)}?_task=mail&_mbox=INBOX&_page=1`, NAV).catch(() => {});
  }

  /** Builds the email for this contact, checks it, saves a preview, then discards it. Sends nothing. */
  async function dryRun(contact, stem) {
    return withPage(async (page) => {
      await retryOnTimeout(async () => { await openInvite(page); await editAsNew(page); });
      await fill(page, contact);
      const s = await readCompose(page);
      const problems = problemsWith(s, contact);
      const preview = await savePreview(page, stem);
      await backToInbox(page);
      return { compose: { from: s.from, to: s.to, subject: s.subject, priority: s.priorityLabel }, problems, preview };
    });
  }

  /** Builds, checks and sends. Throws (sending nothing) if any check fails. */
  async function send(contact, stem, { afterUid = 0 } = {}) {
    return withPage(async (page) => {
      await retryOnTimeout(async () => { await openInvite(page); await editAsNew(page); });
      await fill(page, contact);
      const s = await readCompose(page);
      const problems = problemsWith(s, contact);
      const preview = await savePreview(page, stem);
      if (problems.length) {
        await backToInbox(page);
        const e = new Error('Not sent: ' + problems.join('; '));
        e.preview = preview;
        throw e;
      }
      // The webmail's own answer to the send request decides; the on-screen message is only a backup.
      const answer = page.waitForResponse((r) => r.request().method() === 'POST' && /_action=send\b/.test(r.url() + '&' + (r.request().postData() || '')), { timeout: 90000 })
        .then(async (r) => ({ status: r.status(), body: await r.text().catch(() => '') }))
        .catch(() => null);
      const toast = waitFor(page, () => {
        const ok = document.querySelector('#messagestack .confirmation');
        const bad = document.querySelector('#messagestack .error');
        return ok ? 'ok' : bad ? 'error: ' + bad.textContent.trim() : null;
      }, null, { timeout: 90000 }).catch(() => null);
      const clicked = await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button.send, a.send')].find((x) => /command\('send'/.test(x.getAttribute('onclick') || ''));
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!clicked) {
        await backToInbox(page);
        const e = new Error('Not sent: the Send button was not found in the compose window.');
        e.preview = preview;
        throw e;
      }
      let outcome = null;
      const r = await answer;
      if (r?.body && /sent_successfully/.test(r.body)) outcome = 'ok';
      else if (r?.body) {
        const m = r.body.match(/display_message\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"error"/);
        if (m) { try { outcome = 'error: ' + JSON.parse('"' + m[1] + '"'); } catch { outcome = 'error: ' + m[1]; } }
      }
      // No readable answer: fall back to the on-screen message. Without the server's own answer an on-screen
      // error may just be a dropped connection after the email went out, so it counts as uncertain (never "failed").
      let shown = null;
      if (!outcome) {
        const seen = await Promise.race([toast, new Promise((res) => setTimeout(() => res(null), 8000))]);
        if (seen === 'ok') outcome = 'ok';
        else if (seen && r) outcome = seen;
        else { outcome = 'timeout'; shown = seen ? seen.slice(7) : null; }
      }
      // After the Send click, the Sent folder decides. Never throws: a copy newer than afterUid addressed to
      // this contact, or null (none yet, or the folder could not be read).
      const sentCopy = async () => {
        try {
          await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(cfg.sentMailbox)}&_page=1`, NAV);
          await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
          await waitFor(page, () => !!document.querySelector('#messagelist tbody tr') || window.rcmail?.env?.messagecount === 0, null, { timeout: 15000 }).catch(() => {});
          const rows = await page.$$eval('#messagelist tbody tr', (trs) => trs.map((r) => {
            const b64 = r.id.replace('rcmrow', '').replace(/-/g, '+').replace(/_/g, '/');
            let uid = 0; try { uid = Number(atob(b64)); } catch {}
            return { uid, text: r.innerText.replace(/\s+/g, ' ').trim() };
          }));
          const mine = rows.filter((r) => r.uid > afterUid && r.text.toLowerCase().includes(contact.email.toLowerCase()));
          return mine.sort((x, y) => y.uid - x.uid)[0] || null;
        } catch { return null; }
      };
      const compose = { from: s.from, to: s.to, subject: s.subject, priority: s.priorityLabel };
      if (outcome !== 'ok') {
        // An error after Send is NOT proof that nothing went out: on 12-14 the webmail answered "An internal
        // error occurred" for an email it had sent and saved. So look in Sent (twice, the copy can be late):
        // there = sent; not there = uncertain. Never "failed", which would make it sendable again.
        const said = outcome === 'timeout' ? (shown || 'no answer') : outcome.slice(7);
        let copy = await sentCopy();
        if (!copy) { await page.waitForTimeout(10000); copy = await sentCopy(); }
        await backToInbox(page);
        if (copy) return { compose, preview, sentUid: copy.uid, confirmed: true, note: `The webmail showed "${said}" after Send, but the email is in the Sent folder` };
        const e = new Error(`The webmail showed "${said}" after Send and no copy is in the Sent folder yet. It may still have gone out: check Sent, then press "It was sent" or "It wasn't sent".`);
        e.preview = preview;
        e.uncertain = true;
        throw e;
      }
      // The email is sent. From here on nothing may throw: a slow Sent check must never turn a sent
      // email into a "failed" one (that would make it sendable again).
      await page.waitForTimeout(1500);
      const copy = await sentCopy();
      await backToInbox(page);
      return { compose, preview, sentUid: copy?.uid ?? null, confirmed: !!copy };
    });
  }

  // ---------- replies ----------
  /** One page of a folder's message list: uid, sender address, subject (newest first). */
  async function listPage(page, mbox, pg) {
    for (let attempt = 0; ; attempt++) {
      try {
        await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(mbox)}&_page=${pg}`, NAV);
        await assertLoggedIn(page);
        await waitFor(page, () => !!document.querySelector('#messagelist tbody tr') || window.rcmail?.env?.messagecount === 0, null, { timeout: 20000 });
        await page.waitForTimeout(400);
        const rows = await page.$$eval('#messagelist tbody tr', (trs) => trs.map((r) => {
          let uid = 0; try { uid = Number(atob(r.id.replace('rcmrow', '').replace(/-/g, '+').replace(/_/g, '/'))); } catch {}
          const adr = r.querySelector('.fromto [title], .adr [title]');
          const who = (adr?.textContent || r.querySelector('.fromto')?.textContent || '').trim();
          return { uid, from: (adr?.getAttribute('title') || (who.includes('@') ? who : '')).toLowerCase(), fromName: who,
            subject: (r.querySelector('.subject a')?.textContent || '').replace(/\s+/g, ' ').trim() };
        }));
        const pages = await page.evaluate(() => window.rcmail?.env?.pagecount || 1);
        return { rows: rows.filter((r) => r.uid), pages };
      } catch (e) {
        if (attempt >= 2 || /logged in|session has ended/i.test(e.message)) throw e;
        await page.waitForTimeout(2000); // the list sometimes reloads itself while it is being read
      }
    }
  }
  /** The raw email, as the webmail's "view source" gives it. Does not mark it as read. */
  async function rawSource(page, mbox, uid) {
    try {
      const b64 = await page.evaluate(async ({ mbox, uid }) => {
        const r = await fetch(`?_task=mail&_uid=${uid}&_mbox=${encodeURIComponent(mbox)}&_action=viewsource`, { credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const buf = new Uint8Array(await r.arrayBuffer());
        let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        return btoa(s);
      }, { mbox, uid });
      return Buffer.from(b64, 'base64');
    } catch { return null; }
  }
  /** Lists mail newer than since[folder] in the Inbox and the spam folder, and downloads the ones
   *  mayMatter(row, folder) picks. Reads only: nothing is opened, moved or marked as read. */
  async function scanMail({ since = {}, maxPages = 6, mayMatter }) {
    return withPage(async (page) => {
      await page.goto(`${base(page)}?_task=mail&_mbox=INBOX&_page=1`, NAV);
      await assertLoggedIn(page);
      const boxes = await waitFor(page, () => window.rcmail?.env?.mailboxes && Object.keys(window.rcmail.env.mailboxes), null, { timeout: 20000 });
      const folders = ['INBOX', ...boxes.filter((m) => /junk|spam/i.test(m))];
      const out = { folders: {}, picked: [] };
      for (const mbox of folders) {
        const floor = Number(since[mbox]) || 0;
        let top = floor; let seen = 0; const uids = new Set();
        for (let pg = 1, pages = 1; pg <= Math.min(maxPages, pages); pg++) {
          const r = await listPage(page, mbox, pg);
          pages = r.pages;
          const fresh = r.rows.filter((x) => x.uid > floor && !uids.has(x.uid));
          for (const x of fresh) { uids.add(x.uid); top = Math.max(top, x.uid); if (mayMatter(x, mbox)) out.picked.push({ mbox, ...x }); }
          seen += fresh.length;
          if (!fresh.length || fresh.length < r.rows.length) break; // reached mail checked last time
        }
        out.folders[mbox] = { top, seen };
      }
      for (const p of out.picked) p.raw = await rawSource(page, p.mbox, p.uid);
      await backToInbox(page);
      return out;
    });
  }

  /** Opens the webmail: starts Chrome (own profile) if it is not running, else opens a tab. */
  async function open(chromeProfileDir, spawnFn) {
    const st = await status();
    if (!st.chrome) {
      spawnFn(cfg.chrome, [`--remote-debugging-port=${cfg.cdpPort}`, `--user-data-dir=${chromeProfileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-size=1400,950', cfg.webmailUrl]);
      return 'started';
    }
    if (st.webmail === 'closed') {
      await fetch(`${cdp}/json/new?${encodeURI(cfg.webmailUrl)}`, { method: 'PUT' });
      return 'tab';
    }
    return 'already-open';
  }

  return { status, dryRun, send, open, scanMail };
}
