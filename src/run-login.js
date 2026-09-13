/*
 * The authenticated run. Signs into a real loyalty account with the
 * user's own credentials and reads the account page.
 *
 * This is the part a scraper cannot do. Everything in run-deals.js is
 * a public page anyone can load. What comes back here only exists
 * because a real session was established.
 *
 * Rebuilt on steel-client.js and page-settle.js rather than hand-rolled
 * waits. settlePage() handles the location modal Pizza Pizza throws
 * over the sign-in form, which was what broke the first version of
 * this script about twenty retries deep.
 *
 * Usage: npm run login
 */

import fs from 'fs';
import 'dotenv/config';
import { withSteelPage } from './steel-client.js';
import { loginTarget } from './targets.js';
import { settlePage, waitForFirstVisible } from './page-settle.js';

const OUTPUT = 'account.json';
const t = loginTarget;

const email = (process.env[t.emailEnv] || '').trim();
const password = (process.env[t.passwordEnv] || '').trim();

if (!email || !password) {
  console.error(`Missing ${t.emailEnv} or ${t.passwordEnv} in .env`);
  console.error('The deals pipeline runs without these. Only this script needs them.');
  process.exit(1);
}

/*
 * After submitting, an Angular app can navigate without a full page
 * load and leave the original reference pointing at about:blank. Find
 * whichever page in the context is actually on the site.
 */
function livePage(context, fallback) {
  const host = new URL(t.signInUrl).hostname.replace('www.', '');
  for (const p of context.pages()) {
    const url = p.url();
    if (url && url !== 'about:blank' && url.includes(host)) return p;
  }
  return fallback;
}

const result = {
  brand: t.brand,
  loggedIn: false,
  account: {},
  error: null,
};

try {
  await withSteelPage(async (page, session) => {
    result.sessionId = session.id;
    result.viewerUrl = session.sessionViewerUrl;

    console.log('\nStep 1: opening the sign in page...');
    await page.goto(t.signInUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

    console.log('Step 2: clearing cookie banners and the location modal...');
    await settlePage(page);

    // settlePage handles the common patterns. Pizza Pizza's location
    // picker is an ngb-modal that sometimes survives, so remove it
    // outright rather than fighting it click by click.
    const stubborn = await page.$('ngb-modal-window');
    if (stubborn) {
      console.log('  [login] location modal still up, removing it directly');
      await page.evaluate(() => {
        document.querySelectorAll('ngb-modal-window, .modal-backdrop').forEach((n) => n.remove());
        document.body.classList.remove('modal-open');
        document.body.style.overflow = 'auto';
      });
      await page.waitForTimeout(800);
    }

    console.log('Step 3: waiting for the form...');
    const field = await waitForFirstVisible(page, [page.locator(t.selectors.email)], 30000);
    if (!field) throw new Error('Email field never became visible');

    console.log('Step 4: typing credentials...');
    // Typed with a delay rather than filled instantly. More realistic,
    // and less likely to read as automation.
    await page.fill(t.selectors.email, '');
    await page.type(t.selectors.email, email, { delay: 80 });
    await page.waitForTimeout(400);
    await page.fill(t.selectors.password, '');
    await page.type(t.selectors.password, password, { delay: 80 });
    await page.waitForTimeout(700);

    console.log('Step 5: submitting...');
    await page.click(t.selectors.submit);
    await page.waitForTimeout(9000);

    const active = livePage(page.context(), page);
    console.log(`  [login] landed on: ${active.url()}`);

    console.log('Step 6: opening the account page...');
    await active.goto(t.accountUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settlePage(active);
    await active.waitForTimeout(2000);

    console.log('Step 7: reading it...');
    const body = await active.evaluate(() => document.body.innerText);

    const emailMatch = body.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    // The first phone on the page is the corporate support line. The
    // account's own number comes later, so take the last match.
    const phones = body.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) || [];

    result.loggedIn = t.signedInMarker.test(body) || Boolean(emailMatch);
    if (emailMatch) result.account.email = emailMatch[0];
    if (phones.length) result.account.phone = phones[phones.length - 1];
    result.account.pageUrl = active.url();
    result.fetchedAt = new Date().toISOString();
    result.pagePreview = body.replace(/\s+/g, ' ').slice(0, 500);
  });
} catch (err) {
  result.error = err.message.split('\n')[0];
  console.error(`\nLogin agent failed: ${result.error}`);
}

fs.writeFileSync(OUTPUT, JSON.stringify(result, null, 2));

console.log(`\n${'='.repeat(52)}`);
console.log(result.loggedIn ? `Linked ${t.brand}.` : `Could not confirm login to ${t.brand}.`);
if (result.account.email) console.log(`  Account: ${result.account.email}`);
if (result.viewerUrl) console.log(`  Session replay: ${result.viewerUrl}`);
console.log(`\nSaved to ${OUTPUT}`);
