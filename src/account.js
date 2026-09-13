/*
 * Account helpers for the restaurant side of the project.
 *
 * createAccountIfNeeded
 *   Reads email / password from credentials.json (falls back to .env), records the user locally
 *   if they are new, and stores the same login in Steel's credential vault
 *   when the SDK supports it.
 *
 * signIn
 *   Opens the restaurant login page in Steel and signs in with those
 *   credentials. If the restaurant says the account is missing, it
 *   creates one there and signs in again.
 */

import fs from 'fs';
import path from 'path';
import { client } from './steel-client.js';
import { accountTarget, recipeGoal } from './account-target.js';
import {
  passwordFromStore,
  profileFromStore,
  readCredentialsStore,
  saveBrandPassword,
} from './credentials.js';
import {
  settlePage,
  waitAndDismissCookies,
  waitForFirstVisible,
} from './page-settle.js';
import {
  dismissStoreLocatorModal,
  fillLocationIfNeeded,
  onSelectRestaurant,
} from './restaurant-picker.js';
import { pullAccountDeals } from './account-deals.js';
import { fetchLatestVerification, inboxConfigured, isGoogleUrl } from './mail-inbox.js';
import {
  agentConfigured,
  askHaikuNextStep,
  createFlowFlags,
  runAccountAgent,
  waitWithHaikuStall,
} from './account-agent.js';

const ACCOUNTS_FILE = 'accounts.json';
const SHOTS_DIR = 'screenshots';

export function passwordEnvNames(target = accountTarget) {
  const fromTarget = target.passwordEnv || '';
  const fromBrand = `USER_PASSWORD_${slugEnv(target.brand)}`;
  return [...new Set([fromTarget, fromBrand].filter(Boolean))];
}

export function slugEnv(brand) {
  return brand
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function findLocalAccount(email, origin = accountTarget.origin) {
  const store = readLocalAccounts();
  const wanted = normalizeOrigin(origin);
  const wantedBrand = normalizeOrigin(accountTarget.brand);

  return store.users.find((u) => {
    if (u.email.toLowerCase() !== email.toLowerCase()) return false;
    if (u.origin) return normalizeOrigin(u.origin) === wanted;
    return normalizeOrigin(u.brand) === wanted || normalizeOrigin(u.brand) === wantedBrand;
  });
}

function normalizeOrigin(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\/$/, '');
}

export function hasPasswordForTarget(email, target = accountTarget) {
  const fromFile = passwordFromStore(readCredentialsStore(), target);
  if (fromFile.password) return { set: true, source: fromFile.source };

  for (const name of passwordEnvNames(target)) {
    if ((process.env[name] || '').length > 0) return { set: true, source: name };
  }

  const record = findLocalAccount(email, target.origin);
  if (record?.passwordSet) {
    return { set: true, source: 'accounts.json', record };
  }

  return { set: false, source: null };
}

function passwordForTarget(email, target = accountTarget, options = {}) {
  const fromFile = passwordFromStore(readCredentialsStore(), target);
  if (fromFile.password) return fromFile;

  for (const name of passwordEnvNames(target)) {
    const value = process.env[name] || '';
    if (value) return { password: value, source: name };
  }

  const record = findLocalAccount(email, target.origin);
  const shared = process.env.USER_PASSWORD || '';
  if (record?.passwordSet && shared) {
    return { password: shared, source: 'USER_PASSWORD' };
  }

  if (options.allowSharedSetup && shared) {
    return { password: shared, source: 'USER_PASSWORD' };
  }

  return { password: '', source: null };
}

export function loadUserCredentials(options = {}) {
  const store = readCredentialsStore();
  const profile = profileFromStore(store);
  const email = profile.email;
  const firstName = profile.firstName || guessName(email, 0);
  const lastName = profile.lastName || guessName(email, 1);

  if (!email) {
    throw new Error('Missing email. Add it to credentials.json (see credentials.example.json).');
  }

  if (!email.includes('@')) {
    throw new Error('Email in credentials.json does not look like an email address.');
  }

  const lookup = passwordForTarget(email, accountTarget, options);

  if (!lookup.password) {
    throw new Error(
      `No password is set for ${accountTarget.brand} (${accountTarget.origin}). ` +
        `Add "password" or brands.${accountTarget.id}.password in credentials.json.`
    );
  }

  return {
    email,
    password: lookup.password,
    passwordSource: lookup.source,
    firstName,
    lastName,
    address: profile.address,
    city: profile.city,
    province: profile.province,
    postalCode: profile.postalCode,
    country: profile.country,
  };
}

