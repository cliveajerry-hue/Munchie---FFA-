/*
 * Guest store lookup — search city / postal on a public locator page.
 * No sign-in. Clicks the first matching store result.
 */

import fs from 'fs';
import path from 'path';
import { waitForFirstVisible } from './page-settle.js';
import { onStoreLocatorPage, pickerConfig } from './store-picker-config.js';

const SHOTS_DIR = 'screenshots';
const FAST_POLL = { pollMs: 150, probeMs: 120 };

function dedupeQueries(items) {
  return items.filter((item, index, all) => item && all.indexOf(item) === index);
}

function locationQueries(location) {
  const cityLine = [location.city, location.province].filter(Boolean).join(', ');
  return dedupeQueries([location.postalCode, cityLine, location.city, location.address]);
}

export function locationQueriesForRecipe(recipe, location) {
  const cityLine = [location.city, location.province].filter(Boolean).join(', ');
  if (recipe?.id === 'burger-king-canada') {
    // City alone resolves fastest on BK; postal autocomplete rarely yields store cards.
    return dedupeQueries([location.city, cityLine, location.address, location.postalCode]);
  }
  return locationQueries(location);
}

export async function dismissStoreLocatorModal(page) {
  const modalOpen =
    onStoreLocatorPage(page.url()) ||
    (await page
      .getByText(/^select location$/i)
      .isVisible({ timeout: 200 })
      .catch(() => false));

  if (!modalOpen) return false;

  const closeBtn = await waitForFirstVisible(
    page,
    [
      page.getByRole('button', { name: /^close$|^x$/i }),
      page.locator('[aria-label*="close" i]').first(),
      page.locator('button').filter({ hasText: /^×$/ }).first(),
    ],
    800,
    FAST_POLL
  );

  if (closeBtn) {
    console.log('  [location] Closing store picker overlay...');
    await closeBtn.click({ force: true });
  } else {
    console.log('  [location] Pressing Escape to close store picker...');
    await page.keyboard.press('Escape');
  }
  await page.waitForTimeout(250);
  return true;
}

function createTimer(enabled) {
  const marks = [];
  return {
    mark(label) {
      if (!enabled) return;
      marks.push({ label, at: Date.now() });
    },
    report() {
      if (!enabled || marks.length < 2) return;
      console.log('  [timing] Phase breakdown:');
      for (let i = 1; i < marks.length; i += 1) {
        const delta = marks[i].at - marks[i - 1].at;
        console.log(`    ${marks[i - 1].label} → ${marks[i].label}: ${(delta / 1000).toFixed(1)}s`);
      }
      const total = marks[marks.length - 1].at - marks[0].at;
      console.log(`    total (picker only): ${(total / 1000).toFixed(1)}s`);
    },
  };
}

async function saveScreenshot(page, name) {
  if (!fs.existsSync(SHOTS_DIR)) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  }
  const shotPath = path.join(SHOTS_DIR, name);
  await page.screenshot({ path: shotPath, fullPage: true });
  return shotPath;
}

async function clickFirstMatch(page, locators, timeoutMs = 5000) {
  const el = await waitForFirstVisible(page, locators, timeoutMs, FAST_POLL);
  if (!el) return false;
  await el.click({ force: true });
  return true;
}

export function onSelectRestaurant(url) {
  return onStoreLocatorPage(url);
}

async function dismissCookies(page) {
  const selectors = [
    '#onetrust-accept-btn-handler',
    'button[id*="accept" i][id*="cookie" i]',
    'button:has-text("Accept All")',
  ];
  for (const sel of selectors) {
    const btn = page.locator(sel).first();
    try {
      if (await btn.isVisible({ timeout: 120 })) {
        console.log('  [settle] Cookie banner — clicking accept...');
        await btn.click({ force: true, timeout: 2000 });
        await page.waitForTimeout(150);
        return true;
      }
    } catch {
      // try next selector
    }
  }
  return false;
}

