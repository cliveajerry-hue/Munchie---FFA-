/*
 * Cheap DOM agent: one snapshot + one JSON action per turn.
 * Handles leftover signup steps, email links, and OTP fields.
 */

import {
  ACCOUNT_AGENT_INSTRUCTIONS,
  PROCEED_BUTTON_INSTRUCTIONS,
} from './account-agent-prompt.js';
import { fetchLatestVerification, inboxConfigured } from './mail-inbox.js';
import { annotateLinks, createFlowFlags } from './flow-flags.js';
import { domChangedSignificantly, filterStepsForSnapshot, inferPageStage } from './page-stage.js';
import { pageDigest } from './page-digest.js';
import { settlePage, waitForFirstVisible } from './page-settle.js';

export { createFlowFlags };

const MAX_TURNS = Number(process.env.ACCOUNT_AGENT_MAX_TURNS || 12);
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5';

function anthropicKey() {
  return (process.env.ANTHROPIC_API_KEY || '').trim();
}

export function agentConfigured() {
  return Boolean(anthropicKey());
}

async function askModel(messages) {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const chat = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }));

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': anthropicKey(),
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 512,
      temperature: 0,
      system,
      messages: chat,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Anthropic ${res.status}: ${body.slice(0, 240)}`);
  }

  const data = await res.json();
  return (data.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

function parseAction(raw) {
  const steps = parsePlan(raw);
  return steps[0] || { action: 'none', note: 'empty' };
}

function parsePlan(raw) {
  const text = String(raw || '');
  const objStart = text.indexOf('{');
  const arrStart = text.indexOf('[');
  try {
    if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) {
      const parsed = JSON.parse(text.slice(objStart, text.lastIndexOf('}') + 1));
      if (Array.isArray(parsed.steps) && parsed.steps.length) {
        return parsed.steps.filter((step) => step && step.action);
      }
      return parsed?.action ? [parsed] : [{ action: 'none', note: 'empty' }];
    }
    if (arrStart >= 0) {
      const parsed = JSON.parse(text.slice(arrStart, text.lastIndexOf(']') + 1));
      if (Array.isArray(parsed) && parsed.length) return parsed.filter((step) => step && step.action);
    }
  } catch {
    return [{ action: 'wait', ms: 2000, note: 'bad_json' }];
  }
  return [{ action: 'wait', ms: 2000, note: 'unparsed' }];
}

function isSocialAuthLabel(text) {
  return /google|apple|facebook|yahoo|gmail/i.test(String(text || ''));
}

const MAX_PLAN_STEPS = Number(process.env.ACCOUNT_PLAN_MAX_STEPS || 12);

const STALL_MS = Number(process.env.ACCOUNT_STALL_MS || 5000);
const SLOW_STALL_MS = Number(process.env.ACCOUNT_SLOW_STALL_MS || 12000);

function fieldValueFromTarget(target, creds) {
  const t = String(target || '').toLowerCase();
  if (!creds) return null;
  if (/confirm|re-?enter|repeat/.test(t)) return creds.password;
  if (/password/.test(t)) return creds.password;
  if (/first|given/.test(t)) return creds.firstName;
  if (/last|family|surname/.test(t)) return creds.lastName;
  if (/e-?mail/.test(t)) return creds.email;
  return null;
}

async function clickInputNamed(page, target) {
  if (!target) return null;
  const locators = [];
  if (/first|given/i.test(target)) {
    locators.push(
      page.getByLabel(/first name/i),
      page.getByPlaceholder(/first name/i),
      page.locator('input[autocomplete="given-name"]'),
      page.locator('input[name*="first" i]')
    );
  }
  if (/last|family|surname/i.test(target)) {
    locators.push(
      page.getByLabel(/last name/i),
      page.getByPlaceholder(/last name/i),
      page.locator('input[autocomplete="family-name"]'),
      page.locator('input[name*="last" i]')
    );
  }
  if (/e-?mail/i.test(target)) {
    locators.push(
      page.locator('[data-testid="signup-email-input"]'),
      page.locator('input[autocomplete="email"]'),
      page.locator('input[type="email"]'),
      page.getByRole('textbox', { name: /email/i }),
      page.getByLabel(/email/i),
      page.getByPlaceholder(/email/i)
    );
  }
  if (/password|confirm|re-?enter|repeat/i.test(target)) {
    locators.push(
      page.locator('input[type="password"]'),
      page.getByLabel(/password/i),
      page.getByPlaceholder(/password/i)
    );
  }
  locators.push(
    page.getByLabel(new RegExp(escapeRe(target), 'i')),
    page.getByPlaceholder(new RegExp(escapeRe(target), 'i')),
    page.locator(`input[name="${target}"]`)
  );
  return waitForFirstVisible(page, locators, 4000);
}

export async function clickNamed(page, target, options = {}) {
  if (!target || isSocialAuthLabel(target)) {
    if (target) console.log(`  [agent] Refusing social login click: ${target}`);
    return false;
  }
  const preferLink = options.preferLink === true;
  const locators = preferLink
    ? [
        page.getByRole('link', { name: new RegExp(escapeRe(target), 'i') }),
        page.locator('a').filter({ hasText: new RegExp(escapeRe(target), 'i') }),
        page.locator('[role="link"]').filter({ hasText: new RegExp(escapeRe(target), 'i') }),
      ]
    : [
        page.getByRole('button', { name: new RegExp(escapeRe(target), 'i') }),
        page.getByRole('link', { name: new RegExp(escapeRe(target), 'i') }),
        page.getByText(target, { exact: false }),
      ];
  const el = await waitForFirstVisible(page, locators, 6000);
  if (!el) return false;
  await el.click({ force: true });
  return true;
}

function legalDismissLocators(page) {
  return [
    page.getByRole('button', {
      name: /i agree|accept and continue|accept all cookies|got it|acknowledge|done|^ok$/i,
    }),
    page.getByRole('link', { name: /^close$|^back$|return to/i }),
    page.locator('[aria-label*="close" i], [data-testid*="close" i]'),
  ];
}

async function isSignupOrSignInScreen(page) {
  const url = page.url().toLowerCase();
  const onAuthUrl = /signup|sign-in|signin|register|account|log-in|login/.test(url);
  const emailVisible = await page.locator('input[type="email"]').first().isVisible().catch(() => false);
  const signUpBtn = await page
    .getByRole('button', { name: /sign up\s*\/\s*log in|sign up or log in|log in|sign in/i })
    .first()
    .isVisible()
    .catch(() => false);
  return (onAuthUrl && emailVisible) || (emailVisible && signUpBtn);
}

function urlLooksLikeLegalDocument(url) {
  const path = String(url || '').toLowerCase();
  return (
    /\/(terms-of-service|terms-and-conditions|terms-conditions|terms|privacy-policy|privacy-notice|privacy|legal|rewards-terms|conditions)(\/|$|\?)/.test(
      path
    ) ||
    /[?&](terms|privacy|policy)=/.test(path)
  );
}

async function looksLikeLegalDocument(page, hint = '') {
  if (await isSignupOrSignInScreen(page)) return false;

  const hintLegal = /terms|privacy|policy|conditions|notice|rewards/i.test(String(hint || ''));
  if (urlLooksLikeLegalDocument(page.url())) return true;

  const dialog = page.locator('[role="dialog"], [aria-modal="true"]').first();
  if (hintLegal && (await dialog.isVisible().catch(() => false))) {
    return dialog
      .evaluate((el) => {
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
        const legal = /terms of service|privacy policy|privacy notice|rewards terms|terms and conditions/i.test(
          text
        );
        const longDoc = text.length > 500;
        const hasEmail = Boolean(el.querySelector('input[type="email"]'));
        return legal && longDoc && !hasEmail;
      })
      .catch(() => false);
  }

  return false;
}

async function scrollLegalDocument(page) {
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const scrollables = [];
    document.querySelectorAll('*').forEach((el) => {
      const style = window.getComputedStyle(el);
      if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 40) {
        scrollables.push(el);
      }
    });
    const targets = scrollables.length
      ? scrollables
      : [document.scrollingElement, document.documentElement, document.body].filter(Boolean);
    for (const target of targets) {
      for (let step = 0; step < 6; step += 1) {
        target.scrollTop = Math.min(target.scrollTop + target.clientHeight * 0.85, target.scrollHeight);
        await sleep(180);
      }
      target.scrollTop = target.scrollHeight;
    }
    window.scrollTo(0, document.body?.scrollHeight || 0);
  });
  await page.keyboard.press('PageDown').catch(() => {});
  await page.keyboard.press('End').catch(() => {});
}

async function dismissLegalDocumentIfOpen(page, hint = '') {
  if (!(await looksLikeLegalDocument(page, hint))) {
    return false;
  }

  console.log('  [haiku] Legal document view open — scrolling to reveal Accept or I agree...');
  for (let round = 1; round <= 8; round += 1) {
    const dismiss = await waitForFirstVisible(page, legalDismissLocators(page), 600);
    if (dismiss) {
      const tag = await dismiss.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
      if (tag === 'input') {
        await dismiss.check({ force: true }).catch(() => dismiss.click({ force: true }));
      } else {
        const label = await dismiss.innerText().catch(() => 'accept');
        console.log(`  [haiku] Clicking "${label.replace(/\s+/g, ' ').trim()}" at bottom of legal doc.`);
        await dismiss.click({ force: true });
      }
      await settlePage(page, { cookieTimeout: 1000 });
      return true;
    }
    await scrollLegalDocument(page);
    await page.waitForTimeout(350);
  }
  console.log('  [haiku] Legal doc still has no Accept control after scrolling.');
  return false;
}

async function clickHyperlink(page, target, flowFlags) {
  const urlBefore = page.url();
  const clicked = await clickNamed(page, target, { preferLink: true });
  if (!clicked) return false;

  await settlePage(page, { cookieTimeout: 1500 });
  await page.waitForTimeout(600);

  if (await looksLikeLegalDocument(page, target)) {
    await dismissLegalDocumentIfOpen(page, target);
  }

  const urlAfter = page.url();
  const leftSignup = /signup|sign-in|signin|register|account|log-in|login/i.test(urlBefore);
  const stillOnFlow = /signup|sign-in|signin|register|account|log-in|login/i.test(urlAfter);
  if (leftSignup && !stillOnFlow) {
    console.log(`  [haiku] Link "${target}" navigated away; going back to signup.`);
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await settlePage(page, { cookieTimeout: 1500 });
  } else if (!(await looksLikeLegalDocument(page, target))) {
    await page.keyboard.press('Escape').catch(() => {});
    await settlePage(page, { cookieTimeout: 1000 });
  }

  if (flowFlags) {
    const flag = flowFlags.mark(target, { kind: 'click_link' });
    console.log(`  [haiku] Flag set: ${flag}`);
  }
  return true;
}

function digestForHaiku(digest, flowFlags) {
  const links = annotateLinks(digest.links, flowFlags);
  const enriched = { ...digest, links };
  const pageStage = inferPageStage(enriched);
  return {
    url: digest.url,
    title: digest.title,
    headings: digest.headings,
    pageStage,
    buttons: digest.buttons,
    links,
    inputs: digest.inputs,
    text: digest.text,
    completedFlags: flowFlags?.ids() || [],
    snapshotAt: new Date().toISOString(),
  };
}

export async function captureHaikuDigest(page, flowFlags) {
  await settlePage(page, { cookieTimeout: 1500 });
  await page.waitForTimeout(350);
  return digestForHaiku(await pageDigest(page), flowFlags);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function typeNamed(page, target, value) {
  if (!target || value == null) return false;
  const locators = [
    page.getByLabel(new RegExp(escapeRe(target), 'i')),
    page.getByPlaceholder(new RegExp(escapeRe(target), 'i')),
    page.locator(`input[name="${target}"]`),
    page.locator('input[type="text"], input[type="email"], input[type="tel"], input:not([type])'),
  ];
  const el = await waitForFirstVisible(page, locators, 8000);
  if (!el) return false;
  await el.click({ force: true }).catch(() => {});
  await el.fill(String(value));
  return true;
}

async function checkLegalBox(page, target) {
  const hint = String(target || '');
  const matchRe = hint
    ? new RegExp(escapeRe(hint), 'i')
    : /terms|privacy|notice|agree|consent|i accept|cookie/i;

  const named = page.getByRole('checkbox', { name: matchRe });
  if (await named.first().isVisible().catch(() => false)) {
    await named.first().check({ force: true });
    return true;
  }

  const boxes = page.locator('input[type="checkbox"]');
  const count = await boxes.count();
  let checkedAny = false;
  for (let i = 0; i < count; i += 1) {
    const box = boxes.nth(i);
    if (!(await box.isVisible().catch(() => false))) continue;
    const label = await box.evaluate((el) => {
      if (el.id) {
        const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lab) return (lab.textContent || '').replace(/\s+/g, ' ').trim();
      }
      const wrap = el.closest('label');
      return ((wrap && wrap.textContent) || el.getAttribute('aria-label') || '')
        .replace(/\s+/g, ' ')
        .trim();
    });
    if (!matchRe.test(label) && !/terms|privacy|notice|agree|consent|accept/i.test(label)) {
      continue;
    }
    if (!(await box.isChecked().catch(() => false))) {
      await box.check({ force: true }).catch(() => box.click({ force: true }));
    }
    checkedAny = true;
  }
  if (checkedAny) return true;

  if (hint && /accept|agree|consent/i.test(hint)) {
    return clickNamed(page, hint);
  }
  return false;
}

async function fillPassword(page, password) {
  const locators = [
    page.locator('input[type="password"]'),
    page.getByLabel(/password/i),
    page.getByPlaceholder(/password/i),
  ];
  const first = await waitForFirstVisible(page, locators, 8000);
  if (!first) return false;
  const boxes = page.locator('input[type="password"]');
  const count = await boxes.count();
  for (let i = 0; i < Math.min(count, 2); i += 1) {
    const box = boxes.nth(i);
    if (await box.isVisible()) await box.fill(password);
  }
  return true;
}

async function fillOtp(page, code) {
  const digits = String(code).replace(/\D/g, '');
  if (!digits) return false;

  const boxes = page.locator(
    'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i], input[inputmode="numeric"], input[maxlength="1"]'
  );
  const count = await boxes.count();
  if (count >= digits.length) {
    for (let i = 0; i < digits.length; i += 1) {
      await boxes.nth(i).fill(digits[i]);
    }
    return true;
  }

  if (await typeNamed(page, 'code', digits)) return true;
  if (await typeNamed(page, 'verification', digits)) return true;
  return typeNamed(page, 'OTP', digits);
}

export { fillOtp };

export async function applyInboxResult(page, inbox, creds) {
  if (!inbox?.found && !inbox?.codes?.length && !inbox?.urls?.length) {
    return { applied: false };
  }

  if (inbox.codes?.[0]) {
    console.log('  [verify] Typing verification code on the restaurant page...');
    const typed = await fillOtp(page, inbox.codes[0]);
    if (typed) {
      await clickNamed(page, 'Verify').catch(() => {});
      await clickNamed(page, 'Continue').catch(() => {});
      await clickNamed(page, 'Submit').catch(() => {});
      await clickNamed(page, 'Next').catch(() => {});
      await settlePage(page, { cookieTimeout: 1500 });
      return { applied: true, kind: 'code' };
    }
  }

  if (inbox.urls?.[0]) {
    console.log('  [verify] Opening verification link from inbox...');
    await page.goto(inbox.urls[0], { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settlePage(page);
    return { applied: true, kind: 'link', url: inbox.urls[0] };
  }

  return { applied: false, creds };
}

export async function runAccountAgent(page, { creds, brand, goal, flowFlags }) {
  if (!agentConfigured()) {
    return {
      status: 'skipped',
      note: 'ANTHROPIC_API_KEY is not set. Agent instructions exist in src/account-agent-prompt.js but no model will run.',
    };
  }

  const history = [
    { role: 'system', content: ACCOUNT_AGENT_INSTRUCTIONS },
    {
      role: 'user',
      content: JSON.stringify({
        goal,
        brand,
        email: creds.email,
        firstName: creds.firstName,
        lastName: creds.lastName,
        inboxReady: inboxConfigured(),
        passwordHint: 'use fill_password; the value is not included here',
      }),
    },
  ];

  let lastInbox = null;
  let inboxTries = 0;

  for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
    await settlePage(page);
    const digest = await captureHaikuDigest(page, flowFlags);
    history.push({
      role: 'user',
      content: `Turn ${turn}/${MAX_TURNS}. Fresh page:\n${JSON.stringify(digest)}`,
    });

    console.log(`  [agent] turn ${turn}: thinking...`);
    const raw = await askModel(history);
    const steps = filterStepsForSnapshot(parsePlan(raw), digest);
    history.push({ role: 'assistant', content: raw });
    if (digest.pageStage?.stage) {
      console.log(`  [agent] turn ${turn}: stage=${digest.pageStage.stage}, ${steps.length} filtered step(s)`);
    } else {
      console.log(`  [agent] turn ${turn}: ${steps.length} step(s)`);
    }

    let stop = null;
    for (const action of steps.slice(0, MAX_PLAN_STEPS)) {
      console.log(`  [agent] ${action.action} ${action.target || action.status || ''}`);
      if (action.action === 'done') {
        stop = { status: action.status || 'done', note: action.note || '', turns: turn };
        break;
      }
      if (action.action === 'check_inbox') {
        inboxTries += 1;
        lastInbox = await fetchLatestVerification({ brandHint: brand });
        const applied = await applyInboxResult(page, lastInbox, creds);
        history.push({
          role: 'user',
          content: JSON.stringify({ inbox: lastInbox, applied, try: inboxTries }),
        });
        continue;
      }
      if (action.action === 'goto' && action.url) {
        if (/google|gmail|apple\.com/i.test(action.url)) {
          console.log('  [agent] Skipping a Google/Apple URL.');
          continue;
        }
        await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        continue;
      }
      const result = await applyHaikuUiAction(page, action, creds, flowFlags);
      if (!result.applied && action.action !== 'none') {
        history.push({ role: 'user', content: `Could not ${action.action} "${action.target || ''}".` });
      }
    }
    if (stop) return stop;
  }

  return { status: 'needs_human', note: 'Hit the action cap.', inbox: lastInbox };
}

export async function applyHaikuPlan(page, steps, creds, flowFlags, digest, options = {}) {
  let currentDigest = digest || (await captureHaikuDigest(page, flowFlags));
  const rawPlan = (steps || []).filter((step) => step && step.action);
  const plan = filterStepsForSnapshot(rawPlan, currentDigest, options).slice(0, MAX_PLAN_STEPS);

  if (currentDigest.pageStage?.stage) {
    console.log(`  [haiku] page stage: ${currentDigest.pageStage.stage}`);
  }

  let applied = 0;
  const results = [];
  let prevDigest = currentDigest;

  for (let i = 0; i < plan.length; i += 1) {
    if (i > 0) {
      currentDigest = await captureHaikuDigest(page, flowFlags);
      if (domChangedSignificantly(prevDigest, currentDigest)) {
        console.log(
          `  [haiku] DOM updated (${prevDigest.pageStage?.stage} → ${currentDigest.pageStage?.stage}). Dropping ${plan.length - i} stale planned steps — next pause will recalibrate.`
        );
        break;
      }
      const [stillValid] = filterStepsForSnapshot([plan[i]], currentDigest);
      if (!stillValid) {
        console.log('  [haiku] Planned step no longer matches this screen — waiting for fresh recalibration.');
        break;
      }
      prevDigest = currentDigest;
    }

    const step = plan[i];
    console.log(`  [haiku] step: ${step.action} ${step.target || step.note || ''}`);
    const result = await applyHaikuUiAction(page, step, creds, flowFlags);
    results.push(result);
    if (result.applied) applied += 1;

    if (result.applied && i < plan.length - 1) {
      const afterDigest = await captureHaikuDigest(page, flowFlags);
      if (domChangedSignificantly(prevDigest, afterDigest)) {
        console.log(
          `  [haiku] Screen changed after ${step.action}. Fresh snapshot: stage=${afterDigest.pageStage?.stage}.`
        );
        prevDigest = afterDigest;
        break;
      }
      prevDigest = afterDigest;
    }
  }

  return {
    applied: applied > 0,
    count: applied,
    results,
    clicked: results.some((item) => item.clicked),
    action: plan[0],
    needsRecalibration: results.length < plan.length,
    pageStage: prevDigest.pageStage?.stage,
  };
}

export async function applyHaikuUiAction(page, action, creds, flowFlags) {
  if (!action || action.action === 'none') {
    return { applied: false, reason: 'none', action };
  }

  if (action.action === 'wait') {
    await page.waitForTimeout(Math.min(Number(action.ms) || 1500, 8000));
    return { applied: true, action };
  }

  if (action.action === 'press') {
    await page.keyboard.press(action.key || 'Enter');
    return { applied: true, action };
  }

  if (action.action === 'check' || action.action === 'accept') {
    const ok = await checkLegalBox(page, action.target);
    if (ok) {
      const flag = flowFlags?.mark(`check:${action.target || 'legal'}`, { kind: 'check' });
      if (flag) console.log(`  [haiku] Flag set: ${flag}`);
      console.log(`  [haiku] Accepted "${action.target || 'legal/consent'}"`);
    }
    return { applied: ok, target: action.target, action };
  }

  if (action.action === 'click_link') {
    if (!action.target || isSocialAuthLabel(action.target)) {
      return { applied: false, reason: 'no_safe_target', action };
    }
    if (flowFlags?.has(action.target)) {
      console.log(`  [haiku] Skipping link "${action.target}" (flag already set).`);
      return { applied: true, skipped: true, target: action.target, action };
    }
    const clicked = await clickHyperlink(page, action.target, flowFlags);
    return { applied: clicked, clicked, target: action.target, action };
  }

  if (action.action === 'click') {
    if (!action.target || isSocialAuthLabel(action.target)) {
      return { applied: false, reason: 'no_safe_target', action };
    }
    const clicked = await clickNamed(page, action.target);
    if (clicked) {
      flowFlags?.mark(`click:${action.target}`, { kind: 'click' });
      await settlePage(page, { cookieTimeout: 1500 });
    }
    return { applied: clicked, clicked, target: action.target, action };
  }

  if (action.action === 'fill_password') {
    const ok = await fillPassword(page, creds?.password || '');
    return { applied: ok, target: 'password', action };
  }

  if (action.action === 'click_input' || action.action === 'type') {
    const target = action.target || '';
    const value =
      action.action === 'type' && action.value != null
        ? action.value
        : fieldValueFromTarget(target, creds);
    const el = await clickInputNamed(page, target);
    if (!el) {
      if (value != null && (await typeNamed(page, target, value))) {
        return { applied: true, target, action };
      }
      return { applied: false, reason: 'no_input', target, action };
    }
    await el.click({ force: true }).catch(() => {});
    await el.evaluate((node) => node.removeAttribute('readonly')).catch(() => {});
    if (value != null && value !== '') {
      let current = await el.inputValue().catch(() => '');
      if (current !== String(value)) {
        await el.fill(String(value), { force: true, timeout: 4000 }).catch(() => {});
        current = await el.inputValue().catch(() => '');
      }
      if (current !== String(value)) {
        await el.evaluate((node) => {
          node.removeAttribute('readonly');
          node.value = '';
        }).catch(() => {});
        await el.pressSequentially(String(value), { delay: 45 });
      }
      console.log(`  [haiku] Clicked and filled "${target}"`);
    } else {
      console.log(`  [haiku] Clicked input "${target}"`);
    }
    await settlePage(page, { cookieTimeout: 1000 });
    return { applied: true, target, action };
  }

  return { applied: false, reason: 'unknown_action', action };
}

export async function askHaikuNextStep(page, creds, context = {}) {
  if (!agentConfigured()) return { applied: false, reason: 'no_key' };

  const flowFlags = context.flowFlags || creds?.flowFlags;
  const digest = await captureHaikuDigest(page, flowFlags);
  if (digest.pageStage?.stage) {
    console.log(
      `  [haiku] fresh snapshot: stage=${digest.pageStage.stage}, inputs=${digest.inputs?.length || 0}, buttons=${digest.buttons?.length || 0}`
    );
  }
  const raw = await askModel([
    { role: 'system', content: PROCEED_BUTTON_INSTRUCTIONS },
    {
      role: 'user',
      content: JSON.stringify({
        stalledOn: context.stalledOn || 'unknown step',
        ...digest,
      }),
    },
  ]);
  const steps = parsePlan(raw);
  console.log(
    `  [haiku] plan (${steps.length}): ${steps.map((s) => `${s.action}:${s.target || s.note || ''}`).join(' → ')}`
  );
  if (flowFlags?.ids().length) {
    console.log(`  [haiku] completed flags: ${flowFlags.ids().join(', ')}`);
  }
  return applyHaikuPlan(page, steps, creds, flowFlags, digest, context);
}

export async function pickProceedClick(page, creds) {
  const result = await askHaikuNextStep(page, creds, { stalledOn: 'choose proceed or form field' });
  return { ...result, clicked: Boolean(result.clicked || (result.applied && result.action?.action === 'click')) };
}

async function firstVisibleNow(locators) {
  for (const locator of locators) {
    const el = locator.first();
    try {
      if (await el.isVisible({ timeout: 250 })) return el;
    } catch {
      // keep polling
    }
  }
  return null;
}

export async function waitWithHaikuStall(page, locators, options = {}) {
  const timeoutMs = options.timeoutMs ?? 20000;
  const creds = options.creds;
  const flowFlags = options.flowFlags || creds?.flowFlags;
  const stalledOn = options.stalledOn || 'waiting for a control';
  const stallMs = options.stallMs ?? (options.slowStep ? SLOW_STALL_MS : STALL_MS);
  const started = Date.now();
  let lastHaikuAt = 0;

  while (Date.now() - started < timeoutMs) {
    const el = await firstVisibleNow(locators);
    if (el) return el;

    const waitingMs = Date.now() - started;
    if (
      agentConfigured() &&
      waitingMs >= stallMs &&
      Date.now() - lastHaikuAt >= stallMs
    ) {
      lastHaikuAt = Date.now();
      console.log(`  [haiku] ${stalledOn} not complete in ${stallMs / 1000}s. Fresh snapshot + recalibrate...`);
      await settlePage(page, { cookieTimeout: 1500 });
      await askHaikuNextStep(page, creds, { stalledOn, flowFlags });
    }

    await page.waitForTimeout(400);
  }

  if (agentConfigured() && timeoutMs >= stallMs && Date.now() - lastHaikuAt >= stallMs) {
    console.log(`  [haiku] ${stalledOn} timed out. Final recalibration...`);
    await askHaikuNextStep(page, creds, { stalledOn, flowFlags });
    return firstVisibleNow(locators);
  }

  return null;
}