function guessName(email, part) {
  const local = (email.split('@')[0] || 'user').replace(/[^a-zA-Z]+/g, ' ');
  const bits = local.split(' ').filter(Boolean);
  if (part === 0) return capitalize(bits[0] || 'Guest');
  return capitalize(bits[1] || 'User');
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

function readLocalAccounts() {
  if (!fs.existsSync(ACCOUNTS_FILE)) {
    return { users: [] };
  }
  return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf-8'));
}

function writeLocalAccounts(data) {
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(data, null, 2));
}

async function ensureSteelCredential(creds) {
  if (!client.credentials || typeof client.credentials.create !== 'function') {
    console.log(
      '  [account] Steel Credentials API not in this SDK. Sign-in will type from credentials.json.'
    );
    return { stored: false, reason: 'unsupported' };
  }

  try {
    await client.credentials.create({
      origin: accountTarget.origin,
      value: { username: creds.email, password: creds.password },
    });
    console.log('  [account] Stored login in Steel credential vault.');
    return { stored: true, created: true };
  } catch (err) {
    const message = err.message || String(err);
    if (/already exists/i.test(message)) {
      console.log('  [account] Steel credential already exists for this origin.');
      return { stored: true, created: false };
    }
    console.log(`  [account] Steel vault skipped: ${message}`);
    return { stored: false, reason: message };
  }
}

export async function createAccountIfNeeded() {
  const email = profileFromStore(readCredentialsStore()).email;
  if (!email) {
    throw new Error('Missing email. Add it to credentials.json (see credentials.example.json).');
  }

  const existing = findLocalAccount(email, accountTarget.origin);
  const passwordInfo = hasPasswordForTarget(email);

  if (!passwordInfo.set) {
    console.log(
      `  [account] No password stored for ${accountTarget.brand} yet.`
    );
  }

  const creds = loadUserCredentials({ allowSharedSetup: !passwordInfo.set });
  const store = readLocalAccounts();

  if (existing?.passwordSet) {
    console.log(
      `  [account] Password already stored for ${creds.email} on ${accountTarget.brand}.`
    );
    await ensureSteelCredential(creds);
    return {
      created: false,
      email: creds.email,
      brand: accountTarget.brand,
      passwordSource: creds.passwordSource,
      creds,
    };
  }

  const otherBrands = store.users
    .filter((u) => u.email.toLowerCase() === creds.email.toLowerCase())
    .map((u) => u.brand)
    .filter((brand) => brand && brand !== accountTarget.brand);

  if (otherBrands.length) {
    console.log(
      `  [account] ${creds.email} has a password for ${otherBrands.join(', ')}, not for ${accountTarget.brand}. Creating a record for this origin.`
    );
  }

  store.users.push({
    email: creds.email,
    brand: accountTarget.brand,
    origin: accountTarget.origin,
    passwordSet: true,
    passwordEnv: creds.passwordSource,
    createdAt: new Date().toISOString(),
  });
  writeLocalAccounts(store);
  saveBrandPassword(accountTarget, creds.password, creds.passwordSource);
  console.log(
    `  [account] Saved password mapping for ${creds.email} → ${accountTarget.brand} (${creds.passwordSource}).`
  );

  await ensureSteelCredential(creds);
  return {
    created: true,
    email: creds.email,
    brand: accountTarget.brand,
    passwordSource: creds.passwordSource,
    creds,
  };
}

async function screenshot(page, name) {
  if (!fs.existsSync(SHOTS_DIR)) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  }
  const shotPath = path.join(SHOTS_DIR, name);
  await page.screenshot({ path: shotPath, fullPage: true });
  return shotPath;
}

async function typeLikeUser(el, value) {
  await el.click({ force: true }).catch(() => {});
  await el.evaluate((node) => node.removeAttribute('readonly')).catch(() => {});
  const current = await el.inputValue().catch(() => '');
  if (current === String(value)) return;
  await el.fill(String(value), { force: true, timeout: 4000 }).catch(async () => {
    await el.pressSequentially(String(value), { delay: 40 });
  });
}

async function fillFirstVisible(page, value, locators, options = {}) {
  await settlePage(page, { cookieTimeout: 1500 });
  const el = await waitWithHaikuStall(page, locators, {
    timeoutMs: 20000,
    creds: options.creds,
    stalledOn: options.stalledOn || 'waiting to fill a form field',
  });
  if (!el) return false;
  await typeLikeUser(el, value);
  return true;
}

async function clickFirstVisible(page, locators, options = {}) {
  await settlePage(page, { cookieTimeout: 1500 });
  const el = await waitWithHaikuStall(page, locators, {
    timeoutMs: options.timeoutMs || 12000,
    creds: options.creds,
    stalledOn: options.stalledOn || 'waiting to click a control',
  });
  if (!el) return false;
  await el.click({ force: true });
  return true;
}