async function waitForPickerReady(page, recipe, timer) {
  const config = pickerConfig(recipe, page);
  const searchLocators = config.searchLocators;
  const deadline = Date.now() + 45000;
  let cookiesClicked = false;

  while (Date.now() < deadline) {
    if (!cookiesClicked) {
      cookiesClicked = await dismissCookies(page);
    }

    for (const locator of searchLocators) {
      const el = locator.first();
      try {
        if (await el.isVisible({ timeout: 80 })) {
          timer?.mark('picker ready');
          return el;
        }
      } catch {
        // keep polling
      }
    }

    await page.waitForTimeout(120);
  }

  timer?.mark('picker ready (fallback wait)');
  return waitForFirstVisible(page, searchLocators, 8000, FAST_POLL);
}

async function submitSearch(page, query, config) {
  if (config.searchMode === 'enter-and-search') {
    await page.keyboard.press('Enter');
    await clickFirstMatch(
      page,
      [
        page.getByRole('button', { name: /^search$/i }),
        page.locator('button[aria-label*="search" i]'),
        page.locator('[class*="search" i] button').first(),
      ],
      4000
    );
    return;
  }

  if (config.searchMode === 'submit-button') {
    await page.keyboard.press('Enter').catch(() => {});
    const clicked = await clickFirstMatch(page, config.submitLocators || [], 3000);
    if (!clicked) {
      await page.keyboard.press('Enter');
    }
    await page.waitForTimeout(config.afterSearchMs ?? 2000);
    return;
  }

  if (config.searchMode === 'enter') {
    await page.keyboard.press('Enter');
    await page.waitForTimeout(config.afterSearchMs ?? 800);
    return;
  }

  const suggestionLocators = config.suggestionLocators ?? [
    page.getByRole('option').first(),
    page.locator('[role="listbox"] [role="option"]').first(),
    page.locator('[role="option"]').first(),
    page.locator('ul[role="listbox"] li').first(),
  ];

  const suggestion = await waitForFirstVisible(
    page,
    suggestionLocators,
    config.suggestionWaitMs ?? 800,
    FAST_POLL
  );

  if (suggestion) {
    console.log('  [location] Clicking the first location suggestion...');
    await suggestion.click();
    if (config.afterSearchMs) {
      await page.waitForTimeout(config.afterSearchMs);
    }
  } else {
    await page.keyboard.press('Enter');
    await clickFirstMatch(
      page,
      [
        page.getByRole('button', { name: /^search$/i }),
        page.locator('button[aria-label*="search" i]'),
        page.locator('[class*="search" i] button').first(),
      ],
      4000
    );
  }
}

async function readStoreLabel(page, el) {
  try {
    let text = (await el.innerText()).trim().replace(/\s+/g, ' ');

    if (/^\d+(?:\.\d+)?\s*(mi|km)\b/i.test(text)) {
      const card = el.locator('xpath=ancestor::*[self::div or self::li or self::article][1]');
      text = (await card.innerText()).trim().replace(/\s+/g, ' ');
    }

    const firstLine = text.split(/\n|(?:\s{2,})|\|/)[0]?.trim();
    if (firstLine && !/away|open|closed|order|menu|deals|sign in|kilometre|kilometer/i.test(firstLine)) {
      return firstLine.slice(0, 120);
    }

    return text.slice(0, 120) || null;
  } catch {
    return null;
  }
}

async function searchLocationQuery(page, query, recipe, location, searchEl) {
  const config = pickerConfig(recipe, page);
  const search =
    searchEl || (await waitForFirstVisible(page, config.searchLocators, 8000, FAST_POLL));
  if (!search) return null;

  console.log(`  [location] Typing "${query}" into the store search...`);
  await search.click({ force: true });
  await search.fill('');
  if (config.typeMode === 'sequential') {
    await search.pressSequentially(query, { delay: 45 });
  } else {
    await search.fill(query);
  }
  await page.waitForTimeout(config.afterTypeMs ?? 250);

  await submitSearch(page, query, config);

  const result = await waitForFirstVisible(
    page,
    config.resultLocators,
    config.resultWaitMs ?? 6000,
    FAST_POLL
  );
  if (!result) return null;

  const label = await readStoreLabel(page, result);
  if (label) {
    console.log(`  [location] First result: ${label}`);
  }
  return result;
}

