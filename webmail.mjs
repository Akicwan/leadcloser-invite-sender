// Drives the Roundcube webmail tab in the Chrome window started with --remote-debugging-port.
// Connects only for the length of one operation, then disconnects (Chrome and the tab stay open).
import fs from 'node:fs';
import { chromium } from 'playwright-core';

export function makeWebmail(cfg, previewsDir) {
  const greetingFor = (name) => (cfg.invite.greeting || 'Hi {name} team,').split('{name}').join(name);
  const cdp = `http://127.0.0.1:${cfg.cdpPort}`;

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
      const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('/3rdparty/roundcube/'));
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

  const base = (page) => page.url().split('?')[0];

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
      await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(mailbox)}&_page=${p}`);
      await page.waitForLoadState('networkidle');
      await assertLoggedIn(page);
      await page.waitForFunction(() => document.querySelector('#messagelist tbody tr') || window.rcmail?.env?.messagecount === 0, null, { timeout: 15000 }).catch(() => {});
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
    await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(mailbox)}&_page=1`).catch(() => {});
    return null;
  }

  async function showInvite(page, uid) {
    await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(cfg.invite.mailbox)}&_uid=${uid}&_action=show`);
    await page.waitForLoadState('networkidle');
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
      if (!/timeout/i.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 5000));
      return fn();
    }
  }

  async function editAsNew(page) {
    await page.getByRole('button', { name: 'More' }).or(page.locator('a.more:visible')).first().click();
    await page.getByRole('menuitem', { name: 'Edit as new' }).or(page.locator('a:visible', { hasText: 'Edit as new' })).first().click();
    await page.waitForURL(/_action=compose/, { timeout: 30000 });
    await page.waitForFunction(() => window.tinymce?.get('composebody')?.initialized, null, { timeout: 30000 })
      .catch(() => { throw new Error('The compose window opened without the HTML editor; the picture would be lost.'); });
  }

  async function fill(page, contact) {
    // "Edit as new" keeps the invite's original To (the sender's own mailbox): remove every box first
    const boxes = page.locator('#compose_to li.recipient');
    for (let i = 0; i < 10 && (await boxes.count()) > 0; i++) {
      await boxes.first().locator('a, button').last().click();
      await page.waitForTimeout(250);
    }
    if ((await page.inputValue('#_to')).trim()) throw new Error('Could not clear the To field.');
    const toInput = page.locator('#compose_to input:visible, .recipient-input input:visible').first();
    await toInput.click();
    await toInput.fill(contact.email);
    await toInput.press(',');
    await page.waitForTimeout(400);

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

    await page.selectOption('select[name=_priority]', cfg.priority);
  }

  async function readCompose(page) {
    return page.evaluate(() => {
      const ed = window.tinymce?.get('composebody');
      const sel = document.querySelector('#_from');
      const pr = document.querySelector('select[name=_priority]');
      return {
        from: sel ? sel.options[sel.selectedIndex].text : '',
        to: document.querySelector('#_to')?.value || '',
        cc: document.querySelector('#_cc')?.value || '',
        bcc: document.querySelector('#_bcc')?.value || '',
        subject: document.querySelector('input[name=_subject]')?.value || '',
        priority: pr ? pr.value : '',
        priorityLabel: pr ? pr.options[pr.selectedIndex].text : '',
        text: ed ? ed.getBody().innerText.replace(/\s+/g, ' ') : '',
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
    if (!s.from.toLowerCase().includes(cfg.sender.toLowerCase())) p.push(`From is "${s.from}" instead of ${cfg.sender}`);
    if (s.subject !== cfg.invite.subject) p.push(`Subject is "${s.subject}"`);
    if (s.priority !== cfg.priority) p.push(`Priority is ${s.priorityLabel}`);
    if (s.text.includes(cfg.invite.placeholder) || /\[[^\]]*name\]/i.test(s.text)) p.push(`A ${cfg.invite.placeholder} placeholder is still in the email`);
    const greeting = greetingFor(contact.name);
    if (!s.text.includes(greeting.replace(/\s+/g, ' '))) p.push(`Greeting is not "${greeting}"`);
    if (contact.footer && !s.text.includes(contact.footer.replace(/\s+/g, ' '))) p.push('Custom footer line is missing');
    if (s.imgs < 1) p.push('The header picture is missing');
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
    await page.goto(`${base(page)}?_task=mail&_mbox=INBOX&_page=1`).catch(() => {});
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
  async function send(contact, stem) {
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
      await page.locator('button.send:visible, a.send:visible').or(page.getByRole('button', { name: 'Send' })).first().click();
      const outcome = await Promise.race([
        page.locator('#messagestack .confirmation').first().waitFor({ timeout: 90000 }).then(() => 'ok'),
        page.locator('#messagestack .error').first().waitFor({ timeout: 90000 }).then(async () => 'error: ' + (await page.locator('#messagestack .error').first().innerText())),
      ]).catch(() => 'timeout');
      if (outcome !== 'ok') {
        const e = new Error(outcome === 'timeout' ? 'No "sent" confirmation from the webmail within 90 s. Check the Sent folder before retrying.' : `The webmail refused to send: ${outcome.slice(7)}`);
        e.preview = preview;
        e.uncertain = outcome === 'timeout';
        throw e;
      }
      // The email is sent. From here on nothing may throw: a slow Sent check must never turn a sent
      // email into a "failed" one (that would make it sendable again).
      let newest = null;
      let confirmed = false;
      try {
        await page.waitForTimeout(1500);
        await page.goto(`${base(page)}?_task=mail&_mbox=${encodeURIComponent(cfg.sentMailbox)}&_page=1`);
        await page.waitForLoadState('networkidle').catch(() => {});
        await page.waitForFunction(() => document.querySelector('#messagelist tbody tr') || window.rcmail?.env?.messagecount === 0, null, { timeout: 15000 }).catch(() => {});
        const rows = await page.$$eval('#messagelist tbody tr', (trs) => trs.map((r) => {
          const b64 = r.id.replace('rcmrow', '').replace(/-/g, '+').replace(/_/g, '/');
          let uid = 0; try { uid = Number(atob(b64)); } catch {}
          return { uid, text: r.innerText.replace(/\s+/g, ' ').trim() };
        }));
        newest = rows.sort((x, y) => y.uid - x.uid)[0] || null;
        confirmed = !!newest && newest.text.toLowerCase().includes(contact.email.toLowerCase());
      } catch { /* sent, but the Sent folder could not be read: left unconfirmed */ }
      await backToInbox(page);
      return { compose: { from: s.from, to: s.to, subject: s.subject, priority: s.priorityLabel }, preview, sentUid: newest?.uid ?? null, confirmed };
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

  return { status, dryRun, send, open };
}