function stillOnAuthPage(url) {
  return /sign-in|signin|sign-up|signup|log-in|login|register/i.test(url);
}

function pageShowsOurName(text, creds) {
  const blob = (text || '').toLowerCase();
  const first = (creds?.firstName || '').trim().toLowerCase();
  const last = (creds?.lastName || '').trim().toLowerCase();
  if (first && blob.includes(first)) return true;
  if (first && last && blob.includes(`${first} ${last}`)) return true;
  return false;
}

function pageLooksSignedIn(url, text, creds) {
  if (stillOnAuthPage(url)) return false;
  const blob = `${url}\n${text}`.toLowerCase();
  if (/sign out|log out|my code|royal perks|crowns/i.test(blob)) return true;
  if (creds && pageShowsOurName(text, creds)) return true;
  return false;
}

function pageSaysAccountMissing(text) {
  return /(no account|don't have an account|do not have an account|can't find|cannot find|we couldn't find|account not found|user not found|email isn't registered|email is not registered)/i.test(
    text
  );
}

function pageSaysBadPassword(text) {
  return /(incorrect password|wrong password|invalid password|password.*incorrect)/i.test(
    text
  );
}

function pageSaysVerificationCode(text) {
  return /(we sent you a (verification )?code|sent you a (verification )?code|enter (the |your )?(verification )?code|verification code|confirm your email|verify your email|we.?ve sent (you )?(an? )?email)/i.test(
    text
  );
}

async function visibleText(page) {
  return page.evaluate(() => document.body?.innerText || '');
}

async function emailLocators(page) {
  return [
    page.locator('[data-testid="signup-email-input"]'),
    page.locator('input[autocomplete="email"]'),
    page.locator('input[name="email"]'),
    page.locator('input[type="email"]'),
    page.getByRole('textbox', { name: /email/i }),
    page.getByLabel(/email/i),
    page.getByPlaceholder(/email address/i),
  ];
}

async function emailValueOnPage(page) {
  for (const locator of await emailLocators(page)) {
    try {
      const el = locator.first();
      if (await el.isVisible({ timeout: 400 })) {
        return (await el.inputValue()) || '';
      }
    } catch {
      // try next locator
    }
  }
  return '';
}

async function ensureEmailFilled(page, creds) {
  const wanted = creds.email.trim().toLowerCase();
  let current = (await emailValueOnPage(page)).trim().toLowerCase();
  if (current === wanted) {
    console.log('  [sign-in] Email already in the field.');
    return true;
  }

  const field = await waitForFirstVisible(
    page,
    await emailLocators(page),
    useFastSignIn() ? 6000 : 15000,
    useFastSignIn() ? { pollMs: 150, probeMs: 120 } : undefined
  );
  if (!field) return false;

  console.log('  [sign-in] Typing email into the field...');
  await typeLikeUser(field, creds.email);
  await page.waitForTimeout(300);
  current = (await emailValueOnPage(page)).trim().toLowerCase();
  if (current === wanted) return true;

  // Popeyes / RN-web: focus + sequential keys if fill did not stick
  await field.click({ force: true }).catch(() => {});
  await field.evaluate((node) => {
    node.removeAttribute('readonly');
    node.value = '';
  }).catch(() => {});
  await field.pressSequentially(creds.email, { delay: 45 });
  current = (await emailValueOnPage(page)).trim().toLowerCase();
  return current === wanted;
}

function notGoogleAuth(locator) {
  return locator.filter({ hasNotText: /google|gmail|apple|facebook|yahoo/i });
}

async function nextLocators(page) {
  return signInProceedLocators(page);
}

async function signInProceedLocators(page) {
  return [
    notGoogleAuth(page.getByRole('button', { name: /sign up\s*\/\s*log in|sign up or log in/i })),
    notGoogleAuth(page.getByRole('button', { name: /^sign up$|^log in$|^sign in$|^next$|^continue$|^submit$/i })),
    notGoogleAuth(page.getByRole('link', { name: /sign up\s*\/\s*log in|sign up or log in|^sign up$|^log in$/i })),
    page.locator('[data-testid*="sign" i], [data-testid*="submit" i]').filter({
      hasText: /sign up|log in|continue|next|submit/i,
    }),
    notGoogleAuth(page.getByRole('button', { name: /continue with email/i })),
    page.locator('form button[type="submit"]:not([class*="google" i]):not([class*="apple" i])'),
  ];
}

