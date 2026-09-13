/*
 * Reads the user's own mailbox for the latest restaurant verification
 * email (link and/or code). Uses IMAP when MAIL_IMAP_PASSWORD is set.
 * Gmail: create an App Password and put it in MAIL_IMAP_PASSWORD.
 */

import { ImapFlow } from 'imapflow';
import { accountTarget } from './account-target.js';
import { profileFromStore, readCredentialsStore } from './credentials.js';

const CODE_RE = /\b(\d{4,8})\b/g;
const URL_RE = /https?:\/\/[^\s"'<>]+/gi;

function imapConfig() {
  const user = (
    process.env.MAIL_IMAP_USER ||
    profileFromStore(readCredentialsStore()).email ||
    process.env.USER_EMAIL ||
    ''
  ).trim();
  const pass = process.env.MAIL_IMAP_PASSWORD || '';
  const host = process.env.MAIL_IMAP_HOST || guessHost(user);

  if (!user || !pass || !host) return null;
  return {
    host,
    port: Number(process.env.MAIL_IMAP_PORT || 993),
    secure: true,
    auth: { user, pass },
    logger: false,
  };
}

function guessHost(email) {
  const domain = (email.split('@')[1] || '').toLowerCase();
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'imap.gmail.com';
  if (domain === 'outlook.com' || domain === 'hotmail.com' || domain === 'live.com') {
    return 'outlook.office365.com';
  }
  if (domain === 'yahoo.com') return 'imap.mail.yahoo.com';
  return process.env.MAIL_IMAP_HOST || '';
}

export function inboxConfigured() {
  return Boolean(imapConfig());
}

export function isGoogleUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return /(^|\.)(google|googlemail|gmail|youtube|gstatic|googleusercontent)\.com$/.test(
      host
    ) || host === 'accounts.google.com';
  } catch {
    return /google|gmail\.com/i.test(String(url || ''));
  }
}

function targetTokens() {
  return (accountTarget.match?.tokens || []).map((t) => String(t).toLowerCase());
}

function targetHosts() {
  return (accountTarget.match?.hosts || []).map((h) => String(h).toLowerCase());
}

export function isTargetUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return targetHosts().some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return targetTokens().some((token) => String(url || '').toLowerCase().includes(token));
  }
}

function isGoogleMail(subject, from, text) {
  const blob = `${subject} ${from} ${text}`.toLowerCase();
  return (
    /@google\.com|accounts\.google|no-reply@google|@googlemail/.test(blob) ||
    /security alert|unusual activity|new sign-in|signin blocked|browser may not be secure/.test(
      blob
    )
  );
}

function looksLikeTargetMail(subject, from, text) {
  if (isGoogleMail(subject, from, text)) return false;
  const blob = `${subject} ${from} ${text}`.toLowerCase();
  if (targetTokens().some((token) => blob.includes(token))) return true;
  return targetHosts().some((host) => blob.includes(host));
}

function looksLikeVerification(text) {
  if (!looksLikeTargetMail('', '', text)) return false;
  const blob = text.toLowerCase();
  return /(verif|confirm|activate|one-time|otp|sign up|welcome|account)/i.test(blob);
}

function decodeQuotedPrintable(raw) {
  return String(raw || '')
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    );
}

function scoreVerifyUrl(url, label = '') {
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // Keep the raw URL if it is not encoded.
  }
  const u = `${decoded} ${label}`.toLowerCase();
  let path = '';
  try {
    path = new URL(decoded).pathname.toLowerCase();
  } catch {
    path = decoded.toLowerCase();
  }
  let score = 0;
  if (/verify.?account/.test(u)) score += 16;
  if (/verif|confirm|activate|token/.test(u)) score += 8;
  if (isTargetUrl(url)) score += 10;
  if (isTargetUrl(url) || isTargetUrl(decoded)) score += 6;
  if (targetTokens().some((token) => u.includes(token))) score += 2;
  if (/click\.|exacttarget|sendgrid/.test(u)) score += 4;
  if (isGoogleUrl(decoded) || isGoogleUrl(url)) score -= 50;
  if (/unsubscribe|privacy|preferences|view.?in.?browser|nutrition|careers/.test(u)) {
    score -= 20;
  }
  if (/\.(png|jpg|gif|svg|css|js)(\?|$)/.test(path)) score -= 30;
  if (/^\/(ca\/en|en-ca)?\/?$/.test(path)) score -= 12;
  return score;
}

function cleanUrl(u) {
  return String(u || '')
    .replace(/&amp;/g, '&')
    .replace(/=\r?\n/g, '')
    .replace(/[<>[\].,);]+$/g, '')
    .trim();
}