export async function fillLocationIfNeeded(page, location, options = {}) {
  const recipe = options.recipe;
  const allowNavigate = options.allowNavigate !== false;
  const timer = options.timer;
  const alreadyOnPage = onStoreLocatorPage(page.url());
  const queries = locationQueriesForRecipe(recipe, location);

  if (!queries.length) {
    console.log(
      '  [location] Add city / postalCode to credentials.json to fill the store finder.'
    );
    return null;
  }

  if (!alreadyOnPage) {
    if (!allowNavigate || !recipe?.selectRestaurantUrl) {
      return null;
    }
    if (!options.skipNavigate) {
      console.log('  [location] Opening the store locator...');
      timer?.mark('navigate start');
      await page.goto(recipe.selectRestaurantUrl, {
        waitUntil: 'commit',
        timeout: 60000,
      });
      timer?.mark('navigation committed');
    }
  }

  let searchEl = await waitForPickerReady(page, recipe, timer);

  const config = pickerConfig(recipe, page);
  if (config.goal === 'order') {
    const pickup = page.getByRole('tab', { name: /pickup/i });
    try {
      if (await pickup.isVisible({ timeout: 400 })) await pickup.click();
    } catch {
      // optional tab
    }
  }

  for (const query of queries) {
    timer?.mark(`search "${query}" start`);
    const storeResult = await searchLocationQuery(page, query, recipe, location, searchEl);
    searchEl = null;
    timer?.mark(`search "${query}" done`);

    if (!storeResult) {
      console.log(`  [location] "${query}" did not show a store result yet. Trying the next query.`);
      continue;
    }

    if (config.goal === 'locator') {
      timer?.mark('store result found');
      console.log('  [location] Found the nearest store listing.');
      return storeResult;
    }

    console.log('  [location] Store list ready — clicking the first card...');
    await storeResult.click({ force: true });
    timer?.mark('store card clicked');
    console.log('  [location] Chose a store and moved forward.');
    return storeResult;
  }

  console.log('  [location] Search ran, but no store result appeared.');
  return null;
}

export async function pickRestaurant(page, recipe, location, options = {}) {
  const queries = locationQueriesForRecipe(recipe, location);
  const timing = options.timing ?? process.env.PICK_TIMING === '1';
  const timer = createTimer(timing);
  const config = pickerConfig(recipe, page);
  timer.mark('pick start');

  if (!queries.length) {
    return {
      status: 'no_location_data',
      brand: recipe.brand,
      note: 'Set city, postalCode, or address in credentials.json.',
      url: page.url(),
    };
  }

  if (!recipe.selectRestaurantUrl) {
    return {
      status: 'no_picker_url',
      brand: recipe.brand,
      note: `${recipe.id} has no selectRestaurantUrl in account-recipes.js.`,
      url: page.url(),
    };
  }

  console.log(`  [pick] ${recipe.brand} — trying ${queries.join(' → ')}`);

  const storeEl = await fillLocationIfNeeded(page, location, {
    allowNavigate: options.allowNavigate !== false,
    skipNavigate: options.skipNavigate === true,
    recipe,
    timer,
  });

  timer.mark('pick finished');
  timer.report();

  const shotName = options.screenshotName || `${recipe.id}-picked.png`;
  const shotPath = options.screenshot === false ? null : await saveScreenshot(page, shotName);

  const storeLabel = storeEl ? await readStoreLabel(page, storeEl) : null;

  if (storeEl) {
    return {
      status: config.goal === 'locator' ? 'found' : 'picked',
      brand: recipe.brand,
      url: page.url(),
      storeLabel,
      queriesTried: queries,
      shotPath,
    };
  }

  if (onStoreLocatorPage(page.url())) {
    return {
      status: 'needs_location',
      brand: recipe.brand,
      note: 'On the store locator but could not find a store for this location.',
      url: page.url(),
      queriesTried: queries,
      shotPath,
    };
  }

  return {
    status: 'failed',
    brand: recipe.brand,
    note: 'Could not open or finish the store locator.',
    url: page.url(),
    queriesTried: queries,
    shotPath,
  };
}