async function isSinglePageSignup(page) {
  const email = await page.locator('input[type="email"]').first().isVisible().catch(() => false);
  const password = await page.locator('input[type="password"]').first().isVisible().catch(() => false);
  return email && password;
}

async function authGateAdvanced(page) {
  const text = await visibleText(page);
  if (pageSaysVerificationCode(text)) return true;
  if (await page.locator('input[type="password"]').first().isVisible().catch(() => false)) return true;
  if (await page.getByLabel(/first name/i).first().isVisible().catch(() => false)) return true;
  if (!stillOnAuthPage(page.url())) return true;
  return false;
}

async function ensurePastSignInGate(page, creds, label = 'sign-in gate') {
  for (let round = 1; round <= 4; round += 1) {
    if (await authGateAdvanced(page)) return true;
    console.log(`  [sign-in] Still on ${label} (try ${round}/4). Proceed + Haiku...`);
    if (agentConfigured()) {
      await askHaikuNextStep(page, creds, {
        stalledOn: `past ${label}`,
        flowFlags: creds.flowFlags,
      });
    }
    await clickSignInProceed(page, creds);
    await settlePage(page, { cookieTimeout: 2000 });
    await page.waitForTimeout(1200);
  }
  return authGateAdvanced(page);
}

async function clickSignInProceed(page, creds) {
  const btn = await waitForFirstVisible(page, await signInProceedLocators(page), 4000);
  if (!btn) return false;
  const label = await btn.innerText().catch(() => 'proceed');
  console.log(`  [sign-in] Clicking "${label.replace(/\s+/g, ' ').trim()}"...`);
  await btn.click({ force: true });
  await settlePage(page, { cookieTimeout: 2000 });
  return true;
}

async function chooseEmailSignIn(page, creds, options = {}) {
  const fast = options.fast === true;
  const gate = await waitForFirstVisible(
    page,
    [
      notGoogleAuth(page.getByRole('button', { name: /sign up or log in|log in|sign up/i })),
      notGoogleAuth(page.getByRole('link', { name: /sign up or log in|log in|sign up/i })),
    ],
    fast ? 2000 : 4000
  );
  if (gate) {
    const label = await gate.innerText().catch(() => '');
    if (!/google|apple|facebook/i.test(label)) {
      console.log(`  [sign-in] Opening email login via "${label.replace(/\s+/g, ' ').trim()}"`);
      await gate.click({ force: true });
      await settlePage(page, { fast: true, cookieTimeout: 1500 });
    }
  }

  const emailAuth = await waitForFirstVisible(
    page,
    [
      page.getByRole('button', { name: /^continue with email$/i }),
      page.getByRole('link', { name: /^continue with email$/i }),
      page.getByText(/^continue with email$/i),
    ],
    fast ? 2500 : 4000,
    { pollMs: 150, probeMs: 120 }
  );
  if (!emailAuth && !fast && agentConfigured()) {
    const stalled = await waitWithHaikuStall(
      page,
      [
        page.getByRole('button', { name: /^continue with email$/i }),
        page.getByRole('link', { name: /^continue with email$/i }),
        page.getByText(/^continue with email$/i),
      ],
      { timeoutMs: 8000, creds, stalledOn: 'Continue with Email', stallMs: 3000 }
    );
    if (stalled) {
      console.log('  [sign-in] Clicking Continue with Email (not Google/Apple).');
      await stalled.click({ force: true });
      await settlePage(page, { fast: true, cookieTimeout: 1500 });
      return true;
    }
  }
  if (emailAuth) {
    console.log('  [sign-in] Clicking Continue with Email (not Google/Apple).');
    await emailAuth.click({ force: true });
    await settlePage(page, { fast: true, cookieTimeout: 1500 });
    return true;
  }
  console.log('  [sign-in] No Continue with Email control yet.');
  return false;
}

async function clickProceedOrFallback(page, fallback, creds, options = {}) {
  if (agentConfigured()) {
    const picked = await askHaikuNextStep(page, creds, {
      stalledOn: options.stalledOn || 'proceed or fill a form field',
      flowFlags: creds.flowFlags,
    });
    if (picked.clicked) return true;
    if (picked.applied) {
      const proceeded = await fallback();
      if (proceeded) return true;
      return options.requireProceedClick ? false : picked.applied;
    }
  }
  return fallback();
}

async function clickNext(page, creds) {
  return clickProceedOrFallback(
    page,
    async () => {
      const next = await waitWithHaikuStall(page, await nextLocators(page), {
        timeoutMs: 12000,
        creds,
        stalledOn: 'Next / Continue',
      });
      if (next) await next.click({ force: true });
      return Boolean(next);
    },
    creds
  );
}

