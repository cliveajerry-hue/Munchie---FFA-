/*
 * Account flow. Creates a local/Steel credential if needed, then signs
 * into the restaurant in one Steel session.
 * Usage:
 *   npm run account -- popeyes
 *   npm run account -- burger-king   (also pulls /offers when signed in)
 */

import fs from 'fs';
import { withSteelPage } from './steel-client.js';
import { createAccountIfNeeded, hasPasswordForTarget, signIn } from './account.js';
import { accountTarget } from './account-target.js';
import { profileFromStore, readCredentialsStore } from './credentials.js';

const email = profileFromStore(readCredentialsStore()).email;
console.log(`Restaurant recipe: ${accountTarget.brand} (${accountTarget.id})`);
if (accountTarget.dealsUrl) {
  console.log(`After sign-in, will scrape: ${accountTarget.dealsUrl}`);
}
if ((process.env.STEEL_KEEP_COOKIES || '').trim()) {
  console.log('STEEL_KEEP_COOKIES is on — reuses login when still signed in (much faster).');
}
const before = email ? hasPasswordForTarget(email) : { set: false };
console.log(
  before.set
    ? `Password already on file for ${accountTarget.brand} (via ${before.source}).`
    : `No password on file for ${accountTarget.brand}. A new one will be saved for this origin only.`
);

const ensured = await createAccountIfNeeded();
console.log(
  ensured.created
    ? `Saved ${ensured.email} → ${ensured.brand} using ${ensured.passwordSource}.`
    : `${ensured.email} already has a password mapped to ${ensured.brand}.`
);

const result = await withSteelPage(
  async (page) => {
    return signIn(page);
  },
  {
    // Do not opt into Steel's credential vault here. It auto-fills and
    // submits the email form as soon as the site paints it, before
    // cookie Accept All exists. We type after the banner is gone instead.
    credentials: false,
    sessionTimeout: 300000,
    useProxy: false,
  }
);

console.log(`\n${'='.repeat(50)}`);
console.log(`Brand:  ${accountTarget.brand}`);
console.log(`Email:  ${result.email}`);
console.log(`Status: ${result.status}`);
if (result.shotPath) {
  console.log(`Shot:   ${result.shotPath}`);
}
if (result.status === 'needs_verification' || result.status === 'needs_human') {
  console.log(
    result.note ||
      'Verification still needs a person. Open the live viewer, or set ANTHROPIC_API_KEY and MAIL_IMAP_PASSWORD.'
  );
}
if (result.status === 'signed_in') {
  console.log('Signed in. Watch the live viewer URL printed above if you want to confirm.');
}
if (result.deals) {
  const dealsOutput = {
    generatedAt: new Date().toISOString(),
    brand: result.deals.brand,
    url: result.deals.url,
    dealCount: result.deals.dealCount,
    screenshot: result.deals.screenshot,
    deals: result.deals.deals,
  };
  fs.writeFileSync('account-deals.json', `${JSON.stringify(dealsOutput, null, 2)}\n`);
  console.log(`Deals:  ${result.deals.dealCount} offer(s) saved to account-deals.json`);
  if (result.deals.deals?.length) {
    result.deals.deals.slice(0, 5).forEach((deal) => {
      console.log(`  - ${deal.title}${deal.score ? ` (score ${deal.score})` : ''}`);
    });
  }
}
