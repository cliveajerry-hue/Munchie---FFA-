/*
 * Opens Gmail, finds the restaurant verification email, and clicks
 * "Verify account" (or the same link) in the message.
 */

import { settlePage, waitForFirstVisible } from './page-settle.js';

export async function signIntoGmail(page, { email, password }) {
  await page.goto('https://mail.google.com/mail/u/0/#inbox', {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await settlePage(page);

  const emailBox = await waitForFirstVisible(
    page,
    [
      page.locator('input[type="email"]'),
      page.locator('#identifierId'),
      page.getByLabel(/email or phone/i),
    ],
    8000
  );
  if (emailBox) {
    await emailBox.fill(email);
    const next = await waitForFirstVisible(
      page,
      [page.getByRole('button', { name: /^next$/i })],
      5000
    );
    if (next) await next.click();
    await settlePage(page, { cookieTimeout: 2000 });
  }

  const passBox = await waitForFirstVisible(
    page,
    [
      page.locator('input[type="password"]'),
      page.getByLabel(/^password$/i),
    ],
    10000
  );
  if (passBox) {
    if (!password) return { ok: false, reason: 'gmail_password_missing' };
    await passBox.fill(password);
    const next = await waitForFirstVisible(
      page,
      [page.getByRole('button', { name: /^next$/i })],
      5000
    );
    if (next) await next.click();
    await settlePage(page, { cookieTimeout: 2000 });
  }

  const blocked = await page.evaluate(() =>
    /2-step|verify it.s you|unusual activity|captcha/i.test(document.body?.innerText || '')
  );
  if (blocked) {
    console.log('  [verify] Gmail asked for extra verification. Finish that in the live viewer.');
    return { ok: false, reason: 'gmail_blocked' };
  }

  return { ok: true };
}

async function openLatestMatchingEmail(page, brand) {
  const search = encodeURIComponent(
    `${brand} OR "verify account" OR "verify your account" OR verification OR verify`
  );
  await page.goto(`https://mail.google.com/mail/u/0/#search/${search}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.waitForTimeout(4000);

  const row = await waitForFirstVisible(
    page,
    [
      page.locator('tr.zA').first(),
      page.locator('div[role="main"] tr').first(),
      page.getByRole('row').first(),
    ],
    20000
  );
  if (!row) return false;
  await row.click();
  await page.waitForTimeout(2500);
  return true;
}

async function clickVerifyAccount(page) {
  const locators = [
    page.getByRole('link', { name: /verify account/i }),
    page.getByRole('button', { name: /verify account/i }),
    page.getByRole('link', { name: /verify your account/i }),
    page.getByRole('link', { name: /^verify$/i }),
    page.getByRole('link', { name: /confirm (my )?account|activate account/i }),
    page.locator('a').filter({ hasText: /verify account/i }),
    page.locator('a[href*="verif" i]'),
    page.locator('a[href*="activate" i]'),
    page.locator('a[href*="confirm" i]'),
  ];

  const el = await waitForFirstVisible(page, locators, 8000);
  if (!el) return { clicked: false };

  const popupPromise = page
    .context()
    .waitForEvent('page', { timeout: 8000 })
    .catch(() => null);
  await el.click();
  const popup = await popupPromise;
  if (popup) {
    await popup.waitForLoadState('domcontentloaded').catch(() => {});
    await settlePage(popup);
    return { clicked: true, page: popup };
  }

  await page.waitForTimeout(2000);
  await settlePage(page);
  return { clicked: true, page };
}

export async function clickVerifyAccountInGmail(page, { email, password, brand }) {
  console.log('  [verify] Opening Gmail to click Verify account...');
  const login = await signIntoGmail(page, { email, password });
  if (!login.ok) return login;

  for (let i = 0; i < 5; i += 1) {
    console.log(`  [verify] Looking for the verification email (${i + 1}/5)...`);
    const opened = await openLatestMatchingEmail(page, brand);
    if (opened) {
      const result = await clickVerifyAccount(page);
      if (result.clicked) {
        console.log('  [verify] Clicked Verify account in the email.');
        return { ok: true, page: result.page };
      }
    }
    await page.waitForTimeout(8000);
  }

  return { ok: false, reason: 'verify_button_not_found' };
}

export async function followVerificationInGmail(page, opts) {
  return clickVerifyAccountInGmail(page, opts);
}