function useFastSignIn() {
  return (
    accountTarget.preferEmail === true ||
    (process.env.ACCOUNT_FAST || '').trim() === '1'
  );
}

async function fillEmailStep(page, creds) {
  const fast = useFastSignIn();
  if (fast) {
    console.log('  [sign-in] Fast sign-in — quick cookie check, then email login...');
    await waitAndDismissCookies(page, 3000);
  } else {
    console.log('  [sign-in] Waiting for Accept All before typing...');
    await waitAndDismissCookies(page, 20000);
  }
  await chooseEmailSignIn(page, creds, { fast });

  let filled = await ensureEmailFilled(page, creds);
  if (!filled && agentConfigured()) {
    console.log('  [sign-in] Scripted email fill failed. Asking Haiku to fill email only...');
    await askHaikuNextStep(page, creds, {
      stalledOn: 'fill email field only — do not click proceed yet',
      flowFlags: creds.flowFlags,
      emailFillOnly: true,
    });
    filled = await ensureEmailFilled(page, creds);
  }
  if (!filled) {
    throw new Error('Could not fill the email field on the sign-in page.');
  }

  if (await isSinglePageSignup(page)) {
    console.log('  [sign-in] Email + password on one screen; skipping proceed until form is complete.');
    return;
  }

  console.log('  [sign-in] Typed email, clicking Sign up / Log in / Continue...');
  await clickSignInProceed(page, creds);
  await ensurePastSignInGate(page, creds, 'email step');

  await waitAndDismissCookies(page, 8000);
  await waitWithHaikuStall(
    page,
    [
      page.locator('input[type="password"]'),
      page.getByLabel(/first name/i),
      page.getByText(/we (can't|cannot|couldn't) find/i),
      page.getByText(/no account/i),
      page.getByText(/verification code|verify your email/i),
    ],
    { timeoutMs: 20000, creds, stalledOn: 'password or next signup step after email', slowStep: true }
  );
}

async function fillPasswordStep(page, creds) {
  const filled = await fillFirstVisible(
    page,
    creds.password,
    [
      page.locator('input[type="password"]'),
      page.getByLabel(/^password$/i),
      page.getByPlaceholder(/password/i),
    ],
    { creds, stalledOn: 'password field' }
  );

  if (!filled) {
    return false;
  }

  await clickProceedOrFallback(
    page,
    async () => clickSignInProceed(page, creds),
    creds,
    { stalledOn: 'Log in / Sign in after password', requireProceedClick: true }
  );
  await settlePage(page);
  return true;
}

async function confirmLoggedIn(page, creds) {
  if (onSelectRestaurant(page.url())) {
    await fillLocationIfNeeded(page, creds, { allowNavigate: false, recipe: accountTarget });
  }
  await page.waitForTimeout(400);
  const text = await visibleText(page);
  if (pageShowsOurName(text, creds) || pageLooksSignedIn(page.url(), text, creds)) {
    return {
      status: 'signed_in',
      shotPath: await screenshot(page, 'account-signed-in.png'),
    };
  }
  if (onSelectRestaurant(page.url())) {
    return {
      status: 'needs_location',
      note: `On the restaurant picker but could not finish choosing a store. Page still does not show "${creds.firstName}".`,
      shotPath: await screenshot(page, 'account-location.png'),
    };
  }
  return {
    status: 'needs_human',
    note: `Page does not show "${creds.firstName}". Not treating this as logged in.`,
    shotPath: await screenshot(page, 'account-no-name.png'),
  };
}

async function attemptRestaurantSignIn(page, creds) {
  console.log(`  [sign-in] Opening ${accountTarget.brand}...`);
  if (!page.url().startsWith(accountTarget.origin)) {
    await page.goto(accountTarget.signInUrl, {
      waitUntil: 'commit',
      timeout: 60000,
    });
  }
  await settlePage(page, useFastSignIn() ? { fast: true, cookieTimeout: 2500 } : undefined);
  await dismissStoreLocatorModal(page);

  const already = await visibleText(page);
  if (onSelectRestaurant(page.url())) {
    return { status: 'needs_location', url: page.url() };
  }
  if (pageLooksSignedIn(page.url(), already, creds)) {
    return { status: 'signed_in', alreadyOpen: true };
  }

  await fillEmailStep(page, creds);

  let text = await visibleText(page);
  if (pageSaysVerificationCode(text)) {
    console.log('  [sign-in] Site asked for an email code after the email step.');
    return { status: 'needs_code', url: page.url() };
  }
  if (pageSaysAccountMissing(text)) {
    return { status: 'account_missing' };
  }

  const passwordFilled = await fillPasswordStep(page, creds);
  await page.waitForTimeout(2000);
  text = await visibleText(page);

  if (!passwordFilled && pageSaysAccountMissing(text)) {
    return { status: 'account_missing' };
  }

  if (pageSaysBadPassword(text)) {
    return { status: 'bad_password' };
  }

  if (pageSaysVerificationCode(text)) {
    console.log('  [sign-in] Site says a verification code was sent.');
    return { status: 'needs_code', url: page.url() };
  }

  if (pageSaysAccountMissing(text)) {
    return { status: 'account_missing' };
  }

  if (pageLooksSignedIn(page.url(), text, creds)) {
    return { status: 'signed_in' };
  }

  if (onSelectRestaurant(page.url())) {
    return { status: 'needs_location', url: page.url() };
  }

  if (stillOnAuthPage(page.url()) && !passwordFilled) {
    return { status: 'account_missing', url: page.url() };
  }

  return { status: 'unknown', url: page.url() };
}

