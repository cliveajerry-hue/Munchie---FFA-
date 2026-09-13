/*
 * Shared helper. Every other script uses this so session cleanup
 * is handled in exactly one place and can never be forgotten.
 */

import fs from 'fs';
import { chromium } from 'playwright';
import Steel from 'steel-sdk';
import dotenv from 'dotenv';

const PROFILE_FILE = 'steel-profile.json';

function loadSteelProfileId() {
  const fromEnv = (process.env.STEEL_PROFILE_ID || '').trim();
  if (fromEnv) return fromEnv;
  if (!fs.existsSync(PROFILE_FILE)) return '';
  try {
    return JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8')).profileId || '';
  } catch {
    return '';
  }
}

function saveSteelProfileId(profileId) {
  if (!profileId) return;
  fs.writeFileSync(
    PROFILE_FILE,
    `${JSON.stringify({ profileId, updatedAt: new Date().toISOString() }, null, 2)}\n`
  );
}

export function resetSteelProfile() {
  if (fs.existsSync(PROFILE_FILE)) {
    fs.unlinkSync(PROFILE_FILE);
    console.log('Deleted steel-profile.json. Next session is a new Steel browser.');
  }
}

dotenv.config();

const STEEL_API_KEY = process.env.STEEL_API_KEY;

if (!STEEL_API_KEY) {
  throw new Error('Missing STEEL_API_KEY. Run "npm run check" to diagnose.');
}

export const client = new Steel({ steelAPIKey: STEEL_API_KEY });

function envFlag(name) {
  const value = (process.env[name] || '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

/*
 * Steel datacenter IPs are usually US. Canadian restaurant sites often
 * want a Canadian egress IP. That is `useProxy.geolocation`, not `region`.
 * `region` only picks which Steel machine hosts the browser.
 *
 * STEEL_USE_PROXY=true
 * STEEL_PROXY_COUNTRY=CA
 * Optional: STEEL_PROXY_CITY=TORONTO
 * Optional BYOP: STEEL_PROXY_URL=http://user:pass@host:port
 */
export function resolveSteelProxy(options = {}) {
  const customUrl = (options.proxyUrl || process.env.STEEL_PROXY_URL || '').trim();
  if (customUrl) {
    return { proxyUrl: customUrl };
  }

  const enabled =
    options.useProxy === false
      ? false
      : options.useProxy === true ||
        (typeof options.useProxy === 'object' && options.useProxy) ||
        envFlag('STEEL_USE_PROXY');

  if (!enabled) {
    return { useProxy: false };
  }

  if (typeof options.useProxy === 'object' && options.useProxy) {
    return { useProxy: options.useProxy };
  }

  const country = (
    options.proxyCountry ||
    process.env.STEEL_PROXY_COUNTRY ||
    'CA'
  )
    .trim()
    .toUpperCase();
  const city = (options.proxyCity || process.env.STEEL_PROXY_CITY || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');

  const geolocation = { country };
  if (city) geolocation.city = city;
  return { useProxy: { geolocation } };
}

function describeProxy(sessionOptions) {
  if (sessionOptions.proxyUrl) {
    return 'custom proxy URL (BYOP)';
  }
  if (!sessionOptions.useProxy) {
    return 'Steel datacenter IP (no proxy)';
  }
  if (sessionOptions.useProxy === true) {
    return 'Steel residential proxy (default US)';
  }
  const geo = sessionOptions.useProxy.geolocation || {};
  const place = [geo.city, geo.country].filter(Boolean).join(', ');
  return place
    ? `Steel residential proxy in ${place}`
    : 'Steel residential proxy';
}

/*
 * Opens a Steel session, hands you a Playwright page, then always
 * cleans up afterwards even if your code throws an error.
 *
 * Example:
 *   await withSteelPage(async (page, session) => {
 *     await page.goto('https://example.com');
 *   });
 */
function pickTimingEnabled() {
  return (process.env.PICK_TIMING || '').trim() === '1';
}

export async function withSteelPage(task, options = {}) {
  let session;
  let browser;
  const timing = options.timing ?? pickTimingEnabled();
  const startedAt = Date.now();
  const mark = (label) => {
    if (!timing) return;
    console.log(`  [timing] ${label}: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  };

  try {
    console.log('Creating Steel session...');
      if (options.freshProfile || envFlag('STEEL_FRESH_PROFILE')) {
        resetSteelProfile();
      }

      const sessionOptions = {
        ...resolveSteelProxy(options),
        solveCaptcha: options.solveCaptcha ?? false,
        sessionTimeout: options.sessionTimeout ?? 300000,
        timeout: options.sessionTimeout ?? 300000,
        persistProfile: options.persistProfile !== false && !envFlag('STEEL_FRESH_PROFILE'),
      };
      const profileId =
        options.freshProfile || envFlag('STEEL_FRESH_PROFILE')
          ? ''
          : options.profileId || loadSteelProfileId();
      if (profileId) {
        sessionOptions.profileId = profileId;
        console.log(`Reusing Steel profile ${profileId} so the restaurant sees the same browser.`);
      } else {
        console.log(
          'No saved Steel profile yet. This is a new cloud Chrome. Same-device verify will fail across runs unless this profile saves.'
        );
      }
      console.log(`Network: ${describeProxy(sessionOptions)}`);

      // Empty credentials object opts the session into Steel's vault
      // so a stored username/password can be injected on login forms.
      if (options.credentials) {
        sessionOptions.credentials =
          options.credentials === true ? {} : options.credentials;
      }

      try {
        session = await client.sessions.create(sessionOptions);
        mark('Steel session created');
      } catch (err) {
        if (sessionOptions.profileId || sessionOptions.persistProfile) {
          console.log(
            `Steel profile not accepted (${err.message}). Opening a throwaway browser. Same-device checks will fail across runs.`
          );
          delete sessionOptions.profileId;
          delete sessionOptions.persistProfile;
          session = await client.sessions.create(sessionOptions);
        } else if (sessionOptions.credentials) {
          console.log(
            `Credential injection not accepted by this SDK (${err.message}). Opening a normal session.`
          );
          delete sessionOptions.credentials;
          session = await client.sessions.create(sessionOptions);
        } else {
          throw err;
        }
      }

    const createdProfile = session.profileId || session.profile_id;
    if (createdProfile) {
      saveSteelProfileId(createdProfile);
      console.log(`Saved Steel profile ${createdProfile} for the next run.`);
    }

    console.log(`Session live. Watch it here: ${session.sessionViewerUrl}`);

    browser = await chromium.connectOverCDP(
      `${session.websocketUrl}&apiKey=${STEEL_API_KEY}`
    );
    mark('Playwright connected');

    const context = browser.contexts()[0];
    const page = context.pages()[0] || (await context.newPage());

    if (options.startUrl) {
      console.log(`  [steel] Navigating to ${options.startUrl}...`);
      mark('navigation started');
      await page.goto(options.startUrl, {
        waitUntil: 'commit',
        timeout: options.startTimeout ?? 60000,
      });
      mark('navigation committed');
    }

    return await task(page, session);
  } catch (err) {
    console.error('Steel run failed:', err.message);
    throw err;
  } finally {
    if (browser) {
      await browser
        .close()
        .catch((e) => console.error('Browser close failed:', e.message));
    }
    if (session) {
      await client.sessions
        .release(session.id)
        .catch((e) => console.error('Session release failed:', e.message));
      console.log('Session released. No credits leaking.');
    }
  }
}
