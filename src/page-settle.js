/*
 * Shared waits for restaurant pages that paint late and throw up
 * cookie / location / age overlays. Call settlePage() after every
 * navigation and before you try to fill a form.
 */

const CONSENT_NAMES = [
  /accept all cookies/i,
  /accept all/i,
  /accept cookies/i,
  /allow all/i,
  /allow cookies/i,
  /agree and continue/i,
  /i agree/i,
  /i accept/i,
  /got it/i,
  /ok,? got it/i,
  /^ok$/i,
  /^okay$/i,
  /continue to site/i,
  /continue without/i,
  /reject all/i,
  /reject cookies/i,
  /decline all/i,
  /only necessary/i,
  /necessary only/i,
  /essential only/i,
  /save preferences/i,
  /confirm (my )?choices/i,
];

const CONSENT_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '#onetrust-reject-all-handler',
  '#onetrust-pc-btn-handler',
  'button[id*="onetrust" i]',
  'button[class*="onetrust" i]',
  '[id*="cookie" i] button',
  '[class*="cookie" i] button',
  '[class*="consent" i] button',
  '[aria-label*="accept" i]',
  '[aria-label*="cookie" i]',
  'button[title*="accept" i]',
];

const LOADER_SELECTORS = [
  '[aria-busy="true"]',
  '[class*="spinner" i]',
  '[class*="loading" i]',
  '[class*="loader" i]',
  '[id*="spinner" i]',
  '[id*="loading" i]',
  '[data-testid*="loading" i]',
  '[data-loading="true"]',
];

async function clickIfVisible(locator, timeout = 600) {
  try {
    const el = locator.first();
    if (await el.isVisible({ timeout })) {
      const label = `${await el.innerText().catch(() => '')} ${await el.getAttribute('aria-label').catch(() => '')}`;
      if (/google|apple|facebook|yahoo|gmail/i.test(label)) {
        return false;
      }
      await el.click({ timeout: 2000, force: true });
      return true;
    }
  } catch {
    // Not there, or it vanished while we clicked.
  }
  return false;
}

async function dismissInFrame(root) {
  let clicked = false;

  for (const name of CONSENT_NAMES) {
    if (await clickIfVisible(root.getByRole('button', { name }))) clicked = true;
    if (await clickIfVisible(root.getByRole('link', { name }))) clicked = true;
  }

  for (const selector of CONSENT_SELECTORS) {
    if (await clickIfVisible(root.locator(selector))) clicked = true;
  }

  return clicked;
}

export async function dismissOverlays(page) {
  let clicked = await dismissInFrame(page);

  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    try {
      if (await dismissInFrame(frame)) clicked = true;
    } catch {
      // Cross-origin frame; skip it.
    }
  }

  return clicked;
}

export async function waitForLoadersToClear(page, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;

  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

  while (Date.now() < deadline) {
    const busy = await page.evaluate((selectors) => {
      const visible = (el) => {
        const style = window.getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          style.opacity !== '0' &&
          box.width > 2 &&
          box.height > 2
        );
      };

      const nodes = [];
      selectors.forEach((sel) => {
        document.querySelectorAll(sel).forEach((el) => nodes.push(el));
      });

      const loadingText = Array.from(document.querySelectorAll('body *')).some((el) => {
        if (el.children.length > 0) return false;
        const text = (el.textContent || '').trim();
        return /^(loading|please wait|one moment)([.…]*)?$/i.test(text) && visible(el);
      });

      return loadingText || nodes.some(visible);
    }, LOADER_SELECTORS);

    if (!busy) return;
    await page.waitForTimeout(400);
  }
}

const ACCEPT_BUTTON = '#onetrust-accept-btn-handler';

export async function cookieBannerVisible(page) {
  const btn = page.locator(ACCEPT_BUTTON).first();
  try {
    return await btn.isVisible();
  } catch {
    return false;
  }
}

export async function waitAndDismissCookies(page, timeoutMs = 20000, options = {}) {
  const accept = page.locator(ACCEPT_BUTTON).first();
  const deadline = Date.now() + timeoutMs;
  const hiddenTimeout = options.hiddenTimeoutMs ?? 8000;
  let clicked = false;

  while (Date.now() < deadline) {
    try {
      if (await accept.isVisible()) {
        console.log('  [settle] OneTrust Accept All is visible — clicking before the form...');
        await accept.click({ force: true, timeout: 3000 });
        clicked = true;
        await accept.waitFor({ state: 'hidden', timeout: hiddenTimeout }).catch(() => {});
        await page.waitForTimeout(options.pauseAfterClickMs ?? 500);
        if (!(await cookieBannerVisible(page))) break;
      }
    } catch {
      // Button not ready this tick.
    }
    await page.waitForTimeout(400);
  }

  if (!clicked) {
    clicked = await dismissOverlays(page);
  }

  return clicked;
}

export async function settlePage(page, options = {}) {
  const fast = options.fast === true;
  const rounds = options.rounds ?? (fast ? 1 : 4);
  const cookieTimeout = options.cookieTimeout ?? (fast ? 3000 : 12000);

  await waitAndDismissCookies(page, cookieTimeout, {
    hiddenTimeoutMs: fast ? 1500 : 8000,
    pauseAfterClickMs: fast ? 200 : 500,
  });

  if (fast) {
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await dismissOverlays(page);
    await page.waitForTimeout(options.pauseMs ?? 250);
    return;
  }

  for (let i = 0; i < rounds; i += 1) {
    await waitForLoadersToClear(page, options.loaderTimeoutMs);
    const clicked = await dismissOverlays(page);
    if (clicked) {
      console.log('  [settle] dismissed a cookie/consent overlay, waiting again...');
      await page.waitForTimeout(800);
      continue;
    }
    await page.waitForTimeout(400);
    return;
  }
}

export async function waitForFirstVisible(page, locators, timeoutMs = 20000, options = {}) {
  const pollMs = options.pollMs ?? 400;
  const probeMs = options.probeMs ?? Math.min(pollMs, 200);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    for (const locator of locators) {
      const el = locator.first();
      try {
        if (await el.isVisible({ timeout: probeMs })) return el;
      } catch {
        // keep polling
      }
    }
    await page.waitForTimeout(pollMs);
  }
  return null;
}

export async function dismissCookiesQuick(page) {
  const accept = page.locator(ACCEPT_BUTTON).first();
  try {
    if (await accept.isVisible({ timeout: 300 })) {
      console.log('  [settle] OneTrust Accept All — clicking...');
      await accept.click({ force: true, timeout: 2000 });
      await page.waitForTimeout(150);
      return true;
    }
  } catch {
    // Banner not ready yet.
  }
  return dismissOverlays(page);
}