async function createRestaurantAccount(page, creds) {
  console.log(`  [sign-up] Submitting a ${accountTarget.brand} signup so they send a verify email...`);

  await page.goto(accountTarget.signUpUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await settlePage(page);

  const onSignIn = /sign-in|login/i.test(page.url());
  if (onSignIn) {
    await clickFirstVisible(
      page,
      [
        page.getByRole('link', { name: /sign up/i }),
        page.getByRole('button', { name: /sign up/i }),
      ],
      { creds, stalledOn: 'Sign up link' }
    );
    await settlePage(page);
  }

  await fillEmailStep(page, creds);
  let text = await visibleText(page);
  if (pageSaysVerificationCode(text)) {
    return {
      status: 'needs_verification',
      shotPath: await screenshot(page, 'account-signup.png'),
    };
  }

  const first = await fillFirstVisible(
    page,
    creds.firstName,
    [
      page.getByLabel(/first name/i),
      page.getByPlaceholder(/first name/i),
      page.locator('input[name*="first" i]'),
    ],
    { creds, stalledOn: 'first name field' }
  );
  const last = await fillFirstVisible(
    page,
    creds.lastName,
    [
      page.getByLabel(/last name/i),
      page.getByPlaceholder(/last name/i),
      page.locator('input[name*="last" i]'),
    ],
    { creds, stalledOn: 'last name field' }
  );
  const password = await fillFirstVisible(
    page,
    creds.password,
    [
      page.locator('input[type="password"]').nth(0),
      page.getByLabel(/^password$/i),
      page.getByPlaceholder(/^password$/i),
    ],
    { creds, stalledOn: 'password field' }
  );
  await fillFirstVisible(
    page,
    creds.password,
    [
      page.locator('input[type="password"]').nth(1),
      page.getByLabel(/confirm|re-enter|repeat/i),
      page.getByPlaceholder(/confirm|re-enter|repeat/i),
    ],
    { creds, stalledOn: 'confirm password field' }
  );
  console.log(
    `  [sign-up] Fields filled: first=${first} last=${last} password=${password}`
  );

  const checkboxes = page.locator('input[type="checkbox"]');
  const count = await checkboxes.count();
  for (let i = 0; i < count; i += 1) {
    const box = checkboxes.nth(i);
    try {
      if (await box.isVisible()) {
        await box.check({ force: true });
      }
    } catch {
      // Optional legal checkbox; ignore if it cannot be toggled.
    }
  }

  const submitted = await clickProceedOrFallback(
    page,
    async () => clickSignInProceed(page, creds),
    creds,
    { stalledOn: 'Sign up / Create account / Log in', requireProceedClick: true }
  );
  console.log(`  [sign-up] Clicked submit=${submitted}`);
  await settlePage(page, { cookieTimeout: 2000 });
  await page.waitForTimeout(1500);
  await ensurePastSignInGate(page, creds, 'post-submit signup');

  text = await visibleText(page);
  const shotPath = await screenshot(page, 'account-signup.png');
  console.log(`  [sign-up] After submit, URL=${page.url()}`);
  console.log(`  [sign-up] Page says: ${text.replace(/\s+/g, ' ').trim().slice(0, 220)}`);

  if (/(already|exists|registered)/i.test(text)) {
    return { status: 'already_exists', shotPath };
  }

  if (pageSaysVerificationCode(text) || /(verify|confirm your email)/i.test(text)) {
    return { status: 'needs_verification', shotPath };
  }

  return { status: submitted ? 'submitted' : 'no_submit', shotPath, url: page.url() };
}

async function requestNewVerificationEmail(page, creds) {
  console.log(`  [verify] Forcing a new ${accountTarget.brand} verify email from this browser...`);
  const signup = await createRestaurantAccount(page, creds);
  if (signup.status === 'needs_verification' || signup.status === 'submitted') {
    await clickResendVerification(page);
    return { sent: true, via: signup.status };
  }

  console.log(
    `  [verify] Signup did not send mail (${signup.status}). Trying sign-in + Resend...`
  );
  const signin = await attemptRestaurantSignIn(page, creds);
  const resent = await clickResendVerification(page);
  const text = await visibleText(page);
  console.log(
    `  [verify] After sign-in status=${signin.status} resend=${resent} URL=${page.url()}`
  );
  console.log(`  [verify] Page says: ${text.replace(/\s+/g, ' ').trim().slice(0, 220)}`);

  if (resent || pageSaysVerificationCode(text) || signin.status === 'needs_code') {
    return { sent: true, via: resent ? 'resend' : signin.status };
  }

  return { sent: false, via: signin.status, snippet: text };
}

async function clearTargetSiteState(page) {
  const before = await page.context().cookies();
  const host = new URL(accountTarget.origin).hostname.replace(/^www\./, '');
  const branded = before.filter((c) => `${c.domain}`.includes(host));
  console.log(
    `  [session] Resetting ${accountTarget.brand} cookies (${branded.length} brand / ${before.length} total).`
  );
  await page.context().clearCookies();
  await page.goto(accountTarget.origin, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.evaluate(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      // Some origins block storage access.
    }
  });
  await page.context().clearCookies();
  const after = await page.context().cookies();
  console.log(`  [session] ${accountTarget.brand} site storage cleared. Cookies now: ${after.length}.`);
}

