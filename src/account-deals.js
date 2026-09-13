/*
 * Pull member / logged-in deals after a successful account sign-in.
 * Reuses the generic extract + report pipeline from agent.js.
 */

import fs from 'fs';
import path from 'path';
import { extract, report } from './agent.js';
import { structureDeals } from './structure.js';
import { profileFromStore, readCredentialsStore } from './credentials.js';
import { fillLocationIfNeeded, onSelectRestaurant } from './restaurant-picker.js';
import { settlePage, waitForFirstVisible } from './page-settle.js';

const SHOTS_DIR = 'screenshots';
const FAST_SETTLE = { fast: true, cookieTimeout: 2500 };
const FAST_POLL = { pollMs: 150, probeMs: 120 };

function onOffersPage(url) {
  return /\/offers(\/|$|\?)/i.test(url || '');
}

async function saveScreenshot(page, recipe, label = 'deals') {
  if (!fs.existsSync(SHOTS_DIR)) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  }
  const safe = recipe.id.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const shotPath = path.join(SHOTS_DIR, `${safe}-${label}.png`);
  await page.screenshot({ path: shotPath, fullPage: true });
  return shotPath;
}

async function clickOffersNav(page) {
  const link = await waitForFirstVisible(
    page,
    [
      page.getByRole('link', { name: /^offers$/i }),
      page.locator('a[href*="/offers"]').first(),
      page.getByRole('tab', { name: /^offers$/i }),
    ],
    5000,
    FAST_POLL
  );

  if (!link) return false;

  console.log('  [deals] Clicking Offers in the nav...');
  await link.click({ force: true });
  try {
    await page.waitForURL(/\/offers(\/|$|\?)/i, { timeout: 12000 });
    return true;
  } catch {
    await page.waitForTimeout(800);
    return onOffersPage(page.url());
  }
}

async function goToOffersPage(page, recipe) {
  const targetUrl = recipe.dealsUrl;

  if (onOffersPage(page.url())) {
    console.log('  [deals] Already on the offers page.');
    return true;
  }

  if (onSelectRestaurant(page.url())) {
    console.log(`  [deals] Store selection required before offers (${page.url()}).`);
    return false;
  }

  console.log(`  [deals] Opening offers at ${targetUrl}...`);
  await page.goto(targetUrl, {
    waitUntil: 'commit',
    timeout: 60000,
  });
  await settlePage(page, FAST_SETTLE);

  if (onOffersPage(page.url())) {
    console.log(`  [deals] Landed on ${page.url()}`);
    return true;
  }

  if (onSelectRestaurant(page.url())) {
    console.log(`  [deals] Redirected to store locator (${page.url()}).`);
    return false;
  }

  if (await clickOffersNav(page)) {
    console.log(`  [deals] Nav link worked: ${page.url()}`);
    return onOffersPage(page.url());
  }

  console.log(`  [deals] Could not reach offers (still on ${page.url()})`);
  return false;
}

async function ensureStoreIfNeeded(page, recipe, location) {
  if (!recipe.selectRestaurantUrl) return false;

  const blob = `${page.url()}\n${await page.innerText('body').catch(() => '')}`.toLowerCase();
  const needsStore =
    onSelectRestaurant(page.url()) ||
    /store.locator|choose.*(store|location|restaurant)|select.*(store|location)|pick.*store|find.*restaurant/i.test(
      blob
    );

  if (!needsStore) return false;

  console.log('  [deals] Picking closest store so offers can load...');
  await fillLocationIfNeeded(page, location, { recipe, allowNavigate: !onSelectRestaurant(page.url()) });
  await settlePage(page, FAST_SETTLE);
  return true;
}

export async function pullAccountDeals(page, recipe) {
  if (!recipe?.dealsUrl) {
    return null;
  }

  const location = profileFromStore(readCredentialsStore());

  let reached = await goToOffersPage(page, recipe);
  if (!reached && onSelectRestaurant(page.url())) {
    await ensureStoreIfNeeded(page, recipe, location);
    if (onOffersPage(page.url())) {
      reached = true;
    } else {
      reached = await goToOffersPage(page, recipe);
    }
  }

  if (!reached) {
    throw new Error(`Could not reach offers after store selection (${page.url()})`);
  }

  const target = {
    brand: recipe.brand,
    url: page.url(),
    selectors: recipe.dealSelectors || null,
  };

  const loadedAt = new Date().toISOString();
  const shotPath = await saveScreenshot(page, recipe);
  const deals = await extract(page, target);
  const payload = report(target, { shotPath, loadedAt }, deals);

  // Same structuring pass the public pipeline uses, so member-only
  // offers land in the app in exactly the same shape and can be
  // searched and ranked alongside everything else.
  const structured = await structureDeals(recipe.brand, payload.deals);
  const enriched = structured.map((d) => ({ ...d, memberOnly: true }));

  console.log(`  [deals] Found ${enriched.length} member offer(s) on ${page.url()}`);
  return { ...payload, deals: enriched, dealCount: enriched.length, memberOnly: true };
}