function extractPayload(raw) {
  const text = decodeQuotedPrintable(raw);
  const labeled = [];
  for (const m of text.matchAll(
    /<a[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  )) {
    labeled.push({
      url: cleanUrl(m[1]),
      label: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    });
  }
  const hrefs = [...text.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => ({
    url: cleanUrl(m[1]),
    label: '',
  }));
  const plain = [...text.matchAll(URL_RE)].map((m) => ({
    url: cleanUrl(m[0]),
    label: '',
  }));

  const urls = [...labeled, ...hrefs, ...plain]
    .map((item) => ({ ...item, url: item.url }))
    .filter((item) => /^https?:\/\//i.test(item.url) && !isGoogleUrl(item.url))
    .map((item) => ({ ...item, score: scoreVerifyUrl(item.url, item.label) }))
    .filter(
      (item) =>
        !isGoogleUrl(item.url) &&
        (isTargetUrl(item.url) ||
          (/verify/i.test(item.label) && looksLikeTargetMail('', '', text)))
    )
    .sort((a, b) => b.score - a.score);

  const codes = [];
  for (const match of text.matchAll(CODE_RE)) {
    const code = match[1];
    if (code.length >= 4 && !/^20\d{2}$/.test(code)) codes.push(code);
  }

  const uniqueUrls = [];
  for (const item of urls) {
    if (!uniqueUrls.includes(item.url)) uniqueUrls.push(item.url);
  }

  const matched = looksLikeVerification(text);
  if (matched && !uniqueUrls.length) {
    for (const item of [...labeled, ...hrefs, ...plain]) {
      if (
        /^https?:\/\//i.test(item.url) &&
        !isGoogleUrl(item.url) &&
        scoreVerifyUrl(item.url, item.label) >= 0
      ) {
        if (!uniqueUrls.includes(item.url)) uniqueUrls.push(item.url);
      }
    }
  }

  return {
    matched,
    urls: uniqueUrls.slice(0, 5),
    codes: [...new Set(codes)].slice(0, 3),
    snippet: text.replace(/\s+/g, ' ').trim().slice(0, 280),
  };
}

export async function fetchLatestVerification({
  brandHint = '',
  newerThanMs = 20 * 60 * 1000,
  notBeforeMs = 0,
} = {}) {
  const config = imapConfig();
  if (!config) {
    return {
      ok: false,
      reason: 'imap_not_configured',
      note: 'Set MAIL_IMAP_PASSWORD (Gmail App Password) to let the agent read verification emails.',
    };
  }

  const client = new ImapFlow(config);
  const since = new Date(Date.now() - newerThanMs);
  const found = [];

  try {
    await client.connect();

    const boxes = ['INBOX', '[Gmail]/Spam', 'Spam', 'Junk'];
    const messages = [];
    const seen = new Set();
    for (const box of boxes) {
      try {
        await client.mailboxOpen(box);
      } catch {
        continue;
      }
      console.log(`  [verify] Scanning mailbox ${box}...`);
      for await (const msg of client.fetch(
        { since },
        { envelope: true, source: true, uid: true }
      )) {
        const key = `${box}:${msg.uid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        messages.push(msg);
      }
    }

    messages.sort((a, b) => {
      const da = a.envelope?.date ? new Date(a.envelope.date).getTime() : 0;
      const db = b.envelope?.date ? new Date(b.envelope.date).getTime() : 0;
      return db - da;
    });

    console.log(
      `  [verify] IMAP connected. Looking only for ${accountTarget.brand} mail. ${messages.length} message(s) in the last ${Math.round(newerThanMs / 60000)} minutes.`
    );

    for (const msg of messages.slice(0, 12)) {
      const subject = msg.envelope?.subject || '(no subject)';
      const from = (msg.envelope?.from || [])
        .map((a) => `${a.name || ''} ${a.address || ''}`)
        .join(' ');
      const body = msg.source ? msg.source.toString('utf8') : '';
      if (isGoogleMail(subject, from, body)) {
        console.log(`  [verify]   - skipping Google mail "${subject}"`);
        continue;
      }
      const payload = extractPayload(`${subject}\n${from}\n${body}`);
      const targetMail = looksLikeTargetMail(subject, from, body);
      console.log(
        `  [verify]   - "${subject}" from ${from.trim() || 'unknown'} → ${payload.urls.length} ${accountTarget.brand} link(s), target=${targetMail}`
      );
      if (!targetMail) continue;
      if (!payload.matched && !payload.urls.length && !payload.codes.length) continue;
      found.push({
        subject,
        from,
        date: msg.envelope?.date || null,
        ...payload,
      });
    }
  } catch (err) {
    return { ok: false, reason: 'imap_error', note: err.message };
  } finally {
    await client.logout().catch(() => {});
  }

  const newest =
    found.find((m) => {
      if (!(m.urls || []).length) return false;
      if (!notBeforeMs || !m.date) return true;
      return new Date(m.date).getTime() >= notBeforeMs;
    }) || null;
  if (!newest) {
    return {
      ok: true,
      found: false,
      note: `No new ${accountTarget.brand} verification email yet.`,
    };
  }

  console.log(
    `  [verify] Using the newest ${accountTarget.brand} message "${newest.subject}" and its first verify link.`
  );

  return {
    ok: true,
    found: true,
    subject: newest.subject || '',
    from: newest.from || '',
    urls: [newest.urls[0]],
    codes: newest.codes || [],
    snippet: newest.snippet || '',
  };
}