async function clickResendVerification(page) {
  const el = await waitForFirstVisible(
    page,
    [
      notGoogleAuth(page.getByRole('button', { name: /resend|send (a )?new|send again|send email/i })),
      notGoogleAuth(page.getByRole('link', { name: /resend|send (a )?new|send again/i })),
    ],
    2500
  );
  if (!el) return false;
  await el.click({ force: true });
  console.log(`  [verify] Clicked Resend so ${accountTarget.brand} can issue a new link for this browser.`);
  await settlePage(page, { cookieTimeout: 1500 });
  return true;
}

async function tryExistingSession(page, creds) {
  console.log(`  [sign-in] Checking for an existing ${accountTarget.brand} session...`);
  await page.goto(accountTarget.signInUrl, {
    waitUntil: 'commit',
    timeout: 60000,
  });
  await settlePage(page, { fast: true, cookieTimeout: 2500 });
  await dismissStoreLocatorModal(page);

  let text = await visibleText(page);
  if (!pageLooksSignedIn(page.url(), text, creds)) {
    return null;
  }

  console.log('  [sign-in] Already signed in — skipping verify/signup.');
  return confirmLoggedIn(page, creds);
}

async function signInWithCookiesKept(page, creds) {
  const existing = await tryExistingSession(page, creds);
  if (existing?.status === 'signed_in') {
    return finishWithDeals(page, existing, {
      email: creds.email,
      via: 'existing_session',
      shotPath: existing.shotPath,
    });
  }

  console.log('  [sign-in] Session not detected — trying email login without clearing cookies...');
  const login = await attemptRestaurantSignIn(page, creds);
  const confirmed = await confirmLoggedIn(page, creds);
  if (confirmed.status === 'signed_in') {
    return finishWithDeals(page, confirmed, {
      email: creds.email,
      via: login.alreadyOpen ? 'existing_session' : 'sign_in',
      shotPath: confirmed.shotPath,
    });
  }

  return null;
}

async function finishWithDeals(page, confirmed, extras = {}) {
  const deals =
    confirmed.status === 'signed_in' && accountTarget.dealsUrl
      ? await pullAccountDeals(page, accountTarget).catch((err) => {
          console.log(`  [deals] Skipped: ${err.message}`);
          return null;
        })
      : null;

  return {
    ...extras,
    ...confirmed,
    email: extras.email,
    brand: accountTarget.brand,
    deals,
  };
}

export async function signIn(page) {
  const email = profileFromStore(readCredentialsStore()).email;
  const known = hasPasswordForTarget(email);
  const ensured = await createAccountIfNeeded();
  const { creds } = ensured;
  creds.flowFlags = createFlowFlags();
  let mailAfterMs = Date.now();

  const keepCookies = ['1', 'true', 'yes'].includes(
    (process.env.STEEL_KEEP_COOKIES || '').trim().toLowerCase()
  );
  if (!keepCookies) {
    await clearTargetSiteState(page);
  } else {
    const kept = await signInWithCookiesKept(page, creds);
    if (kept) return kept;
  }

  if (!known.set) {
    console.log(
      `  [sign-in] ${accountTarget.brand} had no saved password. Using ${creds.passwordSource} to create or sign in on this origin only.`
    );
  }

  const requested = await requestNewVerificationEmail(page, creds);
  const signInShot = await screenshot(page, 'account-signin.png');
  mailAfterMs = Date.now();

  if (!requested.sent) {
    console.log(
      `  [verify] Signup/Resend was unclear (${requested.via}). Still looking for a new ${accountTarget.brand} email link.`
    );
  } else {
    console.log(
      `  [verify] Asked ${accountTarget.brand} for a new email (${requested.via}). Opening that link when it arrives.`
    );
  }

  const verified = await finishVerification(page, creds, {
    newerThanMs: 10 * 60 * 1000,
    mailAfterMs,
  });

  let confirmed = await confirmLoggedIn(verified.page || page, creds);
  if (confirmed.status !== 'signed_in' && agentConfigured()) {
    console.log('  [haiku] Asking Claude Haiku to finish remaining Sign up / Continue / email steps...');
    const agent = await runAccountAgent(verified.page || page, {
      creds,
      flowFlags: creds.flowFlags,
      brand: accountTarget.brand,
      goal: recipeGoal(),
    });
    confirmed = await confirmLoggedIn(verified.page || page, creds);
    return finishWithDeals(page, confirmed, {
      ...verified,
      ...agent,
      email: creds.email,
      via: agent.status || requested.via,
      shotPath: confirmed.shotPath || verified.shotPath || signInShot,
    });
  }

  return finishWithDeals(page, confirmed, {
    ...verified,
    email: creds.email,
    via: requested.via,
    shotPath: confirmed.shotPath || verified.shotPath || signInShot,
  });
}

async function verifyAccountFromEmail(page, creds, options = {}) {
  const fast = (process.env.ACCOUNT_FAST || '').trim() === '1';
  const rounds = options.rounds ?? (fast ? 3 : 6);
  const waitMs = options.waitMs ?? (fast ? 4000 : 8000);
  const newerThanMs = options.newerThanMs ?? 10 * 60 * 1000;
  const mailAfterMs = options.mailAfterMs || 0;
  if (!inboxConfigured()) {
    return {
      status: 'needs_human',
      note: `Set MAIL_IMAP_PASSWORD so we can open a new ${accountTarget.brand} verify link without signing into Gmail in Steel.`,
      page,
      shotPath: await screenshot(page, 'account-verify-wait.png'),
    };
  }

  for (let i = 0; i < rounds; i += 1) {
    console.log(`  [verify] Looking for a new ${accountTarget.brand} email link (${i + 1}/${rounds})...`);
    const inbox = await fetchLatestVerification({
      brandHint: accountTarget.brand,
      newerThanMs,
      notBeforeMs: mailAfterMs ? mailAfterMs - 20000 : 0,
    });

    if (inbox.reason === 'imap_error') {
      console.log(`  [verify] IMAP failed: ${inbox.note}`);
      return {
        status: 'needs_human',
        note: `IMAP could not read Gmail (${inbox.note}).`,
        page,
        shotPath: await screenshot(page, 'account-verify-wait.png'),
      };
    }

    const url = (inbox.urls || []).find(
      (item) => typeof item === 'string' && /^https?:\/\//i.test(item) && !isGoogleUrl(item)
    );

    if (!url) {
      console.log(`  [verify] ${inbox.note || `No new ${accountTarget.brand} link yet.`}`);
    } else {
      try {
        console.log(`  [verify] Opening new link from "${inbox.subject}": ${url}`);
        await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: 60000,
        });
        await page.waitForTimeout(fast ? 1200 : 3000);
        await settlePage(page, fast ? { fast: true, cookieTimeout: 2000 } : undefined);
        console.log(`  [verify] Steel tab is now ${page.url()}`);
        return {
          status: 'email_verified',
          via: 'imap_verify_link',
          page,
          shotPath: await screenshot(page, 'account-email-verified.png'),
        };
      } catch (err) {
        console.log(`  [verify] Could not open that link (${err.message}).`);
      }
    }

    await page.waitForTimeout(waitMs);
  }

  return {
    status: 'needs_human',
    note: `No new ${accountTarget.brand} verify link in recent mail after clearing cookies.`,
    page,
    shotPath: await screenshot(page, 'account-verify-wait.png'),
  };
}

async function finishVerification(page, creds, options = {}) {
  const verified = await verifyAccountFromEmail(page, creds, options);
  return confirmLoggedIn(verified.page || page, creds);
}
